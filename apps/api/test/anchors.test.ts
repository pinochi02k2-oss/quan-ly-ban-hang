import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { AnchorConflictError, AuditAnchorStore } from '../src/modules/audit/application/anchor-store.port';
import { AuditLog } from '../src/modules/audit/application/audit-log.port';
import { AnchorAuditHead, VerifyAuditChain } from '../src/modules/audit/application/use-cases/audit-queries';
import { anchorStoreFor } from '../src/modules/audit/audit.module';
import { compareAnchors } from '../src/modules/audit/domain/anchors';
import { SimulatedWormStore } from '../src/modules/audit/infrastructure/simulated-worm-store';
import { Clock } from '../src/shared/application/clock';
import { TransactionRunner } from '../src/shared/application/transaction';
import { AdapterRegistry, SimulatorInProductionError } from '../src/shared/infrastructure/adapter-registry';
import { adminPool, appPool, bearer, createHarness, login, type Harness } from './support/harness';
import { ruleFor } from './support/simulator-rule';
import { createWorld, type World } from './support/world';

describe('audit head anchoring (10.7, ADR-015)', () => {
  let admin: pg.Pool;
  let app: pg.Pool;
  let h: Harness;
  let world: World;

  const record = async (tenantId: string, action: string, data: object = {}) => {
    const c = await app.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      await c.query("INSERT INTO audit_logs (tenant_id, action, entity_type, data) VALUES ($1, $2, 'test', $3)", [tenantId, action, JSON.stringify(data)]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
  };
  const chainOnly = (tenantId: string) => admin.query('SELECT * FROM audit_verify_chain($1)', [tenantId]).then((r) => r.rows[0] as { ok: boolean });
  /** A superuser with triggers off (session_replication_role = replica), as in the tamper tests of audit.test.ts. */
  const asSuperuser = async (sql: string, params: unknown[] = []) => {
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
  const anchor = (tenantId: string) => h.app.get(AnchorAuditHead).execute({ tenantId });
  const verify = (tenantId: string) => h.app.get(VerifyAuditChain).execute({ tenantId });

  beforeAll(async () => {
    admin = adminPool();
    app = appPool();
    world = await createWorld(admin, 'anc');
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await app?.end();
    await admin?.end();
  });

  it('ANC-01 anchors the head once per change; the store is write-once; verify checks the anchors', async () => {
    for (let i = 0; i < 3; i++) await record(world.a.id, 'test.event', { i });
    const first = await anchor(world.a.id);
    expect(first.status).toBe('anchored');
    const head = (await admin.query<{ seq: number; hash: string }>('SELECT seq::int AS seq, hash FROM audit_logs WHERE tenant_id = $1 ORDER BY seq DESC LIMIT 1', [world.a.id]))
      .rows[0]!;
    expect(first).toMatchObject({ seq: head.seq, hash: head.hash });
    expect((await anchor(world.a.id)).status).toBe('unchanged'); // nothing new: no second anchor
    await record(world.a.id, 'test.event', { i: 3 });
    expect(await anchor(world.a.id)).toMatchObject({ status: 'anchored', seq: head.seq + 1 });

    const store = h.app.get(AuditAnchorStore);
    const anchors = await store.list(world.a.id);
    expect(anchors.map((a) => a.seq)).toEqual([head.seq, head.seq + 1]);
    // Write-once: the same anchor again is a no-op, another hash at the same position is refused.
    expect(await store.put(anchors[0]!)).toBe('exists');
    await expect(store.put({ ...anchors[0]!, hash: 'f'.repeat(64) })).rejects.toBeInstanceOf(AnchorConflictError);
    expect((await store.list(world.a.id))[0]!.hash).toBe(head.hash);
    if (process.platform !== 'win32') {
      const dir = join(tmpdir(), 'lsc-test-audit-anchors', world.a.id);
      expect((await stat(join(dir, `${String(head.seq).padStart(12, '0')}.json`))).mode & 0o222).toBe(0); // read-only file
    }
    // Another shop sees none of these anchors.
    expect(await store.list(world.b.id)).toEqual([]);

    const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const res = await h.http().get('/audit-logs/verify').set(bearer(owner));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, anchors: { enabled: true, store: 'worm-sim', ok: true, checked: 2, latestAnchoredSeq: head.seq + 1 } });
  });

  it('ANC-02 a consistent rewrite of the chain passes the recomputation but contradicts the anchor', async () => {
    const t = world.a.id;
    await anchor(t);
    // Edit event 2 and recompute every later prev_hash and hash: audit_verify_chain alone cannot see it.
    await asSuperuser(`UPDATE audit_logs SET data = '{"i": 99}' WHERE tenant_id = $1 AND seq = 2`, [t]);
    await asSuperuser(
      `DO $$
       DECLARE r audit_logs%ROWTYPE; prev text;
       BEGIN
         SELECT hash INTO prev FROM audit_logs WHERE tenant_id = '${t}' AND seq = 1;
         FOR r IN SELECT * FROM audit_logs WHERE tenant_id = '${t}' AND seq >= 2 ORDER BY seq LOOP
           UPDATE audit_logs SET prev_hash = prev,
                  hash = audit_event_hash(prev, r.tenant_id, r.seq, r.occurred_at, r.actor_user_id, r.action, r.entity_type, r.entity_id, r.data)
            WHERE tenant_id = r.tenant_id AND seq = r.seq
            RETURNING hash INTO prev;
         END LOOP;
       END $$`,
    );
    expect((await chainOnly(t)).ok).toBe(true);
    const v = await verify(t);
    expect(v.ok).toBe(false);
    const firstAnchored = (await h.app.get(AuditAnchorStore).list(t))[0]!.seq;
    expect(v.anchors).toMatchObject({ enabled: true, ok: false, reason: 'anchor mismatch', firstBadSeq: firstAnchored });
  });

  it('ANC-03 a cut tail passes the recomputation but an anchored event is missing', async () => {
    const t = world.b.id;
    for (let i = 0; i < 4; i++) await record(t, 'test.event', { i });
    const a = await anchor(t);
    if (a.status !== 'anchored') throw new Error(`expected an anchor, got ${a.status}`);
    await asSuperuser('DELETE FROM audit_logs WHERE tenant_id = $1 AND seq = $2', [t, a.seq]);
    expect((await chainOnly(t)).ok).toBe(true);
    const v = await verify(t);
    expect(v).toMatchObject({ ok: false, anchors: { ok: false, reason: 'anchored event missing', firstBadSeq: a.seq } });
  });

  it('ANC-04 production: the simulated store is refused; anchoring is off by default until a real store is chosen', async () => {
    const env = {
      NODE_ENV: 'production',
      DATABASE_URL: 'postgres://lsc_app:x@db/lsc',
      REDIS_URL: 'redis://r',
      JWT_SECRET: 'x'.repeat(40),
      TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString('base64'),
      PII_HMAC_KEY: Buffer.alloc(32, 3).toString('base64'),
      CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString('base64'),
      DATA_KEKS: `prod-1:${Buffer.alloc(32, 5).toString('base64')}`,
    };
    const prod = loadConfig(env);
    const rule = await ruleFor('production');
    expect(prod.AUDIT_ANCHOR_STORE).toBe('disabled');
    expect(loadConfig({ ...env, NODE_ENV: 'development' }).AUDIT_ANCHOR_STORE).toBe('simulated');
    expect(() => anchorStoreFor({ ...prod, AUDIT_ANCHOR_STORE: 'simulated' }, new AdapterRegistry(), rule)).toThrow(SimulatorInProductionError);

    const disabled = anchorStoreFor(prod, new AdapterRegistry(), rule);
    expect(disabled.enabled).toBe(false);
    const [tx, audit] = [h.app.get(TransactionRunner), h.app.get(AuditLog)];
    const off = new AnchorAuditHead(tx, audit, disabled, h.app.get(Clock));
    expect(await off.execute({ tenantId: world.a.id })).toEqual({ status: 'disabled' });
    const offVerify = new VerifyAuditChain(tx, audit, disabled);
    expect((await offVerify.execute({ tenantId: world.b.id })).anchors).toEqual({ enabled: false, store: 'disabled' });

    // The pure comparison, including an empty anchor list.
    expect(compareAnchors([], new Map())).toMatchObject({ ok: true, checked: 0, latestAnchoredSeq: null });
    // A store never accepts an anchor that is not a SHA-256 head or a tenant path outside its directory.
    const sim = new SimulatedWormStore(join(tmpdir(), 'lsc-test-audit-anchors'));
    await expect(sim.put({ tenantId: world.a.id, seq: 1, hash: 'not-a-hash', anchoredAt: new Date().toISOString() })).rejects.toBeDefined();
    await expect(sim.list('../etc')).rejects.toThrow(/invalid tenant/);
  });
});
