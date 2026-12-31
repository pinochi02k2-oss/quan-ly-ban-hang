import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { CreateShipment } from '../src/modules/shipping/application/tracking';
import { CAME_BACK, CANCELLED_THERE, answer, failed, openChangeShop, type Buyer, type ChangeShop } from './support/changes';
import { adminPool, bearer, createHarness, type Harness } from './support/harness';

/**
 * Step E2 of 11.E: the money of an order that is being cancelled, and its end. No refund while the parcel can still reach the buyer (U-1,
 * U-4, U-5; 11.E-B15 and B16); the order ends when nothing of the money is left at the shop (FR-ORD-4), or not at all when the shop keeps it (B-12).
 */
describe('the money of an order that is being cancelled', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;

  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'cnmo');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const statusOf = async (id: string) => (await x.requestRow(id)).status;
  const orderStatus = async (orderId: string) => (await x.orderNow(orderId)).status;
  const ledgerOf = async (orderId: string) => (await admin.query('SELECT type, status, amount::text FROM payment_transactions WHERE order_id = $1 ORDER BY created_at', [orderId])).rows;
  const blocked = (id: string) => ({ status: 409, body: { code: 'REFUND_BLOCKED_BY_CANCELLATION', meta: { changeRequestId: id } } });
  /** Staff write down that the buyer has paid. */
  const pays = async (orderId: string, amount: string) => {
    const r = await h.http().post(`/orders/${orderId}/payments`).set(bearer(x.staff)).set('Idempotency-Key', randomUUID()).send({ amount, method: 'BANK_TRANSFER', purpose: 'OTHER', occurredAt: new Date().toISOString() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return (r.body as { transaction: { id: string } }).transaction.id;
  };
  /** An approved cancellation whose parcel somebody has cancelled on the portal. */
  const cancelledThere = async (buyer: Buyer) => {
    const o = await x.sent('CREATED', buyer);
    const id = await x.cancelling(o.id);
    expect(answer(await x.portal(id, CANCELLED_THERE))).toBe('200');
    return { ...o, request: id };
  };

  describe('no refund while the parcel can still reach the buyer', () => {
    it.each(['REFUND', 'REVERSAL'] as const)('CHG-11 a %s can be neither recorded nor verified from the request until the parcel is cancelled; one from before can be rejected', async (type) => {
      const o = await x.sent('CREATED', 'deposit');
      const earlier = await x.refund(o.id, type);
      expect(earlier.status).toBe(201);
      const id = await x.cancelAsked(o.id);
      const nothing = async (when: string) => {
        expect(await x.refund(o.id, type), when).toMatchObject(blocked(id));
        expect(await x.settle(earlier.body.transaction.id, 'verify'), when).toMatchObject(blocked(id));
      };
      const before = await ledgerOf(o.id);
      await nothing('asked');
      expect(answer(await x.decide(id))).toBe('200');
      await nothing('approved');
      expect(answer(await x.portal(id, { outcome: 'UNKNOWN' }))).toBe('200');
      await nothing('unknown');
      expect(await ledgerOf(o.id)).toEqual(before);
      // What the buyer pays is still taken down and verified.
      expect(answer(await x.settle(await pays(o.id, '1000'), 'verify'))).toBe('200');

      expect(answer(await x.settle(earlier.body.transaction.id, 'reject'))).toBe('200');
      expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'REFUND' } });
      const now = await x.refund(o.id, type);
      expect(now.status).toBe(201);
      expect(answer(await x.settle(now.body.transaction.id, 'verify'))).toBe('200');
    });

    it('CHG-11 it is possible again when the request failed, was rejected or was taken back; a request for a change and another order do not stand in its way', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const free = async (when: string) => {
        const r = await x.refund(o.id);
        expect(r.status, when).toBe(201);
        expect(answer(await x.settle(r.body.transaction.id, 'reject'))).toBe('200');
      };
      expect(answer(await x.portal(await x.cancelling(o.id), failed('REFUSED')))).toBe('200');
      await free('failed');
      expect(answer(await x.decide(await x.cancelAsked(o.id), { decision: 'REJECT', note: 'khách lại muốn nhận' }))).toBe('200');
      await free('rejected');
      expect(answer(await x.withdraw(await x.cancelAsked(o.id)))).toBe('200');
      await free('taken back');
      await x.cancelAsked((await x.sent('CREATED', 'paid')).id);
      await free('another order');
      await x.asked(o.id, { notes: 'Giao buổi tối' });
      await free('a change');
    });

    it('CHG-11 a parcel that came back does not block it, not even before the decision', async () => {
      const o = await x.sent('RETURNED', 'deposit');
      const id = await x.cancelAsked(o.id);
      await x.refunded(o.id);
      expect(await x.decide(id)).toMatchObject({ status: 200, body: { status: 'APPLIED' } });
      expect(await orderStatus(o.id)).toBe('CANCELLED');
    });

    it('CHG-11 after a failed sending it is blocked again when nobody can tell any more that nothing is at the carrier, or while a hold is open', async () => {
      const o = await x.withRow('FAILED_RETRYABLE', {}, 'deposit');
      const id = await x.cancelling(o.id);
      const earlier = await x.refund(o.id);
      expect(earlier.status).toBe(201);
      await x.directly('UPDATE carrier_batch_results SET uncertain_at = now() WHERE id = $1', [o.result]);
      expect(await x.settle(earlier.body.transaction.id, 'verify')).toMatchObject(blocked(id));
      expect(await x.finish(id)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'CARRIER' } });
      await x.directly('UPDATE carrier_batch_results SET uncertain_at = NULL WHERE id = $1', [o.result]);
      await admin.query('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)', [x.a.id, o.id]);
      expect(await x.settle(earlier.body.transaction.id, 'verify')).toMatchObject(blocked(id));
      expect(await x.finish(id)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'HOLD' } });
    });

    // The founder's answer of 2026-12-29: the rule lasts longer than the parcel that counts.
    it('CHG-11 B-16 the parcel that counts is cancelled, but a hold is open or another parcel is moving: the money still waits, and the answer says for what', async () => {
      const o = await cancelledThere('deposit');
      const first = await x.parcelOf(o.id);
      const earlier = await x.refund(o.id);
      expect(earlier.status).toBe(201);
      const nothing = async (when: string, waitsFor: string) => {
        const before = await ledgerOf(o.id);
        expect(await x.refund(o.id), when).toMatchObject(blocked(o.request));
        expect(await x.settle(earlier.body.transaction.id, 'verify'), when).toMatchObject(blocked(o.request));
        expect(await ledgerOf(o.id), when).toEqual(before);
        expect(await x.finish(o.request), when).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor } });
      };
      await admin.query('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)', [x.a.id, o.id]);
      await nothing('a hold is open', 'HOLD');
      await x.lateParcel(await x.keepLate(o));
      await nothing('the late waybill counts now', 'PORTAL');
      expect(answer(await x.portal(o.request, CANCELLED_THERE))).toBe('200');
      await nothing('the late one is cancelled as well, but the hold is still open', 'HOLD');
      await x.carrierSays(first.id, ['in_transit']);
      await x.directly("UPDATE order_holds SET state = 'RESOLVED', resolved_at = now(), resolved_by = $2 WHERE order_id = $1", [o.id, x.a.owner.id]);
      await nothing('the first one is on its way after all', 'CARRIER');

      await x.carrierSays(first.id, ['returning', 'returned'], new Date(Date.now() + 3_600_000));
      expect(await x.finish(o.request)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'REFUND' } });
      expect(answer(await x.settle(earlier.body.transaction.id, 'verify'))).toBe('200');
      await x.work(o.id);
      expect([await statusOf(o.request), await orderStatus(o.id)]).toEqual(['APPLIED', 'CANCELLED']);
    });

    it('CHG-11 B-16 the second parcel reached the buyer: the money never goes back within the cancellation; somebody ends it, and the usual rules are back', async () => {
      const o = await cancelledThere('deposit');
      const first = await x.parcelOf(o.id);
      await x.lateParcel(await x.keepLate(o));
      expect(answer(await x.portal(o.request, CANCELLED_THERE))).toBe('200');
      await x.carrierSays(first.id, ['picked_up', 'out_for_delivery', 'delivered']);
      expect(await x.finish(o.request)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'CARRIER' } });
      expect(await x.refund(o.id)).toMatchObject(blocked(o.request));
      expect(await x.portal(o.request, failed('NOT_CARRIED_OUT'))).toMatchObject({ status: 200, body: { status: 'FAILED', waitsFor: null } });
      expect((await x.refund(o.id)).status).toBe(201);
      expect(await orderStatus(o.id)).toBe('CONFIRMED');
    });

    it('CHG-11 B-16 a parcel that came back does not free the money either while a hold is open, not even before the decision; when the request is taken back, the normal rules are back', async () => {
      const o = await x.sent('RETURNED', 'deposit');
      const id = await x.cancelAsked(o.id);
      await admin.query('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)', [x.a.id, o.id]);
      expect(await x.refund(o.id)).toMatchObject(blocked(id));
      expect(answer(await x.withdraw(id))).toBe('200');
      expect((await x.refund(o.id)).status).toBe(201);
    });

    it('CHG-11 B-16 a hold alone keeps the money, and its decision alone frees it', async () => {
      const o = await cancelledThere('deposit');
      await admin.query('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)', [x.a.id, o.id]);
      expect(await x.refund(o.id)).toMatchObject(blocked(o.request));
      await x.directly("UPDATE order_holds SET state = 'RESOLVED', resolved_at = now(), resolved_by = $2 WHERE order_id = $1", [o.id, x.a.owner.id]);
      expect((await x.refund(o.id)).status).toBe(201);
    });

    it('CHG-11 B-16 another parcel alone keeps it as well, from its pickup until it has come back, already before the decision', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const first = await x.parcelOf(o.id);
      await x.carrierSays(await x.lateParcel(await x.keepLate(o)), ['cancelled']);
      const id = await x.cancelAsked(o.id);
      await x.carrierSays(first.id, ['picked_up']);
      expect(await x.refund(o.id)).toMatchObject(blocked(id));
      await x.carrierSays(first.id, ['returning', 'returned'], new Date(Date.now() + 3_600_000));
      expect((await x.refund(o.id)).status).toBe(201);
    });
  });

  describe('the end of the order', () => {
    it('CHG-30 it follows by itself when the last money is gone: a refund of a part, one that is not verified and a payment that waits still hold it', async () => {
      const o = await cancelledThere('paid');
      const stock = async () => (await admin.query<{ n: number }>('SELECT sum(sellable_qty)::int AS n FROM product_variants WHERE id IN (SELECT variant_id FROM order_items WHERE order_id = $1)', [o.id])).rows[0]!.n;
      const before = await stock();
      const waiting = await pays(o.id, '1000');
      const [part, rest] = [await refundOf(o.id, '200000'), await refundOf(o.id, '300000')];
      const holds = async (when: string) => {
        await x.work(o.id);
        expect([await statusOf(o.request), await orderStatus(o.id)], when).toEqual(['APPROVED', 'CONFIRMED']);
        expect(await x.finish(o.request), when).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'REFUND' } });
      };
      await holds('two refunds that nobody has verified');
      expect(answer(await x.settle(part, 'verify'))).toBe('200');
      await holds('a part has gone back');
      expect(answer(await x.settle(rest, 'verify'))).toBe('200');
      await holds('a payment waits');
      expect(await stock()).toBe(before);
      expect(answer(await x.settle(waiting, 'reject'))).toBe('200');
      await x.work(o.id);
      expect([await statusOf(o.request), await orderStatus(o.id), await stock()]).toEqual(['APPLIED', 'CANCELLED', before + 4]);
      expect((await x.auditOf(o.id)).slice(-2)).toEqual([
        { action: 'order.cancelled', by: null, data: { changeRequestId: o.request, releasedItems: 2 } },
        { action: 'order.change_ended', by: null, data: { changeRequestId: o.request, kind: 'CANCEL_AFTER_SUBMISSION', status: 'APPLIED' } },
      ]);
      // Somebody else brought it to its end, so whoever asked hears of it.
      expect((await x.eventsOf('order.change_ended', o.id)).map((e) => e.payload)).toEqual([{ orderId: o.id, changeRequestId: o.request, kind: 'CANCEL_AFTER_SUBMISSION' }]);
    });

    it('CHG-30 by hand it ends as well, and a second run changes nothing, by hand or by an event', async () => {
      const o = await cancelledThere('deposit');
      const written = await x.written();
      expect(await x.finish(o.request)).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'REFUND' } });
      expect(await x.written()).toEqual(written);
      await x.refunded(o.id);
      expect(await x.finish(o.request)).toMatchObject({ status: 200, body: { status: 'APPLIED', waitsFor: null } });
      expect(await orderStatus(o.id)).toBe('CANCELLED');
      await x.work(o.id);
      const after = await x.written();
      for (const again of [await x.finish(o.request), await x.finish(o.request, x.owner)]) expect(again).toMatchObject({ status: 200, body: { status: 'APPLIED' } });
      await x.work(o.id);
      expect(await x.written()).toEqual(after);
      expect(await x.eventsOf('order.cancelled', o.id)).toHaveLength(1);
    });

    it('CHG-30 nothing is finished before somebody has approved it, and nothing after it has failed', async () => {
      const o = await x.sent('CANCELLED', 'unpaid');
      const id = await x.cancelAsked(o.id);
      expect(await x.finish(id)).toMatchObject({ status: 200, body: { status: 'REQUESTED', waitsFor: 'DECISION' } });
      expect(answer(await x.withdraw(id))).toBe('200');
      expect(await x.finish(id)).toMatchObject({ status: 200, body: { status: 'WITHDRAWN', waitsFor: null } });
      expect(await orderStatus(o.id)).toBe('CONFIRMED');
    });

    it('CHG-30 the order ends only together with its failed row', async () => {
      const o = await x.withRow('FAILED_RETRYABLE', {}, 'unpaid');
      const id = await x.cancelAsked(o.id);
      const close = vi.spyOn(h.app.get(SubmitApprovedItem), 'closeForChange').mockResolvedValueOnce(false);
      try {
        expect(answer(await x.decide(id))).toBe('409 CARRIER_OUTCOME_UNKNOWN');
      } finally {
        close.mockRestore();
      }
      expect([await statusOf(id), await orderStatus(o.id)]).toEqual(['REQUESTED', 'CONFIRMED']);
    });

    it('CHG-30 a build before step E3 has cancelled the order directly in the meantime: the request still ends, and the order is not cancelled twice', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const id = await x.cancelling(o.id);
      await x.withoutLock(() => x.act(o.id, 'post', `/orders/${o.id}/cancel`, { reason: 'khách đổi ý' }));
      expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ status: 200, body: { status: 'APPLIED' } });
      expect((await x.auditOf(o.id)).filter((e) => e.action === 'order.cancelled')).toEqual([{ action: 'order.cancelled', by: x.a.owner.id, data: expect.objectContaining({ releasedItems: 2 }) as object }]);
      expect((await admin.query('SELECT cancel_reason FROM orders WHERE id = $1', [o.id])).rows).toEqual([{ cancel_reason: 'khách đổi ý' }]);
    });

    it('CHG-30 when such a build has cancelled it before anybody decided, the request can only be turned down or taken back', async () => {
      for (const end of [(id: string) => x.withdraw(id), (id: string) => x.decide(id, { decision: 'REJECT', note: 'đơn đã huỷ rồi' })]) {
        const o = await x.sent('CREATED', 'unpaid');
        const id = await x.cancelAsked(o.id);
        await x.withoutLock(() => x.act(o.id, 'post', `/orders/${o.id}/cancel`, { reason: 'khách đổi ý' }));
        expect(answer(await x.decide(id))).toBe('409 ORDER_CANCELLED');
        await x.work(o.id);
        expect(await x.finish(id)).toMatchObject({ body: { status: 'REQUESTED', waitsFor: 'DECISION' } });
        expect(answer(await end(id))).toBe('200');
      }
    });
  });

  describe('the shop keeps the money (B-12)', () => {
    it.each([['only a person has said that the parcel was cancelled', false], ['the carrier has confirmed it since', true]] as const)('CHG-30 somebody ends the request; the order stays, and when the money goes back later another request ends it: %s', async (_case, confirmed) => {
      const o = await cancelledThere('deposit');
      expect(await x.portal(o.request, failed('MONEY_KEPT'))).toMatchObject({ status: 200, body: { status: 'FAILED', waitsFor: null } });
      expect(await orderStatus(o.id)).toBe('CONFIRMED');
      expect(await x.parcelOf(o.id)).toMatchObject({ status: 'CANCELLED', marked: expect.any(Date) as Date });
      expect((await x.auditOf(o.id)).at(-1)).toMatchObject({ action: 'order.change_ended', data: { status: 'FAILED', reason: 'MONEY_KEPT' } });
      if (confirmed) expect(await x.carrierSays((await x.parcelOf(o.id)).id, ['cancelled'])).toMatchObject({ outcomes: { NO_CHANGE: 1 } });
      await x.refunded(o.id);
      await x.work(o.id);
      expect(await orderStatus(o.id)).toBe('CONFIRMED');
      const id = await x.cancelAsked(o.id);
      expect(await x.decide(id)).toMatchObject({ status: 200, body: { status: 'APPLIED', parcel: { state: 'CANCELLED' } } });
      expect(await orderStatus(o.id)).toBe('CANCELLED');
      // The parcel had ended before anybody asked. What the carrier says about that is written down, what a person said was an outcome of the other request.
      const said = { outcome: 'SUCCEEDED', parcelEnd: 'CANCELLED', recordedBy: null, hasEvidence: false };
      expect((await x.get<{ events: unknown[] }>(`/order-change-requests/${id}`)).body.events).toEqual(confirmed ? [expect.objectContaining(said)] : []);
    });

    it('CHG-30 only when the parcel has ended, and only when there is money', async () => {
      const o = await x.sent('CREATED', 'deposit');
      expect(await x.portal(await x.cancelling(o.id), failed('MONEY_KEPT'))).toMatchObject({ status: 409, body: { code: 'PARCEL_NOT_ENDED', meta: { parcelState: 'CREATED' } } });
      const free = await x.sent('CREATED', 'unpaid');
      const id = await x.cancelling(free.id);
      // An open hold keeps the request open although nothing is owed to anybody.
      await admin.query('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)', [x.a.id, free.id]);
      expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ body: { waitsFor: 'HOLD' } });
      expect(answer(await x.portal(id, failed('MONEY_KEPT')))).toBe('409 NO_MONEY_HELD');
      expect(await x.portal(id, failed('NOT_CARRIED_OUT'))).toMatchObject({ status: 200, body: { status: 'FAILED' } });
    });

    it('CHG-30 after a failed sending as well: the row stays, and the order can be sent again', async () => {
      const o = await x.withRow('FAILED_RETRYABLE', {}, 'deposit');
      expect(await x.portal(await x.cancelling(o.id), failed('MONEY_KEPT'))).toMatchObject({ status: 200, body: { status: 'FAILED' } });
      expect(await x.submit(o.approvalItemId)).toMatchObject({ outcome: 'SUCCEEDED' });
    });
  });

  describe('a buyer who is erased, and their data', () => {
    const buyerOf = async (orderId: string) => (await admin.query<{ id: string }>('SELECT customer_id AS id FROM orders WHERE id = $1', [orderId])).rows[0]!.id;
    const erase = async (orderId: string) => (await h.http().post(`/customers/${await buyerOf(orderId)}/dsr/erase`).set(bearer(x.owner)).send({ confirm: true })).body as { status: string; refusalReason: string | null };

    it('CHG-23 the erasure waits until the cancellation has ended, that is until the money has gone back', async () => {
      const o = await cancelledThere('deposit');
      expect(await erase(o.id)).toMatchObject({ status: 'REFUSED', refusalReason: 'OPEN_ORDERS' });
      await x.refunded(o.id);
      expect(await erase(o.id)).toMatchObject({ status: 'REFUSED', refusalReason: 'OPEN_ORDERS' });
      await x.work(o.id);
      expect(await erase(o.id)).toMatchObject({ status: 'COMPLETED' });
      expect((await x.get(`/order-change-requests/${o.request}`)).body).toMatchObject({ status: 'APPLIED', erased: true, before: null, change: null, reason: 'khách không mua nữa' });
    });

    it('CHG-23 the order of an erased buyer whose parcel came back can still be ended, and the money goes back', async () => {
      const o = await x.sent('RETURNED', 'deposit');
      expect(await erase(o.id)).toMatchObject({ status: 'COMPLETED' });
      expect(answer(await x.ask(o.id, { undo: ['NOTES'] }))).toBe('409 CUSTOMER_ERASED');
      const id = await x.cancelling(o.id);
      expect(await x.finish(id)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'REFUND' } });
      await x.refunded(o.id);
      await x.work(o.id);
      expect([await statusOf(id), await orderStatus(o.id)]).toEqual(['APPLIED', 'CANCELLED']);
    });

    it('CHG-23 the export of a buyer says that a cancellation was asked for and how it ended, and nothing that staff wrote', async () => {
      const o = await cancelledThere('unpaid');
      const r = await h.http().post(`/customers/${await buyerOf(o.id)}/dsr/export`).set(bearer(x.owner));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const pkg = r.body as { orders: { changeRequests: object[] }[] };
      expect(pkg.orders[0]!.changeRequests).toEqual([{ kind: 'CANCEL_AFTER_SUBMISSION', status: 'APPLIED', requestedAt: expect.any(String) as string }]);
      expect(JSON.stringify(pkg)).not.toContain('khách không mua nữa');
    });
  });

  it('CHG-11 B-6 a parcel that LSC does not track came back while the shop held a deposit: the money can go back then, and the order ends', async () => {
    const o = await x.withRow('SUCCEEDED', { channel: 'FILE_B', waybill: `KHO${randomUUID().slice(0, 8)}`, codAccepted: '1370000' }, 'deposit');
    await h.app.get(CreateShipment).execute(x.actor, o.result);
    const id = await x.cancelling(o.id);
    expect(await x.refund(o.id)).toMatchObject(blocked(id));
    expect(await x.portal(id, { outcome: 'UNKNOWN' })).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'CARRIER' } });
    expect(await x.portal(id, CAME_BACK)).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'REFUND' } });
    await x.refunded(o.id);
    await x.work(o.id);
    expect([await statusOf(id), await orderStatus(o.id)]).toEqual(['APPLIED', 'CANCELLED']);
  });

  /** A refund of a part of what the buyer had paid first. */
  const refundOf = async (orderId: string, amount: string) => {
    const paid = (await admin.query<{ id: string }>("SELECT id FROM payment_transactions WHERE order_id = $1 AND type = 'PAYMENT' AND status = 'VERIFIED'", [orderId])).rows[0]!.id;
    const r = await h.http().post(`/payments/${paid}/refunds`).set(bearer(x.owner)).set('Idempotency-Key', randomUUID()).send({ amount, method: 'BANK_TRANSFER', occurredAt: new Date().toISOString(), reason: 'trả lại tiền cho khách' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return (r.body as { transaction: { id: string } }).transaction.id;
  };
});
