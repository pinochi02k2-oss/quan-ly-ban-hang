import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orderRef } from '../src/modules/payments/domain/vietqr';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/**
 * Phase 6 gate (IMPLEMENTATION_PLAN): "demo of comment → order → payment → COD breakdown", as one
 * executable scenario through the public API only. The log lines are the demo transcript (CI output).
 */
describe('DEMO-06 comment → order → payment → COD breakdown', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let finance: string;
  const say = (line: string) => console.log(`[demo] ${line}`);

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'demo');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const fin = await admin.query<{ id: string }>("SELECT id FROM roles WHERE tenant_id = $1 AND code = 'finance_reviewer'", [world.a.id]);
    await admin.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)', [world.a.id, world.a.staff.membershipId, fin.rows[0]!.id]);
    finance = (await login(h, world.a.staff, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  it('runs the whole Phase 6 flow and explains the COD', async () => {
    const api = h.http();
    // 1. Catalog and a livestream with a live code.
    const product = (await api.post('/products').set(bearer(owner)).send({
      name: 'Áo thun A12',
      variants: [
        { sku: 'A12-DO-M', attributes: { color: 'Đỏ', size: 'M' }, price: '250000', sellableQty: 10 },
        { sku: 'A12-DO-L', attributes: { color: 'Đỏ', size: 'L' }, price: '250000', sellableQty: 10 },
      ],
    })).body as { id: string };
    const account = (await api.post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `demo-${randomUUID().slice(0, 6)}`, displayName: 'Live bán tay' })).body as { id: string };
    const live = (await api.post('/livestreams').set(bearer(owner)).send({ socialAccountId: account.id, title: 'Live tối thứ Sáu' })).body as { id: string };
    await api.post(`/livestreams/${live.id}/items`).set(bearer(owner)).send({ liveCode: 'A12', productId: product.id });
    await api.post(`/livestreams/${live.id}/start`).set(bearer(owner));
    say('catalog: A12 (Đỏ M / Đỏ L) at 250,000đ; livestream LIVE with code A12');

    // 2. A customer comments; the rule parser turns it into a draft order with stock reserved.
    const imported = await api
      .post(`/livestreams/${live.id}/comments/import`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ comments: [{ platformCommentId: 'cmt-1', authorPlatformId: 'fb-lan', authorName: 'Lan Nguyễn', text: 'chốt A12 đỏ size M x2', platformCreatedAt: new Date(h.clock.now() - 60_000).toISOString() }] });
    expect(imported.body).toMatchObject({ ordered: 1, review: 0 });
    const order = (await admin.query<{ id: string }>('SELECT id FROM orders WHERE livestream_id = $1', [live.id])).rows[0]!;
    say(`comment "chốt A12 đỏ size M x2" → draft order ${orderRef(order.id)} (2 × A12-DO-M reserved)`);

    // 3. The customer gets an address on the order and pays a deposit by bank transfer (VietQR).
    const view = (await api.get(`/orders/${order.id}`).set(bearer(owner))).body as { customerId: string; version: number };
    const address = (await api.post(`/customers/${view.customerId}/addresses`).set(bearer(owner)).send({ recipientName: 'Nguyễn Thị Lan', phone: '0912 345 678', provinceCode: '79', wardCode: '26734', line: '12 Lê Lợi' })).body as { id: string };
    await api.patch(`/orders/${order.id}`).set(bearer(owner)).set('If-Match', `"${view.version}"`).send({ addressId: address.id, shippingFee: '30000' });
    await api.post('/payee-accounts').set(bearer(owner)).send({ bankBin: '970436', accountNumber: '0011223344', accountName: 'SHOP DEMO' });
    const qr = (await api.get(`/orders/${order.id}/vietqr`).query({ amount: '200000' }).set(bearer(owner))).body as { purpose: string; payload: string };
    expect(qr.purpose).toBe(`LSC ${orderRef(order.id)}`);
    say(`VietQR for a 200,000đ deposit, description "${qr.purpose}" (payload ${qr.payload.length} chars, CRC ${qr.payload.slice(-4)})`);

    // 4. The bank statement arrives; the import proposes the match, a different person confirms it.
    const day = new Date(h.clock.now() + 7 * 3_600_000);
    const date = `${day.getUTCDate()}/${day.getUTCMonth() + 1}/${day.getUTCFullYear()}`;
    const statement = await api
      .post('/reconciliation/statements')
      .set(bearer(finance))
      .set('Idempotency-Key', randomUUID())
      .send({ format: 'GENERIC_CSV', filename: 'vcb-27-11.csv', content: `date,amount,description,reference\n${date},"200.000",CK ${qr.purpose} LAN,FT-DEMO-1` });
    const item = (statement.body as { items: { id: string; status: string }[] }).items[0]!;
    expect(item.status).toBe('PROPOSED');
    const before = (await api.get(`/orders/${order.id}/financial-summary`).set(bearer(owner))).body as { finalCod: string; paymentStatus: string };
    say(`statement line → proposal; before confirmation COD is still ${before.finalCod}đ (${before.paymentStatus})`);
    expect(before.finalCod).toBe('500000');
    expect((await api.post(`/reconciliation/items/${item.id}/confirm`).set(bearer(finance))).status).toBe(403); // the importer recorded it
    expect((await api.post(`/reconciliation/items/${item.id}/confirm`).set(bearer(owner))).status).toBe(200);

    // 5. The COD breakdown, straight from OrderFinancialCalculator.
    const s = (await api.get(`/orders/${order.id}/financial-summary`).set(bearer(owner))).body as Record<'merchandiseTotal' | 'netVerifiedPaid' | 'outstandingMerchandise' | 'shippingFeeToCollect' | 'finalCod' | 'paymentStatus' | 'calcVersion', string> & { reasonCodes: string[] };
    say(`merchandise ${s.merchandiseTotal} − verified paid ${s.netVerifiedPaid} = outstanding ${s.outstandingMerchandise}; shipping to collect ${s.shippingFeeToCollect}; FINAL COD ${s.finalCod} (${s.paymentStatus}, ${s.calcVersion})`);
    say(`reason codes: ${s.reasonCodes.join(', ')}`);
    expect(s).toMatchObject({ merchandiseTotal: '500000', netVerifiedPaid: '200000', outstandingMerchandise: '300000', shippingFeeToCollect: '0', finalCod: '300000', paymentStatus: 'PARTIALLY_PAID', calcVersion: 'FIN-1' });
  });
});
