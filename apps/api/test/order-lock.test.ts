import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateShipment } from '../src/modules/shipping/application/tracking';
import { buildHandlers } from '../src/worker-handlers';
import { insertResolvedHold, LIVE_ROWS } from './support/carrier-rows';
import { answer, CAME_BACK, CANCELLED_THERE, failed, openChangeShop, type Buyer, type ChangeShop } from './support/changes';
import { letConfirm } from './support/flows';
import { adminPool, bearer, createHarness, type Harness } from './support/harness';

const LOCKED = '409 ORDER_LOCKED_AFTER_SUBMISSION';

/**
 * Step E3 of 11.E (STEP_11E_PLAN §5, ADR-016 D2.4 and §3.3 point 4): when a carrier has an order, or may have it, what the order says is
 * changed only by a request that a second person approves (steps E1 and E2). Whatever else would write it is refused, or leaves it out.
 */
describe('the lock on orders that a carrier has or may have (LCK-01 to 12, RVW-03)', { timeout: 120_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;
  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'lck');
    await letConfirm(h, x.owner, x.a.staff.membershipId);
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** What somebody does with an order or a line of it, as the screen sends it: with the version that it shows. */
  type Deed = readonly [method: 'post' | 'patch', path: string, body?: object, token?: string];
  const send = async (orderId: string, [method, path, body = {}, token = x.owner]: Deed, version?: number) => {
    const r = await h.http()[method](path).set(bearer(token)).set('If-Match', `"${version ?? (await x.versionOf(orderId))}"`).send(body);
    return { status: r.status, body: r.body as { code?: string; meta?: Record<string, unknown> } };
  };
  const cancelling = (o: string): Deed => ['post', `/orders/${o}/cancel`, { reason: 'Khách đổi ý' }];
  const cancel = async (o: string) => answer(await send(o, cancelling(o)));
  const newNotes = (o: string): Deed => ['patch', `/orders/${o}`, { notes: `giao lúc ${randomUUID()}` }];
  const edit = async (o: string) => answer(await send(o, newNotes(o)));
  const orderStatus = async (o: string) => (await x.orderNow(o)).status;
  /** Somebody reports a second waybill of the order, which puts a hold on it. */
  const hold = async (o: string) => expect((await x.post(`/orders/${o}/hold-reports`, x.owner, { carrierCode: 'GHN', waybill: `GHN-${randomUUID().slice(0, 6)}`, reason: 'khách báo có hai vận đơn' })).status).toBe(201);

  /** Everything that staff can do with what an order says. The confirmation is not one of them, and is locked like them. */
  const DEEDS: [string, (o: string) => Promise<Deed>][] = [
    ['LCK-01 another address', async (o) => ['patch', `/orders/${o}`, { addressId: await x.otherAddress(o) }]],
    ['LCK-01 an address typed for it', async (o) => ['post', `/orders/${o}/address`, { recipientName: 'Chị Hoa', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: `${randomUUID().slice(0, 4)} Hàng Bài` }]],
    ['LCK-02 one product more', async (o) => ['post', `/orders/${o}/items`, { variantId: x.hat, quantity: 1 }]],
    ['LCK-02 one product less', async (o) => ['post', `/order-items/${(await x.linesOf(o)).hat}/remove`]],
    ['LCK-03 the quantity of a product', async (o) => ['patch', `/order-items/${(await x.linesOf(o)).shirt}`, { quantity: 2 }]],
    ['LCK-04 the discount of a product', async (o) => ['patch', `/order-items/${(await x.linesOf(o)).shirt}`, { lineDiscount: '30000' }]],
    ['LCK-04 the shipping fee', async (o) => ['patch', `/orders/${o}`, { shippingFee: '25000' }]],
    ['LCK-04 the discount of the order', async (o) => ['patch', `/orders/${o}`, { orderDiscount: '15000' }]],
    ['LCK-06 the notes', async (o) => newNotes(o)],
    ['LCK-06 the notes that it has already', async (o) => ['patch', `/orders/${o}`, { notes: (await x.orderNow(o)).notes }]],
  ];
  const confirmation = (o: string): Deed => ['post', `/orders/${o}/confirm`, {}, x.staff];

  describe('what staff do with the order itself', () => {
    it('LCK-01 to 04, 06, 09 nothing of it is possible for an order that a carrier has: 409, and nothing is written', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      for (const [what, make] of [...DEEDS, ['LCK-09 the confirmation by hand', async (id: string) => confirmation(id)] as const]) {
        const deed = await make(o.id);
        const before = await x.written();
        expect([what, answer(await send(o.id, deed))]).toEqual([what, LOCKED]);
        expect(await x.written(), what).toEqual(before);
      }
    });

    it('the same is possible while the order is approved and not sent, or not approved at all', async () => {
      const o = await x.approved('unpaid');
      for (const [what, make] of DEEDS) expect([what, answer(await send(o.id, await make(o.id)))]).toEqual([what, what.startsWith('LCK-02 one product more') ? '201' : '200']);
      expect(answer(await send(o.id, confirmation(o.id)))).toBe('409 ORDER_NOT_DRAFT'); // the approval has confirmed it
      expect(await x.submit(o.approvalItemId)).toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
      expect(await cancel(o.id)).toBe('200');
    });

    it('what is refused first: an order that is not there or is cancelled, a version that is too old, a person who may not, a reason with a phone number', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      for (const id of [randomUUID(), x.others.order[0]!]) expect(answer(await send(id, newNotes(id), 1))).toBe('404 NOT_FOUND');
      expect(answer(await send(o.id, newNotes(o.id), (await x.versionOf(o.id)) - 1))).toBe('412 VERSION_CONFLICT');
      expect(answer(await send(o.id, cancelling(o.id), (await x.versionOf(o.id)) - 1))).toBe('412 VERSION_CONFLICT');
      expect(answer(await send(o.id, ['post', `/orders/${o.id}/confirm`]))).toBe('403 CONFIRMER_ROLE_MISSING');
      expect(answer(await send(o.id, ['post', `/orders/${o.id}/cancel`, { reason: 'gọi 0912345678' }]))).toBe('400 CONTACT_DATA_IN_NOTE');
      await x.portal(await x.cancelling(o.id), CANCELLED_THERE);
      expect(await orderStatus(o.id)).toBe('CANCELLED');
      expect([await edit(o.id), await cancel(o.id)]).toEqual(['409 ORDER_CANCELLED', '409 ORDER_CANCELLED']);
    });

    it('an approved request still changes it: it is the one way', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      await x.applied(o.id, { notes: 'giao buổi tối', shippingFee: '20000' });
      expect(await x.orderNow(o.id)).toMatchObject({ notes: 'giao buổi tối', fee: '20000' });
      expect(await edit(o.id)).toBe(LOCKED);
    });
  });

  describe('LCK-12 how long an order is locked', () => {
    const resolvedHold = async (o: string) => insertResolvedHold(admin, { tenantId: x.a.id, orderId: o, userId: x.a.owner.id });
    it.each<[string, () => Promise<string>]>([
      ...LIVE_ROWS.map(({ status, held }): [string, () => Promise<string>] => [`its carrier row is ${status}`, async () => (await x.withRow(status, held, 'unpaid')).id]),
      ['its sending failed for good, and a late waybill of it was kept', async () => {
        const o = await x.withRow('FAILED_FINAL', {}, 'unpaid');
        await x.keepLate(o);
        return o.id;
      }],
      ['a hold on it is open, and it was never sent', async () => {
        const { id } = await x.approved('unpaid');
        await hold(id);
        return id;
      }],
      ['its sending failed for good, and a hold on it is open', async () => {
        const { id } = await x.withRow('FAILED_FINAL', {}, 'unpaid');
        await hold(id);
        return id;
      }],
      ['a hold on it was taken back, and a carrier has it', async () => {
        const { id } = await x.sent('CREATED', 'unpaid');
        await resolvedHold(id);
        return id;
      }],
      ...['PICKUP_PENDING', 'PICKED_UP', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING'].map((state): [string, () => Promise<string>] => [`its parcel is ${state}`, async () => (await x.sent(state, 'unpaid')).id]),
    ])('it is locked when %s', async (_why, make) => {
      const id = await make();
      const before = await x.written();
      expect([await edit(id), await cancel(id)]).toEqual([LOCKED, LOCKED]);
      expect(await x.written()).toEqual(before);
    });

    it.each<[string, () => Promise<string>]>([
      ['its sending failed for good', async () => (await x.withRow('FAILED_FINAL', {}, 'unpaid')).id],
      ['its sending failed for good, and a hold on it was taken back', async () => {
        const { id } = await x.withRow('FAILED_FINAL', {}, 'unpaid');
        await resolvedHold(id);
        return id;
      }],
      ['a hold on it was taken back, and it was never sent', async () => {
        const { id } = await x.approved('unpaid');
        await resolvedHold(id);
        return id;
      }],
    ])('it is free when %s', async (_why, make) => {
      const id = await make();
      expect([await edit(id), await cancel(id), await orderStatus(id)]).toEqual(['200', '200', 'CANCELLED']);
    });
  });

  describe('LCK-05 the direct cancellation (11.E-B5)', () => {
    const WAYS_TO_END: [string, string[]][] = [
      ['was cancelled', ['cancelled']],
      ['came back', ['picked_up', 'in_transit', 'returning', 'returned']],
    ];
    /** An order whose parcel has ended, as the carrier itself reports. */
    const ended = async (states: string[], buyer: Buyer = 'unpaid') => {
      const o = await x.sent('CREATED', buyer);
      expect(await cancel(o.id), 'before the report').toBe(LOCKED);
      await x.carrierSays((await x.parcelOf(o.id)).id, states);
      return o;
    };

    it.each(WAYS_TO_END)('the carrier has reported that the parcel %s: the order can be cancelled, and what it says stays locked', async (_what, states) => {
      const o = await ended(states);
      const [frozen, calls, stock] = [await x.frozen(o.id), x.calls(), (await x.written()).stock as number];
      expect(await edit(o.id)).toBe(LOCKED);
      expect(await cancel(o.id)).toBe('200');
      expect(await x.orderNow(o.id)).toMatchObject({ status: 'CANCELLED', lines: ['shirt ACTIVE 3 x 500000 - 20000 holds 0', 'hat ACTIVE 1 x 100000 - 0 holds 0'] });
      expect((await x.written()).stock).toBe(stock + 4);
      expect([await x.frozen(o.id), x.calls()], 'the records of the parcel stay, and no carrier is asked').toEqual([frozen, calls]);
    });

    it('not while the shop holds money of the buyer; when it has gone back, yes', async () => {
      const o = await ended(['cancelled'], 'deposit');
      expect(await cancel(o.id)).toBe('409 ORDER_HAS_PAYMENTS');
      await x.refunded(o.id);
      expect(await cancel(o.id)).toBe('200');
    });

    it('not when only a person has written down that the parcel was cancelled, until the carrier says it as well', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const request = await x.cancelling(o.id);
      await x.portal(request, CANCELLED_THERE);
      expect(await x.portal(request, failed('MONEY_KEPT'))).toMatchObject({ body: { status: 'FAILED' } }); // so no request is open
      await x.refunded(o.id);
      expect(await cancel(o.id)).toBe(LOCKED);
      const parcel = await x.parcelOf(o.id);
      expect(parcel).toMatchObject({ status: 'CANCELLED', marked: expect.any(Date) as Date });
      await x.carrierSays(parcel.id, ['cancelled']);
      expect(await cancel(o.id)).toBe('200');
    });

    it('not when a person has written down that a parcel without tracking came back: the carrier never says it, so it takes another request', async () => {
      const o = await x.withRow('SUCCEEDED', { channel: 'FILE_B', codAccepted: '1370000', waybill: `KHO${randomUUID().slice(0, 8)}` }, 'deposit');
      await h.app.get(CreateShipment).execute(x.actor, o.result);
      const request = await x.cancelling(o.id);
      await x.portal(request, CAME_BACK);
      expect(await x.portal(request, failed('MONEY_KEPT'))).toMatchObject({ body: { status: 'FAILED' } });
      await x.refunded(o.id);
      expect(await x.parcelOf(o.id)).toMatchObject({ status: 'RETURNED', marked: expect.any(Date) as Date });
      expect(await cancel(o.id)).toBe(LOCKED);
      await x.cancelling(o.id);
      expect(await orderStatus(o.id)).toBe('CANCELLED');
    });

    it.each(['CREATED', 'PICKUP_PENDING'])('another parcel of the order that is %s does not stand against it: nobody has picked it up (K-4.5)', async (state) => {
      const o = await x.sent(state, 'unpaid');
      const late = await x.lateParcel(await x.keepLate(o));
      expect(await cancel(o.id)).toBe(LOCKED);
      await x.carrierSays(late, ['cancelled']);
      expect(await cancel(o.id)).toBe('200');
    });

    it('not while another parcel of the order is moving: only the one that counts has come back', async () => {
      const o = await x.sent('IN_TRANSIT', 'unpaid');
      const first = await x.parcelOf(o.id);
      const late = await x.lateParcel(await x.keepLate(o));
      await x.carrierSays(first.id, ['returning', 'returned']);
      expect(await cancel(o.id), 'the one that does not count any more has ended').toBe(LOCKED);
      await x.directly("UPDATE shipments SET status = 'IN_TRANSIT', end_unconfirmed_since = NULL WHERE id = $1", [first.id]);
      await x.carrierSays(late, ['cancelled']);
      expect(await cancel(o.id), 'the one that counts has ended, the other one moves').toBe(LOCKED);
      await x.carrierSays(first.id, ['returning', 'returned'], new Date(Date.now() + 120_000));
      expect(await cancel(o.id), 'both have ended').toBe('200');
    });

    it('not while a hold is open: nobody knows then what the carrier has', async () => {
      const o = await ended(['cancelled']);
      await hold(o.id);
      expect(await cancel(o.id)).toBe(LOCKED);
      await x.directly("UPDATE order_holds SET state = 'RESOLVED', resolved_at = now(), resolved_by = $2 WHERE order_id = $1", [o.id, x.a.owner.id]);
      expect(await cancel(o.id)).toBe('200');
    });

    it.each<[string, (o: string) => Promise<string>]>([
      ['a change', (o) => x.asked(o, { notes: 'giao buổi tối' })],
      ['a cancellation', (o) => x.cancelAsked(o)],
      ['a cancellation that is approved', (o) => x.cancelling(o)],
    ])('not while a request for %s is open: that one says how it ends', async (_what, ask) => {
      const o = await x.sent('CREATED', 'deposit');
      const id = await ask(o.id);
      const before = await x.written();
      expect(await send(o.id, cancelling(o.id))).toMatchObject({ status: 409, body: { code: 'CHANGE_REQUEST_OPEN', meta: { changeRequestId: id } } });
      expect(await x.written()).toEqual(before);
      await x.carrierSays((await x.parcelOf(o.id)).id, ['cancelled']);
      expect(await cancel(o.id), 'also after the report of the carrier').toBe('409 CHANGE_REQUEST_OPEN');
    });

    it('not after an answer that does not say how the parcel ended, nor for a parcel that LSC does not know yet', async () => {
      const early = await x.sent('NO_SHIPMENT', 'unpaid');
      expect(await cancel(early.id)).toBe(LOCKED);
      const portal = await x.withRow('SUCCEEDED', { channel: 'FILE_B', codAccepted: '1570000', waybill: `GHN${randomUUID().slice(0, 8)}` }, 'unpaid');
      expect(await cancel(portal.id)).toBe(LOCKED);
    });
  });

  describe('what the program does by itself', () => {
    const imported = (live: string, list: [author: string, minutesAgo: number, text?: string][]) =>
      x
        .post(`/livestreams/${live}/comments/import`, x.owner, {
          comments: list.map(([author, minutesAgo, text = 'chốt A1']) => ({ platformCommentId: randomUUID(), authorPlatformId: `${author}-${live}`, authorName: author, text, platformCreatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString() })),
        })
        .then((r) => r.body as unknown as { ordered: number; review: number });
    /** A livestream that sells `stock` pieces of one product, with a comment of each of these buyers: the first ones get the pieces. */
    const livestream = async (stock: number, buyers: [author: string, minutesAgo: number][]) => {
      const product = await x.created<{ id: string; variants: { id: string }[] }>('/products', { name: 'Áo', variants: [{ sku: `AO-${randomUUID().slice(0, 8)}`, price: '200000', sellableQty: stock }] });
      const live = (await x.created('/livestreams', { socialAccountId: x.seller.socialAccountId, title: 'Live' })).id;
      expect((await x.post(`/livestreams/${live}/items`, x.owner, { liveCode: 'A1', productId: product.id })).status).toBe(201);
      expect((await x.post(`/livestreams/${live}/start`, x.owner, {})).status).toBeLessThan(300);
      for (const b of buyers) expect(await imported(live, [b])).toMatchObject({ ordered: 1 });
      return { live, variantId: product.variants[0]!.id };
    };
    const orderOf = async (live: string, author: string) =>
      (await admin.query<{ id: string }>('SELECT o.id FROM orders o JOIN customer_identities i ON i.customer_id = o.customer_id WHERE o.livestream_id = $1 AND i.platform_user_id = $2', [live, `${author}-${live}`])).rows[0]!.id;
    const lines = async (live: string, authors: string[]) =>
      Promise.all(authors.map(async (a) => (await admin.query<{ s: string }>('SELECT string_agg(status, $2 ORDER BY created_at, id) AS s FROM order_items WHERE order_id = $1', [await orderOf(live, a), ' '])).rows[0]!.s));
    const shareAgain = async (live: string) => {
      expect((await x.post(`/livestreams/${live}/end`, x.owner, {})).status).toBeLessThan(300);
      expect((await x.post(`/livestreams/${live}/consolidate`, x.owner, {})).status).toBeLessThan(300);
    };

    // The buyer who wrote first has come in last, so the piece should be theirs: consolidation.test.ts, CV-07.
    it.each<[string, string | null, string[]]>([
      ['neither of the two orders: the piece goes to the one who wrote first', null, ['WAITLISTED', 'ACTIVE']],
      ['the order that has the piece: it keeps it', 'Late', ['ACTIVE', 'WAITLISTED']],
      ['the order that waits for it: it gets nothing, and nobody loses anything', 'Early', ['ACTIVE', 'WAITLISTED']],
    ])('LCK-07 a consolidation shares the stock again, and a hold is on %s', async (_what, held, after) => {
      const { live } = await livestream(1, [['Late', 1], ['Early', 9]]);
      expect(await lines(live, ['Late', 'Early'])).toEqual(['ACTIVE', 'WAITLISTED']);
      if (held) await hold(await orderOf(live, held));
      await shareAgain(live);
      expect(await lines(live, ['Late', 'Early'])).toEqual(after);
    });

    it('LCK-07 what is left goes past a locked order to the next one', async () => {
      const { live, variantId } = await livestream(1, [['Late', 1], ['Early', 9], ['Middle', 5]]);
      await hold(await orderOf(live, 'Early'));
      await x.act(await orderOf(live, 'Late'), 'post', `/orders/${await orderOf(live, 'Late')}/cancel`, { reason: 'Khách đổi ý' });
      expect((await admin.query<{ q: number }>('SELECT sellable_qty AS q FROM product_variants WHERE id = $1', [variantId])).rows).toEqual([{ q: 1 }]);
      await shareAgain(live);
      expect(await lines(live, ['Early', 'Middle'])).toEqual(['WAITLISTED', 'ACTIVE']);
    });

    it('LCK-07 a draft that a carrier has, as builds before the confirmation by approval left them, is left out as well', async () => {
      const { live } = await livestream(1, [['Late', 1], ['Early', 9]]);
      const [late, sent] = [await orderOf(live, 'Late'), await x.withRow('SUCCEEDED', { codAccepted: '1570000', waybill: `GHN${randomUUID().slice(0, 8)}` }, 'unpaid')];
      await x.directly('UPDATE carrier_batch_results SET order_id = $2 WHERE id = $1', [sent.result, late]);
      await shareAgain(live);
      expect(await lines(live, ['Late', 'Early'])).toEqual(['ACTIVE', 'WAITLISTED']);
    });

    const reviews = async (live: string) =>
      (await admin.query<{ id: string; reasons: string[] }>("SELECT r.id, r.reasons FROM review_queue_items r JOIN live_comments c ON c.id = r.comment_id WHERE c.livestream_id = $1 AND r.status = 'OPEN' ORDER BY r.created_at", [live])).rows;

    it.each<[string, (o: string) => Promise<unknown>]>([
      ['a hold is open on the draft', (o) => hold(o)],
      ['a carrier has the order', async (o) => {
        const sent = await x.withRow('SUCCEEDED', { codAccepted: '1570000', waybill: `GHN${randomUUID().slice(0, 8)}` }, 'unpaid');
        await x.directly('UPDATE carrier_batch_results SET order_id = $2 WHERE id = $1', [sent.result, o]);
      }],
    ])('LCK-08, RVW-03 a comment adds nothing when %s: it goes to a person, who cannot add it either and can dismiss it', async (_what, lock) => {
      const { live, variantId } = await livestream(5, [['Lan', 9]]);
      const order = await orderOf(live, 'Lan');
      await lock(order);
      const before = await x.orderNow(order);
      expect(await imported(live, [['Lan', 5]])).toMatchObject({ ordered: 0, review: 1 });
      const [review] = await reviews(live);
      expect(review!.reasons).toEqual(['REVIEW_AFTER_SUBMISSION']);
      const resolve = (body: object) => x.post(`/review-queue/${review!.id}/resolve`, x.owner, body);
      expect(answer(await resolve({ action: 'CREATE_ITEM', variantId, quantity: 1 }))).toBe('409 REVIEW_AFTER_SUBMISSION');
      expect(await reviews(live), 'it stays open').toEqual([review]);
      expect(await x.orderNow(order)).toEqual(before);
      expect(answer(await resolve({ action: 'DISMISS' }))).toBe('200');
      expect(await reviews(live)).toEqual([]);
    });
  });

  describe('money is not locked', () => {
    const alarms = async (o: string) =>
      (
        await admin.query<{ kind: string; live: string }>("SELECT e.kind, e.detail->>'liveFinalCod' AS live FROM shipment_exceptions e JOIN shipments s ON s.id = e.shipment_id WHERE s.order_id = $1 ORDER BY e.created_at", [o])
      ).rows;

    it('LCK-10 a payment for an order that a carrier has is recorded, verified and paid back; the COD moves, and the shop is told that the parcel has another one', async () => {
      const o = await x.sent('IN_TRANSIT', 'unpaid');
      await x.work(o.id);
      const [cod, frozen] = [BigInt((await x.orderNow(o.id)).cod), await x.frozen(o.id)];
      const paid = await h.http().post(`/orders/${o.id}/payments`).set(bearer(x.staff)).set('Idempotency-Key', randomUUID()).send({ amount: '100000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
      expect(paid.status).toBe(201);
      expect((await x.settle((paid.body as { transaction: { id: string } }).transaction.id, 'verify')).status).toBe(200);
      expect((await x.orderNow(o.id)).cod).toBe(String(cod - 100_000n));
      await x.work(o.id);
      expect(await alarms(o.id)).toEqual([{ kind: 'POST_SUBMISSION_FINANCIAL_CHANGE', live: String(cod - 100_000n) }]);
      await x.refunded(o.id);
      expect((await x.orderNow(o.id)).cod).toBe(String(cod));
      expect(await edit(o.id)).toBe(LOCKED);
      expect(await x.frozen(o.id), 'a new version may list the order as sent, and the records of the parcel stay').toEqual(expect.arrayContaining(frozen));
    });

    // The last one: the policy holds for the whole shop.
    it('LCK-11 a policy that is approved now moves the COD of an order that a carrier has: the shop is told, and the order stays as it is', async () => {
      const o = await x.sent('IN_TRANSIT', 'deposit');
      await x.work(o.id);
      const [before, frozen] = [await x.orderNow(o.id), await x.frozen(o.id)];
      await x.activate('shipping_fee', { collectFromRecipient: true, appliesTo: 'UNPAID_AND_PARTIAL' });
      const event = (await admin.query<{ id: string; topic: string; payload: Record<string, unknown> }>("SELECT id, topic, payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'policy.activated'", [x.a.id])).rows[0]!;
      await buildHandlers(h.app)[event.topic]!({ ...event, tenantId: x.a.id, attempts: 0 });
      const after = await x.orderNow(o.id);
      expect(BigInt(after.cod) - BigInt(before.cod)).toBe(30_000n);
      expect({ ...after, cod: before.cod }).toEqual(before);
      expect(await alarms(o.id)).toEqual([{ kind: 'POST_SUBMISSION_FINANCIAL_CHANGE', live: after.cod }]);
      expect(await edit(o.id)).toBe(LOCKED);
      expect(await x.frozen(o.id), 'a new version may list the order as sent, and the records of the parcel stay').toEqual(expect.arrayContaining(frozen));
    });
  });
});
