import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { dropDatabase } from './support/drop-database';
import { migrateWithRunLock } from './support/migrate-with-lock';

/**
 * WRK-08 (ADR-022 §4): an API and a worker from 11.H.2a keep working after 0059. Their statements are kept here as
 * they were, and run on connections that were already open, and had already used them, before the migration.
 */
const NAME = '0059_replay_and_worker_health.sql';
/** The reviewed file. If 0059 changes, this hash (and the review) must change with it. */
const sha256 = 'b5e05e61a6325c8f7ad1bec407ab067c851fce83fe5ac6ac2618912f7b453608';
const OLD = {
  context: "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
  enqueue: 'INSERT INTO outbox_events (tenant_id, topic, payload, trace_id) VALUES ($1, $2, $3, nullif(current_setting(\'app.trace_id\', true), \'\')::uuid) RETURNING id',
  claim: 'SELECT id, tenant_id AS "tenantId", topic, payload, attempts, trace_id AS "traceId" FROM outbox_claim($1, $2)',
  complete: 'SELECT outbox_complete($1)',
  fail: 'SELECT outbox_fail($1, $2, $3, $4) AS status',
  dead: 'SELECT outbox_dead($1, $2) AS changed',
  reopen: 'SELECT outbox_reopen($1, $2)',
};

describe('migration 0059: code from before it still works', () => {
  const name = `lsc_test_m0059_${randomBytes(6).toString('hex')}`;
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
    const applied = await migrateWithRunLock(url, { stopBeforeHeld: true, extraHeld: [{ name: NAME, sha256, reason: 'WRK-08: stop before 0059' }] });
    expect(applied.at(-1)).toBe('0058_outbox_trace_id.sql');
    admin = new pg.Pool({ connectionString: url, max: 2 });
    const ownerUserId = await createUser(admin, { email: `o.${name}@example.test`, displayName: 'o', password: 'Pw-x-123456' });
    tenantId = await provisionTenant(admin, { slug: `m59-${name.slice(-6)}`, name: 'm59', ownerUserId });
    worker = new pg.Client({ connectionString: at(inject('appUrl')) });
    await worker.connect();
  }, 180_000);
  afterAll(async () => {
    await worker?.end();
    await admin?.end();
    await dropDatabase(name);
  });

  const enqueue = async () => {
    await worker.query('BEGIN');
    await worker.query(OLD.context, [tenantId, '']);
    const id = (await worker.query<{ id: string }>(OLD.enqueue, [tenantId, 'test.old', '{"a":1}'])).rows[0]!.id;
    await worker.query('COMMIT');
    return id;
  };
  const status = async (id: string) => (await admin.query<{ status: string }>('SELECT status FROM outbox_events WHERE id = $1', [id])).rows[0]!.status;
  const lifecycle = async () => {
    const [done, retried, dead] = [await enqueue(), await enqueue(), await enqueue()];
    const claimed = (await worker.query<Record<string, unknown>>(OLD.claim, [50, 600])).rows;
    expect(claimed.map((r) => r.id).sort()).toEqual([done, retried, dead].sort());
    expect(claimed[0]).toEqual({ id: expect.any(String), tenantId, topic: 'test.old', payload: { a: 1 }, attempts: 1, traceId: null });
    await worker.query(OLD.complete, [done]);
    expect((await worker.query(OLD.fail, [retried, 'x', 1, 0])).rows).toEqual([{ status: 'dead' }]);
    expect((await worker.query(OLD.dead, [dead, 'x'])).rows).toEqual([{ changed: true }]);
    expect([await status(done), await status(retried), await status(dead)]).toEqual(['done', 'dead', 'dead']);
    await worker.query(OLD.reopen, [dead, 600]);
    expect(await status(dead)).toBe('processing');
    await worker.query(OLD.complete, [dead]);
  };

  it('WRK-08 the same open connection enqueues, claims, completes, fails, kills and reopens before and after 0059', async () => {
    await lifecycle();
    const old = await enqueue(); // waits across the migration
    expect(await migrateWithRunLock(url, { stopBeforeHeld: false }).then((a) => a[0])).toBe(NAME);
    expect((await worker.query<{ id: string }>(OLD.claim, [50, 600])).rows.map((r) => r.id)).toEqual([old]);
    await worker.query(OLD.complete, [old]);
    await lifecycle();
    // Rows from before the migration count as never replayed, and the new functions work on them.
    expect((await admin.query('SELECT DISTINCT replay_count FROM outbox_events')).rows).toEqual([{ replay_count: 0 }]);
    const dead = await enqueue();
    await worker.query(OLD.claim, [50, 600]);
    await worker.query(OLD.dead, [dead, 'x']);
    const replayIn = async (tenant: string) => {
      await worker.query('BEGIN');
      await worker.query(OLD.context, [tenant, '']);
      const n = (await worker.query<{ n: number | null }>('SELECT outbox_replay($1) AS n', [dead])).rows[0]!.n;
      await worker.query('COMMIT');
      return n;
    };
    expect(await replayIn(randomUUID())).toBeNull(); // another shop
    expect(await replayIn(tenantId)).toBe(1);
    expect(await replayIn(tenantId)).toBeNull(); // no longer dead
    const kill = async (replay: number) => (await worker.query<{ changed: boolean }>('SELECT outbox_dead($1, $2, $3) AS changed', [dead, 'x', replay])).rows[0]!.changed;
    expect([await kill(0), await kill(1)]).toEqual([false, true]);
  }, 120_000);
});
