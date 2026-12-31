import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminPool, appPool } from './support/harness';
import { truncateAnswer } from './support/truncate';
import { createWorld, type World } from './support/world';

describe('audit log: append-only hash chain', () => {
  let admin: pg.Pool;
  let app: pg.Pool;
  let world: World;

  const inTenant = async <T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> => {
    const c = await app.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const r = await fn(c);
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  };
  const record = (tenantId: string, action: string, data: object = {}) =>
    inTenant(tenantId, (c) =>
      c.query("INSERT INTO audit_logs (tenant_id, action, entity_type, data) VALUES ($1, $2, 'test', $3)", [tenantId, action, JSON.stringify(data)]),
    );
  const verify = (tenantId: string) => admin.query('SELECT * FROM audit_verify_chain($1)', [tenantId]).then((r) => r.rows[0]);

  beforeAll(async () => {
    admin = adminPool();
    app = appPool();
    world = await createWorld(admin, 'aud');
  });
  afterAll(async () => {
    await app?.end();
    await admin?.end();
  });

  it('chains events with gap-free sequence numbers and verifies', async () => {
    await record(world.a.id, 'test.one', { n: 1 });
    await record(world.a.id, 'test.two', { n: 2 });
    const rows = (await admin.query('SELECT seq::int, prev_hash, hash FROM audit_logs WHERE tenant_id = $1 ORDER BY seq', [world.a.id])).rows;
    rows.forEach((r, i) => {
      expect(r.seq).toBe(i + 1);
      if (i > 0) expect(r.prev_hash).toBe(rows[i - 1].hash);
    });
    expect(rows[0].prev_hash).toBe('0'.repeat(64));
    expect(await verify(world.a.id)).toMatchObject({ ok: true, events_checked: String(rows.length) });
  });

  it('ignores caller-supplied seq / hash values', async () => {
    await inTenant(world.a.id, (c) =>
      c.query("INSERT INTO audit_logs (tenant_id, seq, prev_hash, hash, action, entity_type) VALUES ($1, 999, 'x', 'forged', 'test.forged', 'test')", [world.a.id]),
    );
    const last = (await admin.query("SELECT seq::int, hash FROM audit_logs WHERE tenant_id = $1 AND action = 'test.forged'", [world.a.id])).rows[0];
    expect(last.seq).not.toBe(999);
    expect(last.hash).not.toBe('forged');
    expect((await verify(world.a.id)).ok).toBe(true);
  });

  it('the runtime role cannot update or delete audit events', async () => {
    await expect(inTenant(world.a.id, (c) => c.query("UPDATE audit_logs SET action = 'test.x'"))).rejects.toMatchObject({ code: '42501' });
    await expect(inTenant(world.a.id, (c) => c.query('DELETE FROM audit_logs'))).rejects.toMatchObject({ code: '42501' });
  });

  it('even the admin connection is blocked by the append-only trigger', async () => {
    await expect(admin.query("UPDATE audit_logs SET action = 'test.x' WHERE tenant_id = $1", [world.a.id])).rejects.toMatchObject({ code: '42501' });
    await expect(admin.query('DELETE FROM audit_logs WHERE tenant_id = $1', [world.a.id])).rejects.toMatchObject({ code: '42501' });
    expect(await truncateAnswer(admin, 'audit_logs')).toMatch(/^42501 /);
  });

  it('stays gap-free under concurrent writers', async () => {
    await Promise.all(Array.from({ length: 25 }, (_, i) => record(world.b.id, 'test.concurrent', { i })));
    const seqs = (await admin.query('SELECT seq::int FROM audit_logs WHERE tenant_id = $1 ORDER BY seq', [world.b.id])).rows.map((r) => r.seq);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    expect((await verify(world.b.id)).ok).toBe(true);
  });

  describe('tamper detection (superuser bypassing triggers)', () => {
    let tamperWorld: World;
    beforeAll(async () => {
      tamperWorld = await createWorld(admin, 'tamper');
      for (let i = 0; i < 5; i++) await record(tamperWorld.a.id, 'test.event', { i });
      for (let i = 0; i < 5; i++) await record(tamperWorld.b.id, 'test.event', { i });
    });

    const asSuperuserWithoutTriggers = async (sql: string, params: unknown[]) => {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query("SET LOCAL session_replication_role = 'replica'");
        await c.query(sql, params);
        await c.query('COMMIT');
      } finally {
        c.release();
      }
    };

    it('detects an edited event', async () => {
      await asSuperuserWithoutTriggers(`UPDATE audit_logs SET data = '{"i": 42}' WHERE tenant_id = $1 AND seq = 4`, [tamperWorld.a.id]);
      expect(await verify(tamperWorld.a.id)).toMatchObject({ ok: false, first_bad_seq: '4', reason: 'hash mismatch' });
    });

    it('detects a deleted event in the middle of the chain', async () => {
      await asSuperuserWithoutTriggers('DELETE FROM audit_logs WHERE tenant_id = $1 AND seq = 3', [tamperWorld.b.id]);
      expect(await verify(tamperWorld.b.id)).toMatchObject({ ok: false, first_bad_seq: '4', reason: 'sequence gap' });
    });
  });
});
