import { randomBytes, randomUUID } from 'node:crypto';
import type { Worker } from 'bullmq';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PgAuditLog } from '../src/modules/audit/infrastructure/pg-audit-log';
import { ResolveActorRights } from '../src/modules/identity/application/actor-rights';
import { PgIdentityRepository } from '../src/modules/identity/infrastructure/pg-identity.repository';
import { PgOperatorAccess } from '../src/modules/operations/infrastructure/pg-operations.repository';
import {
  BullmqDispatcher,
  dlqName,
  redisConnection,
  startEventWorker,
  upsertSchedule,
  type QueueSettings,
} from '../src/modules/outbox/infrastructure/bullmq';
import { OutboxRelay, type OutboxHandlers } from '../src/modules/outbox/infrastructure/outbox-relay';
import { OutboxStore } from '../src/modules/outbox/infrastructure/outbox-store';
import { PgOutbox } from '../src/modules/outbox/infrastructure/pg-outbox';
import { PgOutboxOperations } from '../src/modules/outbox/infrastructure/pg-outbox-operations';
import { ReplayDeadEvent } from '../src/modules/worker-operations/application/use-cases';
import { currentTrace, runInTrace, type Trace } from '../src/shared/application/trace-context';
import type { Tx } from '../src/shared/application/transaction';
import { Db } from '../src/shared/infrastructure/db/db';
import { execute, queryMany, queryOne } from '../src/shared/infrastructure/db/sql';
import { connectionBarrier, PERSONAL, raisePersonal, within } from './support/connection-barrier';
import { testConfig } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { captureJobLogs, expectFields, JOB_FIELDS } from './support/worker-logs';
import { createWorld, type World } from './support/world';

/**
 * QUE-01..05 (ADR-008) and the WRK rows that need BullMQ (ADR-022, 11.H.1). Requires a real Redis: TEST_REDIS_URL is set in CI.
 * Without it the suite is reported as SKIPPED — never as passed.
 */
const REDIS = process.env.TEST_REDIS_URL;

