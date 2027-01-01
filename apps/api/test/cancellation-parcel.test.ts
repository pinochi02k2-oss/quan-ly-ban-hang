import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RunFollowUps } from '../src/modules/shipping/application/followup';
import { ShipmentRepository } from '../src/modules/shipping/application/shipment-ports';
import { CreateShipment, PollActiveShipments } from '../src/modules/shipping/application/tracking';
import { TransactionRunner } from '../src/shared/application/transaction';
import { buildHandlers } from '../src/worker-handlers';
import { CAME_BACK, CANCELLED_THERE, answer, failed, openChangeShop, type Buyer, type ChangeShop } from './support/changes';
import { adminPool, bearer, createHarness, type Harness } from './support/harness';

/**
 * Step E2 of 11.E: what the carrier reports about a parcel that somebody wants to cancel or has cancelled (ADR-016 §3.3, steps 3a and 3d;
 * 11.E-B4 and B13), and an order whose late waybill turns up in between (K-2, K-4.5, 11.E-B2).
 */
describe('the parcel of an order that is being cancelled', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;

  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'cnpc');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** What the carrier may say from the pickup on, and the state of the parcel then. */
  const FROM_PICKUP = {
    picked_up: 'PICKED_UP',
    in_transit: 'IN_TRANSIT',
    at_hub: 'AT_DELIVERY_HUB',
    out_for_delivery: 'OUT_FOR_DELIVERY',
    delivered: 'DELIVERED',
    delivery_failed: 'DELIVERY_FAILED',
    returning: 'RETURNING',
    returned: 'RETURNED',
  };
  /** An order whose cancellation is approved and whose parcel somebody has cancelled on the portal. */
  const cancelledThere = async (buyer: Buyer) => {
    const o = await x.sent('CREATED', buyer);
    const id = await x.cancelling(o.id);
    const r = await x.portal(id, CANCELLED_THERE);
    expect([r.status, r.body.waitsFor], JSON.stringify(r.body)).toEqual([200, buyer === 'unpaid' ? null : 'REFUND']);
    await x.work(o.id);
    return { ...o, request: id, parcel: await x.parcelOf(o.id) };
  };
  const exceptionsOf = async (parcelId: string) =>
    (await admin.query<{ kind: string; detail: Record<string, unknown> }>('SELECT kind, detail FROM shipment_exceptions WHERE shipment_id = $1 ORDER BY kind', [parcelId])).rows;
  const outcomesOf = async (id: string) =>
    (
      await admin.query<{ outcome: string; reason: string | null; end: string | null; by: string | null; event: string | null }>(
        `SELECT e.outcome, e.reason_code AS reason, e.parcel_end AS end, e.recorded_by AS by, s.normalized_status AS event
           FROM order_change_request_events e LEFT JOIN shipment_events s ON s.id = e.shipment_event_id WHERE e.request_id = $1 ORDER BY e.seq`,
        [id],
      )
    ).rows;
  const statusOf = async (id: string) => (await x.requestRow(id)).status;
  const watched = (shop: ChangeShop) => h.app.get(TransactionRunner).inTenant(shop.actor, async (t) => (await h.app.get(ShipmentRepository).active(t, 200)).map((s) => s.id));

  describe('it moves after somebody recorded its cancellation (B-4)', () => {
    it.each(Object.entries(FROM_PICKUP))('CHG-28 %s: the parcel takes the state and an exception opens; the request fails, or the order stays cancelled when it was', async (raw, state) => {
      const [waiting, over] = [await cancelledThere('paid'), await cancelledThere('deposit')];
      await x.refunded(over.id);
      await x.work(over.id);
      const orders = [await x.orderNow(waiting.id), await x.orderNow(over.id)];
      expect(orders.map((o) => o.status)).toEqual(['CONFIRMED', 'CANCELLED']);
      for (const o of [waiting, over]) {
        // The carrier took it before the person looked: the time of the report does not matter.
        const at = new Date(Date.now() - 3_600_000);
        expect(await x.carrierSays(o.parcel.id, [raw], at)).toMatchObject({ status: state, outcomes: { APPLIED: 1 } });
        expect(await x.parcelOf(o.id)).toEqual({ ...o.parcel, status: state, last: at, marked: null });
        expect(await exceptionsOf(o.parcel.id)).toEqual([{ kind: 'MOVED_AFTER_CANCELLATION', detail: { from: 'CANCELLED', to: state, raw: `sim.${raw}`, occurredAt: at.toISOString() } }]);
        expect(await x.eventsOf('shipment.status_changed', o.id)).toHaveLength(2);
        await x.work(o.id);
      }
      expect(await statusOf(waiting.request)).toBe('FAILED');
      expect(await outcomesOf(waiting.request)).toEqual([
        { outcome: 'SUCCEEDED', reason: null, end: 'CANCELLED', by: x.a.staff.id, event: null },
        { outcome: 'FAILED', reason: 'AFTER_PICKUP', end: null, by: null, event: state },
      ]);
      expect([await statusOf(over.request), await outcomesOf(over.request)]).toEqual(['APPLIED', [{ outcome: 'SUCCEEDED', reason: null, end: 'CANCELLED', by: x.a.staff.id, event: null }]]);
      expect([await x.orderNow(waiting.id), await x.orderNow(over.id)]).toEqual(orders);
      // The deposit has gone back while the parcel was not looked at: its COD is too low now. Nothing is collected for one that came back.
      const money = (await exceptionsOf(over.parcel.id)).filter((e) => e.kind === 'POST_SUBMISSION_FINANCIAL_CHANGE');
      expect(money.map((e) => e.detail)).toEqual(state === 'RETURNED' ? [] : [{ carrierCod: '1370000', liveFinalCod: '1570000', shipmentStatus: state }]);
      expect((await exceptionsOf(waiting.parcel.id)).map((e) => e.kind)).toEqual(['MOVED_AFTER_CANCELLATION']);
    });

    it('CHG-28 the carrier confirms: the mark goes, and from then on the cancellation is final, whatever comes later', async () => {
      const o = await cancelledThere('deposit');
      const at = new Date(Date.now() - 60_000);
      expect(await x.carrierSays(o.parcel.id, ['cancelled'], at)).toMatchObject({ status: 'CANCELLED', outcomes: { NO_CHANGE: 1 } });
      expect(await x.parcelOf(o.id)).toEqual({ ...o.parcel, last: at, marked: null });
      expect((await x.auditOf(o.parcel.id)).at(-1)).toEqual({ action: 'shipment.end_confirmed', by: null, data: { status: 'CANCELLED', occurredAt: at.toISOString(), source: 'POLL' } });
      expect(await x.carrierSays(o.parcel.id, ['cancelled', 'picked_up'])).toMatchObject({ status: 'CANCELLED', outcomes: { NO_CHANGE: 1, INVALID_TRANSITION: 1 } });
      expect((await x.auditOf(o.parcel.id)).filter((e) => e.action === 'shipment.end_confirmed')).toHaveLength(1);
      expect(await x.parcelOf(o.id)).toMatchObject({ status: 'CANCELLED', marked: null });
      expect((await exceptionsOf(o.parcel.id)).map((e) => e.kind)).toEqual(['INVALID_TRANSITION']);
      await x.work(o.id);
      expect(await statusOf(o.request)).toBe('APPROVED');
    });

    it('CHG-28 several reports in one answer of the carrier: one alarm for a parcel that moves on and on, none after a confirmation', async () => {
      const [moves, confirmed] = [await cancelledThere('deposit'), await cancelledThere('paid')];
      expect(await x.carrierSays(moves.parcel.id, ['picked_up', 'in_transit', 'at_hub'])).toMatchObject({ status: 'AT_DELIVERY_HUB', outcomes: { APPLIED: 3 } });
      expect((await exceptionsOf(moves.parcel.id)).map((e) => [e.kind, e.detail.to])).toEqual([['MOVED_AFTER_CANCELLATION', 'PICKED_UP']]);
      expect(await x.carrierSays(confirmed.parcel.id, ['cancelled', 'picked_up'])).toMatchObject({ status: 'CANCELLED', outcomes: { NO_CHANGE: 1, INVALID_TRANSITION: 1 } });
      expect((await exceptionsOf(confirmed.parcel.id)).map((e) => e.kind)).toEqual(['INVALID_TRANSITION']);
    });

    it('CHG-28 what the carrier says about the time before the pickup does not bring the parcel back, and it goes on being watched', async () => {
      const o = await cancelledThere('deposit');
      expect(await x.carrierSays(o.parcel.id, ['created', 'pickup_pending'], new Date(Date.now() - 3_600_000))).toMatchObject({ status: 'CANCELLED', outcomes: { OUT_OF_ORDER: 2 } });
      expect(await x.carrierSays(o.parcel.id, ['pickup_pending'], new Date(Date.now() + 1000))).toMatchObject({ status: 'CANCELLED', outcomes: { INVALID_TRANSITION: 1 } });
      expect(await x.parcelOf(o.id)).toEqual(o.parcel);
    });

    it('CHG-28 the carrier is still asked about it, until it confirms or 14 days have passed', async () => {
      const shop = await openChangeShop(h, admin, 'cnpl');
      const parcels = await Promise.all((['deposit', 'paid', 'unpaid'] as const).map(async (buyer) => ({ o: await shop.sent('CREATED', buyer) })));
      for (const p of parcels) expect(answer(await shop.portal(await shop.cancelling(p.o.id), CANCELLED_THERE))).toBe('200');
      const [moves, confirmed, old] = await Promise.all(parcels.map((p) => shop.parcelOf(p.o.id)));
      expect((await watched(shop)).sort()).toEqual([moves!.id, confirmed!.id, old!.id].sort());
      await admin.query("UPDATE shipments SET end_unconfirmed_since = NULL WHERE id = $1", [old!.id]);
      const since = (days: string) => shop.directly('UPDATE shipments SET end_unconfirmed_since = now() - $2::interval WHERE id = $1', [old!.id, days]);
      await since('13 days 23 hours');
      expect(await watched(shop)).toContain(old!.id);
      await since('14 days');
      expect(await watched(shop)).not.toContain(old!.id);

      const report = (waybill: string, rawStatus: string) => h.http().post(`/shipping-accounts/${shop.account.id}/simulator/tracking`).set(bearer(shop.owner)).send({ waybill, rawStatus, occurredAt: new Date().toISOString() });
      expect((await report(moves!.waybill, 'sim.picked_up')).status).toBe(200);
      expect((await report(confirmed!.waybill, 'sim.cancelled')).status).toBe(200);
      expect(await h.app.get(PollActiveShipments).execute(shop.actor)).toEqual({ polled: 2, failed: 0 });
      expect((await admin.query('SELECT status, end_unconfirmed_since AS marked FROM shipments WHERE id = ANY ($1::uuid[]) ORDER BY status', [[moves!.id, confirmed!.id]])).rows).toEqual([{ status: 'CANCELLED', marked: null }, { status: 'PICKED_UP', marked: null }]);
      expect(await watched(shop)).toEqual([moves!.id]);
    });

    const heldAgainstBuyer = async (parcel: string) => (await admin.query<{ kind: string }>('SELECT kind FROM customer_risk_events WHERE source_ref = $1 ORDER BY kind', [`shipment:${parcel}`])).rows.map((r) => r.kind);

    it('CHG-33 nobody asks the carrier to deliver it once its order is cancelled, and what becomes of it is not held against the buyer', async () => {
      const shop = await openChangeShop(h, admin, 'cnfu');
      const followed = async () => (await admin.query<{ id: string }>('SELECT shipment_id AS id FROM shipment_followups WHERE tenant_id = $1', [shop.actor.tenantId])).rows.map((r) => r.id).sort();
      const [over, waiting, other] = await Promise.all((['unpaid', 'deposit', 'unpaid'] as const).map((buyer) => shop.sent('CREATED', buyer)));
      for (const o of [over!, waiting!]) expect(answer(await shop.portal(await shop.cancelling(o.id), CANCELLED_THERE))).toBe('200');
      const orders = await Promise.all([over!, waiting!, other!].map(async (o) => ({ id: o.id, parcel: (await shop.parcelOf(o.id)).id })));
      for (const o of orders) {
        await shop.carrierSays(o.parcel, ['picked_up', 'in_transit', 'at_hub']);
        await shop.work(o.id);
      }
      expect(await Promise.all(orders.map(async (o) => (await shop.orderNow(o.id)).status))).toEqual(['CANCELLED', 'CONFIRMED', 'CONFIRMED']);

      const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000);
      expect(await h.app.get(RunFollowUps).execute(shop.actor, inHours(13))).toMatchObject({ started: 2, failed: 0 });
      expect(await followed()).toEqual([orders[1]!.parcel, orders[2]!.parcel].sort());

      for (const o of orders) {
        await shop.carrierSays(o.parcel, ['out_for_delivery', 'delivery_failed', 'returning', 'returned'], inHours(1));
        await shop.work(o.id);
      }
      expect(await Promise.all(orders.map((o) => heldAgainstBuyer(o.parcel)))).toEqual([[], [], ['DELIVERY_FAILED', 'RETURNED']]);
    });

    it('CHG-33 a return that a person recorded counts for the buyer like one that the carrier reports; a cancellation does not', async () => {
      const kinds = [];
      for (const said of [CAME_BACK, CANCELLED_THERE]) {
        const o = await x.withRow('SUCCEEDED', { channel: 'FILE_B', waybill: `KHO${randomUUID().slice(0, 8)}`, codAccepted: '1570000' }, 'unpaid');
        await h.app.get(CreateShipment).execute(x.actor, o.result);
        expect(answer(await x.portal(await x.cancelling(o.id), said))).toBe('200');
        await x.work(o.id);
        kinds.push(await heldAgainstBuyer((await x.parcelOf(o.id)).id));
      }
      expect(kinds).toEqual([['RETURNED'], []]);
    });

    it('CHG-33 a follow-up that has begun rests when the order is cancelled, which only a build before step E3 could do at that time', async () => {
      const shop = await openChangeShop(h, admin, 'cnfr');
      const o = await shop.sent('AT_DELIVERY_HUB', 'unpaid');
      const parcel = (await shop.parcelOf(o.id)).id;
      const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000);
      const asked = async () => (await admin.query("SELECT 1 FROM followup_attempts a JOIN shipment_followups f ON f.id = a.followup_id WHERE f.shipment_id = $1 AND a.kind = 'MESSAGE'", [parcel])).rowCount;
      expect(await h.app.get(RunFollowUps).execute(shop.actor, inHours(13))).toEqual({ started: 1, processed: 1, failed: 0 });
      expect(await asked()).toBe(1);
      await shop.withoutLock(() => shop.act(o.id, 'post', `/orders/${o.id}/cancel`, { reason: 'khách đổi ý' }));
      expect(await h.app.get(RunFollowUps).execute(shop.actor, inHours(20))).toEqual({ started: 0, processed: 0, failed: 0 });
      expect(await asked()).toBe(1);
    });

    it('CHG-28 nobody can be asked about a parcel without tracking, so it takes no place from one that has it, whether or not it has ended', async () => {
      const shop = await openChangeShop(h, admin, 'cnut');
      const tracked = await shop.parcelOf((await shop.sent('CREATED', 'unpaid')).id);
      for (const [buyer, said] of [['deposit', CANCELLED_THERE], ['paid', CAME_BACK], ['unpaid', null]] as const) {
        const o = await shop.withRow('SUCCEEDED', { channel: 'FILE_B', waybill: `KHO${randomUUID().slice(0, 8)}`, codAccepted: '0' }, buyer);
        await h.app.get(CreateShipment).execute(shop.actor, o.result);
        if (said) expect(answer(await shop.portal(await shop.cancelling(o.id), said))).toBe('200');
      }
      expect(await watched(shop)).toEqual([tracked.id]);
    });
  });

  describe('the carrier reports first', () => {
    it('CHG-10 B-13 the parcel was cancelled there: that is the outcome, without a file, and the order ends', async () => {
      const [free, held] = [await x.sent('CREATED', 'unpaid'), await x.sent('CREATED', 'deposit')];
      for (const o of [free, held]) {
        const id = await x.cancelling(o.id);
        const { id: parcel } = await x.parcelOf(o.id);
        await x.carrierSays(parcel, ['pickup_pending', 'cancelled']);
        expect(await statusOf(id)).toBe('APPROVED');
        await x.work(o.id);
        expect(await outcomesOf(id)).toEqual([{ outcome: 'SUCCEEDED', reason: null, end: 'CANCELLED', by: null, event: 'CANCELLED' }]);
        expect([await statusOf(id), (await x.orderNow(o.id)).status]).toEqual(o === free ? ['APPLIED', 'CANCELLED'] : ['APPROVED', 'CONFIRMED']);
        expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ status: 409, body: { code: o === free ? 'CANCELLATION_NOT_APPROVED' : 'NOTHING_ON_PORTAL' } });
        expect(await x.parcelOf(o.id)).toMatchObject({ status: 'CANCELLED', marked: null });
      }
      expect((await x.auditOf(free.id)).slice(-3)).toEqual([
        { action: 'order.change_outcome_recorded', by: null, data: { changeRequestId: expect.any(String) as string, outcome: 'SUCCEEDED', parcelEnd: 'CANCELLED', shipmentEventId: expect.any(String) as string } },
        { action: 'order.cancelled', by: null, data: { changeRequestId: expect.any(String) as string, releasedItems: 2 } },
        { action: 'order.change_ended', by: null, data: { changeRequestId: expect.any(String) as string, kind: 'CANCEL_AFTER_SUBMISSION', status: 'APPLIED' } },
      ]);
      // The money goes back, and the end follows by itself. The outcome is written down once.
      await x.refunded(held.id);
      await x.work(held.id);
      expect([(await x.orderNow(held.id)).status, (await x.eventsOf('order.change_ended', held.id)).length]).toEqual(['CANCELLED', 1]);
      const { items } = (await x.get<{ items: { id: string }[] }>(`/orders/${held.id}/change-requests`)).body;
      expect(await outcomesOf(items[0]!.id)).toHaveLength(1);
    });

    it('CHG-10 B-13 the parcel was cancelled there before the decision: the approval ends the order', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const id = await x.cancelAsked(o.id);
      await x.carrierSays((await x.parcelOf(o.id)).id, ['cancelled']);
      await x.work(o.id);
      expect([await statusOf(id), await outcomesOf(id)]).toEqual(['REQUESTED', []]);
      expect(await x.decide(id)).toMatchObject({ status: 200, body: { status: 'APPLIED', waitsFor: null } });
      expect(await outcomesOf(id)).toEqual([{ outcome: 'SUCCEEDED', reason: null, end: 'CANCELLED', by: null, event: 'CANCELLED' }]);
      expect((await x.orderNow(o.id)).status).toBe('CANCELLED');
    });

    it('CHG-10 B-13 nobody knew on the portal, and then the carrier reports the cancellation: that is written down behind it, and the order ends', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const id = await x.cancelling(o.id);
      expect(await x.portal(id, { outcome: 'UNKNOWN' })).toMatchObject({ status: 200, body: { waitsFor: 'CARRIER' } });
      await x.carrierSays((await x.parcelOf(o.id)).id, ['cancelled']);
      await x.work(o.id);
      expect(await outcomesOf(id)).toEqual([
        { outcome: 'UNKNOWN', reason: null, end: null, by: x.a.staff.id, event: null },
        { outcome: 'SUCCEEDED', reason: null, end: 'CANCELLED', by: null, event: 'CANCELLED' },
      ]);
      expect([await statusOf(id), (await x.orderNow(o.id)).status]).toEqual(['APPLIED', 'CANCELLED']);
    });

    it('CHG-10, CHG-14 an outcome names the report that the parcel followed, not an earlier one that did not fit', async () => {
      const behind = async (id: string) =>
        (await admin.query('SELECT s.normalized_status AS says, s.outcome AS taken FROM order_change_request_events e JOIN shipment_events s ON s.id = e.shipment_event_id WHERE e.request_id = $1', [id])).rows;
      // Delivered or returned, and nothing about a pickup: LSC does not take that. Then the pickup is reported as well.
      const gone = await x.sent('CREATED', 'deposit');
      const fails = await x.cancelling(gone.id);
      expect(await x.carrierSays((await x.parcelOf(gone.id)).id, ['delivered', 'picked_up'])).toMatchObject({ status: 'PICKED_UP', outcomes: { INVALID_TRANSITION: 1, APPLIED: 1 } });
      await x.work(gone.id);
      expect([await statusOf(fails), await behind(fails)]).toEqual(['FAILED', [{ says: 'PICKED_UP', taken: 'APPLIED' }]]);
      const back = await x.sent('CREATED', 'unpaid');
      expect(await x.carrierSays((await x.parcelOf(back.id)).id, ['returned', 'picked_up', 'returning', 'returned'])).toMatchObject({ status: 'RETURNED', outcomes: { INVALID_TRANSITION: 1, APPLIED: 3 } });
      const ends = await x.cancelling(back.id);
      expect([await statusOf(ends), await behind(ends)]).toEqual(['APPLIED', [{ says: 'RETURNED', taken: 'APPLIED' }]]);
    });

    it('CHG-14 the parcel was picked up while the request waited for the portal: it fails with that report, and nothing else moves', async () => {
      for (const before of [[], [{ outcome: 'UNKNOWN' }]]) {
        const o = await x.sent('CREATED', 'deposit');
        const id = await x.cancelling(o.id);
        for (const said of before) expect(answer(await x.portal(id, said))).toBe('200');
        const order = await x.orderNow(o.id);
        await x.carrierSays((await x.parcelOf(o.id)).id, ['pickup_pending', 'picked_up', 'in_transit']);
        await x.work(o.id);
        expect([await statusOf(id), (await outcomesOf(id)).at(-1)]).toEqual(['FAILED', { outcome: 'FAILED', reason: 'AFTER_PICKUP', end: null, by: null, event: 'PICKED_UP' }]);
        expect([await x.orderNow(o.id), await x.parcelOf(o.id)]).toMatchObject([order, { status: 'IN_TRANSIT', marked: null }]);
        expect(await exceptionsOf((await x.parcelOf(o.id)).id)).toEqual([]);
        expect((await x.auditOf(o.id)).at(-1)).toEqual({ action: 'order.change_ended', by: null, data: { changeRequestId: id, kind: 'CANCEL_AFTER_SUBMISSION', status: 'FAILED', reason: 'AFTER_PICKUP' } });
        expect(answer(await x.askCancel(o.id))).toBe('409 CANCEL_NOT_POSSIBLE_AFTER_PICKUP');
      }
    });

    it('CHG-14 the pickup was reported and nobody has looked yet: a person cannot record a success, but the failure', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const id = await x.cancelling(o.id);
      await x.carrierSays((await x.parcelOf(o.id)).id, ['picked_up']);
      for (const said of [CANCELLED_THERE, { outcome: 'UNKNOWN' }, failed('REFUSED')]) expect(await x.portal(id, said), JSON.stringify(said)).toMatchObject({ status: 409, body: { code: 'CANCEL_NOT_POSSIBLE_AFTER_PICKUP', meta: { parcelState: 'PICKED_UP' } } });
      // By hand the same end as by the event.
      expect(await x.finish(id)).toMatchObject({ status: 200, body: { status: 'FAILED', waitsFor: null } });
      expect((await outcomesOf(id)).at(-1)).toEqual({ outcome: 'FAILED', reason: 'AFTER_PICKUP', end: null, by: null, event: 'PICKED_UP' });
      await x.work(o.id);
      expect(await outcomesOf(id)).toHaveLength(1);
    });

    it('CHG-14 the parcel came back in the middle of the request: this one fails, and another one, about the returned parcel, ends the order', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const first = await x.cancelling(o.id);
      await x.carrierSays((await x.parcelOf(o.id)).id, ['picked_up', 'returning', 'returned']);
      await x.work(o.id);
      expect([await statusOf(first), (await x.orderNow(o.id)).status]).toEqual(['FAILED', 'CONFIRMED']);
      const second = await x.cancelAsked(o.id);
      expect(await x.decide(second)).toMatchObject({ status: 200, body: { status: 'APPLIED', parcel: { state: 'RETURNED' } } });
      expect(await outcomesOf(second)).toEqual([{ outcome: 'SUCCEEDED', reason: null, end: 'RETURNED', by: null, event: 'RETURNED' }]);
      expect((await x.orderNow(o.id)).status).toBe('CANCELLED');
    });

    it('CHG-14 a parcel whose cancellation somebody recorded was picked up and came back: the request fails all the same', async () => {
      const o = await cancelledThere('deposit');
      expect(await x.carrierSays(o.parcel.id, ['returned'])).toMatchObject({ status: 'RETURNED' });
      await x.work(o.id);
      expect([await statusOf(o.request), (await x.orderNow(o.id)).status]).toEqual(['FAILED', 'CONFIRMED']);
      const again = await x.cancelling(o.id);
      expect(await x.finish(again)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'REFUND' } });
    });
  });

  describe('a waybill that turns up late in the middle', () => {
    const hold = async (orderId: string) => (await admin.query<{ id: string }>('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2) RETURNING id', [x.a.id, orderId])).rows[0]!.id;
    /** The hold is decided. How: order-hold-resolution.test.ts and late-waybill-keep.test.ts. */
    const decided = async (orderId: string, holdId: string, decision: string) => {
      await x.directly("UPDATE order_holds SET state = 'RESOLVED', resolved_at = now(), resolved_by = $2 WHERE id = $1", [holdId, x.a.owner.id]);
      const topic = 'order.hold_resolved';
      await buildHandlers(h.app)[topic]!({ id: randomUUID(), tenantId: x.a.id, topic, payload: { orderId, holdId, caseNo: 1, decision }, attempts: 0 });
    };
    /** The work lists that show the request. */
    const listsWith = async (id: string) => {
      const found: string[] = [];
      for (const list of ['to_decide', 'on_portal', 'to_finish']) if ((await x.get<{ items: { id: string }[] }>(`/order-change-requests?list=${list}&limit=100`)).body.items.some((i) => i.id === id)) found.push(list);
      return found;
    };

    it('CHG-29 an open hold stops the end of the order but not the record of the outcome; the decision about it ends the order', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const id = await x.cancelling(o.id);
      const holdId = await hold(o.id);
      expect(await x.finish(id)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'PORTAL' } });
      expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'HOLD' } });
      expect(await x.finish(id)).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'HOLD' } });
      expect((await x.orderNow(o.id)).status).toBe('CONFIRMED');
      await decided(o.id, holdId, 'NO_SECOND_WAYBILL');
      expect([await statusOf(id), (await x.orderNow(o.id)).status]).toEqual(['APPLIED', 'CANCELLED']);
    });

    it('CHG-29 K-2, K-4.5 the late waybill is kept: it needs an outcome of its own, and another parcel that moves stops the end until it has come back', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const id = await x.cancelling(o.id);
      const holdId = await hold(o.id);
      expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ body: { waitsFor: 'HOLD' } });
      const first = await x.parcelOf(o.id);
      const adoption = await x.keepLate(o);
      expect(answer(await x.portal(id, CANCELLED_THERE))).toBe('409 SHIPMENT_NOT_READY');
      const kept = await x.lateParcel(adoption);
      await decided(o.id, holdId, 'KEEP_LATE_WAYBILL');
      expect(await x.finish(id)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'PORTAL' } });

      // The one that was cancelled first is on its way after all: it does not count any more, but nothing may end while it moves.
      expect(await x.carrierSays(first.id, ['in_transit'])).toMatchObject({ status: 'IN_TRANSIT' });
      expect((await exceptionsOf(first.id)).map((e) => e.kind)).toEqual(['SECONDARY_SHIPMENT_MOVED']);
      await x.work(o.id);
      expect(await statusOf(id)).toBe('APPROVED');
      expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'CARRIER' } });
      expect((await admin.query('SELECT adoption_id FROM order_change_request_events WHERE request_id = $1 ORDER BY seq', [id])).rows).toEqual([{ adoption_id: null }, { adoption_id: adoption }]);
      expect((await admin.query('SELECT status, end_unconfirmed_since IS NOT NULL AS marked FROM shipments WHERE id = $1', [kept])).rows).toEqual([{ status: 'CANCELLED', marked: true }]);
      await x.work(o.id);
      expect((await x.orderNow(o.id)).status).toBe('CONFIRMED');
      expect(await x.carrierSays(first.id, ['returning', 'returned'], new Date(Date.now() + 3_600_000))).toMatchObject({ status: 'RETURNED' });
      await x.work(o.id);
      expect([await statusOf(id), (await x.orderNow(o.id)).status]).toEqual(['APPLIED', 'CANCELLED']);
    });

    it('CHG-24, CHG-29 K-2 once it is kept only the late one counts: for what is known of the parcel, for what somebody has to do, and for the lists', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const id = await x.cancelling(o.id);
      expect(await x.portal(id, { outcome: 'UNKNOWN' })).toMatchObject({ body: { waitsFor: 'CARRIER' } });
      await x.lateParcel(await x.keepLate(o));
      expect(await x.finish(id)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'PORTAL' } });
      expect(await listsWith(id)).toEqual(['on_portal']);
      expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'REFUND' } });
      expect((await x.parcelOf(o.id)).status).toBe('CREATED');
      expect(await listsWith(id)).toEqual(['to_finish']);
    });

    it('CHG-21 K-2 it is kept between the request and the decision: whoever asked saw another parcel, so the approval is refused', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const id = await x.cancelAsked(o.id);
      await x.lateParcel(await x.keepLate(o));
      expect(answer(await x.decide(id))).toBe('409 CHANGE_REQUEST_OUTDATED');
      expect(await statusOf(id)).toBe('REQUESTED');
    });

    it('CHG-29 K-2 a request about a parcel that came back: the late one was picked up after somebody had asked, so the request fails although that one has come back too', async () => {
      const o = await x.sent('RETURNED', 'deposit');
      const id = await x.cancelling(o.id);
      expect(await x.finish(id)).toMatchObject({ body: { status: 'APPROVED', waitsFor: 'REFUND' } });
      await x.carrierSays(await x.lateParcel(await x.keepLate(o)), ['picked_up', 'returning', 'returned']);
      await x.work(o.id);
      expect([await statusOf(id), await outcomesOf(id)]).toEqual(['FAILED', [{ outcome: 'FAILED', reason: 'AFTER_PICKUP', end: null, by: null, event: 'PICKED_UP' }]]);
    });
  });
});
