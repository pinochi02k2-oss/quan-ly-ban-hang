import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MarkStaleVersions } from '../src/modules/exports/application/versions';
import { DEDICATED_ROLES } from '../src/modules/identity/domain/dedicated-roles';
import { createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { insertCarrierRow } from './support/carrier-rows';
import { addressOnEveryOrder, approveAll, pendingScenario } from './support/flows';
import { adminPool, appPool, bearer, createHarness, login, type Harness } from './support/harness';
import { lockProbe } from './support/locks';
import { platformTenant, platformUser } from './support/operator';
import { openShop } from './support/shop';
import { addShopMember, type TestUser } from './support/world';

const ROLE = 'order_confirmer';
/** A carrier role that forces a second factor: whoever has it without one is left with a restricted session. */
const CARRIER = 'carrier_file_submitter';
/** The ordinary roles that may change orders (`orders.manage`), and the others. */
const MAY_CHANGE = ['customer_service', 'order_staff', 'shop_admin', 'shop_manager', 'shop_owner'];
const MAY_NOT_CHANGE = ['auditor', 'finance_reviewer', 'live_host_assistant'];

/**
 * Step 5 of 11.D (ADR-016 §3.1 D1.6 point 8 and §3.6; X-1, Y-4, T-1, W-3, W-4, Z-3 to Z-5; migration 0064): an order is confirmed by hand
 * only by a member to whom the shop owner gave the role `order_confirmer` and who may change orders at that moment. How the role reaches
 * the shops that exist already: migration-0064.test.ts. What all dedicated roles have in common: dedicated-roles.test.ts.
 */
describe('confirming an order by hand needs a role of its own (11.D step 5)', { timeout: 60_000 }, () => {
  type Member = TestUser & { token: string };
  let admin: pg.Pool;
  let h: Harness;
  let x: Awaited<ReturnType<typeof openShop>>;
  let goods: { customerId: string; variantId: string };
  /** A member of the shop for each ordinary role, without any other role. */
  const people = {} as Record<string, Member>;

  const join = async (name: string, roles: string[]): Promise<Member> => {
    const user = await addShopMember(admin, x.a.id, name, roles);
    return { ...user, token: (await login(h, user, x.a.slug)).accessToken };
  };
  /** A member who may confirm by hand. */
  const confirmer = async (name: string, roles = ['order_staff']) => {
    const m = await join(name, roles);
    expect(await grant(x.owner, m.membershipId)).toBe('200');
    return m;
  };

  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openShop(h, admin, 'cnfr');
    for (const role of [...MAY_CHANGE, ...MAY_NOT_CHANGE]) if (role !== 'shop_owner') people[role] = await join(role.replaceAll('_', '-'), [role]);
    people.shop_owner = { ...x.a.owner, token: x.owner };
    const customerId = (await x.created('/customers', { displayName: 'Chị Mai', phone: '0911222333' })).id;
    await x.created(`/customers/${customerId}/addresses`, { recipientName: 'Chị Mai', phone: '0911222333', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' });
    const { variants } = await x.created<{ id: string; variants: { id: string }[] }>('/products', { name: 'Áo', variants: [{ sku: `AO-${randomUUID().slice(0, 8)}`, price: '150000', sellableQty: 500 }] });
    goods = { customerId, variantId: variants[0]!.id };
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** Status and code of a refusal, status alone of the rest. */
  const answer = (r: { status: number; body: { code?: string } }) => (r.body.code ? `${r.status} ${r.body.code}` : `${r.status}`);
  const send = async (token: string, method: 'post' | 'put' | 'patch', path: string, body: object = {}, headers: Record<string, string> = {}) =>
    answer(await h.http()[method](path).set(bearer(token)).set('Idempotency-Key', randomUUID()).set(headers).send(body));
  const grant = (token: string, membershipId: string, role = ROLE) => send(token, 'post', `/members/${membershipId}/dedicated-roles/grant`, { role, reason: 'phụ trách xác nhận đơn' });
  const revoke = (token: string, membershipId: string) => send(token, 'post', `/members/${membershipId}/dedicated-roles/revoke`, { role: ROLE, reason: 'đổi nhiệm vụ' });
  const giveUp = (token: string, body: object = { role: ROLE, reason: 'không còn phụ trách' }) => send(token, 'post', '/me/dedicated-roles/revoke', body);
  const setRoles = (membershipId: string, roles: string[]) => send(x.owner, 'put', `/members/${membershipId}/roles`, { roles, reason: 'đổi vai trò' });
  const rolesOf = async (membershipId: string) =>
    (await admin.query<{ code: string }>('SELECT r.code FROM tenant_member_roles m JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id WHERE m.membership_id = $1 ORDER BY r.code', [membershipId])).rows.map((r) => r.code);
  /** The database itself: `by` puts the role on a member, past the application. */
  const insertRole = async (by: TestUser, to: TestUser) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [x.a.id, by.id]);
      await c.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id, granted_by) SELECT $1, $2, id, $3 FROM roles WHERE tenant_id = $1 AND code = $4', [x.a.id, to.membershipId, by.id, ROLE]);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  };

  /** An order that nothing stands in the way of: a draft with an address and a line in stock. */
  const draft = async (token = x.owner) => (await x.created('/orders', { customerId: goods.customerId, items: [{ variantId: goods.variantId, quantity: 1 }] }, token)).id;
  const order = async (id: string) => (await admin.query<{ status: string; version: number; content: number }>('SELECT status, version, content_version AS content FROM orders WHERE id = $1', [id])).rows[0]!;
  const confirm = async (id: string, token: string, headers: Record<string, string> = {}) => send(token, 'post', `/orders/${id}/confirm`, {}, { 'If-Match': `"${(await order(id))?.version ?? 1}"`, ...headers });
  const DRAFT = { status: 'DRAFT', version: 1, content: 1 };
  const CONFIRMED = { status: 'CONFIRMED', version: 2, content: 1 };
  /** Everything that was written about confirming an order, in whatever shop. */
  const written = async (id: string) => ({
    refused: (
      await admin.query<{ by: string; reason: string; kind: string }>(
        "SELECT actor_user_id AS by, data->>'reason' AS reason, data->>'actorKind' AS kind FROM audit_logs WHERE action = 'order.confirm_refused' AND entity_type = 'order' AND entity_id = $1 ORDER BY seq",
        [id],
      )
    ).rows,
    confirmed: (await admin.query<{ by: string; data: object }>("SELECT actor_user_id AS by, data - '_trace' AS data FROM audit_logs WHERE action = 'order.confirmed' AND entity_type = 'order' AND entity_id = $1 ORDER BY seq", [id])).rows,
    events: (await admin.query<{ payload: object }>("SELECT payload FROM outbox_events WHERE topic = 'order.confirmed' AND payload->>'orderId' = $1", [id])).rows.map((r) => r.payload),
  });
  const refusedOnly = (...refused: { by: string; reason: string; kind?: string }[]) => ({ refused: refused.map((r) => ({ kind: 'user', ...r })), confirmed: [], events: [] });

  it('ROL-30 / ROL-39 every shop has the role, with its one permission and without a member; no other role and no template has the permission, and it asks for no second factor', async () => {
    const mine = await admin.query(
      `SELECT r.is_system AS system, (SELECT array_agg(p.permission_code) FROM role_permissions p WHERE p.tenant_id = r.tenant_id AND p.role_id = r.id) AS permissions,
              (SELECT count(*)::int FROM tenant_member_roles m WHERE m.tenant_id = r.tenant_id AND m.role_id = r.id) AS members
         FROM roles r WHERE r.tenant_id = $1 AND r.code = $2`,
      [x.a.id, ROLE],
    );
    expect(mine.rows).toEqual([{ system: true, permissions: ['orders.confirm'], members: 0 }]);
    const holders = await admin.query<{ code: string }>("SELECT DISTINCT r.code FROM role_permissions p JOIN roles r ON r.tenant_id = p.tenant_id AND r.id = p.role_id WHERE p.permission_code = 'orders.confirm'");
    const templates = await admin.query<{ code: string }>("SELECT role_code AS code FROM system_role_template_permissions WHERE permission_code = 'orders.confirm'");
    expect([holders.rows, templates.rows]).toEqual([[{ code: ROLE }], [{ code: ROLE }]]);
    expect((await admin.query("SELECT is_privileged AS p FROM permissions WHERE code = 'orders.confirm'")).rows).toEqual([{ p: false }]);
  });

  it('CNF-09 / ROL-30 without the role nobody confirms by hand, not even the owner: refused, written down with who tried, and the order stays as it is', async () => {
    const id = await draft();
    const all = [...MAY_CHANGE, ...MAY_NOT_CHANGE].map((role) => people[role]!);
    for (const m of all) expect(await confirm(id, m.token), m.email).toBe('403 CONFIRMER_ROLE_MISSING');
    expect(await order(id)).toEqual(DRAFT);
    expect(await written(id)).toEqual(refusedOnly(...all.map((m) => ({ by: m.id, reason: 'CONFIRMER_ROLE_MISSING' }))));
    expect((await admin.query('SELECT ok FROM audit_verify_chain($1)', [x.a.id])).rows).toEqual([{ ok: true }]);
  });

  it('an order of another shop and one that does not exist are not found, with the role and without it, and nothing is written about them', async () => {
    const may = await confirmer('knows-ids');
    for (const id of [x.others.order[0]!, randomUUID()]) {
      const before = await order(id);
      for (const token of [may.token, people.order_staff!.token, people.auditor!.token]) expect(await confirm(id, token)).toBe('404 NOT_FOUND');
      expect([await order(id), await written(id)]).toEqual([before, refusedOnly()]);
    }
  });

  describe('who gives the role to whom (ROL-31)', () => {
    it('it goes to the ordinary roles that may change orders, and to no other: in the application, in its copy of the rules and in the database', async () => {
      const holders = await admin.query<{ code: string }>("SELECT role_code AS code FROM system_role_template_permissions WHERE permission_code = 'orders.manage' ORDER BY role_code");
      expect(holders.rows.map((r) => r.code)).toEqual(MAY_CHANGE);
      expect([...DEDICATED_ROLES.find((r) => r.code === ROLE)!.eligibleRoles].sort()).toEqual(MAY_CHANGE);
      for (const role of MAY_CHANGE) {
        const m = await join(`gets-${role.replaceAll('_', '-')}`, [role]);
        expect(await grant(x.owner, m.membershipId), role).toBe('200');
        expect(await rolesOf(m.membershipId)).toEqual([ROLE, role].sort());
        const id = await draft();
        expect([await confirm(id, m.token), await order(id)], role).toEqual(['200', CONFIRMED]);
      }
      for (const role of MAY_NOT_CHANGE) {
        expect(await grant(x.owner, people[role]!.membershipId), role).toBe('409 RECIPIENT_NOT_ELIGIBLE');
        await expect(insertRole(x.a.owner, people[role]!), role).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/not eligible/) as string });
      }
    });

    it('only an owner gives and takes it, nobody gives it to themselves, and the list of the ordinary roles neither adds nor removes it', async () => {
      const m = await join('waits', ['order_staff']);
      expect(await grant(people.shop_admin!.token, m.membershipId)).toBe('403 GRANTOR_NOT_OWNER');
      expect(await grant(people.shop_manager!.token, m.membershipId)).toBe('403 FORBIDDEN');
      await expect(insertRole(people.shop_admin!, m)).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/only a shop_owner/) as string });
      expect(await grant(x.owner, x.a.owner.membershipId)).toBe('403 SELF_GRANT_NOT_ALLOWED');
      await expect(insertRole(x.a.owner, x.a.owner)).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/oneself/) as string });
      expect(await setRoles(m.membershipId, ['order_staff', ROLE])).toBe('400 DEDICATED_ROLE_NOT_SETTABLE');
      expect(await rolesOf(m.membershipId)).toEqual(['order_staff']);

      expect(await grant(x.owner, m.membershipId)).toBe('200');
      expect(await setRoles(m.membershipId, ['customer_service'])).toBe('200');
      expect(await rolesOf(m.membershipId)).toEqual(['customer_service', ROLE]);
      expect(await revoke(people.shop_admin!.token, m.membershipId)).toBe('403 GRANTOR_NOT_OWNER');
      expect(await revoke(x.owner, m.membershipId)).toBe('200');
      const id = await draft();
      expect([await confirm(id, m.token), await order(id)]).toEqual(['403 CONFIRMER_ROLE_MISSING', DRAFT]);
    });

    it('it can be held next to a carrier role, which is of another group; the rules on both stay in the database', async () => {
      const m = await join('two-duties', ['shop_manager']);
      for (const role of ['carrier_outcome_resolver', ROLE]) expect(await grant(x.owner, m.membershipId, role), role).toBe('200');
      expect(await rolesOf(m.membershipId)).toEqual(['carrier_outcome_resolver', ROLE, 'shop_manager']);
      const role = async (code: string) => (await admin.query<{ id: string }>('SELECT id FROM roles WHERE tenant_id = $1 AND code = $2', [x.a.id, code])).rows[0]!.id;
      const add = async (code: string, permission: string) => admin.query('INSERT INTO role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)', [x.a.id, await role(code), permission]);
      await expect(add('order_staff', 'orders.confirm')).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/A-2/) as string });
      await expect(add(ROLE, 'shipments.dispatch')).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/A-1/) as string });
      await expect(admin.query('DELETE FROM roles WHERE id = $1', [await role(ROLE)])).rejects.toMatchObject({ code: '23000' });
    });
  });

  describe('what the role allows (CNF-09, ROL-34, ROL-39)', () => {
    it('it adds one permission and no second factor; a decision, a dispatch and the start of a File B stay refused', async () => {
      const m = await join('only-confirms', ['order_staff']);
      const me = async () => (await h.http().get('/me').set(bearer(m.token))).body as { permissions: string[]; scope: string };
      const before = await me();
      expect(await grant(x.owner, m.membershipId)).toBe('200');
      expect(await me()).toEqual({ ...before, permissions: [...before.permissions, 'orders.confirm'].sort() });
      expect(before.scope).toBe('full');
      const { versionId } = await pendingScenario(h, admin, x.seller);
      const refused = [
        ['approval-decisions', { decision: 'APPROVE_ALL', contentHashSeen: await x.hashOf(versionId) }],
        ['dispatch', { shippingAccountId: x.account.id }],
        ['file-b-start', { challengeId: randomUUID(), code: '000000', shippingAccountId: x.account.id }],
      ] as const;
      for (const [action, body] of refused) expect(await send(m.token, 'post', `/export-versions/${versionId}/${action}`, body), action).toBe('403 FORBIDDEN');
    });

    it('whoever made and changed the order may confirm it as well', async () => {
      const m = await confirmer('does-it-all');
      const id = await draft(m.token);
      expect(await send(m.token, 'patch', `/orders/${id}`, { notes: 'Giao buổi sáng' }, { 'If-Match': '"1"' })).toBe('200');
      expect([await confirm(id, m.token), await order(id)]).toEqual(['200', { status: 'CONFIRMED', version: 3, content: 2 }]);
      expect(await written(id)).toEqual({ refused: [], confirmed: [{ by: m.id, data: {} }], events: [{ orderId: id, version: 3 }] });
    });

    it('a version that waits for its decision stays as it is, and the order that was confirmed is not sent without an approval', async () => {
      const m = await confirmer('before-approval');
      const s = await pendingScenario(h, admin, x.seller);
      const before = await order(s.orders.paid);
      expect(await confirm(s.orders.paid, m.token)).toBe('200');
      expect(await order(s.orders.paid)).toEqual({ ...before, status: 'CONFIRMED', version: before.version + 1 });
      expect(await h.app.get(MarkStaleVersions).execute(x.actor, { orderId: s.orders.paid }, 'order changed')).toEqual({ stale: 0, regenerated: 0 });
      // The version is approved without this order.
      const [approve] = (await admin.query<{ id: string }>('SELECT id FROM order_export_items WHERE version_id = $1 AND order_id = $2', [s.versionId, s.orders.deposit])).rows;
      const d = await x.decide(s.versionId, await x.hashOf(s.versionId), { decision: 'APPROVE_SELECTED', approveItemIds: [approve!.id], rejectItems: [] });
      const item = d.body.items.find((i) => i.orderId === s.orders.paid)!;
      expect([d.status, item.outcome]).toEqual([201, 'REJECTED']);
      const calls = x.calls();
      expect(await x.submit(item.id)).toEqual({ outcome: 'REFUSED', reason: 'ITEM_NOT_APPROVED' });
      expect(x.calls()).toEqual(calls);
      await expect(insertCarrierRow(admin, { versionId: s.versionId, approvalItemId: item.id, staffId: x.a.staff.id, accountId: x.account.id }, 'REQUESTING')).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/DB-4/) as string });
    });
  });

  it.each([
    ['another ordinary role, which may only read', ['auditor']],
    ['no ordinary role at all', []],
  ])('ROL-38 (W-4) who has %s may no longer confirm: refused and written down, the role stays, and it works again once the member may change orders', async (what, roles) => {
    const m = await confirmer(`moves-${roles[0] ?? 'nowhere'}`);
    const [first, second] = [await draft(), await draft()];
    expect(await confirm(first, m.token), what).toBe('200');
    expect(await setRoles(m.membershipId, roles)).toBe('200');
    expect(await confirm(second, m.token)).toBe('403 CONFIRMER_NOT_ELIGIBLE');
    expect([await order(second), await written(second)]).toEqual([DRAFT, refusedOnly({ by: m.id, reason: 'CONFIRMER_NOT_ELIGIBLE' })]);
    expect(await rolesOf(m.membershipId)).toEqual([...roles, ROLE].sort());
    expect(await setRoles(m.membershipId, ['order_staff'])).toBe('200');
    expect([await confirm(second, m.token), await order(second)]).toEqual(['200', CONFIRMED]);
  });

  describe('giving up the role oneself (ROL-32)', () => {
    /** How the member's own revocations were written down. */
    const givenUp = async (m: Member) =>
      (await admin.query<{ by: string; data: object }>("SELECT actor_user_id AS by, data - '_trace' AS data FROM audit_logs WHERE tenant_id = $1 AND action = 'membership.role_revoked' AND entity_id = $2 ORDER BY seq", [x.a.id, m.membershipId])).rows;

    it('a member does it with their own session and a reason, waits for whoever holds the lock on the roles, and cannot take it back', async () => {
      const m = await confirmer('gives-up');
      expect(await giveUp(m.token, { role: ROLE })).toBe('400 VALIDATION_FAILED');
      expect(await send('', 'post', '/me/dedicated-roles/revoke', { role: ROLE, reason: 'không còn phụ trách' })).toMatch(/^401/);
      const tx = await admin.connect();
      let pending!: Promise<string>;
      try {
        await tx.query('BEGIN');
        const { pid } = (await tx.query<{ pid: number }>("SELECT pg_backend_pid() AS pid, pg_advisory_xact_lock_shared(hashtextextended('roles:' || $1, 0))", [x.a.id])).rows[0]!;
        pending = giveUp(m.token);
        await lockProbe(admin).waitsFor(pid);
        expect(await rolesOf(m.membershipId)).toEqual([ROLE, 'order_staff']);
      } finally {
        await tx.query('COMMIT');
        tx.release();
      }
      expect(await pending).toBe('200');
      expect(await rolesOf(m.membershipId)).toEqual(['order_staff']);
      expect(await givenUp(m)).toEqual([{ by: m.id, data: { kind: 'SELF_REVOKE', role: ROLE, recipientUserId: m.id, before: [ROLE, 'order_staff'], after: ['order_staff'], reason: 'không còn phụ trách' } }]);
      expect(await grant(m.token, m.membershipId)).toBe('403 FORBIDDEN');
      await expect(insertRole(m, m)).rejects.toMatchObject({ code: '23000' });
      const id = await draft();
      expect([await confirm(id, m.token), await order(id)]).toEqual(['403 CONFIRMER_ROLE_MISSING', DRAFT]);
    });

    it('also with the restricted session of somebody whose other role asks for a second factor they do not have; that session does nothing else', async () => {
      const m = await confirmer('no-second-factor');
      expect(await grant(x.owner, m.membershipId, CARRIER)).toBe('200');
      const id = await draft();
      expect(await confirm(id, m.token)).toBe('403 MFA_ENROLLMENT_REQUIRED');
      expect(await grant(m.token, people.order_staff!.membershipId)).toBe('403 MFA_ENROLLMENT_REQUIRED');
      expect(await revoke(m.token, m.membershipId)).toBe('403 MFA_ENROLLMENT_REQUIRED');
      expect(await giveUp(m.token)).toBe('200');
      expect(await rolesOf(m.membershipId)).toEqual([CARRIER, 'order_staff']);
      expect(await givenUp(m)).toMatchObject([{ by: m.id, data: { kind: 'SELF_REVOKE', role: ROLE } }]);
      expect([await order(id), await written(id)]).toEqual([DRAFT, refusedOnly()]);
    });
  });

  it('ROL-33 an operator who may change orders neither gets the role nor confirms by hand; the permission cannot be delegated', async () => {
    const platform = await platformTenant(admin);
    const [operator, opsAdmin] = [await platformUser(admin, platform.id, 'cnf-operator', { operator: true, opsAdmin: false }), await platformUser(admin, platform.id, 'cnf-ops-admin', { operator: true, opsAdmin: true })];
    const [operatorToken, adminToken] = [(await login(h, operator, platform.slug)).accessToken, (await login(h, opsAdmin, platform.slug)).accessToken];
    const authorize = (scopes: string[]) => h.http().post('/service-authorizations').set(bearer(x.owner)).send({ scopes, validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(), termsVersion: 'mo-2026-12', reason: 'thuê xử lý đơn' });
    expect(answer(await authorize(['orders.read', 'orders.confirm']))).toBe('400 SCOPE_NOT_DELEGABLE');
    const authorization = await authorize(['orders.read', 'orders.manage']);
    expect(answer(authorization)).toBe('201');
    expect(await send(adminToken, 'post', '/ops/assignments', { tenantId: x.a.id, operatorUserId: operator.id, operatorRole: 'ops_order_staff', serviceAuthorizationId: (authorization.body as { id: string }).id })).toBe('201');

    const id = await draft();
    const inShop = { 'X-Tenant-Id': x.a.id };
    expect(await send(operatorToken, 'patch', `/orders/${id}`, { notes: 'Giao buổi sáng' }, { ...inShop, 'If-Match': '"1"' })).toBe('200');
    expect(await confirm(id, operatorToken, inShop)).toBe('403 OPERATOR_NOT_ALLOWED');
    expect(await order(id)).toEqual({ status: 'DRAFT', version: 2, content: 2 });
    expect(await written(id)).toEqual(refusedOnly({ by: operator.id, reason: 'OPERATOR_NOT_ALLOWED', kind: 'operator' }));
    expect(await grant(x.owner, operator.membershipId)).toBe('404 NOT_FOUND');

    await expect(admin.query("INSERT INTO operator_role_permissions (role_code, permission_code) VALUES ('ops_order_staff', 'orders.confirm')")).rejects.toMatchObject({ code: '23503' });
    await expect(
      admin.query("INSERT INTO service_authorizations (tenant_id, scopes, valid_until, terms_version, granted_by) VALUES ($1, '{orders.confirm}', now() + interval '1 day', 't', $2)", [x.a.id, x.a.owner.id]),
    ).rejects.toMatchObject({ code: '23514' });
    const app = appPool();
    await expect(app.query("INSERT INTO delegable_scopes (permission_code) VALUES ('orders.confirm')")).rejects.toMatchObject({ code: '42501' });
    await app.end();
  });

  it('ROL-37 / CNF-25 a shop with one person: they cannot give themselves the role, so they never confirm by hand, but approving a version still confirms its orders', async () => {
    const [email, password, slug] = [`solo.${randomUUID()}@example.test`, `Pw-${randomUUID()}`, `solo-${randomUUID().slice(0, 8)}`];
    const id = await createUser(admin, { email, displayName: 'Một mình', password });
    const tenantId = await provisionTenant(admin, { slug, name: 'Shop một người', ownerUserId: id });
    const membershipId = (await admin.query<{ id: string }>('SELECT id FROM tenant_members WHERE tenant_id = $1', [tenantId])).rows[0]!.id;
    const token = (await login(h, { id, email, password, membershipId }, slug)).accessToken;
    expect(await grant(token, membershipId)).toBe('403 SELF_GRANT_NOT_ALLOWED');
    expect(await send(token, 'put', `/members/${membershipId}/roles`, { roles: ['shop_owner', ROLE], reason: 'tự làm' })).toBe('400 DEDICATED_ROLE_NOT_SETTABLE');

    const socialAccountId = (await x.created('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' }, token)).id;
    const s = await pendingScenario(h, admin, { tenantId, owner: token, staff: token, socialAccountId, beforeEnd: addressOnEveryOrder(h, admin, token) });
    const waits = await order(s.orders.unpaid);
    expect(await confirm(s.orders.unpaid, token)).toBe('403 CONFIRMER_ROLE_MISSING');
    expect(await order(s.orders.unpaid)).toEqual({ ...waits, status: 'DRAFT' });
    const d = await approveAll(h, token, s.versionId);
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(await order(s.orders.unpaid)).toEqual({ ...waits, status: 'CONFIRMED', version: waits.version + 1 });
    expect(await written(s.orders.unpaid)).toMatchObject({ refused: [{ by: id }], confirmed: [{ by: id, data: { source: 'approval' } }], events: [{ source: 'approval' }] });
  });
});