async function waitFor(cond: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe.skipIf(!REDIS)('queues: outbox → BullMQ', () => {
  // A database of its own (like outbox.test.ts): outbox_claim() takes any tenant's due events, and the shared database holds
  // thousands of rows other files never complete; the workers here have no handler for their topics, so each one failed and was
  // retried ahead of our event (CI run #446: 3104 older due rows, 2781 failed jobs, QUE-05 timed out).
  let isolated: IsolatedDatabase | undefined;
  let admin: pg.Pool;
  let db: Db;
  let world: World;
  let settings: QueueSettings;
  const outbox = new PgOutbox();
  const workers: Worker[] = [];
  const dispatchers: BullmqDispatcher[] = [];

  const status = async (id: string) =>
    (await admin.query<{ status: string }>('SELECT status FROM outbox_events WHERE id = $1', [id])).rows[0]?.status;
  const enqueue = (topic: string, payload: Record<string, unknown> = {}) =>
    db.inTenant({ tenantId: world.a.id }, (t) => outbox.enqueue(t, world.a.id, topic, payload));
  const dispatcher = () => {
    const d = new BullmqDispatcher(settings, db);
    dispatchers.push(d);
    return d;
  };
  const worker = (handlers: OutboxHandlers) => {
    const w = startEventWorker('events', db, handlers, { ...settings, concurrency: 2 });
    workers.push(w);
    return w;
  };
  // Claim exactly our event (other test files also write outbox rows).
  const claimOwn = async (id: string) => {
    await admin.query("UPDATE outbox_events SET status = 'processing', attempts = attempts + 1, locked_until = now() + interval '10 min' WHERE id = $1", [id]);
    const r = await admin.query<{ tenant_id: string; topic: string; payload: Record<string, unknown>; attempts: number; trace_id: string | null; replay_count: number }>(
      'SELECT tenant_id, topic, payload, attempts, trace_id, replay_count FROM outbox_events WHERE id = $1',
      [id],
    );
    const row = r.rows[0]!;
    return { id, tenantId: row.tenant_id, topic: row.topic, payload: row.payload, attempts: row.attempts, traceId: row.trace_id, replay: row.replay_count };
  };

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('queue');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 4 });
    db = new Db({ ...testConfig(), DATABASE_URL: isolated.appUrl });
    world = await createWorld(admin, 'que');
  });
  afterEach(async () => {
    await Promise.all(workers.splice(0).map((w) => w.close()));
    await Promise.all(dispatchers.splice(0).map((d) => d.close()));
  });
  afterAll(async () => {
    try {
      await db?.onModuleDestroy();
    } finally {
      try {
        await admin?.end();
      } finally {
        await isolated?.drop();
      }
    }
  });
  const fresh = () => {
    settings = { connection: redisConnection(REDIS!), prefix: `lsc-test-${randomBytes(4).toString('hex')}`, attempts: 2, backoffMs: 50 };
  };

  it('QUE-01 publishing the same event twice (relay crash between publish and mark) creates one job, handled once', async () => {
    fresh();
    const id = await enqueue('test.que_dedupe');
    const event = await claimOwn(id);
    const d = dispatcher();
    await d.dispatch(event);
    await d.dispatch(event); // simulated re-publish after a relay crash
    const counts = await d.queue('events').getJobCounts('waiting', 'active', 'completed', 'delayed', 'failed');
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(1);

    let runs = 0;
    worker({ 'test.que_dedupe': () => Promise.resolve(void runs++) });
    await waitFor(async () => (await status(id)) === 'done');
    expect(runs).toBe(1);
  });

  it('QUE-02 / WRK-20 after the last attempt the event is dead; an audited replay gets a job of its own with all its attempts, in the same trace', async () => {
    fresh();
    const T = randomUUID();
    const id = await runInTrace({ traceId: T, eventId: null }, () => enqueue('order.created'));
    const replayEvent = new ReplayDeadEvent(db, new PgOutboxOperations(), new ResolveActorRights(new PgIdentityRepository(), new PgOperatorAccess()), new PgAuditLog());
    const replay = (reason: string) => replayEvent.execute({ tenantId: world.a.id, eventId: id, actorUserId: world.a.staff.id, reason });
    let fail = true;
    const traces: (Trace | undefined)[] = [];
    const handlers: OutboxHandlers = {
      'order.created': () => {
        traces.push(currentTrace());
        return fail ? Promise.reject(new Error('carrier down')) : Promise.resolve();
      },
    };
    const w = worker(handlers);
    const d = dispatcher();
    await d.dispatch(await claimOwn(id));
    await waitFor(async () => (await status(id)) === 'dead' && !!(await d.queue(dlqName('events')).getJob(id)));
    expect(traces).toHaveLength(2);
    const copy = (await d.queue(dlqName('events')).getJob(id))!.data as Record<string, unknown>;
    expect(copy).toMatchObject({ errorClass: 'Error', errorCode: 'UNCLASSIFIED' });
    expect(JSON.stringify(copy)).not.toContain('carrier down');

    // Its first job is still in Redis as failed. The replay is published at once and gets both attempts again.
    expect(await replay('carrier recovered')).toEqual({ eventId: id, topic: 'order.created', replay: 1 });
    expect(await status(id)).toBe('pending');
    await d.dispatch(await claimOwn(id));
    await waitFor(async () => (await status(id)) === 'dead' && !!(await d.queue(dlqName('events')).getJob(`${id}-r1`)));
    expect(traces).toHaveLength(4);

    // Redis loses everything, the dead-letter copies too: the replay needs PostgreSQL only.
    await w.close();
    for (const q of ['events', dlqName('events')]) await d.queue(q).obliterate({ force: true });
    expect(await d.queue(dlqName('events')).getJob(id)).toBeUndefined();
    fail = false;
    worker(handlers);
    expect((await replay('carrier recovered again')).replay).toBe(2);
    await d.dispatch(await claimOwn(id));
    await waitFor(async () => (await status(id)) === 'done');
    expect((await d.queue('events').getJob(`${id}-r2`))!.data).toMatchObject({ eventId: id, replay: 2, traceId: T });
    expect(traces).toEqual(Array.from({ length: 5 }, () => ({ traceId: T, eventId: id }))); // every replay stays in the trace of the request (WRK-05)
    const audit = await admin.query("SELECT actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND action = 'queue.dead_letter_replayed' AND entity_id = $2 ORDER BY seq", [world.a.id, id]);
    expect(audit.rows).toMatchObject([
      { actor_user_id: world.a.staff.id, data: { topic: 'order.created', replay: 1, previousErrorCode: 'UNCLASSIFIED', reason: 'carrier recovered' } },
      { actor_user_id: world.a.staff.id, data: { replay: 2, reason: 'carrier recovered again' } },
    ]);
  });

  it('WRK-05 / WRK-07 (BullMQ) the job carries the trace to its handler and log line; an event without one uses its own id', async () => {
    fresh();
    const logs = await captureJobLogs();
    settings = { ...settings, log: logs.log };
    const T = randomUUID();
    const traced = await runInTrace({ traceId: T, eventId: null }, () => enqueue('test.que_trace'));
    const plain = await enqueue('test.que_trace');
    const seen = new Map<string, Trace | undefined>();
    worker({
      'test.que_trace': async (e) => {
        await new Promise((r) => setTimeout(r, 50));
        seen.set(e.id, currentTrace());
      },
    });
    const d = dispatcher();
    await Promise.all([d.dispatch(await claimOwn(traced)), d.dispatch(await claimOwn(plain))]);
    await waitFor(() => Promise.resolve(logs.lines('job.completed').length === 2));
    expect(Object.fromEntries(seen)).toEqual({ [traced]: { traceId: T, eventId: traced }, [plain]: { traceId: plain, eventId: plain } });
    expect(Object.fromEntries(logs.lines('job.completed').map((l) => [l.eventId, l.traceId]))).toEqual({ [traced]: T, [plain]: plain });
  });

  it("QUE-03 a job's handler opens its own transaction for the event's tenant and cannot see another tenant", async () => {
    fresh();
    const id = await enqueue('test.que_tenant');
    let seen: { ctx: string | null; foreign: number } | undefined;
    worker({
      'test.que_tenant': (e) =>
        db.inTenant({ tenantId: e.tenantId }, async (t) => {
          const ctx = await queryOne(t, z.object({ t: z.string().nullable() }), 'SELECT app_current_tenant() AS t');
          const foreign = await queryMany(t, z.object({ id: z.string() }), 'SELECT id FROM tenant_members WHERE tenant_id = $1', [world.b.id]);
          seen = { ctx: ctx?.t ?? null, foreign: foreign.length };
        }),
    });
    await dispatcher().dispatch(await claimOwn(id));
    await waitFor(async () => (await status(id)) === 'done');
    expect(seen).toEqual({ ctx: world.a.id, foreign: 0 });
  });

  it('QUE-04 a schedule is registered once and each tick is processed by exactly one of two workers', async () => {
    fresh();
    const d = dispatcher();
    const q = d.queue('events');
    await upsertSchedule(q, 'que04-tick', 250, 'test.que_tick', {});
    await upsertSchedule(q, 'que04-tick', 250, 'test.que_tick', {}); // idempotent
    expect((await q.getJobSchedulers()).length).toBe(1);

    const processed: string[] = [];
    const { Worker: BullWorker } = await import('bullmq');
    for (let i = 0; i < 2; i++) {
      workers.push(new BullWorker('events', (job) => Promise.resolve(void processed.push(job.id ?? '')), { connection: settings.connection, prefix: settings.prefix }));
    }
    await waitFor(async () => processed.length >= 4, 10_000);
    await q.removeJobScheduler('que04-tick');
    expect(new Set(processed).size).toBe(processed.length);
  });

  it('QUE-05 if Redis loses the job, the expired lease lets the relay rebuild it from the outbox', async () => {
    fresh();
    const id = await enqueue('test.que_rebuild');
    const d = dispatcher();
    await d.dispatch(await claimOwn(id));
    await d.queue('events').obliterate({ force: true }); // simulated Redis data loss
    expect(await d.queue('events').getJob(id)).toBeUndefined();

    await admin.query("UPDATE outbox_events SET locked_until = now() - interval '1 second' WHERE id = $1", [id]);
    let runs = 0;
    worker({ 'test.que_rebuild': () => Promise.resolve(void runs++) });
    const relay = new OutboxRelay(db, d, { batchSize: 50 });
    // Diagnostic only (the cause of the CI flake is unproven): the backlog of due rows older than ours before the loop starts.
    const backlog = (
      await admin.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM outbox_events c WHERE ((c.status = 'pending' AND c.available_at <= now()) OR (c.status = 'processing' AND c.locked_until < now())) AND c.available_at < (SELECT available_at FROM outbox_events WHERE id = $1)",
        [id],
      )
    ).rows[0]!.n;
    try {
      await waitFor(async () => {
        await relay.runOnce();
        return (await status(id)) === 'done';
      });
    } catch (e) {
      const row = (await admin.query<{ status: string; locked_until: Date | null; attempts: number }>('SELECT status, locked_until, attempts FROM outbox_events WHERE id = $1', [id])).rows[0];
      const counts = await d.queue('events').getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
      throw new Error(`QUE-05 timed out: row ${JSON.stringify(row)}, runs ${runs}, due older rows before the loop ${backlog}, queue ${JSON.stringify(counts)}`, { cause: e });
    }
    expect(runs).toBe(1);
  });

  // ---------------- ADR-022, step 11.H.1 ----------------
  const personal: OutboxHandlers[string] = async (e) => void (await db.inTenant({ tenantId: e.tenantId }, (t) => execute(t, raisePersonal)));
  const lastError = async (id: string) => (await admin.query<{ last_error: string | null }>('SELECT last_error FROM outbox_events WHERE id = $1', [id])).rows[0]?.last_error;
  const noTrace = (text: string) => {
    for (const trace of [PERSONAL.phone, PERSONAL.email, PERSONAL.address, 'khách', '    at ']) expect.soft(text).not.toContain(trace);
  };

  it('WRK-01 a success, a retry and a final failure write one line each, with exactly the allowed fields', async () => {
    fresh();
    const logs = await captureJobLogs();
    settings.log = logs.log;
    const [good, bad] = [await enqueue('test.wrk_good'), await enqueue('test.wrk_bad')];
    worker({ 'test.wrk_good': () => Promise.resolve(), 'test.wrk_bad': personal });
    const d = dispatcher();
    for (const id of [good, bad]) await d.dispatch(await claimOwn(id));
    await waitFor(async () => (await status(good)) === 'done' && (await status(bad)) === 'dead' && logs.lines().length >= 3);
    const of = (id: string) => logs.lines().filter((l) => l.eventId === id);
    expect(of(good).map((l) => [l.event, l.attempt, l.maxAttempts])).toEqual([['job.completed', 1, 2]]);
    expect(of(bad).map((l) => [l.event, l.attempt, l.maxAttempts, l.errorClass, l.errorCode])).toEqual([
      ['job.retry', 1, 2, 'DatabaseError', '23505'],
      ['job.dead', 2, 2, 'DatabaseError', '23505'],
    ]);
    for (const l of logs.lines()) {
      expectFields(l, JOB_FIELDS[l.event!]!);
      expect([typeof l.durationMs, typeof l.waitMs]).toEqual(['number', 'number']);
      expect(l).toMatchObject({ queue: 'events', tenantId: world.a.id });
    }
    noTrace(logs.text());
  });

  it.each([
    ['the handler', false],
    ['completing the outbox row', true],
  ])('WRK-03 personal data in an error of %s: masked in last_error, class and code only in Redis', async (_n, onComplete) => {
    fresh();
    const id = await enqueue('test.wrk_redis');
    const failing = !onComplete
      ? db
      : new Proxy(db, {
          get: (target, key) => {
            // The worker's store: outbox_complete() fails with the personal error, everything else works.
            if (key !== 'withoutTenant') return Reflect.get(target, key, target) as unknown;
            return (fn: (t: Tx) => Promise<unknown>) =>
              target.withoutTenant((t) => {
                const client = t as unknown as { query: (text: string, params?: unknown[]) => Promise<unknown> };
                return fn({ query: (text: string, params?: unknown[]) => client.query(text.includes('outbox_complete') ? raisePersonal : text, text.includes('outbox_complete') ? undefined : params) } as unknown as Tx);
              });
          },
        });
    workers.push(startEventWorker('events', failing, { 'test.wrk_redis': onComplete ? () => Promise.resolve() : personal }, settings));
    const d = dispatcher();
    await d.dispatch(await claimOwn(id));
    await waitFor(async () => (await status(id)) === 'dead' && !!(await d.queue(dlqName('events')).getJob(id)));
    expect(await lastError(id)).toBe(`[DatabaseError:23505] khách [SĐT] [EMAIL] ${PERSONAL.address}`);
    const failed = (await d.queue('events').getJob(id))!;
    expect(failed.failedReason).toBe('DatabaseError:23505');
    expect(failed.stacktrace ?? []).toEqual([]);
    const copy = (await d.queue(dlqName('events')).getJob(id))!;
    expect(copy.data).toMatchObject({ eventId: id, errorClass: 'DatabaseError', errorCode: '23505' });
    noTrace(JSON.stringify([failed.asJSON(), copy.asJSON()]));
  });

  it('WRK-04 a job whose worker dies twice is failed by BullMQ before its last attempt: the row is dead, not left processing', async () => {
    fresh();
    const logs = await captureJobLogs();
    settings = { ...settings, attempts: 5, log: logs.log, stall: { lockDurationMs: 1_000, checkIntervalMs: 300 } };
    const id = await enqueue('test.wrk_stall');
    let starts = 0;
    const hang = new Promise<void>(() => undefined); // never settles, like a process that is gone
    const dying = () =>
      worker({
        'test.wrk_stall': () => {
          starts++;
          return hang;
        },
      });
    await dispatcher().dispatch(await claimOwn(id));
    for (let crash = 1; crash <= 2; crash++) {
      const w = dying();
      // The stall line of the previous crash is written by this worker: wait for it before this one dies too.
      await waitFor(() => Promise.resolve(starts === crash && logs.lines('job.stalled').length === crash - 1));
      await w.close(true); // no wait for the job: its lock is no longer renewed
    }
    dying();
    await waitFor(async () => (await status(id)) === 'dead');
    await waitFor(() => Promise.resolve(logs.lines('job.stalled').length === 2 && logs.lines('job.dead').length === 1));
    expect(starts).toBe(2); // the third worker never ran the handler
    for (const l of [...logs.lines('job.stalled'), ...logs.lines('job.dead')]) {
      expectFields(l, JOB_FIELDS[l.event!]!);
      expect(l).toMatchObject({ topic: 'test.wrk_stall', eventId: id, tenantId: world.a.id });
    }
    const dead = logs.lines('job.dead')[0]!;
    expect(dead).toMatchObject({ errorClass: 'UnrecoverableError', errorCode: 'UNCLASSIFIED', maxAttempts: 5 });
    expect(Number(dead.attempt)).toBeLessThan(5);
  });

  it('WRK-09 ten jobs on two queues, on a pool of ten, finish; with the old outer transaction the same setup hangs', async () => {
    expect(db.pool.options.max).toBe(10);
    const ten = async (twoConnections: boolean) => {
      fresh();
      const topic = twoConnections ? 'test.wrk_two' : 'test.wrk_one';
      const ids: string[] = [];
      const barrier = connectionBarrier(db, 10, twoConnections);
      const both = [
        { ...settings, attempts: 1 },
        { ...settings, attempts: 1, routes: { [topic]: 'excel' as const } },
      ];
      const publishers = both.map((s) => new BullmqDispatcher(s, db));
      dispatchers.push(...publishers);
      for (let i = 0; i < 10; i++) {
        const id = await enqueue(topic, { i });
        ids.push(id);
        await publishers[i % 2]!.dispatch(await claimOwn(id));
      }
      for (const q of ['events', 'excel'] as const) workers.push(startEventWorker(q, db, { [topic]: barrier.handler }, { ...settings, attempts: 1, concurrency: 5 }));
      const settled = async (wanted: string) => (await admin.query('SELECT 1 FROM outbox_events WHERE id = ANY($1) AND status = $2', [ids, wanted])).rowCount === 10;
      return { barrier, settled };
    };
    const fault = await ten(true);
    expect(await within(10_000, fault.barrier.all)).toBe('done'); // all ten jobs hold their first connection
    await new Promise((r) => setTimeout(r, 3_000));
    expect(await fault.settled('done')).toBe(false); // the test detects the fault
    fault.barrier.release();
    await waitFor(() => fault.settled('dead'));
    const ok = await ten(false);
    await waitFor(() => ok.settled('done'));
  });

  it('WRK-29 a database error while the row is marked dead: the worker keeps running and logs class and code', async () => {
    fresh();
    const logs = await captureJobLogs();
    settings.log = logs.log;
    const [bad, good] = [await enqueue('test.wrk_listener'), await enqueue('test.wrk_after')];
    const store = vi.spyOn(OutboxStore.prototype, 'dead').mockRejectedValueOnce(new Error(`khách ${PERSONAL.phone}`));
    try {
      worker({ 'test.wrk_listener': () => Promise.reject(new Error('x')), 'test.wrk_after': () => Promise.resolve() });
      const d = dispatcher();
      await d.dispatch(await claimOwn(bad));
      await waitFor(() => Promise.resolve(logs.lines('worker.error').length === 1));
      await d.dispatch(await claimOwn(good));
      await waitFor(async () => (await status(good)) === 'done');
    } finally {
      store.mockRestore();
    }
    expectFields(logs.lines('worker.error')[0], ['event', 'queue', 'errorClass', 'errorCode']);
    expect(logs.lines('job.dead').filter((l) => l.eventId === bad)).toHaveLength(1);
    expect(await status(bad)).toBe('processing'); // until its lease ends and the relay publishes it again (WRK-27)
    noTrace(logs.text());
  });

  it('WRK-30 a job that fails for good after its row was completed: the row stays done and there is no copy to replay', async () => {
    fresh();
    const logs = await captureJobLogs();
    settings.log = logs.log;
    const id = await enqueue('test.wrk_done');
    const store = new OutboxStore(db);
    const dead = vi.spyOn(OutboxStore.prototype, 'dead');
    try {
      worker({
        'test.wrk_done': async (e) => {
          await store.complete(e.id);
          throw new Error('after the work was done');
        },
      });
      const d = dispatcher();
      await d.dispatch(await claimOwn(id));
      await waitFor(() => Promise.resolve(logs.lines('job.dead').length === 1 && dead.mock.results.length === 1));
      expect(await dead.mock.results[0]!.value).toBe(false);
      await new Promise((r) => setTimeout(r, 500)); // time for a wrong copy to appear
      expect(await d.queue(dlqName('events')).getJob(id)).toBeUndefined();
      expect(await status(id)).toBe('done');
    } finally {
      dead.mockRestore();
    }
  });

  it('WRK-27 (F-9) a job that failed for good while its row stayed processing is found when the relay publishes it again', async () => {
    fresh();
    const logs = await captureJobLogs();
    settings.log = logs.log;
    const id = await enqueue('test.wrk_lost');
    const d = dispatcher();
    const relay = new OutboxRelay(db, d, { log: logs.log });
    const leaseEnds = () => admin.query("UPDATE outbox_events SET locked_until = now() - interval '1 second' WHERE id = $1", [id]);
    // The process stops between the failure and the listener's update: the update never happens.
    const store = vi.spyOn(OutboxStore.prototype, 'dead').mockRejectedValueOnce(new Error('process gone'));
    try {
      const w = worker({ 'test.wrk_lost': personal });
      await d.dispatch(await claimOwn(id));
      await waitFor(() => Promise.resolve(logs.lines('worker.error').length === 1));
      await w.close();
    } finally {
      store.mockRestore();
    }
    expect(await status(id)).toBe('processing');
    logs.clear();
    await leaseEnds();
    await relay.runOnce();
    expect(await status(id)).toBe('dead');
    expect(await lastError(id)).toMatch(/^\[DatabaseError:23505\] /);
    const [line, ...more] = logs.lines('job.dead').filter((l) => l.eventId === id);
    expect(more).toEqual([]);
    expectFields(line, JOB_FIELDS['job.dead']!);
    expect(line).toMatchObject({ attempt: 2, errorClass: 'DatabaseError', errorCode: '23505' });
    expect((await d.queue(dlqName('events')).getJob(id))!.data).toMatchObject({ eventId: id, errorCode: '23505' });
    noTrace(logs.text());
  });

  it('WRK-27 a replayed event is left alone: neither its waiting nor its running job is taken for the old one, and a late listener of the old job changes nothing', async () => {
    fresh();
    const id = await enqueue('test.wrk_late');
    const d = dispatcher();
    const w = worker({ 'test.wrk_late': () => Promise.reject(new Error('x')) });
    await d.dispatch(await claimOwn(id));
    await waitFor(async () => (await status(id)) === 'dead');
    await w.close();
    await db.inTenant({ tenantId: world.a.id }, (t) => execute(t, 'SELECT outbox_replay($1)', [id]));
    await d.dispatch(await claimOwn(id));
    // Past its lease while its job still waits: published again, attempts > 1.
    const again = await claimOwn(id);
    expect([again.attempts, again.replay]).toEqual([2, 1]);
    await d.dispatch(again);
    expect(await (await d.queue('events').getJob(id))!.getState()).toBe('failed'); // the old job is still there
    expect(await (await d.queue('events').getJob(`${id}-r1`))!.getState()).toBe('waiting');
    expect(await status(id)).toBe('processing');
    expect(await new OutboxStore(db).dead(id, new Error('late'), 0)).toBe(false); // the listener of the old job
    expect(await status(id)).toBe('processing');
    // The same while its job runs longer than the lease.
    let started = 0;
    let finish: () => void = () => undefined;
    const slow = new Promise<void>((r) => (finish = r));
    worker({ 'test.wrk_late': () => (started++, slow) });
    await waitFor(() => Promise.resolve(started === 1));
    await d.dispatch(await claimOwn(id));
    expect(await (await d.queue('events').getJob(`${id}-r1`))!.getState()).toBe('active');
    expect(await status(id)).toBe('processing');
    finish();
    await waitFor(async () => (await status(id)) === 'done');
    expect(started).toBe(1);
  });
});
