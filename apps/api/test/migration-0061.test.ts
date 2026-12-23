import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { insertScheduledEvents } from '../src/modules/worker-operations/infrastructure/job-schedules';
import { migrateWithRunLock } from './support/migrate-with-lock';

/**
 * WRK-08 (ADR-022 §4): an API and a worker from 11.H.2b keep working after 0061. Their statements are kept here as
 * they were, and run on connections that were already open, and had already used them, before the migration.
 */
const NAME = '0061_job_schedules.sql';
/** The reviewed file. If 0061 changes, this hash (and the review) must change with it. */
const sha256 = 'cbe81eaed0970200701a5ad668323e5964bd5e7271ce8d2f10462d00f2b1784c';
const OLD = {
  context: "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
  enqueue: 'INSERT INTO outbox_events (tenant_id, topic, payload, trace_id) VALUES ($1, $2, $3, nullif(current_setting(\'app.trace_id\', true), \'\')::uuid) RETURNING id',
  claim: 'SELECT id, tenant_id AS "tenantId", topic, payload, attempts, trace_id AS "traceId", replay_count AS replay FROM outbox_claim($1, $2)',
  complete: 'SELECT outbox_complete($1)',
  fail: 'SELECT outbox_fail($1, $2, $3, $4) AS status',
  dead: 'SELECT outbox_dead($1, $2, $3) AS changed',
  replay: 'SELECT outbox_replay($1) AS replay',
  health: 'SELECT dead_events AS dead, lookups_late AS late FROM worker_health()',
};

describe('migration 0061: code from before it still works', () => {
  const name = `lsc_test_m0061_${randomBytes(6).toString('hex')}`;
  let url: string;
  let admin: pg.Pool;
  let worker: pg.Client;
  let tenantId: string;
  const onShared = async (sql: string) => {
    const c = new pg.Client({ connectionString: inject('adminUrl') });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  const at = (base: string) => {
    const u = new URL(base);
    u.pathname = `/${name}`;
    return u.toString();
  };

  beforeAll(async () => {
    await onShared(`CREATE DATABASE ${name}`);
    url = at(inject('adminUrl'));
    const applied = await migrateWithRunLock(url, { stopBeforeHeld: true, extraHeld: [{ name: NAME, sha256, reason: 'WRK-08: stop before 0061' }] });
    expect(applied.at(-1)).toBe('0060_erased_customer_guard.sql');
    admin = new pg.Pool({ connectionString: url, max: 2 });
    const ownerUserId = await createUser(admin, { email: `o.${name}@example.test`, displayName: 'o', password: 'Pw-x-123456' });
    tenantId = await provisionTenant(admin, { slug: `m61-${name.slice(-6)}`, name: 'm61', ownerUserId });
    worker = new pg.Client({ connectionString: at(inject('appUrl')) });
    await worker.connect();
  }, 180_000);
  afterAll(async () => {
    await worker?.end();
    await admin?.end();
    await onShared(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });

  const inShop = async <T extends pg.QueryResultRow>(text: string, params: unknown[]) => {
    await worker.query('BEGIN');
    await worker.query(OLD.context, [tenantId, '']);
    const { rows } = await worker.query<T>(text, params);
    await worker.query('COMMIT');
    return rows[0]!;
  };
  const enqueue = async () => (await inShop<{ id: string }>(OLD.enqueue, [tenantId, 'test.old', '{"a":1}'])).id;
  const claim = async () => (await worker.query<Record<string, unknown>>(OLD.claim, [50, 600])).rows;
  const status = async (id: string) => (await admin.query<{ status: string }>('SELECT status FROM outbox_events WHERE id = $1', [id])).rows[0]!.status;
  const lifecycle = async () => {
    const [done, failed, dead] = [await enqueue(), await enqueue(), await enqueue()];
    const claimed = await claim();
    expect(claimed.map((r) => r.id).sort()).toEqual([done, failed, dead].sort());
    expect(claimed[0]).toEqual({ id: expect.any(String), tenantId, topic: 'test.old', payload: { a: 1 }, attempts: 1, traceId: null, replay: 0 });
    await worker.query(OLD.complete, [done]);
    expect((await worker.query(OLD.fail, [failed, 'x', 1, 0])).rows).toEqual([{ status: 'dead' }]);
    expect((await worker.query(OLD.dead, [dead, 'x', 0])).rows).toEqual([{ changed: true }]);
    expect([await status(done), await status(failed), await status(dead)]).toEqual(['done', 'dead', 'dead']);
    expect((await worker.query(OLD.health)).rows).toEqual([{ dead: 2, late: 0 }]);
    for (const id of [failed, dead]) expect(await inShop(OLD.replay, [id])).toEqual({ replay: 1 });
    expect((await claim()).map((r) => r.replay)).toEqual([1, 1]);
    for (const id of [failed, dead]) await worker.query(OLD.complete, [id]);
  };

  it('WRK-08 the same open connection enqueues, claims, completes, fails, kills, replays and counts before and after 0061', async () => {
    await lifecycle();
    const old = await enqueue(); // waits across the migration
    expect(await migrateWithRunLock(url, { stopBeforeHeld: false }).then((x) => x[0])).toBe(NAME);
    expect((await claim()).map((r) => r.id)).toEqual([old]);
    await worker.query(OLD.complete, [old]);
    await lifecycle();
    // The migration itself schedules nothing, and an older worker takes a scheduled event like any other.
    expect((await admin.query('SELECT 1 FROM job_schedules')).rowCount).toBe(0);
    expect((await worker.query('SELECT outbox_schedule_lookups() AS n')).rows).toEqual([{ n: 0 }]);
    const client = await admin.connect();
    try {
      expect(await insertScheduledEvents(client, 'tracking.poll', null)).toEqual({ shops: 1, inserted: 1 });
    } finally {
      client.release();
    }
    const [scheduled] = await claim();
    expect(scheduled).toMatchObject({ tenantId, topic: 'tracking.poll', payload: {}, attempts: 1, replay: 0 });
    await worker.query(OLD.complete, [scheduled!.id]);
    expect(await status(String(scheduled!.id))).toBe('done');
  }, 120_000);
});
