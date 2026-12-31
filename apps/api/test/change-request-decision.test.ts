import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CatalogRepository } from '../src/modules/catalog/application/ports';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { MarkStaleVersions } from '../src/modules/exports/application/versions';
import { DEDICATED_ROLES } from '../src/modules/identity/domain/dedicated-roles';
import { CheckPostSubmissionChange } from '../src/modules/shipping/application/tracking';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { insertCarrierRow } from './support/carrier-rows';
import { APPROVER, NOTES, answer, openChangeShop, type ChangeShop, type Member } from './support/changes';
import { addressOnEveryOrder, approveAll, approvedScenario } from './support/flows';
import { adminPool, appPool, bearer, createHarness, login, type Harness } from './support/harness';
import { lockProbe } from './support/locks';
import { platformTenant, platformUser } from './support/operator';
import { expectNotInAuditLog } from './support/typed-texts';
import { addShopMember, type TestUser } from './support/world';

/** The ordinary roles that can hold the new one, and the others. */
const MAY_HOLD = ['shop_manager', 'shop_owner'];
const MAY_NOT_HOLD = ['auditor', 'customer_service', 'finance_reviewer', 'live_host_assistant', 'order_staff', 'shop_admin'];

/**
 * Step E1 of 11.E: a change of an order that a carrier has is decided by a second person with the role `order_change_approver`, and an
 * approval changes the order in the same moment (ADR-016 §3.3 point 6, §3.6: X-1, Y-4, Z-3 to Z-5, W-3, W-4, and §3.10: 11.E-B3, B8 to
 * B10). How the role reaches the shops that exist already: migration-0065.test.ts. Asking: change-requests.test.ts.
 */
