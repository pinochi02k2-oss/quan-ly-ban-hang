import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runLookups } from '../src/cli/lookups-loop';
import { scheduleEvents } from '../src/cli/schedule-events';
import { InlineDispatcher, OutboxRelay } from '../src/modules/outbox/infrastructure/outbox-relay';
import { RunDueLookups } from '../src/modules/shipping/application/lookups';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { LOOKUP_JOB_INTERVAL_MS } from '../src/modules/shipping/domain/lookup-schedule';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { ScheduleDueLookups } from '../src/modules/worker-operations/application/use-cases';
import { insertScheduledEvents, type CommandTopic } from '../src/modules/worker-operations/infrastructure/job-schedules';
import { Db } from '../src/shared/infrastructure/db/db';
import { startLookupSchedule } from '../src/worker-schedule';
import { buildHandlers } from '../src/worker-handlers';
import { approvedScenario } from './support/flows';
import { bearer, createHarness, login, type Harness } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { lockProbe } from './support/locks';
import { captureJobLogs, expectFields } from './support/worker-logs';
import { createWorld, type World } from './support/world';

const LOOKUPS = 'carrier.lookups_due';
const MIN = 60;
/** STEP_11H3_PLAN §3.1, written out here again on purpose. `limit`: seconds from the end of the event's slot. `origin`: seconds after midnight UTC. */
const RULES: Record<CommandTopic | typeof LOOKUPS, { every: number; limit: number; origin: number }> = {
  [LOOKUPS]: { every: 30, limit: 10 * MIN, origin: 0 },
  'tracking.poll': { every: 30 * MIN, limit: 4 * 30 * MIN, origin: 0 },
  'followup.tick': { every: 15 * MIN, limit: 4 * 15 * MIN, origin: 0 },
  'audit.anchor': { every: 60 * MIN, limit: 4 * 60 * MIN, origin: 0 },
  'privacy.retention': { every: 24 * 60 * MIN, limit: 4 * 24 * 60 * MIN, origin: 19 * 60 * MIN },
  'shipping.cod_sweep': { every: 24 * 60 * MIN, limit: 4 * 24 * 60 * MIN, origin: 18 * 60 * MIN },
};
const TOPICS = Object.keys(RULES) as (keyof typeof RULES)[];
const COMMAND_TOPICS = TOPICS.filter((t): t is CommandTopic => t !== LOOKUPS);

/**
 * WRK-14 to 18, 23, 26 and 33 (ADR-022 WO-4, 11.H.3). A database of its own: the function and the command read every shop.
 * No test waits for time to pass: the admin connection moves `next_due_at` and the lookup times.
 */
