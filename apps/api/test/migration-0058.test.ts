import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { dropDatabase } from './support/drop-database';
import { migrateWithRunLock } from './support/migrate-with-lock';

/**
 * WRK-08 (ADR-022 §4): an API and a worker from before 11.H.2 keep working after 0058. Their statements are kept here as
 * they were, and run on connections that were already open, and had already used them, before the migration.
 */
const NAME = '0058_outbox_trace_id.sql';
/** The reviewed file. If 0058 changes, this hash (and the review) must change with it. */
const sha256 = '8d80783c79256317558196a53dc2aaeed6446e2de34ffbac80fb2fd5df14aa69';
const OLD = {
  context: "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
  enqueue: 'INSERT INTO outbox_events (tenant_id, topic, payload) VALUES ($1, $2, $3) RETURNING id',
  claim: 'SELECT id, tenant_id AS "tenantId", topic, payload, attempts FROM outbox_claim($1, $2)',
  complete: 'SELECT outbox_complete($1)',
  fail: 'SELECT outbox_fail($1, $2, $3, $4) AS status',
  dead: 'SELECT outbox_dead($1, $2) AS changed',
  reopen: 'SELECT outbox_reopen($1, $2)',
};

describe('migration 0058: code from before it still works', () => {
  const name = `lsc_test_m0058_${randomBytes(6).toString('hex')}`;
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
    const applied = await migrateWithRunLock(url, { stopBeforeHeld: true, extraHeld: [{ name: NAME, sha256, reason: 'WRK-08: stop before 0058' }] });
    expect(applied.at(-1)).toBe('0057_comment_redaction_final.sql');
    admin = new pg.Pool({ connectionString: url, max: 2 });
    const ownerUserId = await createUser(admin, { email: `o.${name}@example.test`, displayName: 'o', password: 'Pw-x-123456' });
    tenantId = await provisionTenant(admin, { slug: `m58-${name.slice(-6)}`, name: 'm58', ownerUserId });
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
    expect(claimed[0]).toEqual({ id: expect.any(String), tenantId, topic: 'test.old', payload: { a: 1 }, attempts: 1 });
    await worker.query(OLD.complete, [done]);
    expect((await worker.query(OLD.fail, [retried, 'x', 1, 0])).rows).toEqual([{ status: 'dead' }]);
    expect((await worker.query(OLD.dead, [dead, 'x'])).rows).toEqual([{ changed: true }]);
    expect([await status(done), await status(retried), await status(dead)]).toEqual(['done', 'dead', 'dead']);
    await worker.query(OLD.reopen, [dead, 600]);
    expect(await status(dead)).toBe('processing');
    await worker.query(OLD.complete, [dead]);
  };

  it('WRK-08 the same open connection enqueues, claims, completes, fails, kills and reopens before and after 0058', async () => {
    await lifecycle();
    const old = await enqueue(); // waits across the migration
    expect(await migrateWithRunLock(url, { stopBeforeHeld: false }).then((a) => a[0])).toBe(NAME);
    expect((await worker.query<{ id: string }>(OLD.claim, [50, 600])).rows.map((r) => r.id)).toEqual([old]);
    await worker.query(OLD.complete, [old]);
    await lifecycle();
    expect((await admin.query('SELECT DISTINCT trace_id FROM outbox_events')).rows).toEqual([{ trace_id: null }]);
  }, 120_000);
});
