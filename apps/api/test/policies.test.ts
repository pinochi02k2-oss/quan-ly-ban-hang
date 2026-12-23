import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RefreshOrderSummaries } from '../src/modules/orders/application/use-cases';
import { orderRef } from '../src/modules/payments/domain/vietqr';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { lockProbe } from './support/locks';
import { createWorld, type World } from './support/world';

interface PolicyVersion {
  id: string;
  key: string;
  version: number;
  status: string;
}

/** Versioned, owner-approved automation policies (AUTOMATION_WORKFLOWS §9) and their effect on money. */
describe('automation policies (6.9)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let shopAdmin: string; // tenant.settings_manage, but not the shop owner
  let staff: string; // order_staff + finance_reviewer
  let customerId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'pol');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    shopAdmin = (await login(h, world.a.admin, world.a.slug)).accessToken;
    const fin = await admin.query<{ id: string }>("SELECT id FROM roles WHERE tenant_id = $1 AND code = 'finance_reviewer'", [world.a.id]);
    await admin.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)', [world.a.id, world.a.staff.membershipId, fin.rows[0]!.id]);
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Anh Phúc' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const propose = (key: string, value: object, token = shopAdmin) => h.http().post(`/policies/${key}/versions`).set(bearer(token)).send({ value, reason: 'Theo quyết định của chủ shop' });
  const decide = (id: string, action: 'approve' | 'reject', token = owner) => h.http().post(`/policy-versions/${id}/${action}`).set(bearer(token));
  const activate = async (key: string, value: object) => {
    const p = await propose(key, value);
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const a = await decide((p.body as PolicyVersion).id, 'approve');
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    return a.body as PolicyVersion;
  };
  const order = async (price = '800000', shippingFee = '30000'): Promise<string> => {
    const sku = `P-${randomUUID().slice(0, 8)}`;
    const p = await h.http().post('/products').set(bearer(owner)).send({ name: sku, variants: [{ sku, price, sellableQty: 3 }] });
    const o = await h
      .http()
      .post('/orders')
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ customerId, shippingFee, items: [{ variantId: (p.body as { variants: { id: string }[] }).variants[0]!.id, quantity: 1 }] });
    return (o.body as { id: string }).id;
  };
  const financial = async (orderId: string) =>
    (await h.http().get(`/orders/${orderId}/financial-summary`).set(bearer(owner))).body as { finalCod: string; paymentStatus: string; blocksSubmission: boolean; reasonCodes: string[] };

  it('POL-01 every key has a safe default until a version is approved', async () => {
    const res = await h.http().get('/policies').set(bearer(owner));
    expect(res.status).toBe(200);
    const byKey = Object.fromEntries((res.body.items as { key: string; isDefault: boolean; effective: unknown }[]).map((p) => [p.key, p]));
    expect(byKey.shipping_fee).toMatchObject({ isDefault: true, effective: { collectFromRecipient: false, appliesTo: 'UNPAID_ONLY' } });
    expect(byKey.payment_rules).toMatchObject({ isDefault: true, effective: { depositRequired: false, blockWithoutRequiredDeposit: true, blockOnPaymentFailed: false } });
    expect(byKey.reconciliation).toMatchObject({ isDefault: true, effective: { autoMatchExactReference: false, autoVerifyExactMatch: false } });
  });

  it('POL-02 values are strictly validated: no unknown fields (no hard-rule overrides), no auto-verify without auto-match', async () => {
    const sneaky = await propose('shipping_fee', { collectFromRecipient: true, appliesTo: 'UNPAID_ONLY', collectWhenFullyPaid: true });
    expect(sneaky.status).toBe(400);
    expect(sneaky.body.code).toBe('POLICY_VALUE_INVALID');
    expect((await propose('reconciliation', { autoMatchExactReference: false, autoVerifyExactMatch: true })).body.code).toBe('POLICY_VALUE_INVALID');
    expect((await propose('ai_can_approve', { enabled: true })).status).toBe(400);
    expect((await h.http().post('/policies/shipping_fee/versions').set(bearer(staff)).send({ value: {}, reason: 'x' })).status).toBe(403);
  });

  it('POL-03 a proposal changes nothing until the SHOP OWNER approves; one open proposal per key; versions are immutable', async () => {
    const o = await order();
    const p = await propose('shipping_fee', { collectFromRecipient: true, appliesTo: 'UNPAID_ONLY' });
    expect(p.body).toMatchObject({ version: 1, status: 'PROPOSED' });
    expect((await financial(o)).finalCod).toBe('800000');
    expect((await propose('shipping_fee', { collectFromRecipient: false, appliesTo: 'UNPAID_ONLY' })).body.code).toBe('POLICY_PROPOSAL_OPEN');
    const notOwner = await decide((p.body as PolicyVersion).id, 'approve', shopAdmin);
    expect(notOwner.status).toBe(403);
    expect(notOwner.body.code).toBe('SHOP_OWNER_REQUIRED');
    await expect(admin.query("UPDATE automation_policies SET value = '{}' WHERE id = $1", [(p.body as PolicyVersion).id])).rejects.toMatchObject({ code: '23000' });
    const approved = await decide((p.body as PolicyVersion).id, 'approve');
    expect(approved.body).toMatchObject({ status: 'ACTIVE', version: 1 });
    expect((await decide((p.body as PolicyVersion).id, 'approve')).body.code).toBe('POLICY_NOT_PROPOSED');
    const outbox = await admin.query("SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND topic = 'policy.activated' AND payload->>'key' = 'shipping_fee'", [world.a.id]);
    expect(outbox.rowCount).toBe(1);
  });

  it('POL-04 the calculator follows the active shipping policy (COD-14); fully paid stays 0 whatever it says (COD-13)', async () => {
    const unpaid = await order();
    const s = await financial(unpaid);
    expect(s.finalCod).toBe('830000');
    expect(s.reasonCodes).toContain('SHIPPING_FEE_COLLECTED_BY_POLICY');
    const paid = await order();
    const rec = await h
      .http()
      .post(`/orders/${paid}/payments`)
      .set(bearer(staff))
      .set('Idempotency-Key', randomUUID())
      .send({ amount: '800000', method: 'BANK_TRANSFER', purpose: 'FULL', occurredAt: new Date().toISOString() });
    await h.http().post(`/payments/${(rec.body as { transaction: { id: string } }).transaction.id}/verify`).set(bearer(owner)).send({ evidenceRef: 'sao-ke#1' });
    expect(await financial(paid)).toMatchObject({ finalCod: '0', paymentStatus: 'FULLY_PAID' });
    // Stored projections follow after the policy.activated consumer runs.
    const before = await admin.query<{ cod: string }>('SELECT final_cod::text AS cod FROM order_payment_summaries WHERE order_id = $1', [unpaid]);
    expect(before.rows[0]!.cod).toBe('830000'); // created after activation
    const v2 = await activate('shipping_fee', { collectFromRecipient: false, appliesTo: 'UNPAID_ONLY' });
    expect(v2.version).toBe(2);
    expect((await admin.query<{ cod: string }>('SELECT final_cod::text AS cod FROM order_payment_summaries WHERE order_id = $1', [unpaid])).rows[0]!.cod).toBe('830000');
    expect(await h.app.get(RefreshOrderSummaries).execute(world.a.id)).toBeGreaterThanOrEqual(2);
    expect((await admin.query<{ cod: string }>('SELECT final_cod::text AS cod FROM order_payment_summaries WHERE order_id = $1', [unpaid])).rows[0]!.cod).toBe('800000');
    const history = (await h.http().get('/policies').set(bearer(owner))).body.items.find((p: { key: string }) => p.key === 'shipping_fee').history as PolicyVersion[];
    expect(history.map((v) => [v.version, v.status])).toEqual([
      [2, 'ACTIVE'],
      [1, 'SUPERSEDED'],
    ]);
  });

  it('POL-08 the stored summaries after a policy change include a payment that was being verified meanwhile', { timeout: 60_000 }, async () => {
    const paid = await order('500000', '0');
    const rec = await h
      .http()
      .post(`/orders/${paid}/payments`)
      .set(bearer(staff))
      .set('Idempotency-Key', randomUUID())
      .send({ amount: '500000', method: 'BANK_TRANSFER', purpose: 'FULL', occurredAt: new Date().toISOString() });
    const verify = () => h.http().post(`/payments/${(rec.body as { transaction: { id: string } }).transaction.id}/verify`).set(bearer(owner)).send({ evidenceRef: 'sao-ke#8' }).then((r) => r);
    const { holding, waitsFor } = lockProbe(admin);
    let verifying!: ReturnType<typeof verify>;
    let refreshing!: Promise<number>;
    await holding('SELECT 1 FROM order_payment_summaries WHERE order_id', paid, async (holder) => {
      verifying = verify();
      const verifier = await waitsFor(holder); // the payment is verified, not committed
      refreshing = h.app.get(RefreshOrderSummaries).execute(world.a.id);
      await waitsFor(verifier);
    });
    expect((await verifying).status).toBe(200);
    await refreshing;
    const stored = await admin.query('SELECT payment_status, final_cod::text AS cod FROM order_payment_summaries WHERE order_id = $1', [paid]);
    expect(stored.rows).toEqual([{ payment_status: 'FULLY_PAID', cod: '0' }]);
  });

  it('POL-05 payment rules: a required deposit turns an unpaid order into DEPOSIT_PENDING and blocks it', async () => {
    const o = await order();
    expect((await financial(o)).paymentStatus).toBe('UNPAID');
    await activate('payment_rules', { depositRequired: true, blockWithoutRequiredDeposit: true, blockOnPaymentFailed: false });
    expect(await financial(o)).toMatchObject({ paymentStatus: 'DEPOSIT_PENDING', blocksSubmission: true });
    await activate('payment_rules', { depositRequired: false, blockWithoutRequiredDeposit: true, blockOnPaymentFailed: false });
  });

  const upload = (rows: string[], token: string) =>
    h
      .http()
      .post('/reconciliation/statements')
      .set(bearer(token))
      .set('Idempotency-Key', randomUUID())
      .send({ format: 'GENERIC_CSV', filename: 'sk.csv', content: ['date,amount,description,reference', ...rows].join('\n') });
  const line = (orderId: string, amount: string) => `${new Date().toISOString().slice(0, 19)}Z,${amount},CK LSC ${orderRef(orderId)},FT${randomUUID().slice(0, 12)}`;

  it('POL-06 auto-match marks an exact LSC-ref line MATCHED but a person still verifies; amount guesses are never automated', async () => {
    await activate('reconciliation', { autoMatchExactReference: true, autoVerifyExactMatch: false });
    const o = await order('500000', '0');
    const res = await upload([line(o, '200000')], staff);
    const item = res.body.items[0] as { status: string; transactionId: string };
    expect(item.status).toBe('PROPOSED');
    const tx = await admin.query('SELECT status, reconciliation_status FROM payment_transactions WHERE id = $1', [item.transactionId]);
    expect(tx.rows[0]).toEqual({ status: 'PENDING', reconciliation_status: 'MATCHED' });
    expect((await financial(o)).finalCod).toBe('500000');
  });

  it('POL-07 owner-approved auto-verify counts an exact match at once — but never when the approving owner recorded the payment (SoD)', async () => {
    await activate('reconciliation', { autoMatchExactReference: true, autoVerifyExactMatch: true });
    const o = await order('500000', '0');
    const res = await upload([line(o, '200000')], staff);
    const item = res.body.items[0] as { status: string; transactionId: string; note: string };
    expect(item).toMatchObject({ status: 'CONFIRMED', note: 'AUTO_VERIFIED_BY_POLICY' });
    const tx = await admin.query<{ status: string; reconciliation_status: string; verified_by: string }>('SELECT status, reconciliation_status, verified_by FROM payment_transactions WHERE id = $1', [item.transactionId]);
    expect(tx.rows[0]).toEqual({ status: 'VERIFIED', reconciliation_status: 'MATCHED', verified_by: world.a.owner.id });
    // The payment the import created and verified is announced for both changes (REC-08).
    const topics = await admin.query<{ topic: string }>("SELECT topic FROM outbox_events WHERE tenant_id = $1 AND payload->>'transactionId' = $2 ORDER BY topic", [world.a.id, item.transactionId]);
    expect(topics.rows.map((r) => r.topic)).toEqual(['payment.recorded', 'payment.verified']);
    expect(await financial(o)).toMatchObject({ finalCod: '300000', paymentStatus: 'PARTIALLY_PAID' });
    // The owner uploads → the owner recorded it → it stays a proposal for someone else.
    const o2 = await order('500000', '0');
    const own = await upload([line(o2, '100000')], owner);
    expect(own.body.items[0]).toMatchObject({ status: 'PROPOSED' });
    expect((await financial(o2)).finalCod).toBe('500000');
    await activate('reconciliation', { autoMatchExactReference: false, autoVerifyExactMatch: false });
  });

  it('POL-09 after a policy change every open order gets its summary, also in a shop with more orders than one part holds', async () => {
    await admin.query("INSERT INTO orders (tenant_id, customer_id, source) SELECT $1, $2, 'MANUAL' FROM generate_series(1, 1001)", [world.a.id, customerId]);
    const open = await admin.query<{ n: number; missing: number }>(
      "SELECT count(*)::int AS n, count(*) FILTER (WHERE s.order_id IS NULL)::int AS missing FROM orders o LEFT JOIN order_payment_summaries s ON s.order_id = o.id WHERE o.tenant_id = $1 AND o.status IN ('DRAFT', 'CONFIRMED')",
      [world.a.id],
    );
    expect(open.rows[0]!.missing).toBe(1001);
    expect(await h.app.get(RefreshOrderSummaries).execute(world.a.id)).toBe(open.rows[0]!.n);
    const left = await admin.query("SELECT 1 FROM orders o WHERE o.tenant_id = $1 AND o.status IN ('DRAFT', 'CONFIRMED') AND NOT EXISTS (SELECT 1 FROM order_payment_summaries s WHERE s.order_id = o.id)", [world.a.id]);
    expect(left.rowCount).toBe(0);
  });
});