describe('schedules through the outbox', { timeout: 60_000 }, () => {
  let isolated: IsolatedDatabase | undefined;
  let admin: pg.Pool;
  let app: pg.Pool;
  let h: Harness;
  let world: World;
  let a: string;
  let b: string;
  let suspended: string;
  let suspendedSlug: string;
  let platform: string;
  let platformSlug: string;
  let ownerUserId: string;

  const shop = async (label: string) => {
    const slug = `${label}-${randomBytes(4).toString('hex')}`;
    return { slug, id: await provisionTenant(admin, { slug, name: slug, ownerUserId }) };
  };
  /** Triggers and foreign keys are off inside, for made-up carrier rows only. */
  const replica = async (text: string, params: unknown[] = []) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SET LOCAL session_replication_role = 'replica'");
      await c.query(text, params);
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    } finally {
      c.release();
    }
  };
  const carrierRow = (tenantId: string, over: { status?: string; next?: string; lease?: string } = {}) =>
    replica(
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code,
                                          client_order_code, status, cod_sent, is_simulated, uncertain_at, next_lookup_at, lookup_lease_until)
       VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'GHN',
               'WRK-' || gen_random_uuid(), $2, 0, true, now() - interval '1 hour', now() + $3::interval, now() + $4::interval)`,
      [tenantId, over.status ?? 'UNKNOWN_NEEDS_RECONCILIATION', over.next ?? null, over.lease ?? null],
    );
  const events = async (topic: string, tenantId: string) =>
    (await admin.query<{ status: string }>('SELECT status FROM outbox_events WHERE topic = $1 AND tenant_id = $2 ORDER BY created_at, id', [topic, tenantId])).rows.map((r) => r.status);
  /** The shops that got an event of this topic, one entry per event. */
  const served = async (topic: string) => (await admin.query<{ tenant_id: string }>('SELECT tenant_id FROM outbox_events WHERE topic = $1', [topic])).rows.map((r) => r.tenant_id).sort();
  const activeShops = async () => (await admin.query<{ id: string }>("SELECT id FROM tenants WHERE status = 'active' AND kind = 'shop'")).rows.map((r) => r.id).sort();
  const finish = (topic: string, status: string, tenantId?: string) =>
    admin.query('UPDATE outbox_events SET status = $2 WHERE topic = $1 AND ($3::uuid IS NULL OR tenant_id = $3)', [topic, status, tenantId ?? null]);
  /** Moves the end of the last slot to this many seconds after (or before) now. */
  const moveSlot = (topic: string, seconds: number, tenantId?: string) =>
    admin.query("UPDATE job_schedules SET next_due_at = now() + make_interval(secs => $2) WHERE topic = $1 AND ($3::uuid IS NULL OR tenant_id = $3)", [topic, seconds, tenantId ?? null]);

  /** Both parts under the same rules: the function as the application role, the command's statement as the admin. */
  const pool = (topic: string) => (topic === LOOKUPS ? app : admin);
  const call = async (topic: string, on?: pg.PoolClient): Promise<number> => {
    const c = on ?? (await pool(topic).connect());
    try {
      if (topic === LOOKUPS) return (await c.query<{ n: number }>('SELECT outbox_schedule_lookups() AS n')).rows[0]!.n;
      return (await insertScheduledEvents(c, topic as CommandTopic, null)).inserted;
    } finally {
      if (!on) c.release();
    }
  };
  /** Runs `during` inside an open transaction, waits until `blocked` waits for it, then commits. Returns what `blocked` returned. */
  const overlapping = async (on: pg.Pool, during: (tx: pg.PoolClient) => Promise<void>, blocked: () => Promise<number>): Promise<number> => {
    const tx = await on.connect();
    let second: Promise<number> | undefined;
    try {
      await tx.query('BEGIN');
      const pid = (await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await during(tx);
      second = blocked();
      second.catch(() => undefined);
      await lockProbe(admin).waitsFor(pid);
      await tx.query('COMMIT');
    } finally {
      await tx.query('ROLLBACK').catch(() => undefined);
      tx.release();
    }
    return second;
  };

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('schedules');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 6 });
    app = new pg.Pool({ connectionString: isolated.appUrl, max: 4 });
    world = await createWorld(admin, 'sch');
    [a, b] = [world.a.id, world.b.id];
    ownerUserId = await createUser(admin, { email: `sch.${randomBytes(4).toString('hex')}@example.test`, displayName: 'sch', password: `Pw-${randomBytes(9).toString('base64url')}` });
    ({ id: suspended, slug: suspendedSlug } = await shop('suspended'));
    await admin.query("UPDATE tenants SET status = 'suspended' WHERE id = $1", [suspended]);
    ({ id: platform, slug: platformSlug } = await shop('platform'));
    await admin.query('SELECT platform_mark_platform_tenant($1)', [platform]);
    h = await createHarness({ databaseUrl: isolated.appUrl });
  });
  beforeEach(async () => {
    await admin.query('DELETE FROM job_schedules');
    await admin.query('DELETE FROM outbox_events WHERE topic = ANY($1)', [TOPICS]);
    await replica("DELETE FROM carrier_batch_results WHERE client_order_code LIKE 'WRK-%'");
  });
  afterAll(async () => {
    await h?.close();
    await app?.end();
    await admin?.end();
    await isolated?.drop();
  });

  describe.each(TOPICS)('%s', (topic) => {
    const { limit } = RULES[topic];
    beforeEach(async () => {
      for (const id of [a, b]) await carrierRow(id);
    });

    it.each([
      ['no schedule row yet', false],
      ['a due schedule row', true],
    ])('WRK-14 two calls at once, %s: one event per shop', async (_label, exists) => {
      if (exists) {
        await call(topic);
        await finish(topic, 'done');
        await moveSlot(topic, -1);
      }
      const before = exists ? ['done'] : [];
      const second = await overlapping(pool(topic), async (tx) => void expect(await call(topic, tx)).toBeGreaterThanOrEqual(2), () => call(topic));
      expect(second).toBe(0);
      for (const id of [a, b]) expect((await events(topic, id)).sort()).toEqual([...before, 'pending']);
    });

    it('WRK-14 a second call later in the same slot adds nothing, also when the first event is already finished', async () => {
      await call(topic);
      await moveSlot(topic, 20); // a fixed time ahead, so that the clock cannot cross a slot during the test
      for (const status of ['pending', 'done', 'dead']) {
        await finish(topic, status);
        expect(await call(topic), status).toBe(0);
      }
      expect(await events(topic, a)).toEqual(['dead']);
    });

    it('WRK-14 after a downtime of ten slots: one event, and the next slot ends after it', async () => {
      await call(topic);
      await finish(topic, 'done');
      await moveSlot(topic, -10 * RULES[topic].every);
      expect(await call(topic)).toBeGreaterThanOrEqual(2);
      expect((await admin.query('SELECT bool_and(j.next_due_at > e.created_at) AS ahead FROM job_schedules j JOIN outbox_events e ON e.id = j.last_event_id WHERE j.topic = $1', [topic])).rows).toEqual([{ ahead: true }]);
      await finish(topic, 'done');
      await moveSlot(topic, 20);
      expect(await call(topic)).toBe(0);
      expect(await events(topic, a)).toEqual(['done', 'done']);
    });

    it('WRK-14b at a slot boundary, an event the second call cannot see counts as open', async () => {
      await call(topic);
      await finish(topic, 'done');
      await moveSlot(topic, -1);
      const second = await overlapping(
        admin,
        async (tx) => {
          await tx.query(
            `WITH e AS (INSERT INTO outbox_events (tenant_id, topic, payload) SELECT tenant_id, topic, '{}' FROM job_schedules WHERE topic = $1 RETURNING tenant_id, id)
             UPDATE job_schedules j SET last_event_id = e.id, next_due_at = now() - interval '1 second' FROM e WHERE e.tenant_id = j.tenant_id AND j.topic = $1`,
            [topic],
          );
        },
        () => call(topic),
      );
      expect(second).toBe(0);
      expect(await call(topic)).toBe(0); // now the event is visible, and it is open
      await finish(topic, 'dead');
      expect(await call(topic)).toBeGreaterThanOrEqual(2);
    });

    it('WRK-16 an open event blocks its shop until the limit and no other shop; done and dead do not block', async () => {
      await call(topic);
      await finish(topic, 'done');
      await moveSlot(topic, 3_600);
      let ofB = 1;
      for (const status of ['pending', 'processing']) {
        await finish(topic, status, a);
        await moveSlot(topic, 5 - limit, a);
        const before = (await admin.query('SELECT next_due_at, last_event_id FROM job_schedules WHERE topic = $1 AND tenant_id = $2', [topic, a])).rows;
        await moveSlot(topic, -1, b);
        expect(await call(topic), status).toBe(1);
        expect(await events(topic, a)).toHaveLength(1);
        expect(await events(topic, b)).toHaveLength(++ofB);
        // The slot stays due: a skip changes nothing in the row.
        expect((await admin.query('SELECT next_due_at, last_event_id FROM job_schedules WHERE topic = $1 AND tenant_id = $2', [topic, a])).rows).toEqual(before);
        await finish(topic, 'done', b);
        await moveSlot(topic, 3_600, b);
      }
      await moveSlot(topic, -1 - limit, a);
      expect(await call(topic)).toBe(1); // after the limit
      expect(await events(topic, a)).toHaveLength(2);
      for (const [n, status] of ['done', 'dead'].entries()) {
        await finish(topic, status, a);
        await moveSlot(topic, -1, a);
        expect(await call(topic), status).toBe(1);
        expect(await events(topic, a)).toHaveLength(3 + n);
      }
    });

    it('WRK-16 an event that a clean-up deletes leaves the schedule row usable', async () => {
      await call(topic);
      await admin.query('DELETE FROM outbox_events WHERE topic = $1', [topic]);
      expect((await admin.query('SELECT 1 FROM job_schedules WHERE topic = $1 AND last_event_id IS NOT NULL', [topic])).rowCount).toBe(0);
      expect((await admin.query('SELECT 1 FROM job_schedules WHERE topic = $1 AND tenant_id = $2', [topic, a])).rowCount).toBe(1);
      await moveSlot(topic, -1);
      expect(await call(topic)).toBeGreaterThanOrEqual(2);
    });

    it('WRK-33 the slot ends on the grid of the topic', async () => {
      const { every, origin } = RULES[topic];
      if (topic === LOOKUPS) expect(every * 1000).toBe(LOOKUP_JOB_INTERVAL_MS);
      await call(topic);
      const row = (
        await admin.query<{ next: string; made: string; vietnam: string }>(
          `SELECT extract(epoch FROM j.next_due_at)::text AS next, extract(epoch FROM e.created_at)::text AS made, to_char(j.next_due_at AT TIME ZONE 'Asia/Ho_Chi_Minh', 'HH24:MI:SS') AS vietnam
             FROM job_schedules j JOIN outbox_events e ON (e.tenant_id, e.id) = (j.tenant_id, j.last_event_id) WHERE j.topic = $1 AND j.tenant_id = $2`,
          [topic, a],
        )
      ).rows[0]!;
      expect(Number(row.next)).toBe((Math.floor((Number(row.made) - origin) / every) + 1) * every + origin);
      if (topic === 'privacy.retention') expect(row.vietnam).toBe('02:00:00');
      if (topic === 'shipping.cod_sweep') expect(row.vietnam).toBe('01:00:00');
    });
  });

  it('WRK-15 an event only for shops with a due lookup; nothing is called when the setting is off', async () => {
    const cases = {
      noTime: {},
      late: { next: '-1 minute' },
      leaseEnded: { next: '-5 minutes', lease: '-1 second' },
      future: { next: '1 minute' },
      running: { next: '-5 minutes', lease: '1 minute' },
      manual: { status: 'MANUAL_RECONCILIATION' },
      requesting: { status: 'REQUESTING' },
    };
    const ids: Record<string, string> = {};
    for (const [name, over] of Object.entries(cases)) {
      ids[name] = (await shop('case')).id;
      await carrierRow(ids[name], over);
    }
    await carrierRow(ids.late!); // a second due row of the same shop shares the event
    await carrierRow(suspended);

    const schedule = h.app.get(ScheduleDueLookups);
    let calls = 0;
    const counted = () => (calls++, schedule.execute());
    await startLookupSchedule('off', counted, () => undefined, 1)();
    expect([calls, await served(LOOKUPS)]).toEqual([0, []]);

    await startLookupSchedule('on', counted, () => undefined, 60_000)(); // stopping waits for the call that is running
    expect(calls).toBe(1);
    expect(await served(LOOKUPS)).toEqual([ids.noTime!, ids.late!, ids.leaseEnded!, suspended].sort());
  });

  it('WRK-17 the function returns a number and creates lookup events only, each with its own trace; the table is read-only for the application', async () => {
    for (const id of [a, b]) await carrierRow(id);
    const totals = async () => (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM outbox_events')).rows[0]!.n;
    const before = await totals();
    const r = await app.query('SELECT * FROM outbox_schedule_lookups() AS n');
    expect(r.rows).toEqual([{ n: 2 }]);
    expect(await totals()).toBe(before + 2);
    const made = (await admin.query<{ id: string; tenant_id: string; payload: unknown; trace_id: string | null; status: string; attempts: number }>('SELECT id, tenant_id, payload, trace_id, status, attempts FROM outbox_events WHERE topic = $1', [LOOKUPS])).rows;
    expect(made.map((e) => e.tenant_id).sort()).toEqual([a, b].sort());
    for (const e of made) {
      expect(e.payload).toEqual({});
      expect(e).toMatchObject({ status: 'pending', attempts: 0, trace_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    }
    expect(new Set(made.flatMap((e) => [e.id, e.trace_id])).size).toBe(4);

    const fn = 'public.outbox_schedule_lookups()';
    const rights = await admin.query(
      `SELECT has_function_privilege('lsc_app', $1, 'EXECUTE') AS app,
              EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x WHERE p.oid = $1::regprocedure AND x.grantee = 0) AS everyone,
              has_table_privilege('lsc_app', 'job_schedules', 'SELECT') AS reads,
              has_table_privilege('lsc_app', 'job_schedules', 'INSERT, UPDATE, DELETE, TRUNCATE') OR has_any_column_privilege('lsc_app', 'job_schedules', 'INSERT, UPDATE') AS writes`,
      [fn],
    );
    expect(rights.rows).toEqual([{ app: true, everyone: false, reads: true, writes: false }]);

    const asShop = async (tenantId: string, sql: string) => {
      const c = await app.connect();
      try {
        await c.query('BEGIN');
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
        return (await c.query<{ tenant_id: string }>(sql)).rows;
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    };
    expect((await asShop(a, 'SELECT tenant_id FROM job_schedules')).map((x) => x.tenant_id)).toEqual([a]);
    expect(await asShop('', 'SELECT tenant_id FROM job_schedules')).toEqual([]);
    for (const sql of [
      `INSERT INTO job_schedules (tenant_id, topic, next_due_at) VALUES ('${a}', 'tracking.poll', now())`,
      'UPDATE job_schedules SET next_due_at = now()',
      'DELETE FROM job_schedules',
    ])
      await expect(asShop(a, sql), sql).rejects.toMatchObject({ code: '42501' });
  });

  it('WRK-23 when the function fails on every call the relay still delivers, and each failed call writes one clean line', async () => {
    const logs = await captureJobLogs();
    const db = h.app.get(Db);
    const delivered: string[] = [];
    const relay = new OutboxRelay(db, new InlineDispatcher(db, { 'carrier.submit_item': (e) => Promise.resolve(void delivered.push(e.id)) }, { maxAttempts: 1, backoffSeconds: 0 }));
    // Nothing else of the shared fixtures may be waiting for this relay.
    await admin.query("UPDATE outbox_events SET status = 'done' WHERE status <> 'done'");
    await admin.query('REVOKE EXECUTE ON FUNCTION outbox_schedule_lookups() FROM lsc_app');
    let stop = () => Promise.resolve();
    let failed = 0;
    try {
      const schedule = h.app.get(ScheduleDueLookups);
      const failing = () =>
        schedule.execute().catch((err: unknown) => {
          failed++;
          throw err;
        });
      stop = startLookupSchedule('on', failing, logs.log, 500);
      const until = async (cond: () => boolean) => {
        for (const deadline = Date.now() + 20_000; !cond() && Date.now() < deadline; ) await new Promise((r) => setTimeout(r, 10));
        expect(cond()).toBe(true);
      };
      await until(() => failed >= 1);
      const id = (await admin.query<{ id: string }>("INSERT INTO outbox_events (tenant_id, topic, payload) VALUES ($1, 'carrier.submit_item', '{}') RETURNING id", [a])).rows[0]!.id;
      await relay.runOnce();
      expect(delivered).toEqual([id]);
      expect((await admin.query('SELECT status FROM outbox_events WHERE id = $1', [id])).rows).toEqual([{ status: 'done' }]);
      const soFar = failed;
      await until(() => failed >= soFar + 2);
    } finally {
      await stop();
      await admin.query('GRANT EXECUTE ON FUNCTION outbox_schedule_lookups() TO lsc_app');
    }
    expect(logs.lines()).toHaveLength(failed);
    for (const line of logs.lines()) {
      expectFields(line, ['event', 'queue', 'errorClass', 'errorCode']);
      expect(line).toMatchObject({ event: 'worker.error', queue: 'schedule', errorClass: 'DatabaseError', errorCode: '42501' });
    }
  });

  describe('WRK-26 the command', () => {
    const run = async (...argv: string[]) => {
      const lines = { out: [] as string[], err: [] as string[] };
      const code = await scheduleEvents(argv, isolated!.adminUrl, { log: (l) => lines.out.push(l), error: (l) => lines.err.push(l) });
      return { code, out: lines.out.map((l) => JSON.parse(l) as unknown), err: lines.err };
    };

    it.each(COMMAND_TOPICS)('%s: one event per active shop, none for a suspended shop or the platform tenant; two runs at once or in a row add nothing', async (topic) => {
      const shops = await activeShops();
      expect(shops).toEqual(expect.arrayContaining([a, b]));
      for (const id of [suspended, platform]) expect(shops).not.toContain(id);
      const both = await Promise.all([run('--topic', topic), run('--topic', topic)]);
      expect(both.map((r) => [r.code, r.err])).toEqual([[0, []], [0, []]]);
      expect(both.flatMap((r) => r.out).sort((x, y) => (y as { inserted: number }).inserted - (x as { inserted: number }).inserted)).toEqual([
        { topic, shops: shops.length, inserted: shops.length },
        { topic, shops: shops.length, inserted: 0 },
      ]);
      expect(await run('--topic', topic)).toEqual({ code: 0, out: [{ topic, shops: shops.length, inserted: 0 }], err: [] });
      expect(await served(topic)).toEqual(shops);
      expect((await admin.query('SELECT DISTINCT topic FROM job_schedules')).rows).toEqual([{ topic }]);
      const made = await admin.query<{ n: number; traces: number; plain: boolean }>("SELECT count(*)::int AS n, count(DISTINCT trace_id)::int AS traces, bool_and(payload = '{}') AS plain FROM outbox_events WHERE topic = $1", [topic]);
      expect(made.rows).toEqual([{ n: shops.length, traces: shops.length, plain: true }]);
    });

    it('--tenant reaches one shop; an unknown, suspended or platform slug is refused and inserts nothing', async () => {
      const topic = 'privacy.retention';
      for (const slug of [`nowhere-${randomUUID().slice(0, 8)}`, suspendedSlug, platformSlug]) {
        const r = await run('--topic', topic, '--tenant', slug);
        expect([r.code, r.out, r.err.length]).toEqual([1, [], 1]);
        expect(r.err.join()).not.toContain(slug);
      }
      expect(await served(topic)).toEqual([]);
      expect(await run('--topic', topic, '--tenant', world.a.slug)).toEqual({ code: 0, out: [{ topic, shops: 1, inserted: 1 }], err: [] });
      expect(await served(topic)).toEqual([a]);
    });

    it('a database error ends with exit 1 and prints class and code only', async () => {
      await admin.query('ALTER TABLE job_schedules RENAME TO job_schedules_away');
      try {
        expect(await run('--topic', 'tracking.poll')).toEqual({ code: 1, out: [], err: ['{"errorClass":"DatabaseError","errorCode":"42P01"}'] });
      } finally {
        await admin.query('ALTER TABLE job_schedules_away RENAME TO job_schedules');
      }
    });
  });

  it('WRK-18 without a relay the lookup command resolves the row; with both paths at once the carrier gets one lookup per due row', async () => {
    const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const post = (path: string, body: object) => h.http().post(path).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send(body);
    const social = (await post('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string };
    const account = (
      await post('/shipping-accounts', { carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
    const sim = h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
    const lookups = h.app.get(RunDueLookups);
    const db = h.app.get(Db);

    /** The carrier has the order, the answer was lost, and the lookup is due by both clocks. */
    const lostAnswer = async () => {
      // The test clock stands still from the start of the file; the row is due by the database clock.
      h.clock.t = Math.max(h.clock.t, Date.now());
      const s = await approvedScenario(h, admin, { tenantId: a, owner, staff, socialAccountId: social.id });
      expect((await post(`/shipping-accounts/${account.id}/simulator/faults`, { faults: ['TIMEOUT_AFTER_CREATE'] })).status).toBeLessThan(300);
      const r = await h.app.get(SubmitApprovedItem).execute({ tenantId: a, userId: null }, { approvalItemId: s.paid.id, shippingAccountId: account.id });
      expect(r).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
      await admin.query("UPDATE carrier_batch_results SET next_lookup_at = now() - interval '1 minute' WHERE approval_item_id = $1", [s.paid.id]);
      return async () => (await admin.query<{ status: string }>('SELECT status FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0]!.status;
    };
    const command = async () => {
      const out: string[] = [];
      expect(await runLookups([a], lookups, { log: (l) => out.push(l), error: (l) => out.push(l) })).toBe(0);
      return (JSON.parse(out[0]!) as { claimed: number }).claimed;
    };
    /** The next lookup waits at the carrier until `release`. */
    const held = () => {
      let release!: () => void;
      let arrived!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const waiting = new Promise<void>((r) => (arrived = r));
      const original = sim.findByClientCode.bind(sim);
      const spy = vi.spyOn(sim, 'findByClientCode').mockImplementationOnce(async (...args) => {
        arrived();
        await gate;
        return original(...args);
      });
      return { waiting, release, restore: () => spy.mockRestore() };
    };
    const madeCalls = async (work: () => Promise<void>) => {
      const before = { ...sim.calls };
      await work();
      return { create: sim.calls.create - before.create, lookup: sim.calls.lookup - before.lookup };
    };

    // No relay runs here at all.
    const first = await lostAnswer();
    expect(await madeCalls(async () => void expect(await command()).toBe(1))).toEqual({ create: 0, lookup: 1 });
    expect(await first()).toBe('SUCCEEDED');

    // The command came first and holds the row: it is not due, so the function inserts nothing.
    const second = await lostAnswer();
    const one = held();
    try {
      const calls = await madeCalls(async () => {
        const running = command();
        await one.waiting;
        expect(await call(LOOKUPS)).toBe(0);
        one.release();
        expect(await running).toBe(1);
      });
      expect(calls).toEqual({ create: 0, lookup: 1 });
    } finally {
      one.release();
      one.restore();
    }
    expect([await second(), await events(LOOKUPS, a)]).toEqual(['SUCCEEDED', []]);

    // The event came first; then its handler and the command run together, and only one of them holds the row.
    const third = await lostAnswer();
    expect(await call(LOOKUPS)).toBe(1);
    await admin.query("UPDATE outbox_events SET status = 'done' WHERE status <> 'done' AND topic <> $1", [LOOKUPS]);
    const relay = new OutboxRelay(db, new InlineDispatcher(db, buildHandlers(h.app), { maxAttempts: 1, backoffSeconds: 0 }));
    const both = held();
    try {
      const calls = await madeCalls(async () => {
        const handler = relay.runOnce();
        const running = command();
        await both.waiting;
        await Promise.race([handler, running]); // the one without the row ends while the other still waits at the carrier
        both.release();
        await Promise.all([handler, running]);
      });
      expect(calls).toEqual({ create: 0, lookup: 1 });
    } finally {
      both.release();
      both.restore();
    }
    expect([await third(), await events(LOOKUPS, a)]).toEqual(['SUCCEEDED', ['done']]);
  }, 120_000);
});