describe('deciding about a change of an order that a carrier has', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;

  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'chdc');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const rolesOf = async (membershipId: string) =>
    (await admin.query<{ code: string }>('SELECT r.code FROM tenant_member_roles m JOIN roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id WHERE m.membership_id = $1 ORDER BY r.code', [membershipId])).rows.map((r) => r.code);
  const send = async (token: string, method: 'post' | 'put', path: string, body: object, headers: Record<string, string> = {}) => answer(await h.http()[method](path).set(bearer(token)).set(headers).send(body));
  /** The refused decisions about an order, as they were written down. */
  const refusals = async (orderId: string): Promise<{ by: string | null; reason?: unknown }[]> => (await x.auditOf(orderId)).filter((a) => a.action === 'order.change_decision_refused').map((a) => ({ by: a.by, ...a.data }));
  /** An order at the carrier with a request about its notes. */
  const requested = async () => {
    const o = await x.sent();
    return { ...o, request: await x.asked(o.id, { notes: 'Giao buổi tối' }) };
  };

  describe('the role', () => {
    it('ROL-30 / ROL-39 every shop has it, with its one permission and without a member; no other role and no template has the permission, and it asks for a second factor', async () => {
      const shops = await admin.query(
        `SELECT DISTINCT r.is_system AS system, (SELECT array_agg(p.permission_code) FROM role_permissions p WHERE p.tenant_id = r.tenant_id AND p.role_id = r.id) AS permissions
           FROM tenants t LEFT JOIN roles r ON r.tenant_id = t.id AND r.code = $1`,
        [APPROVER],
      );
      expect(shops.rows).toEqual([{ system: true, permissions: ['orders.change_request.approve'] }]);
      const fresh = await provisionTenant(admin, { slug: `chnew-${randomUUID().slice(0, 8)}`, name: 'Shop mới', ownerUserId: x.a.owner.id });
      expect((await admin.query('SELECT 1 FROM tenant_member_roles m JOIN roles r ON r.id = m.role_id WHERE r.tenant_id = $1 AND r.code = $2', [fresh, APPROVER])).rowCount).toBe(0);
      const holders = await admin.query("SELECT DISTINCT r.code FROM role_permissions p JOIN roles r ON r.tenant_id = p.tenant_id AND r.id = p.role_id WHERE p.permission_code = 'orders.change_request.approve'");
      const templates = await admin.query("SELECT role_code AS code FROM system_role_template_permissions WHERE permission_code = 'orders.change_request.approve'");
      expect([holders.rows, templates.rows]).toEqual([[{ code: APPROVER }], [{ code: APPROVER }]]);
      expect((await admin.query("SELECT is_privileged AS p FROM permissions WHERE code = 'orders.change_request.approve'")).rows).toEqual([{ p: true }]);
    });

    it('ROL-31 only an owner gives it, to an owner or a manager, and nobody to themselves: in the application, in its copy of the rules and in the database', async () => {
      const insertRole = async (by: TestUser, to: TestUser) => {
        const c = await admin.connect();
        try {
          await c.query('BEGIN');
          await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [x.a.id, by.id]);
          await c.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id, granted_by) SELECT $1, $2, id, $3 FROM roles WHERE tenant_id = $1 AND code = $4', [x.a.id, to.membershipId, by.id, APPROVER]);
        } finally {
          await c.query('ROLLBACK');
          c.release();
        }
      };
      expect([...DEDICATED_ROLES.find((r) => r.code === APPROVER)!.eligibleRoles].sort()).toEqual(MAY_HOLD);
      for (const role of MAY_HOLD) expect(answer(await x.grant((await x.join(`may-${role}`, [role])).membershipId)), role).toBe('200');
      for (const role of MAY_NOT_HOLD) {
        const m = await x.join(`may-not-${role}`, [role]);
        expect(answer(await x.grant(m.membershipId)), role).toBe('409 RECIPIENT_NOT_ELIGIBLE');
        await expect(insertRole(x.a.owner, m), role).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/not eligible/) as string });
      }
      const m = await x.join('waits', ['shop_manager']);
      expect(answer(await x.grant(m.membershipId, APPROVER, (await login(h, x.a.admin, x.a.slug)).accessToken))).toBe('403 GRANTOR_NOT_OWNER');
      await expect(insertRole(x.a.admin, m)).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/only a shop_owner/) as string });
      expect(answer(await x.grant(x.a.owner.membershipId))).toBe('403 SELF_GRANT_NOT_ALLOWED');
      await expect(insertRole(x.a.owner, x.a.owner)).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/oneself/) as string });
      expect(await send(x.owner, 'put', `/members/${m.membershipId}/roles`, { roles: ['shop_manager', APPROVER], reason: 'đổi vai trò' })).toBe('400 DEDICATED_ROLE_NOT_SETTABLE');
      expect(await rolesOf(m.membershipId)).toEqual(['shop_manager']);
      // It is a duty of its own: whoever holds a carrier role, or the one for confirming by hand, can have it too.
      const several = await x.join('several', ['shop_manager'], ['carrier_outcome_resolver', 'order_confirmer', APPROVER]);
      expect(await rolesOf(several.membershipId)).toEqual(['carrier_outcome_resolver', APPROVER, 'order_confirmer', 'shop_manager']);
    });

    it('ROL-32 a member gives it up with the restricted session of somebody without a second factor; that session decides nothing', async () => {
      const m = await addShopMember(admin, x.a.id, 'gives-up', ['shop_manager']);
      expect(answer(await x.grant(m.membershipId))).toBe('200');
      const first = (await h.http().post('/auth/login').send({ email: m.email, password: m.password, tenant: x.a.slug })).body as { status: string; accessToken: string };
      expect(first.status).toBe('mfa_enrollment_required');
      const { request, id } = await requested();
      expect(answer(await x.decide(request, { decision: 'APPROVE' }, first.accessToken))).toBe('403 MFA_ENROLLMENT_REQUIRED');
      expect(await send(first.accessToken, 'post', '/me/dedicated-roles/revoke', { role: APPROVER, reason: 'không còn phụ trách' })).toBe('200');
      expect(await rolesOf(m.membershipId)).toEqual(['shop_manager']);
      const { accessToken } = await login(h, m, x.a.slug);
      expect(answer(await x.decide(request, { decision: 'APPROVE' }, accessToken))).toBe('403 APPROVER_ROLE_MISSING');
      expect(await refusals(id)).toEqual([{ by: m.id, changeRequestId: request, decision: 'APPROVE', reason: 'APPROVER_ROLE_MISSING', actorKind: 'user' }]);
    });
  });

  describe('who decides', () => {
    it('CHG-03 / ROL-31 without the role nobody does, not even the owner; every try is written down and changes nothing', async () => {
      const { request, id } = await requested();
      const order = await x.orderNow(id);
      const tries: [string, Member | { id: string; token: string }][] = [['owner', { id: x.a.owner.id, token: x.owner }]];
      for (const role of ['shop_manager', ...MAY_NOT_HOLD]) tries.push([role, await x.join(`tries-${role}`, [role])]);
      for (const decision of ['APPROVE', 'REJECT'] as const)
        for (const [role, m] of tries) expect(answer(await x.decide(request, { decision, note: 'thử' }, m.token)), `${role} ${decision}`).toBe('403 APPROVER_ROLE_MISSING');
      expect(await refusals(id)).toEqual(['APPROVE', 'REJECT'].flatMap((decision) => tries.map(([, m]) => ({ by: m.id, changeRequestId: request, decision, reason: 'APPROVER_ROLE_MISSING', actorKind: 'user' }))));
      expect([await x.orderNow(id), (await x.requestRow(request)).status]).toEqual([order, 'REQUESTED']);
    });

    it('CHG-02 / ROL-34 not the person who asked, with the role as well: neither yes nor no; they take it back instead', async () => {
      const o = await x.sent();
      const own = (await x.ask(o.id, { notes: 'Giao buổi tối' }, x.approver.token)).body.id;
      for (const decision of ['APPROVE', 'REJECT']) expect(answer(await x.decide(own, { decision, note: 'tự duyệt' }))).toBe('403 SEPARATION_OF_DUTIES');
      expect((await refusals(o.id)).map((r) => r.reason)).toEqual(['SEPARATION_OF_DUTIES', 'SEPARATION_OF_DUTIES']);
      expect(answer(await x.withdraw(own, x.approver.token))).toBe('200');
    });

    it('ROL-38 (W-4) who is neither owner nor manager any more is refused and keeps the role; it works again when they are', async () => {
      const m = await x.join('moves', ['shop_manager'], [APPROVER]);
      const { request, id } = await requested();
      const setRoles = (roles: string[]) => send(x.owner, 'put', `/members/${m.membershipId}/roles`, { roles, reason: 'đổi việc' });
      for (const roles of [['shop_admin', 'order_staff'], ['auditor']]) {
        expect(await setRoles(roles)).toBe('200');
        expect(answer(await x.decide(request, { decision: 'APPROVE' }, m.token)), roles[0]).toBe('403 APPROVER_NOT_ELIGIBLE');
      }
      // Without any ordinary role the route itself is closed: nothing can be read.
      expect(await setRoles([])).toBe('200');
      expect(answer(await x.decide(request, { decision: 'APPROVE' }, m.token))).toBe('403 FORBIDDEN');
      expect((await refusals(id)).map((r) => [r.by, r.reason])).toEqual([[m.id, 'APPROVER_NOT_ELIGIBLE'], [m.id, 'APPROVER_NOT_ELIGIBLE']]);
      expect(await rolesOf(m.membershipId)).toEqual([APPROVER]);
      expect(await setRoles(['shop_owner'])).toBe('200');
      expect(answer(await x.decide(request, { decision: 'APPROVE' }, m.token))).toBe('200');
    });

    it('ROL-33 an operator who may change orders neither gets the role nor decides; the permission cannot be delegated', async () => {
      const platform = await platformTenant(admin);
      const [operator, opsAdmin] = [await platformUser(admin, platform.id, 'chd-operator', { operator: true, opsAdmin: false }), await platformUser(admin, platform.id, 'chd-ops-admin', { operator: true, opsAdmin: true })];
      const [token, adminToken] = [(await login(h, operator, platform.slug)).accessToken, (await login(h, opsAdmin, platform.slug)).accessToken];
      const authorize = (scopes: string[]) => h.http().post('/service-authorizations').set(bearer(x.owner)).send({ scopes, validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(), termsVersion: 'mo-2026-12', reason: 'thuê xử lý đơn' });
      expect(answer(await authorize(['orders.read', 'orders.change_request.approve']))).toBe('400 SCOPE_NOT_DELEGABLE');
      const authorization = await authorize(['orders.read', 'orders.manage']);
      expect(await send(adminToken, 'post', '/ops/assignments', { tenantId: x.a.id, operatorUserId: operator.id, operatorRole: 'ops_order_staff', serviceAuthorizationId: (authorization.body as { id: string }).id })).toBe('201');
      const { request, id } = await requested();
      expect(await send(token, 'post', `/order-change-requests/${request}/decision`, { decision: 'APPROVE' }, { 'X-Tenant-Id': x.a.id, 'Idempotency-Key': randomUUID() })).toBe('403 OPERATOR_NOT_ALLOWED');
      expect(await refusals(id)).toEqual([{ by: operator.id, changeRequestId: request, decision: 'APPROVE', reason: 'OPERATOR_NOT_ALLOWED', actorKind: 'operator' }]);
      expect(answer(await x.grant(operator.membershipId))).toBe('404 NOT_FOUND');
      await expect(admin.query("INSERT INTO operator_role_permissions (role_code, permission_code) VALUES ('ops_order_staff', 'orders.change_request.approve')")).rejects.toMatchObject({ code: '23503' });
      const app = appPool();
      await expect(app.query("INSERT INTO delegable_scopes (permission_code) VALUES ('orders.change_request.approve')")).rejects.toMatchObject({ code: '42501' });
      await app.end();
    });

    it('ROL-37 a shop with one person: they can ask and take back, and nothing gets past the missing second person', async () => {
      const [email, password, slug] = [`solo.${randomUUID()}@example.test`, `Pw-${randomUUID()}`, `solo-${randomUUID().slice(0, 8)}`];
      const id = await createUser(admin, { email, displayName: 'Một mình', password });
      const tenantId = await provisionTenant(admin, { slug, name: 'Shop một người', ownerUserId: id });
      const membershipId = (await admin.query<{ id: string }>('SELECT id FROM tenant_members WHERE tenant_id = $1', [tenantId])).rows[0]!.id;
      const token = (await login(h, { id, email, password, membershipId }, slug)).accessToken;
      expect(answer(await x.grant(membershipId, APPROVER, token))).toBe('403 SELF_GRANT_NOT_ALLOWED');
      const socialAccountId = (await x.created('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' }, token)).id;
      const s = await approvedScenario(h, admin, { tenantId, owner: token, staff: token, socialAccountId, beforeEnd: addressOnEveryOrder(h, admin, token) });
      const pickup = { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi', provinceCode: '01', wardCode: '00004' };
      const accountId = (await x.created('/shipping-accounts', { carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup }, token)).id;
      await insertCarrierRow(admin, { versionId: s.versionId, approvalItemId: s.unpaid.id, staffId: id, accountId }, 'SUCCEEDED', { codAccepted: '500000', waybill: `GHN${randomUUID().slice(0, 8)}` });
      const request = (await x.ask(s.orders.unpaid, { notes: 'Giao buổi tối' }, token)).body.id;
      for (const decision of ['APPROVE', 'REJECT']) expect(answer(await x.decide(request, { decision, note: 'tự duyệt' }, token))).toBe('403 APPROVER_ROLE_MISSING');
      expect(await x.requestRow(request)).toMatchObject({ status: 'REQUESTED', requested_by: id });
      expect((await admin.query('SELECT notes FROM orders WHERE id = $1', [s.orders.unpaid])).rows).toEqual([{ notes: null }]);
      expect(answer(await x.withdraw(request, token))).toBe('200');
    });
  });

  describe('an approval (CHG-01, CV-07, CNF-11)', () => {
    it('changes every part of the order at once: one version, one content version, the stock and the COD; what was approved and sent stays, and the carrier is not called', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const [order, frozen, calls, lines, addressId] = [await x.orderNow(o.id), await x.frozen(o.id), x.calls(), await x.linesOf(o.id), await x.otherAddress(o.id)];
      const stock = async () => (await admin.query<{ q: number }>('SELECT v.sellable_qty AS q FROM order_items i JOIN product_variants v ON v.id = i.variant_id WHERE i.order_id = $1 ORDER BY v.id = $2', [o.id, x.hat])).rows.map((r) => r.q);
      const [shirts, hats] = (await stock()) as [number, number];
      const id = await x.asked(o.id, { address: { addressId }, notes: 'Giao buổi tối', shippingFee: '0', orderDiscount: '5000', lines: [{ itemId: lines.shirt, quantity: 2, lineDiscount: '1000' }, { itemId: lines.hat, remove: true }] });
      const key = randomUUID();
      const r = await x.decide(id, { decision: 'APPROVE', note: 'đã gọi lại cho khách' }, x.approver.token, key);
      expect([r.status, r.body]).toMatchObject([200, { id, status: 'APPLIED', decidedBy: x.approver.id, codAfter: '794000', portal: ['ADDRESS', 'NOTES', 'GOODS', 'MONEY'].map((part) => ({ part, outcome: null, toDo: true })) }]);
      const after = await x.orderNow(o.id);
      expect(after).toEqual({
        ...order,
        status: 'CONFIRMED',
        version: order.version + 1,
        content: order.content + 1,
        fee: '0',
        discount: '5000',
        notes: 'Giao buổi tối',
        cod: '794000',
        address: '9 Tràng Tiền, 0987654321',
        lines: ['shirt ACTIVE 2 x 500000 - 1000 holds 2', 'hat REMOVED 1 x 100000 - 0 holds 0'],
      });
      expect(await stock()).toEqual([shirts + 1, hats + 1]);
      expect([await x.frozen(o.id), x.calls()]).toEqual([frozen, calls]);
      expect(await x.requestRow(id)).toMatchObject({ status: 'APPLIED', requested_by: x.a.staff.id, decided_by: x.approver.id, decision_note: 'đã gọi lại cho khách', applied_content_version: after.content, cod_after: '794000', applied_at: expect.any(Date) as Date });

      // Sent once more: the same answer, and nothing happens again. Another call finds it done.
      const again = await x.decide(id, { decision: 'APPROVE', note: 'đã gọi lại cho khách' }, x.approver.token, key);
      expect([again.replayed, again.body]).toEqual([true, r.body]);
      expect(answer(await x.decide(id))).toBe('409 CHANGE_REQUEST_NOT_OPEN');
      expect(await x.orderNow(o.id)).toEqual(after);

      const entries = (await x.auditOf(o.id)).filter((a) => a.action.startsWith('order.change')).map(({ action, by, data }) => ({ action, by, data }));
      expect(entries.map((a) => a.action)).toEqual(['order.change_requested', 'order.change_approved', 'order.change_applied', 'order.change_decision_refused']);
      expect(entries.slice(1, 3)).toEqual([
        { action: 'order.change_approved', by: x.approver.id, data: { changeRequestId: id, kind: 'CHANGE' } },
        {
          action: 'order.change_applied',
          by: x.approver.id,
          data: {
            changeRequestId: id,
            parts: ['ADDRESS', 'NOTES', 'GOODS', 'MONEY'],
            undoParts: [],
            goods: [{ itemId: lines.shirt, from: 3, to: 2 }, { itemId: lines.hat, from: 1, to: 0 }],
            money: { shippingFee: { from: '30000', to: '0' }, orderDiscount: { from: '10000', to: '5000' }, lineDiscounts: [{ itemId: lines.shirt, from: '20000', to: '1000' }] },
            finalCod: { from: '1370000', to: '794000' },
          },
        },
      ]);
      expect((await x.eventsOf('order.changed', o.id)).at(-1)!.payload).toEqual({ orderId: o.id, version: after.version });
      expect((await x.eventsOf('order.change_decided', o.id)).map((e) => e.payload)).toEqual([{ orderId: o.id, changeRequestId: id, kind: 'CHANGE' }]);
      // The consumer that watches the money of sent orders opens its exception, as for a payment after the sending.
      await h.app.get(CheckPostSubmissionChange).execute(x.actor, o.id);
      const exceptions = await admin.query('SELECT e.kind FROM shipment_exceptions e JOIN shipments s ON s.id = e.shipment_id WHERE s.order_id = $1', [o.id]);
      expect(exceptions.rows).toEqual([{ kind: 'POST_SUBMISSION_FINANCIAL_CHANGE' }]);
    });

    it('a part alone leaves the others alone', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const before = await x.orderNow(o.id);
      await x.applied(o.id, { notes: '' });
      const next = { ...before, version: before.version + 1, content: before.content + 1, notes: null };
      expect(await x.orderNow(o.id)).toEqual(next);
      await x.applied(o.id, { lines: [{ itemId: (await x.linesOf(o.id)).shirt, lineDiscount: '0' }] });
      expect(await x.orderNow(o.id)).toEqual({ ...next, version: next.version + 1, content: next.content + 1, cod: '1390000', lines: ['shirt ACTIVE 3 x 500000 - 0 holds 3', before.lines[1]] });
    });

    it('less of a product and a smaller discount of its line go in together, and come back together', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const { shirt } = await x.linesOf(o.id);
      const dear = await x.applied(o.id, { lines: [{ itemId: shirt, lineDiscount: '1200000' }] });
      const before = await x.orderNow(o.id);
      await x.recorded(dear, { part: 'MONEY', outcome: 'SUCCEEDED', codOnPortal: before.cod });
      expect(answer(await x.ask(o.id, { lines: [{ itemId: shirt, quantity: 1 }] }))).toBe('409 LINE_DISCOUNT_TOO_LARGE');
      // The table refuses a discount above the value of its line, so neither of the two can be stored before the other.
      const both = await x.applied(o.id, { lines: [{ itemId: shirt, quantity: 1, lineDiscount: '100000' }] });
      expect((await x.orderNow(o.id)).lines[0]).toBe('shirt ACTIVE 1 x 500000 - 100000 holds 1');
      for (const part of ['GOODS', 'MONEY']) await x.recorded(both, { part, outcome: 'FAILED', reason: 'REFUSED' });
      expect(answer(await x.ask(o.id, { undo: ['MONEY'] }))).toBe('409 LINE_DISCOUNT_TOO_LARGE');
      await x.applied(o.id, { undo: ['GOODS', 'MONEY'] });
      expect(await x.orderNow(o.id)).toEqual({ ...before, version: before.version + 2, content: before.content + 2 });
    });

    it('the stock is always touched by product, whatever the request names first, so that two flows never wait for each other', async () => {
      const returned = vi.spyOn(h.app.get(CatalogRepository), 'returnStock');
      try {
        for (const hatFirst of [true, false]) {
          const o = await x.sent();
          const { shirt, hat } = await x.linesOf(o.id);
          const [noHat, fewer] = [{ itemId: hat, remove: true }, { itemId: shirt, quantity: 1 }];
          returned.mockClear();
          await x.applied(o.id, { lines: hatFirst ? [noHat, fewer] : [fewer, noHat] });
          const products = returned.mock.calls.map((c) => c[1]);
          expect(products).toHaveLength(2);
          expect(products, hatFirst ? 'the hat first' : 'the shirt first').toEqual(products.toSorted());
        }
      } finally {
        returned.mockRestore();
      }
    });

    it('a decision locks the order before the request, like every flow that needs both', async () => {
      const { request, ...o } = await requested();
      const { holding, waitsFor, isFree } = lockProbe(admin);
      let decision!: ReturnType<typeof x.decide>;
      await holding('SELECT 1 FROM order_change_requests WHERE id', request, async (holder) => {
        decision = x.decide(request);
        await waitsFor(holder);
        expect(await isFree('orders', o.id)).toBe(false);
      });
      expect(answer(await decision)).toBe('200');
    });

    it('the address is the one that was asked for, even when the buyer has changed it since', async () => {
      const o = await x.sent();
      const addressId = await x.otherAddress(o.id);
      const id = await x.asked(o.id, { address: { addressId } });
      const { version } = (await admin.query<{ version: number }>('SELECT version FROM customer_addresses WHERE id = $1', [addressId])).rows[0]!;
      await admin.query("UPDATE customer_addresses SET recipient_name = 'Người khác', status = 'archived', version = $2 WHERE id = $1", [addressId, version + 1]);
      expect(answer(await x.decide(id))).toBe('200');
      expect((await x.orderNow(o.id)).address).toBe('9 Tràng Tiền, 0987654321');
    });

    it('a request can be turned down, with a note: the order stays, and another request can be made', async () => {
      const { request, ...o } = await requested();
      const order = await x.orderNow(o.id);
      expect(answer(await x.decide(request, { decision: 'REJECT' }))).toBe('400 NOTE_REQUIRED');
      expect(answer(await x.decide(request, { decision: 'REJECT', note: 'khách ở 0912345678 không nghe máy' }))).toBe('400 CONTACT_DATA_IN_NOTE');
      for (const body of [{}, { decision: 'MAYBE' }, { decision: 'APPROVE', price: '1' }]) expect(answer(await x.decide(request, body))).toBe('400 VALIDATION_FAILED');
      const r = await x.decide(request, { decision: 'REJECT', note: 'khách không trả lời' });
      expect([r.status, r.body.status, r.body.codAfter]).toEqual([200, 'REJECTED', null]);
      expect(await x.orderNow(o.id)).toEqual(order);
      expect(await x.auditOf(o.id)).toContainEqual({ action: 'order.change_rejected', by: x.approver.id, data: { changeRequestId: request, kind: 'CHANGE' } });
      expect((await x.eventsOf('order.change_decided', o.id)).length).toBe(1);
      await x.applied(o.id, { notes: 'Giao buổi trưa' });
    });
  });

  describe('an approval looks at the state of now (point 4 of the plan); a refused one leaves the request open', () => {
    const refusedWith = async (orderId: string, request: string, expected: string) => {
      const order = await x.orderNow(orderId);
      expect(answer(await x.decide(request))).toBe(expected);
      expect([await x.orderNow(orderId), (await x.requestRow(request)).status]).toEqual([order, 'REQUESTED']);
      expect((await refusals(orderId)).at(-1)).toMatchObject({ by: x.approver.id, changeRequestId: request, decision: 'APPROVE', reason: expected.slice(4) });
    };

    it('a hold that was opened since', async () => {
      const { request, id } = await requested();
      await admin.query('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)', [x.a.id, id]);
      await refusedWith(id, request, '409 ORDER_HOLD_OPEN');
      expect(answer(await x.decide(request, { decision: 'REJECT', note: 'chờ hãng trả lời' }))).toBe('200');
    });

    it('a parcel that was picked up, delivered or came back since', async () => {
      const o = await x.sent();
      const [goods, notes] = [{ lines: [{ itemId: (await x.linesOf(o.id)).hat, remove: true }] }, { notes: 'Giao buổi tối' }];
      const later: [object, string, string][] = [
        [goods, 'PICKED_UP', '409 CHANGE_NOT_POSSIBLE'],
        [notes, 'DELIVERED', '409 CHANGE_NOT_POSSIBLE'],
        [notes, 'RETURNING', '409 CHANGE_NOT_POSSIBLE'],
      ];
      for (const [body, state, expected] of later) {
        await x.setParcel(o.id, 'CREATED');
        const request = await x.asked(o.id, body);
        await x.setParcel(o.id, state);
        await refusedWith(o.id, request, expected);
        expect(answer(await x.withdraw(request))).toBe('200');
      }
      await x.setParcel(o.id, 'CREATED');
      const request = await x.asked(o.id, notes);
      await x.setParcel(o.id, 'IN_TRANSIT');
      expect(answer(await x.decide(request))).toBe('200');
    });

    it('an order that was changed since', async () => {
      const { request, id } = await requested();
      await admin.query('UPDATE orders SET version = version + 1 WHERE id = $1', [id]);
      await refusedWith(id, request, '412 VERSION_CONFLICT');
    });

    it('another parcel counts now: a late waybill was kept', async () => {
      const { request, ...o } = await requested();
      await x.keepLate(o);
      await refusedWith(o.id, request, '409 CHANGE_REQUEST_OUTDATED');
    });

    it('an outcome that was corrected since, so that the parcel holds something else than the request says', async () => {
      const o = await x.sent();
      const first = await x.applied(o.id, { notes: 'Giao buổi tối' });
      await x.recorded(first, { part: 'NOTES', outcome: 'SUCCEEDED' });
      const second = await x.asked(o.id, { notes: 'Giao buổi trưa' });
      await x.recorded(first, { part: 'NOTES', outcome: 'FAILED', reason: 'REFUSED' });
      await refusedWith(o.id, second, '409 CHANGE_REQUEST_OUTDATED');
      // What another part went through does not matter.
      expect(answer(await x.withdraw(second))).toBe('200');
      const other = await x.asked(o.id, { orderDiscount: '0' });
      await x.recorded(first, { part: 'NOTES', outcome: 'SUCCEEDED' });
      expect(answer(await x.decide(other))).toBe('200');
    });
  });

  describe('a part that the carrier did not carry out (B-9, B-10)', () => {
    const failed = (part: string) => ({ part, outcome: 'FAILED', reason: 'REFUSED' });

    it('it is not changed again and not undone before somebody has said what the carrier did', async () => {
      const o = await x.sent();
      const first = await x.applied(o.id, { notes: 'Giao buổi tối', orderDiscount: '0' });
      for (const body of [{ notes: 'Giao buổi trưa' }, { undo: ['NOTES'] }]) expect(answer(await x.ask(o.id, body))).toBe('409 CHANGE_OUTCOME_MISSING');
      await x.recorded(first, { part: 'NOTES', outcome: 'UNKNOWN' });
      const r = await x.ask(o.id, { notes: 'Giao buổi trưa' });
      expect([answer(r), r.body.meta]).toEqual(['409 CHANGE_OUTCOME_MISSING', { part: 'NOTES', changeRequestId: first }]);
      expect((await x.ask(o.id, { shippingFee: '0' })).body.meta).toEqual({ part: 'MONEY', changeRequestId: first });
      await x.recorded(first, { part: 'NOTES', outcome: 'SUCCEEDED' });
      await x.applied(o.id, { notes: 'Giao buổi trưa' });
      expect(answer(await x.ask(o.id, { undo: ['NOTES'] }))).toBe('409 CHANGE_OUTCOME_MISSING');
    });

    it('an undo gives back the quantity, the removed line, the old price, the discounts and the COD, whatever the products cost now; it asks for nothing on the portal', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const [before, lines, addressId] = [await x.orderNow(o.id), await x.linesOf(o.id), await x.otherAddress(o.id)];
      const first = await x.applied(o.id, { address: { addressId }, notes: null, orderDiscount: '0', lines: [{ itemId: lines.shirt, quantity: 1, lineDiscount: '0' }, { itemId: lines.hat, remove: true }] });
      for (const part of ['ADDRESS', 'NOTES', 'GOODS', 'MONEY']) await x.recorded(first, failed(part));
      await admin.query('UPDATE product_variants SET price = price * 2, version = version + 1 WHERE id = $1', [x.hat]);
      const r = await x.ask(o.id, { undo: ['MONEY', 'GOODS', 'NOTES', 'ADDRESS'] });
      expect([r.status, r.body]).toMatchObject([201, { parts: [], undoParts: ['ADDRESS', 'NOTES', 'GOODS', 'MONEY'] }]);
      expect((await x.get(`/order-change-requests/${r.body.id}`)).body).toMatchObject({ exact: true, before: { notes: NOTES }, change: { notes: NOTES, goods: [{ itemId: lines.shirt, from: 1, to: 3 }, { itemId: lines.hat, from: 0, to: 1, unitPrice: '100000' }] }, cod: { after: '1370000' } });
      const done = await x.decide(r.body.id);
      expect([done.status, done.body]).toMatchObject([200, { status: 'APPLIED', codAfter: '1370000', portal: [] }]);
      expect(await x.orderNow(o.id)).toEqual({ ...before, version: before.version + 2, content: before.content + 2 });
      await admin.query('UPDATE product_variants SET price = price / 2, version = version + 1 WHERE id = $1', [x.hat]);
      expect(answer(await x.ask(o.id, { undo: ['NOTES'] }))).toBe('409 UNDO_NOT_NEEDED');
    });

    it('a line that comes back has the discount that it was sent with', async () => {
      const o = await x.sent();
      const { hat } = await x.linesOf(o.id);
      const before = await x.orderNow(o.id);
      await x.recorded(await x.applied(o.id, { lines: [{ itemId: hat, lineDiscount: '40000' }] }), failed('MONEY'));
      await x.recorded(await x.applied(o.id, { lines: [{ itemId: hat, remove: true }] }), failed('GOODS'));
      await x.applied(o.id, { undo: ['GOODS', 'MONEY'] });
      expect(await x.orderNow(o.id)).toEqual({ ...before, version: before.version + 3, content: before.content + 3 });
    });

    it('only the part that was not carried out goes back', async () => {
      const o = await x.sent();
      const first = await x.applied(o.id, { notes: 'Giao buổi tối', orderDiscount: '0' });
      await x.recorded(first, { part: 'NOTES', outcome: 'SUCCEEDED' });
      await x.recorded(first, failed('MONEY'));
      expect(answer(await x.ask(o.id, { undo: ['NOTES'] }))).toBe('409 UNDO_NOT_NEEDED');
      await x.applied(o.id, { undo: ['MONEY'] });
      expect(await x.orderNow(o.id)).toMatchObject({ notes: 'Giao buổi tối', discount: '10000' });
    });

    it('a part that fails twice goes back to what the parcel holds, not to the first try', async () => {
      const o = await x.sent();
      for (const notes of ['Giao buổi tối', 'Giao buổi trưa']) await x.recorded(await x.applied(o.id, { notes }), failed('NOTES'));
      const undo = await x.asked(o.id, { undo: ['NOTES'] });
      expect((await x.get(`/order-change-requests/${undo}`)).body).toMatchObject({ before: { notes: NOTES }, change: { notes: NOTES } });
      expect(answer(await x.decide(undo))).toBe('200');
      expect((await x.orderNow(o.id)).notes).toBe(NOTES);
      // From here the order is what the parcel holds, and a change starts from there.
      const next = await x.asked(o.id, { notes: 'Giao buổi sáng' });
      expect((await x.get(`/order-change-requests/${next}`)).body).toMatchObject({ before: { notes: NOTES } });
    });

    it('it is possible until the parcel is on its way back, also after the delivery', async () => {
      const o = await x.sent();
      await x.recorded(await x.applied(o.id, { orderDiscount: '0' }), failed('MONEY'));
      await x.setParcel(o.id, 'RETURNING');
      expect(answer(await x.ask(o.id, { undo: ['MONEY'] }))).toBe('409 CHANGE_NOT_POSSIBLE');
      await x.setParcel(o.id, 'DELIVERED');
      await x.applied(o.id, { undo: ['MONEY'] });
    });

    it('without the stock it is refused as a whole, when it is asked for and when it is approved; no line waits for stock', async () => {
      const o = await x.sent();
      const lines = await x.linesOf(o.id);
      const first = await x.applied(o.id, { notes: 'Giao buổi tối', lines: [{ itemId: lines.shirt, quantity: 1 }] });
      await x.recorded(first, failed('NOTES'));
      await x.recorded(first, failed('GOODS'));
      const shirt = (await admin.query<{ v: string; left: number }>('SELECT v.id AS v, v.sellable_qty AS "left" FROM order_items i JOIN product_variants v ON v.id = i.variant_id WHERE i.id = $1', [lines.shirt])).rows[0]!;
      const setStock = (n: number) => admin.query('UPDATE product_variants SET sellable_qty = $2 WHERE id = $1', [shirt.v, n]);
      const undo = { undo: ['NOTES', 'GOODS'] };
      await setStock(1);
      const r = await x.ask(o.id, undo);
      expect([answer(r), r.body.meta]).toMatchObject(['409 INSUFFICIENT_STOCK', { requested: 2 }]);
      await setStock(2);
      const request = await x.asked(o.id, undo);
      await setStock(1);
      // Whoever opens the request sees that there is no COD to be had from it now.
      expect((await x.get(`/order-change-requests/${request}`)).body).toMatchObject({ status: 'REQUESTED', cod: { after: null } });
      const before = await x.orderNow(o.id);
      expect(answer(await x.decide(request))).toBe('409 INSUFFICIENT_STOCK');
      expect([await x.orderNow(o.id), (await x.requestRow(request)).status, (await refusals(o.id)).at(-1)]).toMatchObject([before, 'REQUESTED', { reason: 'INSUFFICIENT_STOCK' }]);
      await setStock(2);
      expect(answer(await x.decide(request))).toBe('200');
      expect((await x.orderNow(o.id)).lines[0]).toBe('shirt ACTIVE 3 x 500000 - 20000 holds 3');
      await setStock(shirt.left);
    });

    it('a late waybill that was kept since holds what the order was before the first of these changes', async () => {
      const o = await x.sent();
      for (const notes of ['Giao buổi tối', 'Giao buổi trưa']) await x.recorded(await x.applied(o.id, { notes }), failed('NOTES'));
      await x.keepLate(o);
      // Nothing is known yet about the parcel that counts now.
      const r = await x.ask(o.id, { undo: ['NOTES'] });
      expect(answer(r)).toBe('409 CHANGE_OUTCOME_MISSING');
      await x.recorded(r.body.meta!.changeRequestId as string, failed('NOTES'));
      await x.applied(o.id, { undo: ['NOTES'] });
      expect((await x.orderNow(o.id)).notes).toBe(NOTES);
    });

    it('the approver sees when the order was also changed in another way since it was sent, as a build before step E3 allowed', async () => {
      const o = await x.sent();
      await x.withoutLock(() => x.act(o.id, 'patch', `/orders/${o.id}`, { notes: 'sửa thẳng trên đơn' }));
      const id = await x.asked(o.id, { orderDiscount: '0' });
      expect((await x.get(`/order-change-requests/${id}`)).body).toMatchObject({ exact: false });
      expect(answer(await x.decide(id))).toBe('200');
    });
  });

  describe('after a sending that failed for certain (B-3)', () => {
    const waiting = async (live: string) =>
      (await admin.query<{ id: string; status: string }>('SELECT v.id, v.status FROM order_export_versions v JOIN order_export_batches b ON b.current_version_id = v.id WHERE b.livestream_id = $1', [live])).rows[0]!;
    const rowOf = async (o: { result: string }) => (await admin.query<{ status: string; code: string | null }>('SELECT status, last_error_code AS code FROM carrier_batch_results WHERE id = $1', [o.result])).rows[0]!;

    it('the approval ends the failed row, so the order is free: the next version has the change and needs its own approval', async () => {
      const o = await x.withRow('FAILED_RETRYABLE', {}, 'deposit');
      const calls = x.calls();
      const id = await x.applied(o.id, { notes: 'Giao buổi tối', lines: [{ itemId: (await x.linesOf(o.id)).hat, remove: true }] });
      expect(await rowOf(o)).toEqual({ status: 'FAILED_FINAL', code: 'STALE_AFTER_FAILURE' });
      expect(await x.requestRow(id)).toMatchObject({ status: 'APPLIED', cod_after: '1270000' });
      const closed = (await admin.query<{ data: Record<string, unknown> }>("SELECT data - '_trace' AS data FROM audit_logs WHERE action = 'shipping.retry_closed_stale' AND entity_id = $1", [o.result])).rows;
      expect(closed).toEqual([{ data: { approvalItemId: o.approvalItemId, orderId: o.id, reason: 'CHANGE_REQUEST_APPROVED', basis: 'NEVER_UNCERTAIN' } }]);
      await h.app.get(MarkStaleVersions).execute(x.actor, { orderId: o.id }, 'order changed');
      const next = await waiting(o.live);
      expect(next.id).not.toBe(o.versionId);
      expect((await admin.query('SELECT 1 FROM approval_items WHERE version_id = $1', [next.id])).rowCount).toBe(0);
      // The row is over: trying again answers what became of it, and the carrier is not called.
      expect(await x.submit(o.approvalItemId)).toMatchObject({ outcome: 'FAILED_FINAL', resultId: o.result });
      expect(x.calls()).toEqual(calls);
      // Free means: changed directly again.
      expect(answer(await x.ask(o.id, { notes: 'x' }))).toBe('409 ORDER_NOT_LOCKED');
      await x.act(o.id, 'patch', `/orders/${o.id}`, { notes: 'Giao buổi trưa' });
    });

    it('its next version is approved and sent like any other; that parcel has the change, so nothing is left to do on the portal', async () => {
      const o = await x.withRow('FAILED_RETRYABLE', {}, 'deposit');
      const id = await x.applied(o.id, { notes: 'Giao buổi tối', orderDiscount: '0' });
      await h.app.get(MarkStaleVersions).execute(x.actor, { orderId: o.id }, 'order changed');
      const next = await waiting(o.live);
      await h.app.get(GenerateExportFiles).execute(x.actor, next.id);
      await h.app.get(OpenApprovalRequest).execute(x.actor, next.id);
      const approval = await approveAll(h, x.owner, next.id);
      expect(approval.status, JSON.stringify(approval.body)).toBe(201);
      const item = (approval.body as { items: { id: string; orderId: string }[] }).items.find((i) => i.orderId === o.id)!;
      expect(await x.submit(item.id)).toMatchObject({ outcome: 'SUCCEEDED' });
      expect((await admin.query('SELECT status, cod_sent::text AS cod FROM carrier_batch_results WHERE order_id = $1 ORDER BY created_at', [o.id])).rows).toEqual([{ status: 'FAILED_FINAL', cod: expect.any(String) as string }, { status: 'SUCCEEDED', cod: '1380000' }]);

      expect((await x.get(`/order-change-requests/${id}`)).body.portal).toEqual([]);
      expect((await x.get<{ items: { id: string }[] }>('/order-change-requests?list=on_portal&limit=100')).body.items.map((i) => i.id)).not.toContain(id);
      expect(answer(await x.record(id, { part: 'NOTES', outcome: 'SUCCEEDED' }))).toBe('409 NOTHING_ON_PORTAL');
      // The next change starts from what was sent.
      const again = await x.asked(o.id, { notes: 'Giao buổi trưa' });
      expect((await x.get(`/order-change-requests/${again}`)).body).toMatchObject({ exact: true, before: { notes: 'Giao buổi tối' }, parcel: { state: 'NO_SHIPMENT' } });
    });

    it('a request that was turned down or taken back leaves the failed row, and it can be sent again', async () => {
      const o = await x.withRow('FAILED_RETRYABLE');
      expect(answer(await x.withdraw(await x.asked(o.id, { notes: 'Giao buổi tối' })))).toBe('200');
      expect(answer(await x.decide(await x.asked(o.id, { notes: 'Giao buổi tối' }), { decision: 'REJECT', note: 'gửi lại như cũ' }))).toBe('200');
      expect((await rowOf(o)).status).toBe('FAILED_RETRYABLE');
      expect(await x.submit(o.approvalItemId)).toMatchObject({ outcome: 'SUCCEEDED' });
    });

    it('when the proof is gone that nothing is at the carrier, the approval is refused', async () => {
      const o = await x.withRow('FAILED_RETRYABLE');
      const request = await x.asked(o.id, { notes: 'Giao buổi tối' });
      await admin.query('UPDATE carrier_batch_results SET uncertain_at = now() WHERE id = $1', [o.result]);
      expect(answer(await x.decide(request))).toBe('409 CARRIER_OUTCOME_UNKNOWN');
      expect([(await rowOf(o)).status, (await x.requestRow(request)).status]).toEqual(['FAILED_RETRYABLE', 'REQUESTED']);
    });

    it('the order changes only together with the end of the failed row', async () => {
      const o = await x.withRow('FAILED_RETRYABLE');
      const [request, order] = [await x.asked(o.id, { notes: 'Giao buổi tối' }), await x.orderNow(o.id)];
      const close = vi.spyOn(h.app.get(SubmitApprovedItem), 'closeForChange').mockResolvedValueOnce(false);
      try {
        expect(answer(await x.decide(request))).toBe('409 CARRIER_OUTCOME_UNKNOWN');
      } finally {
        close.mockRestore();
      }
      expect([await x.orderNow(o.id), (await x.requestRow(request)).status]).toEqual([order, 'REQUESTED']);
      expect(answer(await x.decide(request))).toBe('200');
    });
  });

  describe('nothing is sent while a request is open (B-8)', () => {
    it('neither the first time nor again; the failed row stays as it is, and the refusal is written down', async () => {
      const fresh = await x.approved();
      expect(answer(await x.ask(fresh.id, { notes: 'x' }))).toBe('409 ORDER_NOT_LOCKED');
      const o = await x.withRow('FAILED_RETRYABLE');
      const calls = x.calls();
      const request = await x.asked(o.id, { notes: 'Giao buổi tối' });
      expect(await x.submit(o.approvalItemId)).toEqual({ outcome: 'REFUSED', reason: 'CHANGE_REQUEST_OPEN' });
      const refused = (await admin.query("SELECT data - '_trace' AS data FROM audit_logs WHERE action = 'shipping.submission_refused' AND entity_id = $1", [o.approvalItemId])).rows;
      expect(refused).toEqual([{ data: { reason: 'CHANGE_REQUEST_OPEN', orderId: o.id, changeRequestId: request } }]);
      // Also when its version is no longer the current one: ending the failed row would free the order under the request.
      await admin.query('UPDATE orders SET version = version + 1, notes = $2 WHERE id = $1', [o.id, 'sửa thẳng']);
      await h.app.get(MarkStaleVersions).execute(x.actor, { orderId: o.id }, 'order changed');
      expect(await x.submit(o.approvalItemId)).toMatchObject({ outcome: 'REFUSED' });
      await h.app.get(SubmitApprovedItem).closeFailedOf(x.actor, o.versionId, 'VERSION_NOT_CURRENT');
      expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [o.result])).rows).toEqual([{ status: 'FAILED_RETRYABLE' }]);
      expect(x.calls()).toEqual(calls);
      expect(answer(await x.withdraw(request))).toBe('200');
      await h.app.get(SubmitApprovedItem).closeFailedOf(x.actor, o.versionId, 'VERSION_NOT_CURRENT');
      expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [o.result])).rows).toEqual([{ status: 'FAILED_FINAL' }]);
    });
  });

  it('SR-07 the notes typed above, about a decision and for the parcel, are not in the audit log', async () => {
    for (const column of ['order_change_requests.decision_note', 'orders.notes'] as const) await expectNotInAuditLog(admin, x.a.id, column, 2);
  });
});
