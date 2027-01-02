import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';
import { OperationsRepository } from '../src/modules/operations/application/ports';
import { ImportBlockRepository } from '../src/modules/shipping/application/result-import-ports';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import type { Tx } from '../src/shared/application/transaction';
import { addMember } from '../src/modules/tenancy/infrastructure/provisioning';
import { FROM_REQUEST } from './support/audit-trace';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { platformTenant, platformUser } from './support/operator';
import { createWorld, type TestUser, type World } from './support/world';

/**
 * Phase 11 step 11.B.5 (ADR-016 §3.7 O-36, O-39, O-40, O-42; migration 0045): the operator block of the transition File
 * B result import, and its serialisation with service authorizations.
 * OPR-04, OPR-06 … OPR-18, TRN-05, TRN-07. Step 13.F: OPR-01, OPR-02. OPR-03 is in dedicated-roles.test.ts, OPR-05 in the
 * web tests, and the late completions of OPR-15 in file-b-import.test.ts.
 */
describe('operator block of the File B result import (11.B.5: OPR-04, 06–18, TRN-05, TRN-07)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let platform: { id: string; slug: string };
  let operator: TestUser;
  let opsAdmin: TestUser;
  let owner: string;
  let staff: string;
  let operatorToken: string;
  let adminToken: string;
  let socialId: string;
  let versionId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'opr');
    platform = await platformTenant(admin);
    operator = await platformUser(admin, platform.id, 'opr-operator', { operator: true, opsAdmin: false });
    opsAdmin = await platformUser(admin, platform.id, 'opr-admin', { operator: true, opsAdmin: true });
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    operatorToken = (await login(h, operator, platform.slug)).accessToken;
    adminToken = (await login(h, opsAdmin, platform.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    versionId = (await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId })).versionId;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
  const grant = (scopes: string[], reason: string | null = 'thuê vận hành giao hàng', token = owner) =>
    h.http().post('/service-authorizations').set(bearer(token)).send({ scopes, validUntil: inDays(30), termsVersion: 'mo-2026-12', ...(reason === null ? {} : { reason }) }).then((r) => r); // sent now (supertest is lazy)
  const revoke = (id: string, reason: string | null = 'kết thúc', token = owner) =>
    h.http().post(`/service-authorizations/${id}/revoke`).set(bearer(token)).send(reason === null ? {} : { reason }).then((r) => r);
  /** A file that matches nothing (one unknown order reference): the import is recorded with no change to the version. */
  const csv = () => `Ma don hang,Ma van don\nZZ${randomBytes(4).toString('hex').toUpperCase()},VTP${randomBytes(6).toString('hex')}`;
  const importAs = (token: string, tenantHeader?: string, version = versionId) => {
    const r = h.http().post(`/export-versions/${version}/carrier-results/import`).set(bearer(token)).set('Idempotency-Key', randomUUID());
    return (tenantHeader ? r.set('X-Tenant-Id', tenantHeader) : r).send({ carrierCode: 'VTP', filename: 'kq.csv', csv: csv() }).then((res) => res); // sent now
  };
  const imports = async () => (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM carrier_result_imports WHERE version_id = $1', [versionId])).rows[0]!.n;
  const refusals = async () =>
    (await admin.query<{ actor_user_id: string; data: Record<string, unknown> }>("SELECT actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.import_refused' ORDER BY seq", [world.a.id])).rows;
  /** Ends every authorization of shop A that is still active (directly, as a fixture), so each test starts unblocked. */
  const unblock = async () => {
    await admin.query("UPDATE operator_assignments SET status = 'ended' WHERE tenant_id = $1 AND status = 'active'", [world.a.id]);
    await admin.query("UPDATE service_authorizations SET status = 'revoked', revoked_at = now(), revoke_reason = 'test reset' WHERE tenant_id = $1 AND status = 'active'", [world.a.id]);
  };

  it('OPR-12 / TRN-05 a shop with no effective shipments.dispatch authorization imports (none at all, or only other scopes)', async () => {
    await unblock();
    expect((await importAs(owner)).status).toBe(201);
    const other = await grant(['analytics.read', 'members.read']);
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    expect((await importAs(owner)).status).toBe(201);
  });

  const delegable = async () => (await admin.query<{ c: string }>('SELECT permission_code AS c FROM delegable_scopes ORDER BY 1')).rows.map((r) => r.c);

  it('ONE-23 (O-19) an operator is never a resolver: the permission cannot be authorized as a scope, and an assigned operator is refused on the resolution route; nothing is written', async () => {
    await unblock();
    const bad = await grant(['carrier.reconciliation.resolve']);
    expect([bad.status, bad.body.code], JSON.stringify(bad.body)).toEqual([400, 'SCOPE_NOT_DELEGABLE']); // the allow-list of delegable scopes
    const g = await grant(await delegable()); // everything that can be given
    expect(g.status).toBe(201);
    const assign = await h.http().post('/ops/assignments').set(bearer(adminToken)).send({ tenantId: world.a.id, operatorUserId: operator.id, operatorRole: 'ops_shop_manager', serviceAuthorizationId: g.body.id });
    expect(assign.status, JSON.stringify(assign.body)).toBe(201);
    // A real result of the shop (a File B placeholder written directly, with its open request), so a refusal is not a plain 404.
    const sc = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const c = await admin.connect();
    let resultId: string;
    let requestId: string;
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.user_id', $1, true)", [world.a.staff.id]);
      await c.query("UPDATE order_export_versions SET submission_channel = 'FILE_B' WHERE id = $1", [sc.versionId]);
      resultId = (
        await c.query(
          `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, carrier_code, client_order_code, status, cod_sent, source, is_simulated, created_by, uncertain_at)
           SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, 'GHN', $2, 'MANUAL_SUBMITTING', e.final_cod, 'MANUAL_IMPORT', true, $3, now()
             FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1 RETURNING id`,
          [sc.paid.id, `LSC-FB-${randomUUID().slice(0, 8)}`, world.a.staff.id],
        )
      ).rows[0].id as string;
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const rc = await admin.connect();
    try {
      await rc.query('BEGIN');
      await rc.query("SELECT set_config('app.user_id', $1, true)", [world.a.owner.id]);
      requestId = (await rc.query('INSERT INTO carrier_reconciliation_requests (tenant_id, result_id, requested_by, reason) VALUES ($1, $2, $3, $4) RETURNING id', [world.a.id, resultId, world.a.owner.id, 'không có trong file'])).rows[0].id as string;
      await rc.query('COMMIT');
    } finally {
      rc.release();
    }
    const resolutions = async () => (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM carrier_result_resolutions WHERE tenant_id = $1', [world.a.id])).rows[0]!.n;
    const before = await resolutions();
    const challenge = await h.http().post('/step-up/challenges').set(bearer(operatorToken)).set('X-Tenant-Id', world.a.id).send({ action: 'carrier_outcome_resolve', targetType: 'carrier_result', targetId: resultId });
    expect([challenge.status, challenge.body.code]).toEqual([403, 'OPERATOR_NOT_ALLOWED']); // the actor-kind guard of the step-up
    const r = await h
      .http()
      .post(`/carrier-results/${resultId}/resolution`)
      .set(bearer(operatorToken))
      .set('X-Tenant-Id', world.a.id)
      .set('Idempotency-Key', randomUUID())
      .send({ requestId, challengeId: randomUUID(), code: '000000', outcome: 'FOUND', waybill: 'GHN0000', codAccepted: '0', reason: 'x', evidence: { contentType: 'application/pdf', base64: Buffer.from('%PDF-1.4 x').toString('base64') } });
    // The permission is checked before the actor kind and an operator can never hold it (the scope is not delegable), so
    // the route answers FORBIDDEN; the operator branch of the use case is defence in depth.
    expect([r.status, r.body.code]).toEqual([403, 'FORBIDDEN']);
    expect(await resolutions()).toBe(before);
    // The same call by the shop owner (no resolver role) is refused the same way: the route is closed to any non-resolver.
    const ownerTry = await h.http().post(`/carrier-results/${resultId}/resolution`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ requestId, challengeId: randomUUID(), code: '000000', outcome: 'FOUND', waybill: 'GHN0000', codAccepted: '0', reason: 'x', evidence: { contentType: 'application/pdf', base64: Buffer.from('%PDF-1.4 x').toString('base64') } });
    expect([ownerTry.status, ownerTry.body.code]).toEqual([403, 'FORBIDDEN']);
  });

  it('OPR-04 / OPR-06 / OPR-07 an operator holding shipments.dispatch (assignment ∩ authorization) is refused OPERATOR_NOT_ALLOWED; nothing is written but the audit', async () => {
    await unblock();
    const g = await grant(['shipments.dispatch', 'batches.read', 'shipments.read']);
    expect(g.status).toBe(201);
    const assign = await h.http().post('/ops/assignments').set(bearer(adminToken)).send({ tenantId: world.a.id, operatorUserId: operator.id, operatorRole: 'ops_shop_manager', serviceAuthorizationId: g.body.id });
    expect(assign.status, JSON.stringify(assign.body)).toBe(201);
    const before = { imports: await imports(), refusals: (await refusals()).length };
    const files = (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM stored_files WHERE tenant_id = $1', [world.a.id])).rows[0]!.n;
    const r = await importAs(operatorToken, world.a.id);
    expect([r.status, r.body.code]).toEqual([403, 'OPERATOR_NOT_ALLOWED']);
    expect(await imports()).toBe(before.imports);
    expect((await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM stored_files WHERE tenant_id = $1', [world.a.id])).rows[0]!.n).toBe(files);
    const audit = (await refusals()).slice(before.refusals);
    expect(audit).toEqual([{ actor_user_id: operator.id, data: { reason: 'OPERATOR_NOT_ALLOWED', actorKind: 'operator', assignmentId: assign.body.id, ...FROM_REQUEST } }]);
    // OPR-07 / OPR-09: a shop user (another account) is refused too while the delegation is effective.
    const u = await importAs(owner);
    expect([u.status, u.body.code]).toEqual([403, 'IDENTITY_UNVERIFIED']);
    expect((await refusals()).at(-1)).toEqual({ actor_user_id: world.a.owner.id, data: { reason: 'IDENTITY_UNVERIFIED', actorKind: 'user', assignmentId: null, ...FROM_REQUEST } });
    expect(await imports()).toBe(before.imports);
    // OPR-11: the person is matched by users.id; a new email changes nothing.
    operator.email = `renamed.${randomBytes(3).toString('hex')}@example.test`;
    await admin.query('UPDATE users SET email = $2 WHERE id = $1', [operator.id, operator.email]);
    expect((await importAs(operatorToken, world.a.id)).body.code).toBe('OPERATOR_NOT_ALLOWED');
    // OPR-16: revoking the last authorization allows the import at once; granting again blocks again.
    expect((await revoke(g.body.id)).status).toBe(200);
    expect((await importAs(owner)).status).toBe(201);
    const again = await grant(['shipments.dispatch']);
    expect((await importAs(owner)).body.code).toBe('IDENTITY_UNVERIFIED');
    expect((await revoke(again.body.id)).status).toBe(200);
  });

  it('OPR-08 one account that is both an assigned operator of the shop and its member is refused through the member login too', async () => {
    await unblock();
    const g = await grant(['shipments.dispatch', 'batches.read']);
    const assign = await h.http().post('/ops/assignments').set(bearer(adminToken)).send({ tenantId: world.a.id, operatorUserId: operator.id, operatorRole: 'ops_shop_manager', serviceAuthorizationId: g.body.id });
    expect(assign.status).toBe(201);
    await addMember(admin, { tenantId: world.a.id, userId: operator.id, roleCodes: ['shop_manager'] });
    const asMember = (await login(h, operator, world.a.slug)).accessToken;
    const r = await importAs(asMember);
    expect([r.status, r.body.code]).toEqual([403, 'OPERATOR_NOT_ALLOWED']);
    expect((await refusals()).at(-1)).toEqual({ actor_user_id: operator.id, data: { reason: 'OPERATOR_NOT_ALLOWED', actorKind: 'user', assignmentId: assign.body.id, ...FROM_REQUEST } });
    await revoke(g.body.id);
    await admin.query("UPDATE operator_assignments SET status = 'ended' WHERE id = $1", [assign.body.id]);
  });

  it('OPR-10 / OPR-13 / OPR-14 effective = active and not expired; a future valid_from counts; no operator needs to be assigned; revoked and expired do not count', async () => {
    await unblock();
    // Future-dated, nobody assigned: blocks.
    await admin.query(
      `INSERT INTO service_authorizations (tenant_id, scopes, valid_from, valid_until, terms_version, granted_by, grant_reason)
       VALUES ($1, '{shipments.dispatch}', now() + interval '2 days', now() + interval '9 days', 'x', $2, 'tương lai')`,
      [world.a.id, world.a.owner.id],
    );
    expect((await importAs(owner)).body.code).toBe('IDENTITY_UNVERIFIED');
    await unblock();
    // Expired: does not block (an earlier end is allowed by the 0045 guard).
    const g = await grant(['shipments.dispatch']);
    await admin.query("UPDATE service_authorizations SET valid_from = now() - interval '2 days', valid_until = now() - interval '1 second' WHERE id = $1", [g.body.id]);
    expect((await importAs(owner)).status).toBe(201);
  });

  it('OPR-17 grant, re-grant and revoke need a reason; the re-grant names the earlier authorization; a revoked row is never re-activated or extended', async () => {
    await unblock();
    expect((await grant(['analytics.read'], null)).status).toBe(400);
    const first = await grant(['analytics.read'], 'lần đầu');
    expect(first.status).toBe(201);
    expect((await revoke(first.body.id, null)).status).toBe(400);
    expect((await revoke(first.body.id, 'thôi dùng')).body).toMatchObject({ status: 'revoked', revokeReason: 'thôi dùng' });
    const next = await grant(['analytics.read'], 'cấp lại');
    expect(next.body).toMatchObject({ grantReason: 'cấp lại', previousAuthorizationId: first.body.id });
    const audit = (await admin.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'service_authorization.granted' AND entity_id = $2", [world.a.id, next.body.id])).rows[0]!;
    expect(audit.data).toMatchObject({ kind: 'REGRANT', reason: 'cấp lại', previousAuthorizationId: next.body.previousAuthorizationId });
    await expect(admin.query("UPDATE service_authorizations SET status = 'active', revoked_at = NULL, revoked_by = NULL WHERE id = $1", [first.body.id])).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/re-activated/) });
    await expect(admin.query("UPDATE service_authorizations SET valid_until = valid_until + interval '1 day' WHERE id = $1", [next.body.id])).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/extended/) });
    await expect(admin.query("UPDATE service_authorizations SET revoke_reason = 'đổi lý do' WHERE id = $1", [first.body.id])).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/revocation facts/) });
    await expect(admin.query('UPDATE service_authorizations SET tenant_id = $2 WHERE id = $1', [next.body.id, world.b.id])).rejects.toMatchObject({ code: '23000' });
    // Several ended authorizations: the latest end is named, whether it ended by revocation or by expiry.
    await revoke(next.body.id, 'thu hồi trước');
    const later = await grant(['analytics.read'], 'sẽ hết hạn');
    expect(later.body.previousAuthorizationId).toBe(next.body.id);
    await admin.query('UPDATE service_authorizations SET valid_until = clock_timestamp() WHERE id = $1', [later.body.id]); // ends now, after the revocation
    const after = await grant(['analytics.read'], 'sau khi hết hạn');
    expect(after.body.previousAuthorizationId).toBe(later.body.id); // expired just now, later than the revocation
    await revoke(after.body.id);
    expect((await grant(['analytics.read'], 'cuối')).body.previousAuthorizationId).toBe(after.body.id); // revoked now beats the earlier expiry
    await unblock();
  });

  it('OPR-18 the block changes only the File B result import: an API dispatch in a blocked shop goes on as before', async () => {
    await unblock();
    const account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHTK', displayName: `GHTK ${randomBytes(2).toString('hex')}`, simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi', provinceCode: '01', wardCode: '00004' } })
    ).body as { id: string };
    const g = await grant(['shipments.dispatch']);
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const d = await h.http().post(`/export-versions/${s.versionId}/dispatch`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: account.id });
    expect(d.status, JSON.stringify(d.body)).toBe(202);
    await revoke(g.body.id);
  });

  it('TRN-07 the pause query lists exactly the shops with an active, unexpired authorization including shipments.dispatch', async () => {
    await unblock();
    const pause = async () =>
      (
        await admin.query<{ id: string }>(
          "SELECT a.id FROM service_authorizations a JOIN tenants t ON t.id = a.tenant_id WHERE a.status = 'active' AND a.valid_until > now() AND 'shipments.dispatch' = ANY(a.scopes) AND t.id = $1",
          [world.a.id],
        )
      ).rows.map((r) => r.id);
    expect(await pause()).toEqual([]);
    const g = await grant(['shipments.dispatch']);
    expect(await pause()).toEqual([g.body.id]);
    await revoke(g.body.id);
    expect(await pause()).toEqual([]);
  });

  // ---------------------------------------------------------------------------------------------- OPR-15 concurrency

  const pidOf = async (tx: Tx) => (await queryOne(tx, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid;
  /** Polls until some backend is blocked by `pid` (pg_blocking_pids): the forced order is shown, not assumed. */
  const waitBlockedBy = async (pid: number) => {
    const deadline = Date.now() + 20_000;
    for (;;) {
      // A backend waiting on an advisory lock (the shop's authorization lock) that `pid` holds.
      if ((await admin.query("SELECT 1 FROM pg_locks l WHERE NOT l.granted AND l.locktype = 'advisory' AND $1 = ANY (pg_blocking_pids(l.pid))", [pid])).rowCount) return;
      if (Date.now() > deadline) throw new Error(`nothing waited on backend ${pid}`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  /** Holds the method's transaction right after the method ran (its lock is held), until released. */
  const holdAfter = <T extends object>(obj: T, key: keyof T) => {
    const original = (obj[key] as (...a: unknown[]) => Promise<unknown>).bind(obj);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached!: (pid: number) => void;
    const pid = new Promise<number>((resolve) => (reached = resolve));
    (obj as Record<string, unknown>)[key as string] = async (tx: Tx, ...rest: unknown[]) => {
      const out = await original(tx, ...rest);
      reached(await pidOf(tx));
      await gate;
      return out;
    };
    return { pid, release, restore: () => ((obj as Record<string, unknown>)[key as string] = original) };
  };

  /** One forced run. `first` takes the lock and is held until the other is seen waiting on it. */
  const forcedRun = async (shop: { owner: string; version: string; tenantId: string }, first: 'import' | 'grant') => {
    const block = h.app.get(ImportBlockRepository);
    const ops = h.app.get(OperationsRepository);
    const held = first === 'import' ? holdAfter(block, 'lockAuthorizationsShared') : holdAfter(ops, 'createAuthorization');
    try {
      const firstCall = first === 'import' ? importAs(shop.owner, undefined, shop.version) : grant(['shipments.dispatch'], 'thuê vận hành', shop.owner);
      const pid = await held.pid;
      const secondCall = first === 'import' ? grant(['shipments.dispatch'], 'thuê vận hành', shop.owner) : importAs(shop.owner, undefined, shop.version);
      await waitBlockedBy(pid);
      held.release();
      const [a, b] = await Promise.all([firstCall, secondCall]);
      const [imp, gr] = first === 'import' ? [a, b] : [b, a];
      return { imp, gr };
    } finally {
      held.restore();
    }
  };

  /** A second shop with an approved version, for the first-grant run of each series (a grant with no earlier one). */
  const freshShop = async () => {
    const w = await createWorld(admin, 'opr15');
    const o = (await login(h, w.a.owner, w.a.slug)).accessToken;
    const st = (await login(h, w.a.staff, w.a.slug)).accessToken;
    const soc = ((await h.http().post('/social-accounts').set(bearer(o)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    const s = await approvedScenario(h, admin, { tenantId: w.a.id, owner: o, staff: st, socialAccountId: soc });
    return { owner: o, version: s.versionId, tenantId: w.a.id };
  };

  it('OPR-15 grant or re-grant concurrent with an import, each order forced and shown, 50 runs per order: import first → allowed, grant first → refused; never both; no deadlock', async () => {
    const started = Date.now();
    for (const first of ['import', 'grant'] as const) {
      const kinds = { GRANT: 0, REGRANT: 0 };
      for (let n = 0; n < 50; n++) {
        await unblock();
        const shop = n === 0 ? await freshShop() : { owner, version: versionId, tenantId: world.a.id };
        const { imp, gr } = await forcedRun(shop, first);
        expect(gr.status, `${first} first, run ${n + 1}`).toBe(201);
        if (first === 'import') expect(imp.status, `import first, run ${n + 1}`).toBe(201);
        else expect([imp.status, imp.body.code], `grant first, run ${n + 1}`).toEqual([403, 'IDENTITY_UNVERIFIED']);
        kinds[gr.body.previousAuthorizationId ? 'REGRANT' : 'GRANT']++;
        await admin.query("UPDATE service_authorizations SET status = 'revoked', revoked_at = now(), revoke_reason = 'run reset' WHERE id = $1", [gr.body.id]);
      }
      expect(kinds.GRANT).toBeGreaterThan(0);
      expect(kinds.REGRANT).toBeGreaterThan(0);
      console.log(`OPR-15 series "${first} first": 50 valid runs, GRANT ${kinds.GRANT}, REGRANT ${kinds.REGRANT}`);
    }
    console.log(`OPR-15 timing: ${Date.now() - started} ms`);
  }, 240_000);

  it('OPR-15 direct SQL writes are serialised by the database too: each write against the import, and a direct import row against a grant, both orders', async () => {
    const block = h.app.get(ImportBlockRepository);
    const ops = h.app.get(OperationsRepository);
    const results: string[] = [];
    /** A direct statement on its own connection, held uncommitted until `commit` or `rollback`. */
    const direct = async (sql: string, params: unknown[]) => {
      const c = new pg.Client({ connectionString: inject('adminUrl') });
      await c.connect();
      await c.query('BEGIN');
      return {
        run: () => c.query(sql, params),
        pid: async () => (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid,
        commit: async () => {
          try {
            await c.query('COMMIT');
          } finally {
            await c.end();
          }
        },
        rollback: async () => {
          await c.query('ROLLBACK').catch(() => {});
          await c.end();
        },
      };
    };
    const fixture = async (scopes: string[]) =>
      (
        await admin.query<{ id: string }>(
          "INSERT INTO service_authorizations (tenant_id, scopes, valid_until, terms_version, granted_by, grant_reason) VALUES ($1, $2, now() + interval '5 days', 'x', $3, 'trực tiếp') RETURNING id",
          [world.a.id, scopes, world.a.owner.id],
        )
      ).rows[0]!.id;
    /** Each case starts from an unblocked shop and makes its own fixture. `blocks`: the write adds an effective delegation. */
    const cases: { name: string; prepare: () => Promise<{ sql: string; params: unknown[] }>; blocks: boolean }[] = [
      {
        name: 'INSERT with shipments.dispatch',
        blocks: true,
        prepare: async () => ({
          sql: "INSERT INTO service_authorizations (tenant_id, scopes, valid_until, terms_version, granted_by, grant_reason) VALUES ($1, '{shipments.dispatch}', now() + interval '5 days', 'x', $2, 'trực tiếp')",
          params: [world.a.id, world.a.owner.id],
        }),
      },
      { name: 'UPDATE adding shipments.dispatch', blocks: true, prepare: async () => ({ sql: "UPDATE service_authorizations SET scopes = scopes || '{shipments.dispatch}' WHERE id = $1", params: [await fixture(['analytics.read'])] }) },
      {
        name: 'UPDATE revoking',
        blocks: false,
        prepare: async () => ({ sql: "UPDATE service_authorizations SET status = 'revoked', revoked_at = now(), revoke_reason = 'trực tiếp' WHERE id = $1", params: [await fixture(['shipments.dispatch'])] }),
      },
      { name: 'DELETE by the owner', blocks: false, prepare: async () => ({ sql: 'DELETE FROM service_authorizations WHERE id = $1', params: [await fixture(['shipments.dispatch'])] }) },
    ];
    for (const order of ['write first', 'import first'] as const) {
      for (const k of cases) {
        await unblock();
        const w = await k.prepare();
        const d = await direct(w.sql, w.params);
        let imp: { status: number; body: { code?: string } };
        if (order === 'write first') {
          await d.run(); // takes the shop's lock exclusively (0045 trigger)
          const pending = importAs(owner);
          await waitBlockedBy(await d.pid());
          await d.commit();
          imp = await pending;
          // The import waited and saw the committed state: blocked after an added delegation, allowed after a removal.
          expect(imp.status, `${k.name}, write first`).toBe(k.blocks ? 403 : 201);
        } else {
          const held = holdAfter(block, 'lockAuthorizationsShared');
          try {
            const pending = importAs(owner);
            const pid = await held.pid;
            const writing = d.run();
            await waitBlockedBy(pid);
            held.release();
            // The import read the authorizations before the write: allowed before an added delegation, refused before a
            // removal; the write commits after it.
            imp = await pending;
            await writing;
            await d.commit();
          } finally {
            held.restore();
          }
          expect(imp.status, `${k.name}, import first`).toBe(k.blocks ? 201 : 403);
        }
        results.push(`${k.name} / ${order}: import ${imp.status}${imp.body.code ? ` ${imp.body.code}` : ''}`);
      }
    }
    // A direct row in carrier_result_imports against the grant flow, both orders.
    await unblock();
    expect((await importAs(owner)).status).toBe(201);
    const template = (await admin.query<{ id: string }>('SELECT id FROM carrier_result_imports WHERE version_id = $1 ORDER BY created_at DESC LIMIT 1', [versionId])).rows[0]!.id;
    const insertImport = `INSERT INTO carrier_result_imports (tenant_id, version_id, carrier_code, format, filename, file_sha256, storage_key, row_count, matched_count, review_count, uploaded_by)
      SELECT tenant_id, version_id, carrier_code, format, filename, md5(random()::text) || md5(random()::text), storage_key, 0, 0, 0, uploaded_by FROM carrier_result_imports WHERE id = $1`;
    for (const order of ['insert first', 'grant first'] as const) {
      await unblock();
      const d = await direct(insertImport, [template]);
      if (order === 'insert first') {
        await d.run(); // the 0045 trigger takes the shop's lock shared
        const pending = grant(['shipments.dispatch']);
        await waitBlockedBy(await d.pid());
        await d.commit();
        expect((await pending).status).toBe(201);
        results.push('direct import row / insert first: insert committed, then grant 201');
      } else {
        const held = holdAfter(ops, 'createAuthorization');
        try {
          const pending = grant(['shipments.dispatch']);
          const pid = await held.pid;
          const inserting = d.run().then(
            () => 'inserted',
            (e: { message: string }) => e.message,
          );
          await waitBlockedBy(pid);
          held.release();
          expect((await pending).status).toBe(201);
          expect(await inserting).toMatch(/O-40/);
        } finally {
          held.restore();
          await d.rollback();
        }
        results.push('direct import row / grant first: grant 201, then insert refused (O-40)');
      }
    }
    await unblock();
    console.log(`OPR-15 forced direct cases:\n  ${results.join('\n  ')}`);
  }, 120_000);

  // ------------------------------------------------------------------------------------ step 13.F

  const CARRIER_PERMISSIONS = ['batches.submit_file_b', 'carrier.reconciliation.resolve'];

  it('OPR-01 the database takes neither carrier permission into an operator role or into the scopes of an authorization', async () => {
    await unblock();
    const g = await grant(['analytics.read']);
    expect(g.status).toBe(201);
    for (const code of CARRIER_PERMISSIONS) {
      await expect(admin.query("INSERT INTO operator_role_permissions (role_code, permission_code) VALUES ('ops_shop_manager', $1)", [code]), code).rejects.toMatchObject({ code: '23503' });
      await expect(
        admin.query("INSERT INTO service_authorizations (tenant_id, scopes, valid_until, terms_version, granted_by, grant_reason) VALUES ($1, $2, now() + interval '5 days', 'x', $3, 'trực tiếp')", [world.a.id, [code], world.a.owner.id]),
        code,
      ).rejects.toMatchObject({ code: '23514' });
      await expect(admin.query('UPDATE service_authorizations SET scopes = scopes || $2::text[] WHERE id = $1', [g.body.id, [code]]), code).rejects.toMatchObject({ code: '23514' });
      expect([(await grant([code])).body.code], code).toEqual(['SCOPE_NOT_DELEGABLE']);
    }
    await unblock();
  });

  it('OPR-02 an assigned operator with every scope that can be delegated starts no File B and decides no carrier result', async () => {
    await unblock();
    const g = await grant(await delegable());
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    const assign = await h.http().post('/ops/assignments').set(bearer(adminToken)).send({ tenantId: world.a.id, operatorUserId: operator.id, operatorRole: 'ops_shop_manager', serviceAuthorizationId: g.body.id });
    expect(assign.status, JSON.stringify(assign.body)).toBe(201);
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const asOperator = (path: string) => h.http().post(path).set(bearer(operatorToken)).set('X-Tenant-Id', world.a.id).set('Idempotency-Key', randomUUID());
    const me = await h.http().get('/me').set(bearer(operatorToken)).set('X-Tenant-Id', world.a.id);
    expect([me.status, me.body.tenantId]).toEqual([200, world.a.id]);
    expect(me.body.permissions).toContain('shipments.dispatch'); // the operator does act in this shop
    for (const p of CARRIER_PERMISSIONS) expect(me.body.permissions).not.toContain(p);
    const challenge = await asOperator('/step-up/challenges').send({ action: 'file_b_start', targetType: 'export_version', targetId: s.versionId });
    const start = await asOperator(`/export-versions/${s.versionId}/file-b-start`).send({ challengeId: randomUUID(), code: '000000', shippingAccountId: randomUUID() });
    expect([challenge.status, challenge.body.code, start.status, start.body.code]).toEqual([403, 'OPERATOR_NOT_ALLOWED', 403, 'FORBIDDEN']);
    expect((await admin.query('SELECT status, submission_channel FROM order_export_versions WHERE id = $1', [s.versionId])).rows).toEqual([{ status: 'PARTIALLY_APPROVED', submission_channel: null }]);
    // The second action, on a real result of the shop, is in the ONE-23 test above.
    await unblock();
  });
});
