import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { letConfirm } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { recordTransactions } from './support/statements';
import { createWorld, type World } from './support/world';

interface OrderBody {
  id: string;
  status: string;
  version: number;
  warnings: string[];
  shipTo: { recipientName: string; phone: string; line: string; wardCode: string } | null;
  items: { id: string; status: string; quantity: number; unitPrice: string; sku: string }[];
  financial: { merchandiseTotal: string; finalCod: string; paymentStatus: string; calcVersion: string };
}

describe('orders and stock reservation (FR-ORD-1..4, FR-PRD-2)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let confirmer: string;
  let customerId: string;
  let addressId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'ord');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    confirmer = (await login(h, world.a.staff, world.a.slug)).accessToken;
    await letConfirm(h, owner, world.a.staff.membershipId);
    customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Chị Mai', phone: '0911222333' })).body as { id: string }).id;
    const addr = await h
      .http()
      .post(`/customers/${customerId}/addresses`)
      .set(bearer(owner))
      .send({ recipientName: 'Trần Thị Mai', phone: '0911222333', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' });
    addressId = (addr.body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** A fresh variant with the given stock, so tests don't share stock. */
  const variant = async (sellableQty: number, price = '150000'): Promise<string> => {
    const sku = `V-${randomUUID().slice(0, 8)}`;
    const res = await h.http().post('/products').set(bearer(owner)).send({ name: `Sản phẩm ${sku}`, variants: [{ sku, price, sellableQty }] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body as { variants: { id: string }[] }).variants[0]!.id;
  };
  const stock = async (variantId: string) => (await admin.query<{ q: number }>('SELECT sellable_qty AS q FROM product_variants WHERE id = $1', [variantId])).rows[0]!.q;
  const createOrder = (body: object, token = owner) =>
    h
      .http()
      .post('/orders')
      .set(bearer(token))
      .set('Idempotency-Key', randomUUID())
      .send({ customerId, ...body });

  it('STK-01 an order reserves stock at the server-side price; money comes from the calculator as decimal strings', async () => {
    const v = await variant(3);
    const res = await createOrder({ items: [{ variantId: v, quantity: 2, unitPrice: '1' }], shippingFee: '30000' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const o = res.body as OrderBody;
    expect(o.items[0]).toMatchObject({ status: 'ACTIVE', quantity: 2, unitPrice: '150000' });
    expect(o.financial).toMatchObject({ calcVersion: 'FIN-1', merchandiseTotal: '300000', finalCod: '300000', paymentStatus: 'UNPAID' });
    expect(await stock(v)).toBe(1);
    const r = await admin.query("SELECT quantity FROM stock_reservations WHERE order_item_id = $1 AND status = 'RESERVED'", [o.items[0]!.id]);
    expect(r.rows).toEqual([{ quantity: 2 }]);
    expect(res.headers.etag).toBe('"1"');
  });

  it('ORD-01 creation is idempotent per source comment: same order, stock reserved once', async () => {
    const v = await variant(5);
    const body = { source: 'COMMENT', sourceRef: `cmt-${randomUUID()}`, items: [{ variantId: v, quantity: 1 }] };
    const first = await createOrder(body);
    const second = await createOrder(body);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect((second.body as OrderBody).id).toBe((first.body as OrderBody).id);
    expect(await stock(v)).toBe(4);
    const n = await admin.query('SELECT 1 FROM orders WHERE tenant_id = $1 AND source_ref = $2', [world.a.id, body.sourceRef]);
    expect(n.rowCount).toBe(1);
    expect((await createOrder({ source: 'COMMENT', items: [] })).status).toBe(400); // sourceRef required
  });

  it('ORD-03 one comment never becomes two order items; the losing order rolls back completely', async () => {
    const v = await variant(5);
    const commentId = `c-${randomUUID()}`;
    expect((await createOrder({ items: [{ variantId: v, quantity: 1, sourceCommentId: commentId }] })).status).toBe(201);
    const dup = await createOrder({ notes: 'dup', items: [{ variantId: v, quantity: 2, sourceCommentId: commentId }] });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('COMMENT_ALREADY_ORDERED');
    expect(await stock(v)).toBe(4);
    expect((await admin.query("SELECT 1 FROM orders WHERE tenant_id = $1 AND notes = 'dup'", [world.a.id])).rowCount).toBe(0);
  });

  it('STK-02 short stock waitlists the item (no partial reservation) and blocks confirmation', async () => {
    const v = await variant(1);
    const o = (await createOrder({ items: [{ variantId: v, quantity: 2 }] })).body as OrderBody;
    expect(o.items[0]!.status).toBe('WAITLISTED');
    expect(o.warnings).toContain('STOCK_SHORTAGE');
    expect(o.financial.merchandiseTotal).toBe('0'); // waitlisted units are not sold yet
    expect(await stock(v)).toBe(1);
    const confirm = await h.http().post(`/orders/${o.id}/confirm`).set(bearer(confirmer)).set('If-Match', '"1"');
    expect(confirm.status).toBe(409);
    expect(confirm.body.code).toBe('ORDER_NOT_CONFIRMABLE');
    // Lowering the quantity retries the reservation.
    const fixed = await h.http().patch(`/order-items/${o.items[0]!.id}`).set(bearer(owner)).set('If-Match', '"1"').send({ quantity: 1 });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect((fixed.body as OrderBody).items[0]!.status).toBe('ACTIVE');
    expect(await stock(v)).toBe(0);
  });

  it('STK-03 concurrent orders never oversell: exactly the available units are reserved', async () => {
    const v = await variant(5);
    const results = await Promise.all(Array.from({ length: 12 }, () => createOrder({ items: [{ variantId: v, quantity: 1 }] })));
    for (const r of results) expect(r.status, JSON.stringify(r.body)).toBe(201);
    const statuses = results.map((r) => (r.body as OrderBody).items[0]!.status);
    expect(statuses.filter((s) => s === 'ACTIVE')).toHaveLength(5);
    expect(statuses.filter((s) => s === 'WAITLISTED')).toHaveLength(7);
    expect(await stock(v)).toBe(0);
    const reserved = await admin.query<{ n: string }>("SELECT coalesce(sum(quantity), 0)::text AS n FROM stock_reservations WHERE variant_id = $1 AND status = 'RESERVED'", [v]);
    expect(reserved.rows[0]!.n).toBe('5');
  });

  it('STK-04 quantity changes, removal and cancellation move stock back; a short increase changes nothing', async () => {
    const v = await variant(4);
    let o = (await createOrder({ items: [{ variantId: v, quantity: 2 }] })).body as OrderBody;
    const itemId = o.items[0]!.id;
    const tooMany = await h.http().patch(`/order-items/${itemId}`).set(bearer(owner)).set('If-Match', '"1"').send({ quantity: 9 });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.code).toBe('INSUFFICIENT_STOCK');
    expect(await stock(v)).toBe(2);
    o = (await h.http().patch(`/order-items/${itemId}`).set(bearer(owner)).set('If-Match', '"1"').send({ quantity: 1 })).body as OrderBody;
    expect(o.version).toBe(2);
    expect(await stock(v)).toBe(3);
    const second = await h.http().post(`/orders/${o.id}/items`).set(bearer(owner)).set('If-Match', '"2"').send({ variantId: v, quantity: 2 });
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(await stock(v)).toBe(1);
    const removed = await h.http().post(`/order-items/${itemId}/remove`).set(bearer(owner)).set('If-Match', '"3"');
    expect(removed.status).toBe(200);
    expect(await stock(v)).toBe(2);
    const cancelled = await h.http().post(`/orders/${o.id}/cancel`).set(bearer(owner)).set('If-Match', '"4"').send({ reason: 'Khách đổi ý' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'Khách đổi ý' });
    expect(await stock(v)).toBe(4);
    const afterCancel = await h.http().patch(`/orders/${o.id}`).set(bearer(owner)).set('If-Match', '"5"').send({ notes: 'x' });
    expect(afterCancel.status).toBe(409);
    expect(afterCancel.body.code).toBe('ORDER_CANCELLED');
    const open = await admin.query("SELECT 1 FROM stock_reservations sr JOIN order_items oi ON oi.id = sr.order_item_id WHERE oi.order_id = $1 AND sr.status = 'RESERVED'", [o.id]);
    expect(open.rowCount).toBe(0);
  });

  it('STK-04 a cancellation gives the products back in the order of their ids, whatever the order of the lines: two flows with the same products cannot wait for each other', async () => {
    const [first, last] = [await variant(5), await variant(5)].sort();
    const o = (await createOrder({ items: [{ variantId: last, quantity: 1 }] })).body as OrderBody;
    expect((await h.http().post(`/orders/${o.id}/items`).set(bearer(owner)).set('If-Match', '"1"').send({ variantId: first, quantity: 1 })).status).toBe(201);
    const recorded = recordTransactions();
    const cancelled = await h.http().post(`/orders/${o.id}/cancel`).set(bearer(owner)).set('If-Match', '"2"').send({ reason: 'Khách đổi ý' });
    recorded.stop();
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(recorded.committed.flat().filter((s) => s.text.startsWith('UPDATE product_variants SET sellable_qty')).map((s) => s.params[0])).toEqual([first, last]);
  });

  it('ORD-04 the delivery address is a frozen, encrypted snapshot of the default address', async () => {
    const v = await variant(2);
    const o = (await createOrder({ items: [{ variantId: v, quantity: 1 }] })).body as OrderBody;
    expect(o.shipTo).toMatchObject({ recipientName: 'Trần Thị Mai', phone: '0911222333', line: '5 Hàng Bài', wardCode: '00004' });
    const addr = (await h.http().get(`/customers/${customerId}`).set(bearer(owner))).body as { addresses: { id: string; version: number }[] };
    const version = addr.addresses.find((a) => a.id === addressId)!.version;
    await h.http().patch(`/addresses/${addressId}`).set(bearer(owner)).set('If-Match', `"${version}"`).send({ line: '99 Phố Huế' });
    const again = (await h.http().get(`/orders/${o.id}`).set(bearer(owner))).body as OrderBody;
    expect(again.shipTo?.line).toBe('5 Hàng Bài');
    const row = await admin.query('SELECT * FROM orders WHERE id = $1', [o.id]);
    expect(JSON.stringify(row.rows)).not.toMatch(/Hàng Bài|0911222333|Trần Thị Mai/);
    const list = await h.http().get('/orders').set(bearer(owner));
    expect(list.status).toBe(200);
    expect(JSON.stringify(list.body)).not.toMatch(/Hàng Bài|0911222333|Trần Thị Mai/);
  });

  it('ORD-05 confirmation needs If-Match, an address and items; every change bumps the version and emits an outbox event', async () => {
    const other = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Không địa chỉ' })).body as { id: string }).id;
    const v = await variant(2);
    const o = (await createOrder({ customerId: other, items: [{ variantId: v, quantity: 1 }] })).body as OrderBody;
    expect(o.shipTo).toBeNull();
    expect((await h.http().post(`/orders/${o.id}/confirm`).set(bearer(confirmer))).status).toBe(428);
    const noAddress = await h.http().post(`/orders/${o.id}/confirm`).set(bearer(confirmer)).set('If-Match', '"1"');
    expect(noAddress.status).toBe(409);
    expect(noAddress.body.meta?.reasons ?? noAddress.body.reasons).toEqual(['ADDRESS_MISSING']);
    const done = await createOrder({ items: [{ variantId: v, quantity: 1 }] });
    const confirmed = await h.http().post(`/orders/${(done.body as OrderBody).id}/confirm`).set(bearer(confirmer)).set('If-Match', '"1"');
    expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
    expect(confirmed.body).toMatchObject({ status: 'CONFIRMED', version: 2 });
    const stale = await h.http().patch(`/orders/${(done.body as OrderBody).id}`).set(bearer(owner)).set('If-Match', '"1"').send({ notes: 'x' });
    expect(stale.status).toBe(412);
    const topics = await admin.query<{ topic: string }>("SELECT topic FROM outbox_events WHERE tenant_id = $1 AND payload->>'orderId' = $2 ORDER BY created_at", [
      world.a.id,
      (done.body as OrderBody).id,
    ]);
    expect(topics.rows.map((r) => r.topic)).toEqual(['order.created', 'order.confirmed']);
  });

  it('ORD-06 money input is validated: no JSON numbers, no discount above the subtotal', async () => {
    const v = await variant(2, '100000');
    expect((await createOrder({ items: [{ variantId: v, quantity: 1 }], shippingFee: 30000 })).status).toBe(400);
    const tooMuch = await createOrder({ items: [{ variantId: v, quantity: 1 }], orderDiscount: '100001' });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.code).toBe('FINANCIAL_INPUT_INVALID');
    expect(await stock(v)).toBe(2); // rolled back, stock untouched
    const lineTooMuch = await createOrder({ items: [{ variantId: v, quantity: 1, lineDiscount: '100001' }] });
    expect(lineTooMuch.status).toBe(400);
    expect(lineTooMuch.body.code).toBe('LINE_DISCOUNT_TOO_LARGE');
  });

  it('ORD-06 fewer pieces and a smaller discount of their line go in together: neither fits without the other', async () => {
    const v = await variant(5, '100000');
    const o = (await createOrder({ items: [{ variantId: v, quantity: 3, lineDiscount: '250000' }] })).body as OrderBody;
    const change = (body: object) => h.http().patch(`/order-items/${o.items[0]!.id}`).set(bearer(owner)).set('If-Match', '"1"').send(body).then((r) => r);
    const alone = await change({ quantity: 1 });
    expect([alone.status, alone.body.code]).toEqual([400, 'LINE_DISCOUNT_TOO_LARGE']);
    const both = await change({ quantity: 1, lineDiscount: '50000' });
    expect([both.status, both.body]).toMatchObject([200, { version: 2, items: [{ status: 'ACTIVE', quantity: 1 }], financial: { finalCod: '50000' } }]);
    expect(await stock(v)).toBe(4);
  });

  describe('ORD-12 a line that waits for goods, when somebody tries the stock again by naming the quantity that it has', () => {
    const change = (orderItemId: string, version: number, body: object) => h.http().patch(`/order-items/${orderItemId}`).set(bearer(owner)).set('If-Match', `"${version}"`).send(body).then((r) => r);
    const setStock = (variantId: string, q: number) => admin.query('UPDATE product_variants SET sellable_qty = $2 WHERE id = $1', [variantId, q]);
    const entries = async (orderId: string) => (await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2", [world.a.id, orderId])).rowCount;

    it('still short: 409, and nothing changes; there again: it gets them; a new discount alone tries nothing', async () => {
      const v = await variant(1);
      const o = (await createOrder({ items: [{ variantId: v, quantity: 2 }] })).body as OrderBody;
      const { id, sku } = o.items[0]!;
      const before = await entries(o.id);
      const short = await change(id, 1, { quantity: 2, lineDiscount: '10000' });
      expect([short.status, short.body.code, short.body.meta]).toEqual([409, 'INSUFFICIENT_STOCK', { sku, requested: 2 }]);
      expect((await h.http().get(`/orders/${o.id}`).set(bearer(owner))).body).toMatchObject({ version: 1, items: [{ status: 'WAITLISTED', quantity: 2, lineDiscount: '0' }] });
      expect([await stock(v), await entries(o.id)]).toEqual([1, before]);

      await setStock(v, 5);
      expect((await change(id, 1, { lineDiscount: '10000' })).body).toMatchObject({ version: 2, items: [{ status: 'WAITLISTED', quantity: 2 }], financial: { merchandiseTotal: '0' } });
      expect(await stock(v)).toBe(5);
      const got = await change(id, 2, { quantity: 2, lineDiscount: '20000' });
      expect(got.status, JSON.stringify(got.body)).toBe(200);
      expect(got.body).toMatchObject({ version: 3, items: [{ status: 'ACTIVE', quantity: 2 }], financial: { merchandiseTotal: '280000' }, warnings: [] });
      expect(await stock(v)).toBe(3);
      expect((await change(id, 3, { quantity: 2 })).body, 'a line that has its goods takes no more').toMatchObject({ items: [{ status: 'ACTIVE', quantity: 2 }] });
      expect(await stock(v)).toBe(3);
    });

    it('the last piece, for two orders at once: one gets it, and the other one is told', async () => {
      const v = await variant(0);
      const waiting = await Promise.all([1, 2].map(async () => ((await createOrder({ items: [{ variantId: v, quantity: 1 }] })).body as OrderBody).items[0]!.id));
      await setStock(v, 1);
      const answers = await Promise.all(waiting.map((id) => change(id, 1, { quantity: 1 })));
      expect(answers.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await stock(v)).toBe(0);
      expect((await admin.query("SELECT 1 FROM stock_reservations WHERE variant_id = $1 AND status = 'RESERVED'", [v])).rowCount).toBe(1);
    });
  });

  it('ORD-12 one line more than the stock has: it waits in a draft, and an order that is confirmed does not take it', async () => {
    const [plenty, scarce] = [await variant(10), await variant(1)];
    const o = (await createOrder({ items: [{ variantId: plenty, quantity: 1 }] })).body as OrderBody;
    const add = (version: number, quantity: number) => h.http().post(`/orders/${o.id}/items`).set(bearer(owner)).set('If-Match', `"${version}"`).send({ variantId: scarce, quantity });
    const written = async () => (await admin.query('SELECT (SELECT count(*) FROM audit_logs WHERE tenant_id = $1)::int AS entries, (SELECT count(*) FROM outbox_events WHERE tenant_id = $1)::int AS events', [world.a.id])).rows;
    const waits = await add(1, 2);
    expect([waits.status, waits.body]).toMatchObject([201, { version: 2, warnings: ['STOCK_SHORTAGE'] }]);
    expect((await h.http().post(`/order-items/${(waits.body as OrderBody).items.find((i) => i.status === 'WAITLISTED')!.id}/remove`).set(bearer(owner)).set('If-Match', '"2"')).status).toBeLessThan(300);
    await admin.query("UPDATE orders SET status = 'CONFIRMED', version = version + 1 WHERE id = $1", [o.id]);

    const before = await written();
    const short = await add(4, 2);
    expect([short.status, short.body.code, short.body.meta]).toEqual([409, 'INSUFFICIENT_STOCK', { variantId: scarce, requested: 2 }]);
    expect(await written(), 'nothing was written').toEqual(before);
    expect((await h.http().get(`/orders/${o.id}`).set(bearer(owner))).body).toMatchObject({ version: 4, items: [{ variantId: plenty }, { status: 'REMOVED' }] });
    expect(await stock(scarce)).toBe(1);
    const fits = await add(4, 1);
    expect([fits.status, (fits.body as OrderBody).items.at(-1)]).toMatchObject([201, { variantId: scarce, status: 'ACTIVE' }]);
    expect(await stock(scarce)).toBe(0);
  });

  it("ORD-07 another shop's variant or customer cannot be ordered", async () => {
    const bVariant = world.bEntities.variant[0]!;
    const res = await createOrder({ items: [{ variantId: bVariant, quantity: 1 }] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VARIANT_NOT_SELLABLE');
    const bCustomer = world.bEntities.customer[0]!;
    const res2 = await createOrder({ customerId: bCustomer, items: [] });
    expect(res2.status).toBe(400);
    expect(res2.body.code).toBe('UNKNOWN_CUSTOMER');
  });
});
