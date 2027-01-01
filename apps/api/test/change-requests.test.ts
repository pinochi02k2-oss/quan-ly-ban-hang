import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotifyChangeDecided, NotifyChangeRequested } from '../src/modules/notifications/application/notifications';
import { CreateShipment } from '../src/modules/shipping/application/tracking';
import { LIVE_ROWS } from './support/carrier-rows';
import { APPROVER, NOTES, answer, openChangeShop, type ChangeShop } from './support/changes';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { platformTenant, platformUser } from './support/operator';
import { expectNotInAuditLog } from './support/typed-texts';
import { addShopMember } from './support/world';

/**
 * Step E1 of 11.E: asking for a change of an order that a carrier has, taking the request back, and writing down what the carrier did
 * (ADR-016 §3.3 point 6 and §3.10, 11.E-B1, B7 to B11). Who decides, and what an approval does: change-request-decision.test.ts.
 */
describe('requests to change an order that a carrier has', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;

  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'chrq');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  describe('asking', () => {
    it('CHG-01 a request about every part is written down with what the parcel holds; the order, its approval and the parcel stay as they are, and the carrier is not called', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const [order, frozen, calls, lines, addressId] = [await x.orderNow(o.id), await x.frozen(o.id), x.calls(), await x.linesOf(o.id), await x.otherAddress(o.id)];
      const r = await x.ask(o.id, {
        reason: 'khách chuyển nhà và bớt hàng',
        address: { addressId },
        notes: null,
        shippingFee: '0',
        orderDiscount: '5000',
        lines: [{ itemId: lines.shirt, quantity: 2, lineDiscount: '0' }, { itemId: lines.hat, remove: true }],
      });
      const row = await x.requestRow(r.body.id);
      expect([r.status, r.body]).toEqual([
        201,
        {
          id: row.id,
          orderId: o.id,
          kind: 'CHANGE',
          status: 'REQUESTED',
          parts: ['ADDRESS', 'NOTES', 'GOODS', 'MONEY'],
          undoParts: [],
          parcel: { carrierCode: 'GHN', waybill: row.waybill, codSent: '1370000', state: 'CREATED', tracked: true },
          requestedBy: x.a.staff.id,
          requestedAt: expect.any(String) as string,
          decidedBy: null,
          decidedAt: null,
          appliedAt: null,
          codAfter: null,
          portal: [],
          waitsFor: 'DECISION',
        },
      ]);
      expect(row).toMatchObject({ order_version: order.version, export_item_id: o.exportItemId, carrier_result_id: o.result, adoption_id: null, no_pickup_stated: false, reason: 'khách chuyển nhà và bớt hàng' });
      expect([await x.orderNow(o.id), await x.frozen(o.id), x.calls()]).toEqual([order, frozen, calls]);

      const shown = await x.get(`/order-change-requests/${r.body.id}`);
      expect(shown.status).toBe(200);
      expect(shown.body).toMatchObject({
        ...r.body,
        orderVersion: order.version,
        reason: 'khách chuyển nhà và bớt hàng',
        exact: true,
        before: {
          address: { line: '5 Hàng Bài', phone: '0912345678', recipientName: 'Người nhận' },
          notes: NOTES,
          goods: [{ itemId: lines.shirt, quantity: 3, unitPrice: '500000' }, { itemId: lines.hat, quantity: 1, unitPrice: '100000' }],
          money: { shippingFee: '30000', orderDiscount: '10000', lineDiscounts: [{ itemId: lines.shirt, lineDiscount: '20000' }, { itemId: lines.hat, lineDiscount: '0' }] },
        },
        change: {
          address: { addressId, line: '9 Tràng Tiền', phone: '0987654321', recipientName: 'Người nhận thay' },
          notes: null,
          goods: [{ itemId: lines.shirt, from: 3, to: 2 }, { itemId: lines.hat, name: 'Mũ', from: 1, to: 0 }],
          money: { shippingFee: { from: '30000', to: '0' }, orderDiscount: { from: '10000', to: '5000' }, lineDiscounts: [{ itemId: lines.shirt, from: '20000', to: '0' }] },
        },
        // Two shirts less the discount and what was paid.
        cod: { now: '1370000', after: '795000' },
        events: [],
      });
      expect(await x.auditOf(o.id)).toContainEqual({
        action: 'order.change_requested',
        by: x.a.staff.id,
        data: { changeRequestId: r.body.id, kind: 'CHANGE', parts: r.body.parts, undoParts: [], orderVersion: order.version, parcelState: 'CREATED', parcelTracked: true, noPickupStated: false },
      });
      expect((await x.eventsOf('order.change_requested', o.id)).map((e) => e.payload)).toEqual([{ orderId: o.id, changeRequestId: r.body.id, kind: 'CHANGE' }]);
    });

    it('B-9 what may be asked for depends on the parcel', async () => {
      const o = await x.sent();
      const [lines, addressId] = [await x.linesOf(o.id), await x.otherAddress(o.id)];
      const wishes = { ADDRESS: { address: { addressId } }, NOTES: { notes: 'Giao buổi tối' }, MONEY: { orderDiscount: '0' }, GOODS: { lines: [{ itemId: lines.hat, remove: true }] } };
      const onItsWay = ['ADDRESS', 'NOTES', 'MONEY'];
      const allowed: Record<string, string[]> = {
        CREATED: [...onItsWay, 'GOODS'],
        PICKUP_PENDING: [...onItsWay, 'GOODS'],
        PICKED_UP: onItsWay,
        IN_TRANSIT: onItsWay,
        AT_DELIVERY_HUB: onItsWay,
        OUT_FOR_DELIVERY: onItsWay,
        DELIVERY_FAILED: onItsWay,
        DELIVERED: [],
        RETURNING: [],
        RETURNED: [],
        CANCELLED: [],
      };
      for (const [state, may] of Object.entries(allowed)) {
        await x.setParcel(o.id, state);
        for (const [part, body] of Object.entries(wishes)) {
          const r = await x.ask(o.id, body);
          expect(answer(r), `${part} when ${state}`).toBe(may.includes(part) ? '201' : '409 CHANGE_NOT_POSSIBLE');
          if (r.status !== 201) expect(r.body.meta).toEqual({ part, parcelState: state });
          else {
            expect(r.body.parcel.state).toBe(state);
            expect(answer(await x.withdraw(r.body.id))).toBe('200');
          }
        }
      }
      const early = await x.sent('NO_SHIPMENT');
      const r = await x.ask(early.id, { lines: [{ itemId: (await x.linesOf(early.id)).hat, remove: true }] });
      expect([r.status, r.body.parcel.state]).toEqual([201, 'NO_SHIPMENT']);
    });

    it('an order that no carrier has is changed directly, and a cancelled one not at all', async () => {
      const waits = await x.approved('unpaid');
      expect(answer(await x.ask(waits.id, { notes: 'x' }))).toBe('409 ORDER_NOT_LOCKED');
      const refusedForGood = await x.withRow('FAILED_FINAL');
      expect(answer(await x.ask(refusedForGood.id, { notes: 'x' }))).toBe('409 ORDER_NOT_LOCKED');
      await x.act(waits.id, 'post', `/orders/${waits.id}/cancel`, { reason: 'khách đổi ý' });
      expect(answer(await x.ask(waits.id, { notes: 'x' }))).toBe('409 ORDER_CANCELLED');
    });

    it('CHG-04 (B-7) while nobody knows whether the carrier has the order, nothing can be asked for', async () => {
      const unsettled = LIVE_ROWS.filter((r) => !['SUCCEEDED', 'FAILED_RETRYABLE'].includes(r.status));
      expect(unsettled).toHaveLength(4);
      // Failed, but the answer of the first try was lost and nobody looked it up.
      for (const { status, held } of [...unsettled, { status: 'FAILED_RETRYABLE', held: { uncertain: true } }]) {
        const o = await x.withRow(status, held);
        const r = await x.ask(o.id, { notes: 'x' });
        expect([answer(r), r.body.meta], status).toEqual(['409 CARRIER_OUTCOME_UNKNOWN', { status }]);
      }
    });

    it('B-2 an open hold stops it first, on an order that the carrier has, on one that it does not have and on one where nobody knows', async () => {
      for (const o of [await x.sent(), await x.approved(), await x.withRow('UNKNOWN_NEEDS_RECONCILIATION', { uncertain: true })]) {
        await admin.query('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)', [x.a.id, o.id]);
        expect(answer(await x.ask(o.id, { notes: 'x' }))).toBe('409 ORDER_HOLD_OPEN');
      }
    });

    it('CHG-05 it names the version of the order that the person saw, is made once, and only one is open', async () => {
      const o = await x.sent();
      const version = await x.versionOf(o.id);
      expect(answer(await x.ask(o.id, { orderVersion: version - 1, notes: 'x' }))).toBe('412 VERSION_CONFLICT');
      const [body, key] = [{ orderVersion: version, notes: 'Giao buổi tối' }, randomUUID()];
      const first = await x.ask(o.id, body, x.staff, key);
      const again = await x.ask(o.id, body, x.staff, key);
      expect([first.status, first.replayed, again.status, again.replayed]).toEqual([201, false, 201, true]);
      expect(again.body).toEqual(first.body);
      const second = await x.ask(o.id, body);
      expect([answer(second), second.body.meta]).toEqual(['409 CHANGE_REQUEST_OPEN', { changeRequestId: first.body.id }]);
      expect((await admin.query('SELECT 1 FROM order_change_requests WHERE order_id = $1', [o.id])).rowCount).toBe(1);
    });

    it('B-9 it cannot add goods, take the last product out or name things of another order; money that makes no sense is refused', async () => {
      const [o, other] = [await x.sent('CREATED', 'deposit'), await x.sent()];
      const [lines, foreign] = [await x.linesOf(o.id), { line: (await x.linesOf(other.id)).hat, address: await x.otherAddress(other.id) }];
      const refused: [string, object][] = [
        ['409 CHANGE_CANNOT_ADD_GOODS', { lines: [{ itemId: lines.shirt, quantity: 4 }] }],
        ['409 CHANGE_REMOVES_LAST_PRODUCT', { lines: [{ itemId: lines.shirt, remove: true }, { itemId: lines.hat, remove: true }] }],
        ['400 UNKNOWN_ITEM', { lines: [{ itemId: foreign.line, remove: true }] }],
        ['400 ADDRESS_NOT_USABLE', { address: { addressId: foreign.address } }],
        ['409 LINE_DISCOUNT_TOO_LARGE', { lines: [{ itemId: lines.hat, lineDiscount: '100001' }] }],
        ['400 FINANCIAL_INPUT_INVALID', { orderDiscount: '9000000' }],
        ['409 CHANGE_WITHOUT_EFFECT', { notes: NOTES }],
        ['409 UNDO_NOT_NEEDED', { undo: ['GOODS'] }],
        ['400 PART_CHANGED_AND_UNDONE', { orderDiscount: '0', undo: ['MONEY'] }],
        ['400 CHANGE_WITHOUT_EFFECT', {}],
        ['400 CONTACT_DATA_IN_NOTE', { notes: 'x', reason: 'gọi 0912 345 678 để hỏi' }],
      ];
      for (const [expected, body] of refused) expect(answer(await x.ask(o.id, body)), JSON.stringify(body)).toBe(expected);
      const malformed = [
        { notes: 'x', reason: 'ab' },
        { notes: 'x', price: '1' },
        { notes: 'x'.repeat(2001) },
        { lines: [{ itemId: lines.shirt }] },
        { lines: [{ itemId: lines.shirt, quantity: 0 }] },
        { lines: [{ itemId: lines.shirt, quantity: 1, remove: true }] },
        { lines: [{ itemId: lines.shirt, quantity: 1 }, { itemId: lines.shirt, lineDiscount: '0' }] },
        { lines: [{ itemId: lines.shirt, unitPrice: '1' }] },
        { orderDiscount: 5000 },
        { orderDiscount: '-1' },
        { undo: ['PRICE'] },
        { notes: 'x', noPickupOnPortal: false },
        { notes: 'x', address: { line: '1 Phố Huế' } },
      ];
      for (const body of malformed) expect(answer(await x.ask(o.id, body)), JSON.stringify(body)).toBe('400 VALIDATION_FAILED');
      expect((await admin.query('SELECT 1 FROM order_change_requests WHERE order_id = $1', [o.id])).rowCount).toBe(0);
      expect((await x.auditOf(o.id)).filter((a) => a.action.startsWith('order.change'))).toEqual([]);
    });

    it('B-9 LSC does not see the pickup of a parcel that it does not track: for less of a product somebody states that the portal shows none', async () => {
      const o = await x.withRow('SUCCEEDED', { channel: 'FILE_B', codAccepted: '1370000', waybill: `GHN${randomUUID().slice(0, 8)}` });
      await h.app.get(CreateShipment).execute(x.actor, o.result);
      const less = { lines: [{ itemId: (await x.linesOf(o.id)).hat, remove: true }] };
      expect(answer(await x.ask(o.id, less))).toBe('409 PICKUP_STATEMENT_NEEDED');
      const notes = await x.ask(o.id, { notes: 'Giao buổi tối' });
      expect([notes.status, notes.body.parcel.tracked]).toEqual([201, false]);
      expect(answer(await x.withdraw(notes.body.id))).toBe('200');
      const id = await x.asked(o.id, { ...less, noPickupOnPortal: true });
      expect(await x.requestRow(id)).toMatchObject({ no_pickup_stated: true, parcel_tracked: false, parcel_state: 'CREATED' });
      expect((await x.get(`/order-change-requests/${id}`)).body).toMatchObject({ noPickupStated: true, parcel: { tracked: false } });
      // What LSC tracks, it knows.
      const tracked = await x.sent();
      const r = await x.asked(tracked.id, { lines: [{ itemId: (await x.linesOf(tracked.id)).hat, remove: true }], noPickupOnPortal: true });
      expect(await x.requestRow(r)).toMatchObject({ no_pickup_stated: false, parcel_tracked: true });
    });

    it('B-3 after a sending that failed for certain everything can be asked for but an undo; there is no waybill', async () => {
      const o = await x.withRow('FAILED_RETRYABLE');
      expect(answer(await x.ask(o.id, { undo: ['NOTES'] }))).toBe('409 UNDO_NOT_NEEDED');
      const r = await x.ask(o.id, { notes: 'Giao buổi tối', lines: [{ itemId: (await x.linesOf(o.id)).hat, remove: true }] });
      expect([r.status, r.body.parcel]).toMatchObject([201, { state: 'SENDING_FAILED', waybill: null, carrierCode: 'GHN' }]);
    });

    it('B-9 a buyer whose waybill came late: the kept parcel counts', async () => {
      const o = await x.sent('CREATED');
      const adoption = await x.keepLate(o);
      const id = await x.asked(o.id, { notes: 'Giao buổi tối' });
      expect(await x.requestRow(id)).toMatchObject({ adoption_id: adoption, carrier_result_id: null, waybill: expect.stringMatching(/^LATE/) as string, parcel_state: 'NO_SHIPMENT', parcel_tracked: true });
    });
  });

  describe('taking a request back (B-1)', () => {
    it('anybody who may change orders does it, with a reason, before the decision; then another one can be made', async () => {
      const o = await x.sent();
      const manager = await x.join('takes-back', ['shop_manager']);
      const auditor = await x.join('reads-only', ['auditor']);
      const id = await x.asked(o.id, { notes: 'Giao buổi tối' });
      expect(answer(await x.withdraw(id, auditor.token))).toBe('403 FORBIDDEN');
      expect(answer(await x.post(`/order-change-requests/${id}/withdraw`, x.staff, {}))).toBe('400 VALIDATION_FAILED');
      expect(answer(await x.post(`/order-change-requests/${id}/withdraw`, x.staff, { reason: 'khách ở số 0912345678 bảo thôi' }))).toBe('400 CONTACT_DATA_IN_NOTE');
      const r = await x.withdraw(id, manager.token);
      expect([r.status, r.body.status]).toEqual([200, 'WITHDRAWN']);
      expect(await x.requestRow(id)).toMatchObject({ withdrawn_by: manager.id, withdraw_reason: 'khách thôi không đổi nữa', decided_by: null });
      expect(await x.auditOf(o.id)).toContainEqual({ action: 'order.change_withdrawn', by: manager.id, data: { changeRequestId: id, kind: 'CHANGE' } });
      expect(answer(await x.withdraw(id))).toBe('409 CHANGE_REQUEST_NOT_OPEN');
      expect(answer(await x.decide(id))).toBe('409 CHANGE_REQUEST_NOT_OPEN');
      await x.applied(o.id, { notes: 'Giao buổi trưa' });
    });

    it('an applied one is not taken back', async () => {
      const o = await x.sent();
      const id = await x.applied(o.id, { notes: 'Giao buổi tối' });
      const r = await x.withdraw(id);
      expect([answer(r), r.body.meta]).toEqual(['409 CHANGE_REQUEST_NOT_OPEN', { status: 'APPLIED' }]);
    });
  });

  describe('what the carrier did (CHG-07, B-10)', () => {
    const toDo = async (id: string) => ((await x.get(`/order-change-requests/${id}`)).body.portal).filter((p) => p.toDo).map((p) => p.part);

    it('it is written down for each part, after the change was applied; the carrier is never called and the order does not move', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const id = await x.asked(o.id, { notes: 'Giao buổi tối', orderDiscount: '0' });
      const failed = { part: 'NOTES', outcome: 'FAILED', reason: 'NOT_SUPPORTED', note: 'cổng của hãng không có ô này' };
      expect(answer(await x.record(id, failed))).toBe('409 CHANGE_NOT_APPLIED');
      expect(answer(await x.decide(id))).toBe('200');
      const [order, calls] = [await x.orderNow(o.id), x.calls()];
      expect(order.cod).toBe('1380000');
      expect(await toDo(id)).toEqual(['NOTES', 'MONEY']);

      const r = await x.record(id, failed);
      expect([r.status, r.body.portal]).toEqual([
        200,
        [
          { part: 'NOTES', outcome: 'FAILED', reason: 'NOT_SUPPORTED', codOnPortal: null, recordedAt: expect.any(String) as string, toDo: true },
          { part: 'MONEY', outcome: null, reason: null, codOnPortal: null, recordedAt: null, toDo: true },
        ],
      ]);
      await x.recorded(id, { part: 'MONEY', outcome: 'UNKNOWN' });
      expect(await toDo(id)).toEqual(['NOTES', 'MONEY']);
      await x.recorded(id, { part: 'MONEY', outcome: 'SUCCEEDED', codOnPortal: '1380000' });
      expect(await toDo(id)).toEqual(['NOTES']);
      expect([await x.orderNow(o.id), x.calls()]).toEqual([order, calls]);

      const row = await x.requestRow(id);
      expect(row).toMatchObject({ status: 'APPLIED', carrier_portal_outcome: 'SUCCEEDED', carrier_portal_recorded_by: x.a.staff.id });
      const events = await admin.query('SELECT seq, part, outcome, reason_code, cod_on_portal::text AS cod, note, recorded_by, carrier_result_id FROM order_change_request_events WHERE request_id = $1 ORDER BY seq', [id]);
      const by = { recorded_by: x.a.staff.id, carrier_result_id: o.result };
      expect(events.rows).toEqual([
        { seq: 1, part: 'NOTES', outcome: 'FAILED', reason_code: 'NOT_SUPPORTED', cod: null, note: 'cổng của hãng không có ô này', ...by },
        { seq: 2, part: 'MONEY', outcome: 'UNKNOWN', reason_code: null, cod: null, note: null, ...by },
        { seq: 3, part: 'MONEY', outcome: 'SUCCEEDED', reason_code: null, cod: '1380000', note: null, ...by },
      ]);
      expect((await x.auditOf(o.id)).filter((a) => a.action === 'order.change_outcome_recorded').map((a) => a.data)).toEqual([
        { changeRequestId: id, part: 'NOTES', outcome: 'FAILED', reason: 'NOT_SUPPORTED', codOnPortal: null },
        { changeRequestId: id, part: 'MONEY', outcome: 'UNKNOWN', reason: null, codOnPortal: null },
        { changeRequestId: id, part: 'MONEY', outcome: 'SUCCEEDED', reason: null, codOnPortal: '1380000' },
      ]);
    });

    it('goods and money count only with the COD that the change led to, or with the one of now', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const id = await x.applied(o.id, { lines: [{ itemId: (await x.linesOf(o.id)).hat, remove: true }] });
      const done = (codOnPortal?: string) => x.record(id, { part: 'GOODS', outcome: 'SUCCEEDED', ...(codOnPortal ? { codOnPortal } : {}) });
      expect(answer(await done())).toBe('400 COD_ON_PORTAL_MISSING');
      // The buyer pays a little more in the meantime.
      const paid = await h.http().post(`/orders/${o.id}/payments`).set(bearer(x.staff)).set('Idempotency-Key', randomUUID()).send({ amount: '70000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
      expect((await h.http().post(`/payments/${(paid.body as { transaction: { id: string } }).transaction.id}/verify`).set(bearer(x.owner)).send({ evidenceRef: 'sk#2' })).status).toBeLessThan(300);
      const wrong = await done('1370000');
      expect([answer(wrong), wrong.body.meta]).toEqual(['409 COD_ON_PORTAL_DIFFERS', { codAfter: '1270000', codNow: '1200000' }]);
      for (const cod of ['1270000', '1200000']) expect(answer(await done(cod)), cod).toBe('200');
    });

    it('refused: a part that it did not change, a reason without a failure, and a failure without a reason', async () => {
      const o = await x.sent();
      const id = await x.applied(o.id, { notes: 'Giao buổi tối' });
      expect(answer(await x.record(id, { part: 'ADDRESS', outcome: 'SUCCEEDED' }))).toBe('409 PART_NOT_CHANGED');
      for (const body of [
        { part: 'NOTES', outcome: 'FAILED' },
        { part: 'NOTES', outcome: 'SUCCEEDED', reason: 'REFUSED' },
        { part: 'NOTES', outcome: 'FAILED', reason: 'MONEY_KEPT' },
        { part: 'NOTES', outcome: 'SUCCEEDED', codOnPortal: '1' },
        { outcome: 'SUCCEEDED' },
        { part: 'NOTES', outcome: 'DONE' },
      ])
        expect(answer(await x.record(id, body)), JSON.stringify(body)).toBe('400 VALIDATION_FAILED');
      expect(answer(await x.record(id, { part: 'NOTES', outcome: 'UNKNOWN', note: 'gọi cho anh Ba 0912345678' }))).toBe('400 CONTACT_DATA_IN_NOTE');
      expect(answer(await x.record(id, { part: 'NOTES', outcome: 'SUCCEEDED' }, (await x.join('no-changes', ['auditor'])).token))).toBe('403 FORBIDDEN');
      expect((await admin.query('SELECT 1 FROM order_change_request_events WHERE request_id = $1', [id])).rowCount).toBe(0);
    });

    it('a part leaves the list when it is done, undone or changed again, or when the parcel has come back or was cancelled', async () => {
      const o = await x.sent();
      const first = await x.applied(o.id, { notes: 'Giao buổi tối', orderDiscount: '0' });
      await x.recorded(first, { part: 'NOTES', outcome: 'FAILED', reason: 'REFUSED' });
      await x.recorded(first, { part: 'MONEY', outcome: 'FAILED', reason: 'REFUSED' });
      expect(await toDo(first)).toEqual(['NOTES', 'MONEY']);
      const undo = await x.applied(o.id, { undo: ['NOTES'] });
      expect([await toDo(first), await toDo(undo)]).toEqual([['MONEY'], []]);
      // The outcome of a part belongs to the request that touched it last.
      expect(answer(await x.record(first, { part: 'NOTES', outcome: 'SUCCEEDED' }))).toBe('409 CHANGED_AGAIN');
      const again = await x.applied(o.id, { orderDiscount: '7000' });
      expect([await toDo(first), await toDo(again)]).toEqual([[], ['MONEY']]);
      for (const [state, left] of [['PICKED_UP', ['MONEY']], ['DELIVERED', ['MONEY']], ['RETURNED', []], ['CANCELLED', []]] as const) {
        await x.setParcel(o.id, state);
        expect(await toDo(again), state).toEqual(left);
      }
    });

    it('B-3 there is nothing to do on the portal for a change after a sending that failed', async () => {
      const o = await x.withRow('FAILED_RETRYABLE');
      const id = await x.applied(o.id, { notes: 'Giao buổi tối' });
      expect(await toDo(id)).toEqual([]);
      expect(answer(await x.record(id, { part: 'NOTES', outcome: 'SUCCEEDED' }))).toBe('409 NOTHING_ON_PORTAL');
    });
  });

  describe('lists', () => {
    it('what waits for a decision and what is to be done on the portal, oldest first, page by page, without personal data', async () => {
      const shop = await openChangeShop(h, admin, 'chls');
      const orders = [await shop.sent(), await shop.sent(), await shop.sent(), await shop.sent()];
      const waiting = [];
      for (const o of orders.slice(0, 3)) waiting.push(await shop.asked(o.id, { notes: 'Giao cho cô Tư' }));
      const done = await shop.applied(orders[3]!.id, { notes: 'Giao cho cô Tư', orderDiscount: '0' });
      const list = async (query: string) => (await shop.get<{ items: { id: string }[]; nextCursor: string | null }>(`/order-change-requests?${query}`)).body;
      const all = await list('list=to_decide');
      expect([all.items.map((i) => i.id), all.nextCursor]).toEqual([waiting, null]);
      const page = await list('list=to_decide&limit=2');
      expect(page.items.map((i) => i.id)).toEqual(waiting.slice(0, 2));
      expect((await list(`list=to_decide&limit=2&cursor=${page.nextCursor!}`)).items.map((i) => i.id)).toEqual(waiting.slice(2));
      expect((await list('list=on_portal')).items.map((i) => i.id)).toEqual([done]);
      await shop.recorded(done, { part: 'NOTES', outcome: 'SUCCEEDED' });
      expect((await list('list=on_portal')).items.map((i) => i.id)).toEqual([done]);
      await shop.recorded(done, { part: 'MONEY', outcome: 'SUCCEEDED', codOnPortal: (await shop.orderNow(orders[3]!.id)).cod });
      expect((await list('list=on_portal')).items).toEqual([]);

      const ofOrder = await shop.get<{ items: { id: string; status: string }[] }>(`/orders/${orders[3]!.id}/change-requests`);
      expect(ofOrder.body.items.map((i) => [i.id, i.status])).toEqual([[done, 'APPLIED']]);
      expect(JSON.stringify([all, ofOrder.body])).not.toMatch(/cô Tư|Hàng Bài|0912345678|Người nhận/);
      for (const bad of ['', 'list=all', 'list=to_decide&limit=0', 'list=to_decide&cursor=x', 'list=to_decide&order=1']) expect((await shop.get(`/order-change-requests?${bad}`)).status, bad).toBe(400);
    });
  });

  describe('who hears about it', () => {
    const told = async (tenantId: string, eventId: string) =>
      (await admin.query<{ recipient_user_id: string; kind: string; title: string; body: string; link: string }>('SELECT recipient_user_id, kind, title, body, link FROM notifications WHERE tenant_id = $1 AND source_event_id = $2 ORDER BY recipient_user_id', [tenantId, eventId])).rows;

    it('a request: everybody who can decide it now, except the person who asked; a decision: the person who asked', async () => {
      const shop = await openChangeShop(h, admin, 'chnt');
      const second = await shop.join('second-approver', ['shop_owner'], [APPROVER]);
      // Has the role, and has never signed in, so there is no second factor yet.
      const waits = await addShopMember(admin, shop.a.id, 'no-second-factor', ['shop_manager']);
      expect(answer(await shop.grant(waits.membershipId))).toBe('200');
      const moved = await shop.join('moved', ['shop_manager'], [APPROVER]);
      expect((await h.http().put(`/members/${moved.membershipId}/roles`).set(bearer(shop.owner)).send({ roles: ['order_staff'], reason: 'đổi việc' })).status).toBe(200);
      const o = await shop.sent();
      const id = await shop.asked(o.id, { notes: 'Giao cho cô Tư' });
      const [event] = await shop.eventsOf('order.change_requested', o.id);
      await h.app.get(NotifyChangeRequested).execute(shop.a.id, { id: event!.id, changeRequestId: id });
      await h.app.get(NotifyChangeRequested).execute(shop.a.id, { id: event!.id, changeRequestId: id });
      const first = await told(shop.a.id, event!.id);
      expect(first.map((n) => n.recipient_user_id)).toEqual([shop.approver.id, second.id].sort());
      expect(first[0]).toMatchObject({ kind: 'CHANGE_REQUESTED', link: `/app/change-requests/${id}` });

      expect(answer(await shop.decide(id, { decision: 'REJECT', note: 'khách không nghe máy' }))).toBe('200');
      const [decided] = await shop.eventsOf('order.change_decided', o.id);
      await h.app.get(NotifyChangeDecided).execute(shop.a.id, { id: decided!.id, changeRequestId: id });
      const last = await told(shop.a.id, decided!.id);
      expect(last).toMatchObject([{ recipient_user_id: shop.a.staff.id, kind: 'CHANGE_REQUEST_DECIDED', title: 'Yêu cầu đổi đơn không được duyệt', link: `/app/change-requests/${id}` }]);
      expect(JSON.stringify([first, last])).not.toMatch(/cô Tư|không nghe máy|Hàng Bài/);

      // Somebody who can decide asks: only the other one hears about it.
      expect(answer(await shop.ask(o.id, { notes: 'Giao cho cô Tư' }, shop.approver.token))).toBe('201');
      const [, own] = await shop.eventsOf('order.change_requested', o.id);
      await h.app.get(NotifyChangeRequested).execute(shop.a.id, { id: own!.id, changeRequestId: own!.payload.changeRequestId as string });
      expect((await told(shop.a.id, own!.id)).map((n) => n.recipient_user_id)).toEqual([second.id]);

      // Taken back before the event is handled: nobody is asked to decide about it any more.
      expect(answer(await shop.withdraw(own!.payload.changeRequestId as string))).toBe('200');
      const short = await shop.asked(o.id, { notes: 'Giao cho cô Tư' });
      expect(answer(await shop.withdraw(short))).toBe('200');
      const [, , late] = await shop.eventsOf('order.change_requested', o.id);
      expect(late!.payload.changeRequestId).toBe(short);
      expect(await h.app.get(NotifyChangeRequested).execute(shop.a.id, { id: late!.id, changeRequestId: short })).toEqual({ created: 0 });

      // The person who asked has left the shop: nobody hears of the decision.
      const leaving = await shop.join('leaving', ['order_staff']);
      const left = (await shop.ask(o.id, { notes: 'Giao cho cô Tư' }, leaving.token)).body.id;
      expect(answer(await shop.decide(left))).toBe('200');
      await admin.query("UPDATE tenant_members SET status = 'disabled' WHERE id = $1", [leaving.membershipId]);
      const about = (await shop.eventsOf('order.change_decided', o.id)).find((e) => e.payload.changeRequestId === left)!;
      expect(await h.app.get(NotifyChangeDecided).execute(shop.a.id, { id: about.id, changeRequestId: left })).toEqual({ created: 0 });
    });

    it('the person who asked also hears whether the parcel still has to be changed on the portal of the carrier', async () => {
      const heard = async (orderId: string, id: string) => {
        const about = (await x.eventsOf('order.change_decided', orderId)).find((e) => e.payload.changeRequestId === id)!;
        await h.app.get(NotifyChangeDecided).execute(x.a.id, { id: about.id, changeRequestId: id });
        return (await told(x.a.id, about.id))[0]!.body;
      };
      const o = await x.sent();
      const change = await x.applied(o.id, { notes: 'Giao buổi tối' });
      expect(await heard(o.id, change)).toContain('Giờ cần sửa trên cổng của hãng');
      await x.recorded(change, { part: 'NOTES', outcome: 'FAILED', reason: 'REFUSED' });
      const failed = await x.withRow('FAILED_RETRYABLE');
      for (const [orderId, body] of [[o.id, { undo: ['NOTES'] }], [failed.id, { notes: 'Giao buổi tối' }]] as const) expect(await heard(orderId, await x.applied(orderId, body))).toContain('Không cần sửa gì trên cổng của hãng');
    });

    it('nobody can decide: the owner hears that, also when the owner is the one who asked', async () => {
      const shop = await openChangeShop(h, admin, 'chnb');
      const o = await shop.sent();
      const gone = await h.http().post(`/members/${shop.approver.membershipId}/dedicated-roles/revoke`).set(bearer(shop.owner)).send({ role: APPROVER, reason: 'nghỉ việc' });
      expect(gone.status).toBe(200);
      const id = (await shop.ask(o.id, { notes: 'Giao buổi tối' }, shop.owner)).body.id;
      const [event] = await shop.eventsOf('order.change_requested', o.id);
      await h.app.get(NotifyChangeRequested).execute(shop.a.id, { id: event!.id, changeRequestId: id });
      expect(await told(shop.a.id, event!.id)).toMatchObject([{ recipient_user_id: shop.a.owner.id, kind: 'CHANGE_REQUESTED', title: 'Yêu cầu đổi đơn chưa có ai duyệt được', link: '/app/members' }]);
    });
  });

  describe('personal data (B-11)', () => {
    it('name, phone, street and notes are readable only where the request is opened: not in its table, the audit, the events, the notifications or the stored answers', async () => {
      const shop = await openChangeShop(h, admin, 'chpi');
      const o = await shop.sent();
      const addressId = await shop.otherAddress(o.id, '77 Ngõ Trạm');
      const id = await shop.applied(o.id, { address: { addressId }, notes: 'Hỏi cô Tám đầu ngõ' });
      await shop.recorded(id, { part: 'NOTES', outcome: 'FAILED', reason: 'REFUSED' });
      await shop.applied(o.id, { undo: ['NOTES'] });
      const open = await shop.asked(o.id, { notes: 'Hỏi cô Tám đầu ngõ' });
      for (const e of await shop.eventsOf('order.change_requested', o.id)) await h.app.get(NotifyChangeRequested).execute(shop.a.id, { id: e.id, changeRequestId: e.payload.changeRequestId as string });
      for (const e of await shop.eventsOf('order.change_decided', o.id)) await h.app.get(NotifyChangeDecided).execute(shop.a.id, { id: e.id, changeRequestId: e.payload.changeRequestId as string });
      expect((await admin.query('SELECT DISTINCT kind FROM notifications WHERE tenant_id = $1 AND entity_id = ANY ($2::uuid[]) ORDER BY kind', [shop.a.id, [id, open]])).rows).toEqual([{ kind: 'CHANGE_REQUESTED' }, { kind: 'CHANGE_REQUEST_DECIDED' }]);
      const opened = await shop.get(`/order-change-requests/${id}`);
      expect(opened.body).toMatchObject({ before: { notes: NOTES, address: { line: '5 Hàng Bài' } }, change: { notes: 'Hỏi cô Tám đầu ngõ', address: { line: '77 Ngõ Trạm', phone: '0987654321' } } });
      const personal = ['77 Ngõ Trạm', '0987654321', 'Người nhận', '5 Hàng Bài', '0912345678', 'cô Tám', 'cổng màu xanh'];
      const places = {
        requests: 'SELECT to_jsonb(q)::text AS t FROM order_change_requests q WHERE tenant_id = $1',
        outcomes: 'SELECT to_jsonb(e)::text AS t FROM order_change_request_events e WHERE tenant_id = $1',
        audit: 'SELECT data::text AS t FROM audit_logs WHERE tenant_id = $1',
        events: 'SELECT payload::text AS t FROM outbox_events WHERE tenant_id = $1',
        notifications: 'SELECT title || body AS t FROM notifications WHERE tenant_id = $1',
        answers: "SELECT response_body::text AS t FROM idempotency_keys WHERE tenant_id = $1 AND scope LIKE '%change-requests%'",
      };
      for (const [place, sql] of Object.entries(places)) {
        const texts = (await admin.query<{ t: string | null }>(sql, [shop.a.id])).rows.map((r) => r.t ?? '');
        expect(texts.length, place).toBeGreaterThan(0);
        for (const p of personal) expect(texts.filter((t) => t.includes(p)), `${p} in ${place}`).toEqual([]);
      }
    });
  });

  it('SR-07 the reasons and notes typed above are not in the audit log', async () => {
    for (const column of ['order_change_requests.reason', 'order_change_requests.withdraw_reason', 'order_change_request_events.note'] as const) await expectNotInAuditLog(admin, x.a.id, column);
  });

  describe('other shops and operators', () => {
    it('CHG-08 a request of another shop is not there, whatever is done with it, and nothing is written', async () => {
      const other = await openChangeShop(h, admin, 'chot');
      const o = await other.sent();
      const id = await other.asked(o.id, { notes: 'Giao buổi tối' });
      const before = (await admin.query('SELECT to_jsonb(q) AS q FROM order_change_requests q WHERE id = $1', [id])).rows;
      const entries = async () => (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = ANY ($1::uuid[])', [[x.a.id, other.a.id]])).rows[0]!.n;
      const n = await entries();
      expect(answer(await x.ask(o.id, { orderVersion: 1, notes: 'x' }))).toBe('404 NOT_FOUND');
      expect(answer(await x.get(`/orders/${o.id}/change-requests`))).toBe('404 NOT_FOUND');
      for (const token of [x.staff, x.approver.token]) {
        expect(answer(await x.get(`/order-change-requests/${id}`, token))).toBe('404 NOT_FOUND');
        expect(answer(await x.decide(id, { decision: 'APPROVE' }, token))).toBe('404 NOT_FOUND');
        expect(answer(await x.withdraw(id, token))).toBe('404 NOT_FOUND');
        expect(answer(await x.record(id, { part: 'NOTES', outcome: 'SUCCEEDED' }, token))).toBe('404 NOT_FOUND');
      }
      expect([(await admin.query('SELECT to_jsonb(q) AS q FROM order_change_requests q WHERE id = $1', [id])).rows, await entries()]).toEqual([before, n]);
      const mine = (await x.get<{ items: { id: string }[] }>('/order-change-requests?list=to_decide')).body.items.map((i) => i.id);
      expect(mine).not.toContain(id);
    });

    it('an operator who may change orders asks and takes back; who may only read does neither', async () => {
      const platform = await platformTenant(admin);
      const [operator, opsAdmin] = [await platformUser(admin, platform.id, 'chg-operator', { operator: true, opsAdmin: false }), await platformUser(admin, platform.id, 'chg-ops-admin', { operator: true, opsAdmin: true })];
      const [token, adminToken] = [(await login(h, operator, platform.slug)).accessToken, (await login(h, opsAdmin, platform.slug)).accessToken];
      const authorization = await h.http().post('/service-authorizations').set(bearer(x.owner)).send({ scopes: ['orders.read', 'orders.manage'], validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(), termsVersion: 'mo-2026-12', reason: 'thuê xử lý đơn' });
      const assigned = await h.http().post('/ops/assignments').set(bearer(adminToken)).send({ tenantId: x.a.id, operatorUserId: operator.id, operatorRole: 'ops_order_staff', serviceAuthorizationId: (authorization.body as { id: string }).id });
      expect(assigned.status, JSON.stringify(assigned.body)).toBe(201);
      const inShop = (path: string, body: object) => h.http().post(path).set(bearer(token)).set('X-Tenant-Id', x.a.id).set('Idempotency-Key', randomUUID()).send(body).then((r) => ({ status: r.status, body: r.body as { id: string; code?: string } }));
      const o = await x.sent();
      const r = await inShop(`/orders/${o.id}/change-requests`, { orderVersion: await x.versionOf(o.id), reason: 'khách nhắn xin đổi', notes: 'Giao buổi tối' });
      expect(answer(r)).toBe('201');
      expect(await x.requestRow(r.body.id)).toMatchObject({ requested_by: operator.id });
      expect(answer(await inShop(`/order-change-requests/${r.body.id}/withdraw`, { reason: 'khách thôi không đổi nữa' }))).toBe('200');
      const reader = await x.join('reader', ['auditor']);
      expect(answer(await x.ask(o.id, { notes: 'x' }, reader.token))).toBe('403 FORBIDDEN');
      expect((await x.get(`/orders/${o.id}/change-requests`, reader.token)).status).toBe(200);
    });
  });
});
