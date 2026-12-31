import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateShipment } from '../src/modules/shipping/application/tracking';
import { CAME_BACK, CANCELLED_THERE, answer, failed, openChangeShop, type ChangeShop } from './support/changes';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { platformTenant, platformUser } from './support/operator';
import { expectNotInAuditLog } from './support/typed-texts';

/**
 * Step E2 of 11.E: cancelling an order that a carrier has. Somebody asks, a second person approves, somebody cancels the parcel on the
 * portal of the carrier and writes down here what came of it (ADR-016 §3.3, 11.E-B2, B3, B6, B10 and B12). What the carrier reports in
 * between is in cancellation-parcel.test.ts, the money and the end of the order in cancellation-money.test.ts.
 */
describe('requests to cancel an order that a carrier has', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;

  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'cnrq');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const STATES = ['CREATED', 'PICKUP_PENDING', 'PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED', 'CANCELLED'];
  const outcomesOf = async (id: string) => (await x.get<{ events: Record<string, unknown>[] }>(`/order-change-requests/${id}`)).body.events;

  describe('asking and deciding', () => {
    it('CHG-06 a request is written down and nothing else moves; the carrier is not called', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const [order, frozen, calls] = [await x.orderNow(o.id), await x.frozen(o.id), x.calls()];
      const r = await x.askCancel(o.id);
      const row = await x.requestRow(r.body.id);
      expect([r.status, r.body]).toEqual([
        201,
        {
          id: row.id,
          orderId: o.id,
          kind: 'CANCEL_AFTER_SUBMISSION',
          status: 'REQUESTED',
          parts: [],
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
      expect(row).toMatchObject({ order_version: order.version, export_item_id: o.exportItemId, carrier_result_id: o.result, before: null, before_enc: null, proposed: null, proposed_enc: null });
      expect([await x.orderNow(o.id), await x.frozen(o.id), x.calls()]).toEqual([order, frozen, calls]);
      expect((await x.get(`/order-change-requests/${r.body.id}`)).body).toMatchObject({ ...r.body, reason: 'khách không mua nữa', before: null, exact: null, change: null, erased: false, cod: { now: '1370000', after: null }, events: [] });
      expect(await x.auditOf(o.id)).toContainEqual({
        action: 'order.change_requested',
        by: x.a.staff.id,
        data: { changeRequestId: r.body.id, kind: 'CANCEL_AFTER_SUBMISSION', parts: [], undoParts: [], orderVersion: order.version, parcelState: 'CREATED', parcelTracked: true, noPickupStated: false },
      });
      expect((await x.eventsOf('order.change_requested', o.id)).map((e) => e.payload)).toEqual([{ orderId: o.id, changeRequestId: r.body.id, kind: 'CANCEL_AFTER_SUBMISSION' }]);
    });

    it('CHG-26 it is possible before the pickup, and when the parcel has ended without reaching the buyer', async () => {
      const o = await x.sent();
      for (const state of STATES) {
        await x.setParcel(o.id, state);
        const r = await x.askCancel(o.id);
        const may = ['CREATED', 'PICKUP_PENDING', 'RETURNED', 'CANCELLED'].includes(state);
        expect(answer(r), state).toBe(may ? '201' : '409 CANCEL_NOT_POSSIBLE_AFTER_PICKUP');
        if (may) expect(answer(await x.withdraw(r.body.id))).toBe('200');
        else expect(r.body.meta).toEqual({ parcelState: state });
      }
      expect(answer(await x.askCancel((await x.sent('NO_SHIPMENT')).id))).toBe('409 SHIPMENT_NOT_READY');
    });

    it('CHG-26 an order that no carrier has is cancelled directly; one that is cancelled, held, unclear or already asked about is refused, and so is an old version', async () => {
      const waits = await x.approved('unpaid');
      expect(answer(await x.askCancel(waits.id))).toBe('409 ORDER_NOT_LOCKED');
      await x.act(waits.id, 'post', `/orders/${waits.id}/cancel`, { reason: 'khách đổi ý' });
      expect(answer(await x.askCancel(waits.id))).toBe('409 ORDER_CANCELLED');
      const unclear = await x.withRow('UNKNOWN_NEEDS_RECONCILIATION', { uncertain: true });
      expect(await x.askCancel(unclear.id)).toMatchObject({ status: 409, body: { code: 'CARRIER_OUTCOME_UNKNOWN', meta: { status: 'UNKNOWN_NEEDS_RECONCILIATION' } } });

      const o = await x.sent();
      const version = await x.versionOf(o.id);
      const ask = (body: object) => x.post(`/orders/${o.id}/cancellation-requests`, x.staff, { orderVersion: version, reason: 'khách không mua nữa', ...body });
      expect(answer(await ask({ orderVersion: version - 1 }))).toBe('412 VERSION_CONFLICT');
      for (const [body, code] of [[{ reason: 'gọi 0912345678' }, '400 CONTACT_DATA_IN_NOTE'], [{ reason: 'x' }, '400 VALIDATION_FAILED'], [{ notes: 'x' }, '400 VALIDATION_FAILED']] as const) expect(answer(await ask(body)), JSON.stringify(body)).toBe(code);
      const id = (await ask({})).body.id;
      expect(await ask({})).toMatchObject({ status: 409, body: { code: 'CHANGE_REQUEST_OPEN', meta: { changeRequestId: id } } });
      expect(await x.ask(o.id, { notes: 'Giao buổi tối' })).toMatchObject({ status: 409, body: { code: 'CHANGE_REQUEST_OPEN', meta: { changeRequestId: id } } });
      expect(answer(await x.withdraw(id))).toBe('200');
      await admin.query("INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)", [x.a.id, o.id]);
      expect(answer(await ask({}))).toBe('409 ORDER_HOLD_OPEN');
    });

    it('CHG-05 the same key asks once', async () => {
      const [o, key] = [await x.sent(), randomUUID()];
      const [first, again] = [await x.askCancel(o.id, x.staff, key), await x.askCancel(o.id, x.staff, key)];
      expect([first.status, again.status, again.replayed]).toEqual([201, 201, true]);
      expect(again.body).toEqual(first.body);
    });

    it('CHG-02 a second person with the role decides; an approval cancels nothing yet, and a rejection leaves everything as it was', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const [order, frozen, calls] = [await x.orderNow(o.id), await x.frozen(o.id), x.calls()];
      const own = await x.askCancel(o.id, x.approver.token);
      expect(answer(await x.decide(own.body.id))).toBe('403 SEPARATION_OF_DUTIES');
      expect(answer(await x.withdraw(own.body.id))).toBe('200');
      const turnedDown = await x.cancelAsked(o.id);
      expect(answer(await x.decide(turnedDown, { decision: 'APPROVE' }, x.owner))).toBe('403 APPROVER_ROLE_MISSING');
      expect(await x.decide(turnedDown, { decision: 'REJECT', note: 'khách lại muốn nhận' })).toMatchObject({ status: 200, body: { status: 'REJECTED', waitsFor: null } });
      const id = await x.cancelAsked(o.id);
      expect(await x.decide(id)).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'PORTAL', decidedBy: x.approver.id, appliedAt: null } });
      expect([await x.orderNow(o.id), await x.frozen(o.id), x.calls()]).toEqual([order, frozen, calls]);
      expect(answer(await x.withdraw(id))).toBe('409 CHANGE_REQUEST_NOT_OPEN');
      expect((await x.auditOf(o.id)).filter((e) => /change_(approved|rejected|decision_refused)/.test(e.action)).map((e) => [e.action, e.data.changeRequestId])).toEqual([
        ['order.change_decision_refused', own.body.id],
        ['order.change_decision_refused', turnedDown],
        ['order.change_rejected', turnedDown],
        ['order.change_approved', id],
      ]);
    });

    it('CHG-21 an approval looks at the state of now: a parcel that was picked up or has come back since, an order that a build before step E3 has changed, or a hold refuses it, and the request stays open', async () => {
      const o = await x.sent();
      const id = await x.cancelAsked(o.id);
      const refused = async (code: string) => {
        expect(answer(await x.decide(id)), code).toBe(code);
        expect(await x.requestRow(id)).toMatchObject({ status: 'REQUESTED' });
      };
      for (const state of STATES.filter((s) => !['CREATED', 'PICKUP_PENDING', 'RETURNED', 'CANCELLED'].includes(s))) {
        await x.setParcel(o.id, state);
        await refused('409 CANCEL_NOT_POSSIBLE_AFTER_PICKUP');
      }
      // Whoever asked saw a parcel that had not been picked up. Another request can be about the one that came back.
      await x.setParcel(o.id, 'RETURNED');
      await refused('409 CHANGE_REQUEST_OUTDATED');
      await x.setParcel(o.id, 'CREATED');
      await x.withoutLock(() => x.act(o.id, 'patch', `/orders/${o.id}`, { notes: 'Giao buổi tối' }));
      await refused('412 VERSION_CONFLICT');
      const held = await x.sent();
      const about = await x.cancelAsked(held.id);
      await admin.query('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)', [x.a.id, held.id]);
      expect(answer(await x.decide(about))).toBe('409 ORDER_HOLD_OPEN');
    });
  });

  describe('what came of it on the portal of the carrier', () => {
    it('CHG-10, CHG-12 cancelled there: the parcel ends with the file as its proof, and the order with it; the carrier row and the frozen records stay, and no carrier is called', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const parcel = await x.parcelOf(o.id);
      await x.carrierSays(parcel.id, ['pickup_pending'], new Date(Date.now() - 3_600_000));
      const [frozen, calls, last] = [(await x.frozen(o.id)).filter((r: { what: string }) => r.what !== 'shipment'), x.calls(), (await x.parcelOf(o.id)).last];
      const id = await x.cancelling(o.id);
      const r = await x.portal(id, { ...CANCELLED_THERE, note: 'hãng xác nhận qua chat' });
      expect([r.status, r.body.status, r.body.waitsFor], JSON.stringify(r.body)).toEqual([200, 'APPLIED', null]);

      expect(await x.parcelOf(o.id)).toEqual({ ...parcel, status: 'CANCELLED', last, marked: expect.any(Date) as Date });
      const events = (await x.get<{ events: Record<string, unknown>[] }>(`/shipments/${parcel.id}`)).body.events;
      expect(events.at(-1)).toMatchObject({ source: 'MANUAL', carrierStatusRaw: 'MANUAL_CANCELLED', normalizedStatus: 'CANCELLED', outcome: 'APPLIED' });
      expect(await x.orderNow(o.id)).toMatchObject({ status: 'CANCELLED', lines: [expect.stringMatching(/holds 0$/), expect.stringMatching(/holds 0$/)] });
      expect((await admin.query('SELECT cancel_reason FROM orders WHERE id = $1', [o.id])).rows).toEqual([{ cancel_reason: 'khách không mua nữa' }]);
      expect([(await x.frozen(o.id)).filter((f: { what: string }) => f.what !== 'shipment'), x.calls()]).toEqual([frozen, calls]);
      expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [o.result])).rows).toEqual([{ status: 'SUCCEEDED' }]);

      expect(await outcomesOf(id)).toEqual([
        { id: expect.any(String) as string, part: null, outcome: 'SUCCEEDED', reason: null, codOnPortal: null, parcelEnd: 'CANCELLED', hasEvidence: true, note: 'hãng xác nhận qua chat', recordedBy: x.a.staff.id, recordedAt: expect.any(String) as string },
      ]);
      const sha = createHash('sha256').update(Buffer.from(CANCELLED_THERE.evidence.base64, 'base64')).digest('hex');
      const written = (await x.auditOf(o.id)).slice(-3);
      expect(written).toEqual([
        { action: 'order.change_outcome_recorded', by: x.a.staff.id, data: { changeRequestId: id, outcome: 'SUCCEEDED', parcelEnd: 'CANCELLED', evidenceSha256: sha } },
        { action: 'order.cancelled', by: x.a.staff.id, data: { changeRequestId: id, releasedItems: 2 } },
        { action: 'order.change_ended', by: x.a.staff.id, data: { changeRequestId: id, kind: 'CANCEL_AFTER_SUBMISSION', status: 'APPLIED' } },
      ]);
      expect((await x.auditOf(parcel.id)).at(-1)).toMatchObject({ action: 'shipment.status_changed', by: x.a.staff.id, data: { from: 'PICKUP_PENDING', to: 'CANCELLED', source: 'MANUAL' } });
      expect((await x.eventsOf('shipment.status_changed', o.id)).at(-1)!.payload).toEqual({ shipmentId: parcel.id, orderId: o.id, from: 'PICKUP_PENDING', to: 'CANCELLED' });
      expect(await x.eventsOf('order.cancelled', o.id)).toHaveLength(1);
      // Whoever asked has ended it: nobody has to tell them.
      expect(await x.eventsOf('order.change_ended', o.id)).toEqual([]);
    });

    it('CHG-09 not cancelled there, for whatever reason: the request ends as failed; the order, the parcel and the carrier row stay as they are, and somebody can ask again', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const [order, frozen] = [await x.orderNow(o.id), await x.frozen(o.id)];
      for (const reason of ['REFUSED', 'NOT_SUPPORTED', 'NOT_CARRIED_OUT', 'AFTER_PICKUP']) {
        const id = await x.cancelling(o.id);
        expect(await x.portal(id, failed(reason)), reason).toMatchObject({ status: 200, body: { status: 'FAILED', waitsFor: null, appliedAt: null } });
        expect(await outcomesOf(id)).toMatchObject([{ outcome: 'FAILED', reason, parcelEnd: null, hasEvidence: reason === 'AFTER_PICKUP', recordedBy: x.a.staff.id }]);
        expect(await x.requestRow(id)).toMatchObject({ status: 'FAILED', carrier_portal_outcome: 'FAILED', carrier_portal_recorded_by: x.a.staff.id });
        expect([await x.orderNow(o.id), await x.frozen(o.id)]).toEqual([order, frozen]);
      }
      expect((await x.auditOf(o.id)).at(-1)).toMatchObject({ action: 'order.change_ended', data: { status: 'FAILED', reason: 'AFTER_PICKUP' } });
    });

    it('CHG-09 nobody knows: nothing changes and the request goes on waiting for the carrier, until another outcome says more', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const [order, frozen, id] = [await x.orderNow(o.id), await x.frozen(o.id), await x.cancelling(o.id)];
      for (const note of ['hãng chưa trả lời', null]) expect(await x.portal(id, { outcome: 'UNKNOWN', note })).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'CARRIER' } });
      expect([await x.orderNow(o.id), await x.frozen(o.id)]).toEqual([order, frozen]);
      const waiting = await x.get<{ items: { id: string; waitsFor: string }[] }>('/order-change-requests?list=on_portal&limit=100');
      expect(waiting.body.items).toContainEqual(expect.objectContaining({ id, waitsFor: 'CARRIER' }));
      expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ status: 200, body: { status: 'APPLIED' } });
      expect((await outcomesOf(id)).map((e) => e.outcome)).toEqual(['UNKNOWN', 'UNKNOWN', 'SUCCEEDED']);
    });

    it('CHG-10 a success is refused when the carrier has reported a pickup, also in a report that did not fit; what came back is written down only for a parcel that LSC does not track', async () => {
      const o = await x.sent();
      const id = await x.cancelling(o.id);
      const { id: parcel } = await x.parcelOf(o.id);
      expect(await x.portal(id, CAME_BACK)).toMatchObject({ status: 409, body: { code: 'PARCEL_IS_TRACKED' } });
      // Delivered without a word about the pickup: LSC does not take the state, and a person has to look (TRK-02).
      expect(await x.carrierSays(parcel, ['delivered'])).toMatchObject({ status: 'CREATED', outcomes: { INVALID_TRANSITION: 1 } });
      expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ status: 409, body: { code: 'CANCEL_NOT_POSSIBLE_AFTER_PICKUP', meta: { parcelState: 'CREATED' } } });
      expect(await x.requestRow(id)).toMatchObject({ status: 'APPROVED', carrier_portal_outcome: null });
      expect(await x.portal(id, failed('AFTER_PICKUP'))).toMatchObject({ status: 200, body: { status: 'FAILED' } });
    });

    it('CHG-06 B-6 a parcel that LSC does not track: cancelled there, or come back, which only a person can say', async () => {
      for (const [said, end] of [[CANCELLED_THERE, 'CANCELLED'], [CAME_BACK, 'RETURNED']] as const) {
        const o = await x.withRow('SUCCEEDED', { channel: 'FILE_B', waybill: `KHO${randomUUID().slice(0, 8)}`, codAccepted: '1570000' }, 'unpaid');
        expect(await h.app.get(CreateShipment).execute(x.actor, o.result)).toBeDefined();
        const id = await x.cancelling(o.id);
        expect((await x.requestRow(id)).parcel_tracked).toBe(false);
        expect(await x.portal(id, said), JSON.stringify(said)).toMatchObject({ status: 200, body: { status: 'APPLIED' } });
        expect(await x.parcelOf(o.id)).toMatchObject({ status: end, last: null, marked: expect.any(Date) as Date });
        expect(await x.orderNow(o.id)).toMatchObject({ status: 'CANCELLED' });
        expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [o.result])).rows).toEqual([{ status: 'SUCCEEDED' }]);
      }
    });

    it('CHG-27 only an approved cancellation that is still open takes an outcome, and a change takes its own kind', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const change = await x.applied(o.id, { notes: 'Giao buổi tối' });
      expect(answer(await x.portal(change, CANCELLED_THERE))).toBe('409 NOT_A_CANCELLATION');
      expect(answer(await x.finish(change))).toBe('409 NOT_A_CANCELLATION');
      const id = await x.cancelAsked(o.id);
      expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ status: 409, body: { code: 'CANCELLATION_NOT_APPROVED', meta: { status: 'REQUESTED' } } });
      expect(answer(await x.decide(id))).toBe('200');
      expect(answer(await x.record(id, { part: 'NOTES', outcome: 'SUCCEEDED' }))).toBe('409 NOT_A_CHANGE');
      const key = randomUUID();
      const [first, again] = [await x.portal(id, CANCELLED_THERE, x.staff, key), await x.portal(id, CANCELLED_THERE, x.staff, key)];
      expect([first.status, again.status, again.replayed, again.body]).toEqual([200, 200, true, first.body]);
      expect(await x.portal(id, failed('REFUSED'))).toMatchObject({ status: 409, body: { code: 'CANCELLATION_NOT_APPROVED', meta: { status: 'APPLIED' } } });
      expect(await outcomesOf(id)).toHaveLength(1);
    });

    it('CHG-27 what is said has to be complete: a success needs a file, how the parcel ended and the statement about the pickup; a failure needs a reason', async () => {
      const o = await x.sent();
      const id = await x.cancelling(o.id);
      const { evidence } = CANCELLED_THERE;
      const wrong: object[] = [
        {},
        { outcome: 'SUCCEEDED' },
        { ...CANCELLED_THERE, evidence: null },
        { ...CANCELLED_THERE, noPickupOnPortal: undefined },
        { ...CANCELLED_THERE, noPickupOnPortal: false },
        { ...CANCELLED_THERE, reason: 'REFUSED' },
        { ...CAME_BACK, noPickupOnPortal: true },
        { ...CAME_BACK, evidence: undefined },
        { outcome: 'SUCCEEDED', evidence },
        { outcome: 'SUCCEEDED', noPickupOnPortal: true, evidence },
        { outcome: 'SUCCEEDED', parcelEnd: 'DELIVERED', evidence },
        { outcome: 'FAILED' },
        { outcome: 'FAILED', reason: 'OTHER' },
        { outcome: 'FAILED', reason: 'AFTER_PICKUP' },
        { outcome: 'FAILED', reason: 'REFUSED', parcelEnd: 'CANCELLED' },
        { outcome: 'UNKNOWN', reason: 'REFUSED' },
        { outcome: 'UNKNOWN', parcelEnd: 'RETURNED' },
        { outcome: 'UNKNOWN', noPickupOnPortal: true },
        { outcome: 'UNKNOWN', part: 'NOTES' },
      ];
      for (const body of wrong) expect(answer(await x.portal(id, body)), JSON.stringify(body)).toBe('400 VALIDATION_FAILED');
      expect(answer(await x.portal(id, { ...CANCELLED_THERE, evidence: { ...evidence, contentType: 'image/png' } }))).toBe('400 EVIDENCE_TYPE_MISMATCH');
      expect(answer(await x.portal(id, { ...CANCELLED_THERE, note: 'gọi 0912345678' }))).toBe('400 CONTACT_DATA_IN_NOTE');
      expect(await x.requestRow(id)).toMatchObject({ status: 'APPROVED', carrier_portal_outcome: null });
      expect(await x.parcelOf(o.id)).toMatchObject({ status: 'CREATED', marked: null });
    });

    it('CHG-12 the file is there for whoever may read the order, every read is written down, and a changed file is not handed out', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const id = await x.cancelling(o.id);
      await x.portal(id, { outcome: 'UNKNOWN' });
      await x.portal(id, CANCELLED_THERE);
      const [without, outcome] = await outcomesOf(id);
      const reader = await x.join('evidence-reader', ['auditor']);
      const read = (path: string, token = reader.token) => h.http().get(path).set(bearer(token)).buffer(true).parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
      const path = `/order-change-requests/${id}/outcomes/${String(outcome!.id)}/evidence`;
      const r = await read(path);
      const bytes = Buffer.from(CANCELLED_THERE.evidence.base64, 'base64');
      const sha = createHash('sha256').update(bytes).digest('hex');
      expect(r.status).toBe(200);
      expect(r.body as Buffer).toEqual(bytes);
      expect(r.headers).toMatchObject({ 'content-type': 'application/pdf', 'x-content-sha256': sha, 'content-disposition': `attachment; filename="cancellation-${String(outcome!.id)}.pdf"` });
      expect(r.headers).toMatchObject({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      expect((await x.auditOf(o.id)).at(-1)).toEqual({ action: 'order.change_evidence_read', by: reader.id, data: { changeRequestId: id, outcomeId: outcome!.id, evidenceSha256: sha } });
      const other = await x.cancelAsked((await x.sent('CREATED', 'unpaid')).id);
      for (const [request, of] of [[id, without!.id], [id, randomUUID()], [randomUUID(), outcome!.id], [other, outcome!.id]]) {
        const missing = `/order-change-requests/${String(request)}/outcomes/${String(of)}/evidence`;
        expect((await read(missing)).status, missing).toBe(404);
      }

      const key = (await admin.query<{ k: string }>('SELECT evidence_storage_key AS k FROM order_change_request_events WHERE id = $1', [outcome!.id])).rows[0]!.k;
      expect(key).toBe(`t/${x.a.id}/change-requests/${id}/${String(outcome!.id)}.pdf`);
      await x.directly('UPDATE stored_files SET content = $2 WHERE storage_key = $1', [key, Buffer.from(bytes).fill('x', 5)]);
      const entries = (await x.auditOf(o.id)).length;
      expect((await read(path)).status).toBe(500);
      expect(await x.auditOf(o.id)).toHaveLength(entries);
    });
  });

  describe('after a sending that failed for certain (B-3)', () => {
    const rowOf = async (id: string) => (await admin.query<{ status: string }>('SELECT status FROM carrier_batch_results WHERE id = $1', [id])).rows[0]!.status;

    it('CHG-06 without money the approval ends the row and the order at once, and there is nothing to say about the portal', async () => {
      const o = await x.withRow('FAILED_RETRYABLE', {}, 'unpaid');
      const calls = x.calls();
      const id = await x.cancelAsked(o.id);
      expect(await rowOf(o.result)).toBe('FAILED_RETRYABLE');
      const r = await x.decide(id);
      expect([r.status, r.body.status, r.body.waitsFor, r.body.parcel.state], JSON.stringify(r.body)).toEqual([200, 'APPLIED', null, 'SENDING_FAILED']);
      expect([await rowOf(o.result), (await x.orderNow(o.id)).status, await outcomesOf(id), x.calls()]).toEqual(['FAILED_FINAL', 'CANCELLED', [], calls]);
      expect((await x.auditOf(o.id)).slice(-3).map((e) => [e.action, e.by])).toEqual([['order.change_approved', x.approver.id], ['order.cancelled', x.approver.id], ['order.change_ended', x.approver.id]]);
      // The person who asked hears it with the decision.
      expect(await x.eventsOf('order.change_ended', o.id)).toEqual([]);
    });

    it('CHG-06 with money the row stays, and with it the lock, until the money has gone back', async () => {
      const o = await x.withRow('FAILED_RETRYABLE', {}, 'deposit');
      const id = await x.cancelAsked(o.id);
      expect(await x.refund(o.id)).toMatchObject({ status: 409, body: { code: 'REFUND_BLOCKED_BY_CANCELLATION', meta: { changeRequestId: id } } });
      expect(await x.decide(id)).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'REFUND' } });
      expect(await rowOf(o.result)).toBe('FAILED_RETRYABLE');
      for (const said of [CANCELLED_THERE, { outcome: 'UNKNOWN' }, failed('REFUSED'), failed('AFTER_PICKUP')]) expect(answer(await x.portal(id, said)), JSON.stringify(said)).toBe('409 NOTHING_ON_PORTAL');
      expect(await x.submit(o.approvalItemId)).toMatchObject({ outcome: 'REFUSED', reason: 'CHANGE_REQUEST_OPEN' });
      await x.refunded(o.id);
      expect(await rowOf(o.result)).toBe('FAILED_RETRYABLE');
      await x.work(o.id);
      expect([await rowOf(o.result), (await x.orderNow(o.id)).status, (await x.requestRow(id)).status]).toEqual(['FAILED_FINAL', 'CANCELLED', 'APPLIED']);
    });

    it('CHG-06 without the proof that nothing is at the carrier it can neither be asked for nor approved', async () => {
      const o = await x.withRow('FAILED_RETRYABLE', { uncertain: true });
      expect(answer(await x.askCancel(o.id))).toBe('409 CARRIER_OUTCOME_UNKNOWN');
      const late = await x.withRow('FAILED_RETRYABLE', {}, 'unpaid');
      const id = await x.cancelAsked(late.id);
      await x.directly('UPDATE carrier_batch_results SET uncertain_at = now() WHERE id = $1', [late.result]);
      expect(answer(await x.decide(id))).toBe('409 CARRIER_OUTCOME_UNKNOWN');
      expect([await rowOf(late.result), (await x.orderNow(late.id)).status, (await x.requestRow(id)).status]).toEqual(['FAILED_RETRYABLE', 'CONFIRMED', 'REQUESTED']);
    });
  });

  describe('who hears about it', () => {
    const told = async (shop: ChangeShop, id: string) =>
      (
        await admin.query<{ to: string; kind: string; title: string; body: string; link: string }>(
          'SELECT n.recipient_user_id AS to, n.kind, n.title, n.body, n.link FROM notifications n WHERE n.tenant_id = $1 AND n.entity_id = $2 ORDER BY n.created_at',
          [shop.a.id, id],
        )
      ).rows;

    it('CHG-24 a request goes to those who can decide; the decision and the end to the person who asked, with what is left to do', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const turnedDown = await x.cancelAsked(o.id);
      await x.decide(turnedDown, { decision: 'REJECT', note: 'khách lại muốn nhận' });
      await x.work(o.id);
      expect(await told(x, turnedDown)).toEqual([{ to: x.a.staff.id, kind: 'CHANGE_REQUEST_DECIDED', title: 'Yêu cầu huỷ đơn không được duyệt', body: 'Đơn giữ nguyên. Lý do có trong yêu cầu.', link: `/app/change-requests/${turnedDown}` }]);

      const id = await x.cancelAsked(o.id);
      await x.work(o.id);
      await x.decide(id);
      await x.work(o.id);
      await x.carrierSays((await x.parcelOf(o.id)).id, ['cancelled']);
      await x.work(o.id);
      expect(await told(x, id)).toHaveLength(2); // it goes on waiting for the money
      await x.refunded(o.id);
      await x.work(o.id);
      const heard = await told(x, id);
      expect(heard.map((n) => [n.to, n.kind, n.title])).toEqual([
        [x.approver.id, 'CHANGE_REQUESTED', 'Có yêu cầu huỷ đơn chờ duyệt'],
        [x.a.staff.id, 'CHANGE_REQUEST_DECIDED', 'Yêu cầu huỷ đơn đã được duyệt'],
        [x.a.staff.id, 'CHANGE_REQUEST_ENDED', 'Đơn đã được huỷ'],
      ]);
      expect(heard.map((n) => n.link)).toEqual(heard.map(() => `/app/change-requests/${id}`));
      expect(heard[1]!.body).toBe('Giờ cần huỷ vận đơn trên cổng của hãng rồi ghi lại kết quả kèm ảnh chụp.');
      expect(JSON.stringify(heard)).not.toMatch(/không mua nữa|Hàng Bài|Người nhận/);
    });

    it('CHG-24 what an approval says when there is nothing to do on the portal, and when the carrier was faster', async () => {
      const heard = async (orderId: string, id: string) => {
        await x.work(orderId);
        return (await told(x, id)).filter((n) => n.to === x.a.staff.id).map((n) => [n.kind, n.body]);
      };
      const free = await x.withRow('FAILED_RETRYABLE', {}, 'unpaid');
      const done = 'Đơn đã được huỷ, hàng của đơn đã trả về kho.';
      expect(await heard(free.id, await x.cancelling(free.id))).toEqual([['CHANGE_REQUEST_DECIDED', done]]);
      const back = await x.sent('RETURNED', 'deposit');
      expect(await heard(back.id, await x.cancelling(back.id))).toEqual([['CHANGE_REQUEST_DECIDED', 'Không cần làm gì trên cổng của hãng. Đơn được huỷ khi shop không còn giữ tiền của khách.']]);
      const gone = await x.sent('CREATED', 'deposit');
      const id = await x.cancelling(gone.id);
      await x.work(gone.id);
      await x.carrierSays((await x.parcelOf(gone.id)).id, ['picked_up']);
      expect((await heard(gone.id, id)).at(-1)).toEqual(['CHANGE_REQUEST_ENDED', 'Không huỷ được, đơn giữ nguyên. Lý do có trong yêu cầu.']);
    });

    it('CHG-24 whoever ended it themself hears nothing, somebody else does; when nobody can decide, the owners hear it', async () => {
      const shop = await openChangeShop(h, admin, 'cnnt');
      const [own, other] = [await shop.sent('CREATED', 'unpaid'), await shop.sent('CREATED', 'deposit')];
      for (const [o, token] of [[own, shop.staff], [other, shop.owner]] as const) {
        const id = await shop.cancelling(o.id);
        await shop.portal(id, token === shop.staff ? CANCELLED_THERE : failed('REFUSED'), token);
        await shop.work(o.id);
        expect((await told(shop, id)).filter((n) => n.kind === 'CHANGE_REQUEST_ENDED')).toHaveLength(token === shop.staff ? 0 : 1);
      }
      expect((await h.http().post(`/members/${shop.approver.membershipId}/dedicated-roles/revoke`).set(bearer(shop.owner)).send({ role: 'order_change_approver', reason: 'nghỉ việc' })).status).toBe(200);
      const id = await shop.cancelAsked(other.id);
      await shop.work(other.id);
      expect(await told(shop, id)).toMatchObject([{ to: shop.a.owner.id, kind: 'CHANGE_REQUESTED', title: 'Yêu cầu huỷ đơn chưa có ai duyệt được', link: '/app/members' }]);
    });
  });

  describe('lists, other shops and operators', () => {
    type List = { items: { id: string; kind: string; waitsFor: string }[]; nextCursor: string | null };
    /** Read page by page, with one request on each. */
    const listed = async (shop: ChangeShop, list: string) => {
      const seen: [string, string][] = [];
      for (let cursor: string | null = ''; cursor !== null; ) {
        const { items, nextCursor }: List = (await shop.get<List>(`/order-change-requests?list=${list}&limit=1${cursor && `&cursor=${cursor}`}`)).body;
        expect(items.length).toBeLessThan(2);
        seen.push(...items.map((i): [string, string] => [i.id, i.waitsFor]));
        cursor = nextCursor;
      }
      return seen;
    };
    const LISTS = ['to_decide', 'on_portal', 'to_finish'];
    const lists = async (shop: ChangeShop) => Object.fromEntries(await Promise.all(LISTS.map(async (l) => [l, await listed(shop, l)] as const)));

    it('CHG-24 a request moves from the list to decide to the one of the portal, and then to the one of what still has to be finished; the oldest first, page by page', async () => {
      const shop = await openChangeShop(h, admin, 'cnls');
      const orders = [await shop.sent('CREATED', 'deposit'), await shop.sent('CREATED', 'paid')];
      const ids: string[] = [];
      for (const o of orders) ids.push(await shop.cancelAsked(o.id));
      const both = (waitsFor: string) => ids.map((id) => [id, waitsFor]);
      expect(await lists(shop)).toEqual({ to_decide: both('DECISION'), on_portal: [], to_finish: [] });
      for (const id of ids) await shop.decide(id);
      expect(await lists(shop)).toEqual({ to_decide: [], on_portal: both('PORTAL'), to_finish: [] });
      for (const id of ids) await shop.portal(id, CANCELLED_THERE);
      expect(await lists(shop)).toEqual({ to_decide: [], on_portal: [], to_finish: both('REFUND') });
      for (const o of orders) {
        await shop.refunded(o.id);
        await shop.work(o.id);
      }
      expect(await lists(shop)).toEqual({ to_decide: [], on_portal: [], to_finish: [] });
      expect((await shop.get<List>(`/orders/${orders[0]!.id}/change-requests`)).body.items).toMatchObject([{ id: ids[0], status: 'APPLIED', waitsFor: null }]);
    });

    it('CHG-08 another shop finds nothing to cancel, to write down, to finish or to read, and nothing is written', async () => {
      const other = await openChangeShop(h, admin, 'cnot');
      const o = await other.sent('CREATED', 'deposit');
      const id = await other.cancelling(o.id);
      const mine = async () => Object.values(await lists(x)).flatMap((l) => l.map(([request]) => request));
      expect(await mine()).not.toContain(id);
      await other.portal(id, { outcome: 'UNKNOWN' });
      await other.portal(id, CANCELLED_THERE);
      expect([await listed(other, 'to_finish'), (await mine()).includes(id)]).toEqual([[[id, 'REFUND']], false]);
      const outcome = (await admin.query<{ id: string }>('SELECT id FROM order_change_request_events WHERE request_id = $1 AND evidence_storage_key IS NOT NULL', [id])).rows[0]!.id;
      const before = await other.written();
      for (const token of [x.staff, x.owner]) {
        expect(answer(await x.post(`/orders/${o.id}/cancellation-requests`, token, { orderVersion: 1, reason: 'khách không mua nữa' }))).toBe('404 NOT_FOUND');
        for (const said of [CANCELLED_THERE, { outcome: 'UNKNOWN' }]) expect(answer(await x.portal(id, said, token))).toBe('404 NOT_FOUND');
        expect(answer(await x.finish(id, token))).toBe('404 NOT_FOUND');
        expect(answer(await x.get(`/order-change-requests/${id}/outcomes/${outcome}/evidence`, token))).toBe('404 NOT_FOUND');
      }
      expect(await other.written()).toEqual(before);
    });

    it('CHG-27 whoever may only read cannot ask, write down or finish; an operator who may change orders does all three, and does not decide', async () => {
      const o = await x.sent('CREATED', 'unpaid');
      const reader = await x.join('cancel-reader', ['auditor']);
      expect(answer(await x.askCancel(o.id, reader.token))).toBe('403 FORBIDDEN');
      const platform = await platformTenant(admin);
      const [operator, opsAdmin] = [await platformUser(admin, platform.id, 'cnl-operator', { operator: true, opsAdmin: false }), await platformUser(admin, platform.id, 'cnl-ops-admin', { operator: true, opsAdmin: true })];
      const [token, adminToken] = [(await login(h, operator, platform.slug)).accessToken, (await login(h, opsAdmin, platform.slug)).accessToken];
      const authorization = await h.http().post('/service-authorizations').set(bearer(x.owner)).send({ scopes: ['orders.read', 'orders.manage'], validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(), termsVersion: 'mo-2026-12', reason: 'thuê xử lý đơn' });
      const assigned = await h.http().post('/ops/assignments').set(bearer(adminToken)).send({ tenantId: x.a.id, operatorUserId: operator.id, operatorRole: 'ops_order_staff', serviceAuthorizationId: (authorization.body as { id: string }).id });
      expect(assigned.status, JSON.stringify(assigned.body)).toBe(201);
      const inShop = (path: string, body: object) => h.http().post(path).set(bearer(token)).set('X-Tenant-Id', x.a.id).set('Idempotency-Key', randomUUID()).send(body).then((r) => ({ status: r.status, body: r.body as { id: string; code?: string; status: string } }));
      const asked = await inShop(`/orders/${o.id}/cancellation-requests`, { orderVersion: await x.versionOf(o.id), reason: 'khách không mua nữa' });
      expect(answer(asked)).toBe('201');
      expect(answer(await inShop(`/order-change-requests/${asked.body.id}/decision`, { decision: 'APPROVE' }))).toBe('403 OPERATOR_NOT_ALLOWED');
      expect(answer(await x.decide(asked.body.id))).toBe('200');
      for (const refused of [await x.portal(asked.body.id, CANCELLED_THERE, reader.token), await x.finish(asked.body.id, reader.token)]) expect(answer(refused)).toBe('403 FORBIDDEN');
      expect(await inShop(`/order-change-requests/${asked.body.id}/finish`, {})).toMatchObject({ status: 200, body: { status: 'APPROVED', waitsFor: 'PORTAL' } });
      expect(await inShop(`/order-change-requests/${asked.body.id}/cancellation-outcomes`, CANCELLED_THERE)).toMatchObject({ status: 200, body: { status: 'APPLIED' } });
      expect(await x.requestRow(asked.body.id)).toMatchObject({ requested_by: operator.id, carrier_portal_recorded_by: operator.id });
    });
  });

  it('SR-07 the reasons and notes typed above are not in the audit log', async () => {
    for (const column of ['order_change_requests.reason', 'order_change_requests.withdraw_reason', 'order_change_request_events.note'] as const) await expectNotInAuditLog(admin, x.a.id, column);
  });
});
