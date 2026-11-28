import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POLICY_SCHEMAS } from '../src/modules/policies/domain/policies';
import { RecordShipmentOutcome } from '../src/modules/risk/application/risk';
import { assess, type RiskEvent, type RiskKind, type RiskPolicy } from '../src/modules/risk/domain/assessment';
import type { ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { deliver, shippedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

const NOW = new Date(Date.UTC(2026, 10, 28, 12, 0));
const POLICY: RiskPolicy = {
  windowDays: 180,
  minOrders: 3,
  minNegativeEvents: 2,
  thresholds: { medium: 3, high: 6 },
  weights: { DELIVERY_FAILED: 3, RETURNED: 4, UNREACHABLE_CONFIRMATION: 2, PAID_ON_TIME: -1 },
};
let n = 0;
const ev = (kind: RiskKind, daysAgo = 1, reason: string | null = null): RiskEvent => ({
  id: `e${++n}`,
  kind,
  orderId: null,
  reason,
  sourceType: 'SHIPMENT',
  occurredAt: new Date(NOW.getTime() - daysAgo * 86_400_000),
});

describe('customer risk assessment (pure, directive §7)', () => {
  it('RSK-01 one failed delivery never yields HIGH — not even with a policy that weighs it above the high threshold', () => {
    const heavy = { ...POLICY, weights: { ...POLICY.weights, DELIVERY_FAILED: 20 } };
    const one = assess([ev('DELIVERY_FAILED', 2, 'Khách hẹn lại')], 10, heavy, NOW);
    expect(one).toMatchObject({ level: 'MEDIUM', score: 20, negativeEvents: 1, caps: ['NOT_ENOUGH_NEGATIVE_EVENTS'] });
    // A hand-edited policy with minNegativeEvents 1 still cannot do it (the floor is in the code too)...
    expect(assess([ev('DELIVERY_FAILED')], 10, { ...heavy, minNegativeEvents: 1 }, NOW).level).toBe('MEDIUM');
    // ...and the approved schema refuses it outright.
    expect(POLICY_SCHEMAS.risk.safeParse({ ...POLICY, minNegativeEvents: 1 }).success).toBe(false);
    // Two negatives but too little history: capped as well.
    expect(assess([ev('DELIVERY_FAILED'), ev('RETURNED')], 2, POLICY, NOW)).toMatchObject({ level: 'MEDIUM', score: 7, caps: ['NOT_ENOUGH_ORDERS'] });
    // Enough history and two negatives over the threshold: HIGH.
    expect(assess([ev('DELIVERY_FAILED'), ev('RETURNED')], 3, POLICY, NOW)).toMatchObject({ level: 'HIGH', score: 7, caps: [] });
  });

  it('RSK-02 the score is the sum of the listed contributions; events outside the window do not count; good history lowers it', () => {
    const a = assess([ev('RETURNED', 3), ev('UNREACHABLE_CONFIRMATION', 10), ev('PAID_ON_TIME', 20), ev('PAID_ON_TIME', 30), ev('DELIVERY_FAILED', 400)], 5, POLICY, NOW);
    expect(a.contributions.map((c) => [c.kind, c.weight])).toEqual([
      ['RETURNED', 4],
      ['UNREACHABLE_CONFIRMATION', 2],
      ['PAID_ON_TIME', -1],
      ['PAID_ON_TIME', -1],
    ]);
    expect(a.score).toBe(a.contributions.reduce((s, c) => s + c.weight, 0));
    expect(a).toMatchObject({ score: 4, level: 'MEDIUM', negativeEvents: 2, suggestions: ['CALL_BEFORE_SHIPPING'] });
    expect(assess([], 0, POLICY, NOW)).toMatchObject({ level: 'LOW', score: 0, contributions: [], suggestions: [] });
  });

  it('RSK-03 the output is a level and suggestions for a person — there is no fraud label', () => {
    const high = assess([ev('DELIVERY_FAILED'), ev('RETURNED'), ev('RETURNED')], 4, POLICY, NOW);
    expect(high).toMatchObject({ level: 'HIGH', suggestions: ['CALL_BEFORE_SHIPPING', 'REQUIRE_DEPOSIT'] });
    expect(JSON.stringify(high)).not.toMatch(/fraud|lừa|scam|blacklist/i);
  });
});

describe('customer risk: events, API and the shipment consumer (9.4)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rsk');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const customerWithOrders = async (orders: number) => {
    const id = (
      (
        await h
          .http()
          .post('/customers')
          .set(bearer(owner))
          .send({ displayName: `Khách ${randomUUID().slice(0, 6)}` })
      ).body as { id: string }
    ).id;
    await h
      .http()
      .post(`/customers/${id}/addresses`)
      .set(bearer(owner))
      .send({ recipientName: 'Người nhận', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' });
    const sku = `R-${randomUUID().slice(0, 8)}`;
    const variantId = (
      (
        await h
          .http()
          .post('/products')
          .set(bearer(owner))
          .send({ name: 'Áo', variants: [{ sku, price: '100000', sellableQty: 20 }] })
      ).body as { variants: { id: string }[] }
    ).variants[0]!.id;
    const orderIds: string[] = [];
    for (let i = 0; i < orders; i++) {
      const o = await h
        .http()
        .post('/orders')
        .set(bearer(owner))
        .set('Idempotency-Key', randomUUID())
        .send({ customerId: id, items: [{ variantId, quantity: 1 }] });
      const c = await h
        .http()
        .post(`/orders/${(o.body as { id: string }).id}/confirm`)
        .set(bearer(owner))
        .set('If-Match', '"1"');
      expect(c.status, JSON.stringify(c.body)).toBe(200);
      orderIds.push((o.body as { id: string }).id);
    }
    return { id, orderIds };
  };
  const seedEvent = (customerId: string, kind: RiskKind, reason: string) =>
    admin.query(
      "INSERT INTO customer_risk_events (tenant_id, customer_id, kind, source_type, source_ref, reason, occurred_at) VALUES ($1, $2, $3, 'SHIPMENT', $4, $5, now() - interval '1 day')",
      [world.a.id, customerId, kind, `shipment:${randomUUID()}`, reason],
    );
  const risk = (customerId: string, token = owner) => h.http().get(`/customers/${customerId}/risk`).set(bearer(token));

  it('RSK-02 the API explains the score with every event and the policy version; reading it changes nothing', async () => {
    const c = await customerWithOrders(3);
    await seedEvent(c.id, 'DELIVERY_FAILED', 'Khách không nghe máy');
    const manual = await h.http().post(`/customers/${c.id}/risk-events`).set(bearer(owner)).send({ orderId: c.orderIds[0], reason: 'Gọi xác nhận 3 lần không được' });
    expect(manual.status, JSON.stringify(manual.body)).toBe(201);
    const r = await risk(c.id, staff); // order staff see it (orders.read)
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      customerId: c.id,
      level: 'MEDIUM',
      score: 5,
      ordersObserved: 3,
      negativeEvents: 2,
      policyVersion: null,
      decidedBy: 'HUMAN',
      suggestions: ['CALL_BEFORE_SHIPPING'],
    });
    expect((r.body.contributions as { kind: string; weight: number; reason: string }[]).map((x) => [x.kind, x.weight, x.reason]).sort()).toEqual([
      ['DELIVERY_FAILED', 3, 'Khách không nghe máy'],
      ['UNREACHABLE_CONFIRMATION', 2, 'Gọi xác nhận 3 lần không được'],
    ]);
    const audit = await admin.query("SELECT actor_user_id FROM audit_logs WHERE tenant_id = $1 AND action = 'customer.risk_event_recorded' AND entity_id = $2", [world.a.id, c.id]);
    expect(audit.rows).toEqual([{ actor_user_id: world.a.owner.id }]);
    // Staff without customers.manage cannot add events; nobody can change or delete one.
    expect((await h.http().post(`/customers/${c.id}/risk-events`).set(bearer(staff)).send({ reason: 'x' })).status).toBe(403);
    const other = await customerWithOrders(0);
    expect(
      (
        await h
          .http()
          .post(`/customers/${c.id}/risk-events`)
          .set(bearer(owner))
          .send({ orderId: (await customerWithOrders(1)).orderIds[0], reason: 'x' })
      ).body.code,
    ).toBe('ORDER_NOT_OF_CUSTOMER');
    expect((await risk(other.id)).body).toMatchObject({ level: 'LOW', score: 0, contributions: [] });
  });

  it('RSK-01/03 HIGH needs history and two negatives; even then the customer, its orders and payments are untouched and nothing says fraud', async () => {
    const c = await customerWithOrders(3);
    await seedEvent(c.id, 'DELIVERY_FAILED', 'Không có người nhận');
    expect((await risk(c.id)).body).toMatchObject({ level: 'MEDIUM', negativeEvents: 1 }); // one failure: never HIGH
    await seedEvent(c.id, 'RETURNED', 'Hoàn hàng');
    const high = await risk(c.id);
    expect(high.body).toMatchObject({ level: 'HIGH', score: 7, caps: [], suggestions: ['CALL_BEFORE_SHIPPING', 'REQUIRE_DEPOSIT'] });
    expect(high.text).not.toMatch(/fraud|lừa|scam|blacklist/i);
    const customer = await h.http().get(`/customers/${c.id}`).set(bearer(owner));
    expect(customer.body.status).toBe('active');
    for (const id of c.orderIds) expect((await h.http().get(`/orders/${id}`).set(bearer(owner))).body.status).toBe('CONFIRMED');
    // Append-only for the application role:
    const grants = await admin.query(
      "SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee = 'lsc_app' AND table_name = 'customer_risk_events' ORDER BY 1",
    );
    expect(grants.rows.map((g: { privilege_type: string }) => g.privilege_type)).toEqual(['INSERT', 'SELECT']);
    // An owner-approved policy changes the weights and is reported with the result.
    const p = await h
      .http()
      .post('/policies/risk/versions')
      .set(bearer(owner))
      .send({ value: { ...POLICY, thresholds: { medium: 3, high: 10 } }, reason: 'shop chịu rủi ro cao hơn' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect(
      (
        await h
          .http()
          .post(`/policy-versions/${(p.body as { id: string }).id}/approve`)
          .set(bearer(owner))
      ).status,
    ).toBe(200);
    expect((await risk(c.id)).body).toMatchObject({ level: 'MEDIUM', policyVersion: 1 });
    expect(
      (
        await h
          .http()
          .post('/policies/risk/versions')
          .set(bearer(owner))
          .send({ value: { ...POLICY, minNegativeEvents: 1 }, reason: 'x' })
      ).body.code,
    ).toBe('POLICY_VALUE_INVALID');
  });

  it('shipment outcomes become events once: delivered = paid on delivery, a failed delivery keeps the carrier status as its reason', async () => {
    const socialId = (
      (
        await h
          .http()
          .post('/social-accounts')
          .set(bearer(owner))
          .send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })
      ).body as { id: string }
    ).id;
    const account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({
          carrierCode: 'GHN',
          displayName: 'GHN mô phỏng',
          simulated: true,
          pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' },
        })
    ).body as ShippingAccountRow;
    const { s, paid, deposit } = await shippedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId, shippingAccountId: account.id });
    await deliver(h, { owner, shippingAccountId: account.id }, paid);
    const consumer = h.app.get(RecordShipmentOutcome);
    expect(await consumer.execute(world.a.id, { shipmentId: paid.id, to: 'DELIVERED' })).toEqual({ recorded: true });
    expect(await consumer.execute(world.a.id, { shipmentId: paid.id, to: 'DELIVERED' })).toEqual({ recorded: false }); // idempotent
    expect(await consumer.execute(world.a.id, { shipmentId: paid.id, to: 'IN_TRANSIT' })).toEqual({ recorded: false }); // not an outcome
    const base = Date.UTC(2026, 10, 28, 3, 0);
    for (const [i, raw] of ['sim.picked_up', 'sim.in_transit', 'sim.out_for_delivery', 'sim.delivery_failed'].entries()) {
      await h
        .http()
        .post(`/shipping-accounts/${account.id}/simulator/tracking`)
        .set(bearer(owner))
        .send({ waybill: deposit.waybill, rawStatus: raw, occurredAt: new Date(base + i * 60_000).toISOString() });
    }
    expect((await h.http().post(`/shipments/${deposit.id}/refresh`).set(bearer(owner))).body.status).toBe('DELIVERY_FAILED');
    expect(await consumer.execute(world.a.id, { shipmentId: deposit.id, to: 'DELIVERY_FAILED' })).toEqual({ recorded: true });
    const rows = (
      await admin.query('SELECT kind, reason, order_id, source_ref, recorded_by FROM customer_risk_events WHERE tenant_id = $1 AND source_ref = ANY($2) ORDER BY kind', [
        world.a.id,
        [`shipment:${paid.id}`, `shipment:${deposit.id}`],
      ])
    ).rows;
    expect(rows).toEqual([
      { kind: 'DELIVERY_FAILED', reason: 'sim.delivery_failed', order_id: s.orders.deposit, source_ref: `shipment:${deposit.id}`, recorded_by: null },
      { kind: 'PAID_ON_TIME', reason: null, order_id: s.orders.paid, source_ref: `shipment:${paid.id}`, recorded_by: null },
    ]);
    const customer = (await admin.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [s.orders.deposit])).rows[0]!.customer_id;
    expect((await risk(customer)).body).toMatchObject({ level: 'MEDIUM', negativeEvents: 1 }); // one failed delivery
  });
});
