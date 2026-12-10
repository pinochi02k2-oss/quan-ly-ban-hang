import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { addMember, createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type TestUser, type World } from './support/world';

/**
 * Central Managed Operations (Directive §4B, ADR-005): OPS-01..10.
 * Platform tenant P (our company) with operator O and operations admin M; shops A and B.
 */
async function platformTenant(admin: pg.Pool): Promise<{ id: string; slug: string }> {
  const existing = await admin.query<{ id: string; slug: string }>("SELECT id, slug FROM tenants WHERE kind = 'platform'");
  if (existing.rows[0]) return existing.rows[0];
  const ownerPw = `Pw-${randomBytes(9).toString('base64url')}`;
  const ownerId = await createUser(admin, { email: `platform-owner.${randomBytes(3).toString('hex')}@example.test`, displayName: 'Platform owner', password: ownerPw });
  const slug = `platform-${randomBytes(3).toString('hex')}`;
  const id = await provisionTenant(admin, { slug, name: 'LSC Operations Center', ownerUserId: ownerId });
  await admin.query('SELECT platform_mark_platform_tenant($1)', [id]);
  return { id, slug };
}

async function platformUser(admin: pg.Pool, platformId: string, label: string, opts: { operator: boolean; opsAdmin: boolean }): Promise<TestUser> {
  const sfx = randomBytes(3).toString('hex');
  const email = `${label}.${sfx}@example.test`;
  const password = `Pw-${randomBytes(9).toString('base64url')}`;
  const id = await createUser(admin, { email, displayName: label, password });
  const membershipId = await addMember(admin, { tenantId: platformId, userId: id, roleCodes: ['auditor'] });
  if (opts.operator) await admin.query('SELECT platform_register_operator($1, $2)', [id, opts.opsAdmin]);
  return { id, email, password, membershipId };
}

