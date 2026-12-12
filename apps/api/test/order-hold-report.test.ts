import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

const PERMISSION = 'shipments.reconciliation.report_late_success';

/**
 * Phase 11 step 12c (ADR-016 amendment of 2026-12-12, H-1 … H-3; docs/phase-11/HOLD_DESIGN_12A.md §4, §8a): the route that reports a late
 * carrier success and so opens the durable order hold (12b). The hold is resolved in 12d; here it only ever stays OPEN.
 */
describe('POST /orders/:id/hold-reports (12c)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let adminToken: string;
  let ownerB: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'hrp');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    adminToken = (await login(h, world.a.admin, world.a.slug)).accessToken;
    ownerB = (await login(h, world.b.owner, world.b.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    account = (await h.http().post('/shipping-accounts').set(bearer(owner)).send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })).body as ShippingAccountRow;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const scenario = () => approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  const body = (over: Record<string, unknown> = {}) => ({ carrierCode: 'GHN', waybill: `GHN-LATE-${randomUUID().slice(0, 6)}`, reason: 'khách báo có hai vận đơn', ...over });
  const report = (orderId: string, token: string, b: Record<string, unknown> = body(), key: string = randomUUID()) =>
    h.http().post(`/orders/${orderId}/hold-reports`).set(bearer(token)).set('Idempotency-Key', key).send(b).then((r) => r);
  const holdOf = async (orderId: string) => (await admin.query<{ state: string; case_no: number }>('SELECT state, case_no FROM order_holds WHERE order_id = $1', [orderId])).rows[0];
  const count = async (sql: string, args: unknown[]) => (await admin.query<{ n: number }>(sql, args)).rows[0]!.n;
  const sim = () => h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;

  it('HOLD-09 the permission is held by shop_owner and shop_manager only (ordinary roles, not a dedicated one); order_staff and shop_admin lack it', async () => {
    const roles = (await admin.query<{ code: string }>('SELECT DISTINCT r.code FROM role_permissions rp JOIN roles r ON r.tenant_id = rp.tenant_id AND r.id = rp.role_id WHERE rp.tenant_id = $1 AND rp.permission_code = $2 AND r.is_system ORDER BY r.code', [world.a.id, PERMISSION])).rows.map((r) => r.code);
    expect(roles).toEqual(['shop_manager', 'shop_owner']);
    const templates = (await admin.query<{ role_code: string }>('SELECT role_code FROM system_role_template_permissions WHERE permission_code = $1 ORDER BY role_code', [PERMISSION])).rows.map((r) => r.role_code);
    expect(templates).toEqual(['shop_manager', 'shop_owner']);
    expect((await admin.query('SELECT 1 FROM dedicated_role_permissions WHERE permission_code = $1', [PERMISSION])).rowCount).toBe(0);
    const s = await scenario();
    expect((await report(s.orders.deposit, staff)).status).toBe(403);
    expect((await report(s.orders.deposit, adminToken)).status).toBe(403);
    expect(await holdOf(s.orders.deposit)).toBeUndefined();
  });

  it('HOLD-10 the owner reports a late success: 201, the hold is OPEN, the event, audit and outbox exist, the evidence lists the live row; the submission is then refused with no carrier call', async () => {
    const s = await scenario();
    const before = { ...sim().calls };
    const r = await report(s.orders.deposit, owner, body({ waybill: 'GHN-LATE-OWNER' }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ caseNo: 1, event: 'OPENED', inFlight: [] });
    expect(await holdOf(s.orders.deposit)).toEqual({ state: 'OPEN', case_no: 1 });
    const ev = (await admin.query<{ kind: string; actor_user_id: string; reason: string; detail: { source: string; evidence: Record<string, string> } }>('SELECT e.kind, e.actor_user_id, e.reason, e.detail FROM order_hold_events e JOIN order_holds o ON o.id = e.hold_id WHERE o.order_id = $1', [s.orders.deposit])).rows;
    expect(ev).toEqual([{ kind: 'OPENED', actor_user_id: world.a.owner.id, reason: 'khách báo có hai vận đơn', detail: expect.objectContaining({ source: 'PERSON_REPORT', evidence: { carrierCode: 'GHN', waybill: 'GHN-LATE-OWNER' } }) }]);
    expect(await count("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'order.hold_opened' AND entity_id = $2::text", [world.a.id, s.orders.deposit])).toBe(1);
    expect(await count("SELECT count(*)::int AS n FROM outbox_events WHERE tenant_id = $1 AND topic = 'order.hold_opened' AND payload->>'orderId' = $2", [world.a.id, s.orders.deposit])).toBe(1);
    const refused = await h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId: s.deposit.id, shippingAccountId: account.id });
    expect(refused).toEqual({ outcome: 'REFUSED', reason: 'ORDER_HOLD_OPEN' });
    expect({ ...sim().calls }).toEqual(before);
  });

  it('HOLD-11 a second report of an open hold is more evidence of the same case; the same Idempotency-Key replays the first answer without a second event', async () => {
    const s = await scenario();
    const key = randomUUID();
    const first = await report(s.orders.deposit, owner, body({ waybill: 'GHN-IDEM' }), key);
    const replay = await report(s.orders.deposit, owner, body({ waybill: 'GHN-IDEM' }), key);
    expect([first.status, replay.status]).toEqual([201, 201]);
    expect(replay.body).toEqual(first.body);
    expect(await count('SELECT count(*)::int AS n FROM order_hold_events e JOIN order_holds o ON o.id = e.hold_id WHERE o.order_id = $1', [s.orders.deposit])).toBe(1);
    const more = await report(s.orders.deposit, owner, body({ waybill: 'GHN-SECOND' }));
    expect(more.body).toMatchObject({ caseNo: 1, event: 'EVIDENCE_ADDED' });
    expect(await count('SELECT count(*)::int AS n FROM order_holds WHERE order_id = $1', [s.orders.deposit])).toBe(1);
  });

  it('HOLD-12 another shop\'s order, an unknown order and a bad body are refused; nothing is written', async () => {
    const s = await scenario();
    expect((await report(s.orders.deposit, ownerB)).status).toBe(404); // order of shop A, token of shop B
    expect((await report(randomUUID(), owner)).status).toBe(404);
    for (const bad of [{}, body({ waybill: '' }), body({ reason: ' ' }), body({ carrierCode: 'x'.repeat(31) }), { ...body(), extra: 1 }]) {
      expect((await report(s.orders.deposit, owner, bad as Record<string, unknown>)).status).toBe(400);
    }
    expect((await h.http().post(`/orders/${s.orders.deposit}/hold-reports`).set(bearer(owner)).send(body())).status).toBe(400); // no Idempotency-Key
    expect(await holdOf(s.orders.deposit)).toBeUndefined();
    expect(await count("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'order.hold_opened' AND entity_id = $2::text", [world.a.id, s.orders.deposit])).toBe(0);
  });
});
