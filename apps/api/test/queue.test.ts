import { randomBytes } from 'node:crypto';
import type { Worker } from 'bullmq';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PgAuditLog } from '../src/modules/audit/infrastructure/pg-audit-log';
import {
  BullmqDispatcher,
  dlqName,
  redisConnection,
  startEventWorker,
  upsertSchedule,
  type QueueSettings,
} from '../src/modules/outbox/infrastructure/bullmq';
import { replayDeadLetter } from '../src/modules/outbox/infrastructure/dead-letters';
import { OutboxRelay, type OutboxHandlers } from '../src/modules/outbox/infrastructure/outbox-relay';
import { PgOutbox } from '../src/modules/outbox/infrastructure/pg-outbox';
import { Db } from '../src/shared/infrastructure/db/db';
import { queryMany, queryOne } from '../src/shared/infrastructure/db/sql';
import { testConfig } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { createWorld, type World } from './support/world';

/**
 * QUE-01..05 (ADR-008). Requires a real Redis: TEST_REDIS_URL is set in CI.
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
    const d = new BullmqDispatcher(settings);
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
    const r = await admin.query<{ tenant_id: string; topic: string; payload: Record<string, unknown>; attempts: number }>(
      'SELECT tenant_id, topic, payload, attempts FROM outbox_events WHERE id = $1',
      [id],
    );
    const row = r.rows[0]!;
    return { id, tenantId: row.tenant_id, topic: row.topic, payload: row.payload, attempts: row.attempts };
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

  it('QUE-02 after the last attempt the event is dead-lettered; manual replay is audited and completes it', async () => {
    fresh();
    const id = await enqueue('test.que_dead_letter');
    let fail = true;
    worker({ 'test.que_dead_letter': () => (fail ? Promise.reject(new Error('carrier down')) : Promise.resolve()) });
    await dispatcher().dispatch(await claimOwn(id));
    await waitFor(async () => (await status(id)) === 'dead');
    const dlq = dispatcher();
    await waitFor(async () => !!(await dlq.queue(dlqName('events') as 'events').getJob(id)));

    fail = false;
    const replayId = await replayDeadLetter(
      { queue: 'events', eventId: id, actorUserId: world.a.owner.id, reason: 'carrier recovered' },
      { tx: db, audit: new PgAuditLog(), settings },
    );
    expect(replayId).toContain(':replay:');
    await waitFor(async () => (await status(id)) === 'done');
    const audit = await admin.query("SELECT actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND action = 'queue.dead_letter_replayed' AND entity_id = $2", [world.a.id, id]);
    expect(audit.rows[0]).toMatchObject({ actor_user_id: world.a.owner.id, data: { queue: 'events', reason: 'carrier recovered' } });
  });

  it("QUE-03 a job runs in its own tenant's RLS context and cannot see another tenant", async () => {
    fresh();
    const id = await enqueue('test.que_tenant');
    let seen: { ctx: string | null; foreign: number } | undefined;
    worker({
      'test.que_tenant': async (_e, t) => {
        const ctx = await queryOne(t, z.object({ t: z.string().nullable() }), 'SELECT app_current_tenant() AS t');
        const foreign = await queryMany(t, z.object({ id: z.string() }), 'SELECT id FROM tenant_members WHERE tenant_id = $1', [world.b.id]);
        seen = { ctx: ctx?.t ?? null, foreign: foreign.length };
      },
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
});