describe('Central Operations Mode', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let platform: { id: string; slug: string };
  let operator: TestUser;
  let opsAdmin: TestUser;
  let outsider: TestUser; // platform member, not an operator
  let ownerA: string;
  let operatorToken: string;
  let adminToken: string;
  let authorizationA: string;

  const asOperator = (path: string, tenantId: string, token = operatorToken) =>
    h.http().get(path).set(bearer(token)).set('X-Tenant-Id', tenantId);

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'ops');
    platform = await platformTenant(admin);
    operator = await platformUser(admin, platform.id, 'operator', { operator: true, opsAdmin: false });
    opsAdmin = await platformUser(admin, platform.id, 'ops-admin', { operator: true, opsAdmin: true });
    outsider = await platformUser(admin, platform.id, 'outsider', { operator: false, opsAdmin: false });
    h = await createHarness();
    ownerA = (await login(h, world.a.owner, world.a.slug)).accessToken;
    operatorToken = (await login(h, operator, platform.slug)).accessToken;
    adminToken = (await login(h, opsAdmin, platform.slug)).accessToken;

    const grant = await h
      .http()
      .post('/service-authorizations')
      .set(bearer(ownerA))
      .send({ scopes: ['members.read', 'analytics.read', 'audit.read'], validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(), termsVersion: 'mo-2026-11', reason: 'thuê vận hành' }); // a reason is required since 11.B.5 (O-42)
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    authorizationA = grant.body.id;
    const assign = await h
      .http()
      .post('/ops/assignments')
      .set(bearer(adminToken))
      .send({ tenantId: world.a.id, operatorUserId: operator.id, operatorRole: 'ops_auditor', serviceAuthorizationId: authorizationA });
    expect(assign.status, JSON.stringify(assign.body)).toBe(201);
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  it('OPS-10 operators must use 2FA (login forces enrollment)', async () => {
    const r = await h.http().post('/auth/login').send({ email: operator.email, password: operator.password, tenant: platform.slug });
    expect(r.body.status).toBe('mfa_required'); // enrolled during setup by the login helper
    expect(operator.totpSecret).toBeDefined();
  });

  it('OPS-02a an assigned operator sees only that shop, with role ∩ scope permissions; the shop sees it in its audit log', async () => {
    const res = await asOperator('/members', world.a.id);
    expect(res.status).toBe(200);
    expect(res.body.items.every((m: { userId: string }) => m.userId !== operator.id)).toBe(true);
    const ids = res.body.items.map((m: { id: string }) => m.id).sort();
    expect(ids).toEqual([world.a.owner.membershipId, world.a.staff.membershipId, world.a.admin.membershipId].sort());
    const audit = await admin.query(
      "SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'ops.request' AND actor_user_id = $2 ORDER BY seq DESC LIMIT 1",
      [world.a.id, operator.id],
    );
    expect(audit.rows[0]).toMatchObject({ data: { method: 'GET', path: '/api/v1/members', operatorRole: 'ops_auditor' } });
  });

  it('OPS-01 no assignment for shop B → 404 (indistinguishable from a non-existent shop)', async () => {
    expect((await asOperator('/members', world.b.id)).status).toBe(404);
    expect((await asOperator('/members', '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await asOperator('/members', 'not-a-uuid')).status).toBe(404);
  });

  it('OPS-04 actions outside role ∩ scope are refused; owner-level powers are never delegable', async () => {
    // ops_auditor has orders.read but the shop did not grant it → not effective
    const me = await asOperator('/me', world.a.id);
    expect(me.body.permissions).toEqual(['analytics.read', 'audit.read', 'members.read']);
    const put = await h.http().put(`/members/${world.a.staff.membershipId}/roles`).set(bearer(operatorToken)).set('X-Tenant-Id', world.a.id).send({ roles: ['auditor'], reason: 'qua vận hành' }); // refused for the permission, not for a missing reason (11.B.2)
    expect(put.status).toBe(403);
    const grant = await h.http().post('/service-authorizations').set(bearer(ownerA)).send({ scopes: ['members.manage'], validUntil: new Date(Date.now() + 86_400_000).toISOString(), termsVersion: 'x', reason: 'thử phạm vi' });
    expect(grant.status).toBe(400);
    expect(grant.body.code).toBe('SCOPE_NOT_DELEGABLE');
    const viaOperator = await h.http().get('/service-authorizations').set(bearer(operatorToken)).set('X-Tenant-Id', world.a.id);
    expect(viaOperator.status).toBe(403);
  });

  it('APR-08 an operator without the batches.approve scope cannot decide an approval (refused before any lookup)', async () => {
    const r = await h
      .http()
      .post(`/export-versions/${crypto.randomUUID()}/approval-decisions`)
      .set(bearer(operatorToken))
      .set('X-Tenant-Id', world.a.id)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ decision: 'APPROVE_ALL', contentHashSeen: 'a'.repeat(64) });
    expect([r.status, r.body.code]).toEqual([403, 'FORBIDDEN']);
    const me = await asOperator('/me', world.a.id);
    expect(me.body.permissions).not.toContain('batches.approve');
  });

  it('OPS-05/07 the dashboard aggregates only authorized shops and records the read in each of them', async () => {
    const res = await h.http().get('/ops/dashboard/summary').set(bearer(operatorToken));
    expect(res.status).toBe(200);
    const tenants = res.body.items.map((r: { tenantId: string }) => r.tenantId);
    expect(tenants).toContain(world.a.id);
    expect(tenants).not.toContain(world.b.id);
    const shops = await h.http().get('/ops/shops').set(bearer(operatorToken));
    expect(shops.body.items.map((s: { tenantId: string }) => s.tenantId)).not.toContain(world.b.id);
    const reads = await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'ops.dashboard_read' AND actor_user_id = $2", [world.a.id, operator.id]);
    expect(reads.rowCount).toBeGreaterThan(0);
    expect((await h.http().get('/ops/dashboard/summary').set(bearer(ownerA))).body.items).toEqual([]);
  });

  it('OPS-06 base tables never widen to other tenants for the runtime role', async () => {
    const app = new pg.Client({ connectionString: inject('appUrl') });
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.tenant_ids', $3, true)", [
        world.a.id,
        operator.id,
        `{${world.a.id},${world.b.id}}`,
      ]);
      const r = await app.query<{ tenant_id: string }>('SELECT DISTINCT tenant_id FROM tenant_members');
      expect(r.rows.map((x) => x.tenant_id)).toEqual([world.a.id]);
      const auths = await app.query('SELECT 1 FROM service_authorizations WHERE tenant_id = $1', [world.b.id]);
      expect(auths.rowCount).toBe(0);
      await app.query('ROLLBACK');
    } finally {
      await app.end();
    }
  });

  it('OPS-08 platform membership alone (or ops-admin status) grants no shop data access', async () => {
    const outsiderToken = (await login(h, outsider, platform.slug)).accessToken;
    expect((await asOperator('/members', world.a.id, outsiderToken)).status).toBe(404);
    expect((await asOperator('/members', world.a.id, adminToken)).status).toBe(404); // admin is not assigned to A
    // a shop user cannot use X-Tenant-Id either
    const staffB = (await login(h, world.b.staff, world.b.slug)).accessToken;
    expect((await asOperator('/me', world.a.id, staffB)).status).toBe(404);
  });

  it('OPS-09 only an operations admin can assign, and only under an active authorization of that same shop', async () => {
    const body = { tenantId: world.a.id, operatorUserId: opsAdmin.id, operatorRole: 'ops_auditor', serviceAuthorizationId: authorizationA };
    expect((await h.http().post('/ops/assignments').set(bearer(operatorToken)).send(body)).status).toBe(403);
    expect((await h.http().post('/ops/assignments').set(bearer(ownerA)).send(body)).status).toBe(403);
    const foreignAuth = world.bEntities.service_authorization[0]!;
    const cross = await h.http().post('/ops/assignments').set(bearer(adminToken)).send({ ...body, serviceAuthorizationId: foreignAuth });
    expect(cross.status).toBe(404);
    const dup = await h.http().post('/ops/assignments').set(bearer(adminToken)).send({ ...body, operatorUserId: operator.id });
    expect(dup.status).toBe(409);
    const notOperator = await h.http().post('/ops/assignments').set(bearer(adminToken)).send({ ...body, operatorUserId: outsider.id });
    expect(notOperator.status).toBe(400);
  });

  it('OPS-03 an expired authorization cuts access on the next request', async () => {
    const auth2 = await h.http().post('/service-authorizations').set(bearer(ownerA)).send({ scopes: ['members.read'], validUntil: new Date(Date.now() + 86_400_000).toISOString(), termsVersion: 'mo-2026-11', reason: 'thuê vận hành' }); // a reason is required since 11.B.5 (O-42)
    const helper = await platformUser(admin, platform.id, 'temp-operator', { operator: true, opsAdmin: false });
    const helperToken = (await login(h, helper, platform.slug)).accessToken;
    await h.http().post('/ops/assignments').set(bearer(adminToken)).send({ tenantId: world.a.id, operatorUserId: helper.id, operatorRole: 'ops_auditor', serviceAuthorizationId: auth2.body.id });
    expect((await asOperator('/members', world.a.id, helperToken)).status).toBe(200);
    await admin.query("UPDATE service_authorizations SET valid_from = now() - interval '2 days', valid_until = now() - interval '1 second' WHERE id = $1", [auth2.body.id]);
    expect((await asOperator('/members', world.a.id, helperToken)).status).toBe(404);
  });

  it('OPS-02b revocation by the shop owner takes effect immediately and is audited', async () => {
    expect((await asOperator('/members', world.a.id)).status).toBe(200);
    const r = await h.http().post(`/service-authorizations/${authorizationA}/revoke`).set(bearer(ownerA)).send({ reason: 'kết thúc thử nghiệm' });
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('revoked');
    expect((await asOperator('/members', world.a.id)).status).toBe(404);
    const audit = await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'service_authorization.revoked' AND entity_id = $2", [world.a.id, authorizationA]);
    expect(audit.rowCount).toBe(1);
  });
});
