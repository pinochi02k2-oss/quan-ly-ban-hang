import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../src/shared/domain/permissions';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('RBAC and member role management', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rbac');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  // Since 11.B.2 every role change carries a reason (Y-3, ROL-35); ROL-35 itself is in dedicated-roles.test.ts.
  const setRoles = (token: string, membershipId: string, roles: string[]) =>
    h.http().put(`/members/${membershipId}/roles`).set(bearer(token)).send({ roles, reason: 'thay đổi trong test RBAC' });

  it('the code permission list matches the database catalog', async () => {
    const db = (await admin.query<{ code: string }>('SELECT code FROM permissions ORDER BY code')).rows.map((r) => r.code);
    expect([...PERMISSIONS].sort()).toEqual(db);
  });

  it('every tenant gets the full set of system roles on provisioning', async () => {
    const res = await h.http().get('/roles').set(bearer(owner));
    expect(res.body.items.map((r: { code: string }) => r.code)).toEqual(
      // With the dedicated roles, which have no member: the three for the carrier (0042), order_confirmer (0064) and order_change_approver (0065).
      ['auditor', 'carrier_file_submitter', 'carrier_outcome_resolver', 'carrier_reconciliation_resolver', 'customer_service', 'finance_reviewer', 'live_host_assistant', 'order_change_approver', 'order_confirmer', 'order_staff', 'shop_admin', 'shop_manager', 'shop_owner'],
    );
    const shopManager = res.body.items.find((r: { code: string }) => r.code === 'shop_manager');
    expect(shopManager.permissions).toContain('batches.approve');
    const staff = res.body.items.find((r: { code: string }) => r.code === 'order_staff');
    expect(staff.permissions).not.toContain('batches.approve');
    expect(staff.permissions).not.toContain('payments.verify');
  });

  it('owner changes a member\'s roles; the change is audited and published to the outbox', async () => {
    const res = await setRoles(owner, world.a.staff.membershipId, ['order_staff', 'auditor']);
    expect(res.status).toBe(200);
    expect(res.body.roles).toEqual(['auditor', 'order_staff']);
    const audit = await admin.query(
      "SELECT actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND action = 'membership.roles_changed' AND entity_id = $2 ORDER BY seq",
      [world.a.id, world.a.staff.membershipId],
    );
    expect(audit.rows.at(-1)).toMatchObject({ actor_user_id: world.a.owner.id, data: { before: ['order_staff'], after: ['auditor', 'order_staff'] } });
    const ob = await admin.query("SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND topic = 'membership.roles_changed'", [world.a.id]);
    expect(ob.rowCount).toBeGreaterThan(0);
  });

  it('staff without members.manage cannot change roles', async () => {
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const res = await setRoles(staff, world.a.staff.membershipId, ['shop_owner']);
    expect(res.status).toBe(403);
  });

  it('a tenant admin cannot grant the owner role', async () => {
    const tenantAdmin = (await login(h, world.a.admin, world.a.slug)).accessToken;
    expect((await setRoles(tenantAdmin, world.a.staff.membershipId, ['shop_owner'])).status).toBe(403);
    expect((await setRoles(tenantAdmin, world.a.staff.membershipId, ['order_staff'])).status).toBe(200);
  });

  it('the last owner cannot be removed', async () => {
    const res = await setRoles(owner, world.a.owner.membershipId, ['shop_admin']);
    expect(res.status).toBe(409);
    const me = await h.http().get('/me').set(bearer(owner));
    expect(me.body.permissions).toContain('batches.approve');
  });

  it('rejects unknown roles and malformed input', async () => {
    expect((await setRoles(owner, world.a.staff.membershipId, ['god_mode'])).status).toBe(400);
    expect((await h.http().put(`/members/${world.a.staff.membershipId}/roles`).set(bearer(owner)).send({ roles: 'x' })).status).toBe(400);
    expect((await h.http().get('/members/not-a-uuid').set(bearer(owner))).status).toBe(400);
  });

  it('audit log is readable and verifiable through the API', async () => {
    const list = await h.http().get('/audit-logs?limit=5').set(bearer(owner));
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThan(0);
    const v = await h.http().get('/audit-logs/verify').set(bearer(owner));
    expect(v.body).toMatchObject({ ok: true, firstBadSeq: null });
  });
});
