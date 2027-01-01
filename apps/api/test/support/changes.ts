import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { expect, vi } from 'vitest';
import { OrderRepository } from '../../src/modules/orders/application/ports';
import { CreateShipment, IngestTrackingEvents } from '../../src/modules/shipping/application/tracking';
import { buildHandlers } from '../../src/worker-handlers';
import { insertCarrierRow } from './carrier-rows';
import { addressOnEveryOrder, approvedScenario } from './flows';
import { bearer, login, type Harness } from './harness';
import { openShop } from './shop';
import { addShopMember, type TestUser } from './world';

export type Member = TestUser & { token: string };
export const APPROVER = 'order_change_approver';
export const NOTES = 'Gọi trước khi giao, cổng màu xanh';

const FILE = { contentType: 'application/pdf', base64: Buffer.from('%PDF-1.7 trang của hãng').toString('base64') };
/** What somebody writes down about a parcel that they cancelled on the portal of the carrier, one that came back, or one that they could not cancel. */
export const CANCELLED_THERE = { outcome: 'SUCCEEDED', parcelEnd: 'CANCELLED', noPickupOnPortal: true, evidence: FILE };
export const CAME_BACK = { outcome: 'SUCCEEDED', parcelEnd: 'RETURNED', evidence: FILE };
export const failed = (reason: string) => ({ outcome: 'FAILED', reason, ...(reason === 'AFTER_PICKUP' ? { evidence: FILE } : {}) });

/** What the tests read of an answer about a change request. */
export interface ChangeAnswer {
  code?: string;
  meta?: Record<string, unknown>;
  id: string;
  orderId: string;
  status: string;
  parts: string[];
  undoParts: string[];
  parcel: Record<string, unknown>;
  codAfter: string | null;
  portal: { part: string; outcome: string | null; toDo: boolean }[];
  waitsFor: string | null;
}
/** What a buyer had paid before the order was sent: nothing, 200,000 or 500,000. */
export type Buyer = 'unpaid' | 'deposit' | 'paid';
interface Approved {
  id: string;
  buyer: Buyer;
  approvalItemId: string;
  exportItemId: string;
  versionId: string;
  live: string;
}
type Held = NonNullable<Parameters<typeof insertCarrierRow>[3]>;

/**
 * A shop with orders that a carrier has, and somebody who may decide about changes of them. Every order has three shirts at 500,000 with
 * 20,000 off the line, a hat at 100,000, a shipping fee of 30,000, a discount of 10,000, notes and an address.
 */
export async function openChangeShop(h: Harness, admin: pg.Pool, label: string) {
  const x = await openShop(h, admin, label);
  const grant = (membershipId: string, role = APPROVER, token = x.owner) => h.http().post(`/members/${membershipId}/dedicated-roles/grant`).set(bearer(token)).send({ role, reason: 'phụ trách duyệt thay đổi' }).then((r) => r);
  /** A member of the shop with these ordinary roles, and with these that only the owner gives. */
  const join = async (name: string, roles: string[], given: string[] = []): Promise<Member> => {
    const user = await addShopMember(admin, x.a.id, name, roles);
    for (const role of given) expect((await grant(user.membershipId, role)).status, role).toBe(200);
    return { ...user, token: (await login(h, user, x.a.slug)).accessToken };
  };
  const approver = await join('approver', ['shop_manager'], [APPROVER]);
  const { variants } = await x.created<{ id: string; variants: { id: string }[] }>('/products', { name: 'Mũ', variants: [{ sku: `MU-${randomUUID().slice(0, 8)}`, price: '100000', sellableQty: 1000 }] });
  const hat = variants[0]!.id;

  const beforeEnd = async (live: string) => {
    await addressOnEveryOrder(h, admin, x.owner)(live);
    const shirts = await admin.query<{ id: string; order: string }>('SELECT i.id, i.order_id AS "order" FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.livestream_id = $1', [live]);
    for (const { id, order: orderId } of shirts.rows) {
      await x.act(orderId, 'patch', `/order-items/${id}`, { quantity: 3, lineDiscount: '20000' });
      await x.act(orderId, 'post', `/orders/${orderId}/items`, { variantId: hat, quantity: 1 });
      await x.act(orderId, 'patch', `/orders/${orderId}`, { shippingFee: '30000', orderDiscount: '10000', notes: NOTES });
    }
  };
  const ready: Approved[] = [];
  /** Whether the database still takes a carrier row of this kind for the version: an earlier test may have used it up. */
  const usable = async (versionId: string, source: 'API' | 'MANUAL_IMPORT') =>
    (
      await admin.query(
        `SELECT 1 FROM order_export_versions v WHERE v.id = $1 AND v.status IN ('APPROVED', 'PARTIALLY_APPROVED', 'SUBMITTING', 'PARTIALLY_SUBMITTED')
           AND NOT EXISTS (SELECT 1 FROM carrier_batch_results r WHERE r.version_id = v.id AND r.source <> $2)`,
        [versionId, source],
      )
    ).rowCount === 1;
  /** An order that is approved and not sent, of this buyer if that matters. */
  const approved = async (buyer?: Buyer, source: 'API' | 'MANUAL_IMPORT' = 'API'): Promise<Approved> => {
    for (const o of ready.filter((r) => !buyer || r.buyer === buyer)) {
      if (!(await usable(o.versionId, source))) continue;
      const at = ready.indexOf(o);
      if (at === -1) continue; // Another call took it while this one was asking the database.
      ready.splice(at, 1);
      return o;
    }
    const s = await approvedScenario(h, admin, { ...x.seller, beforeEnd });
    for (const b of ['unpaid', 'deposit', 'paid'] as const) ready.push({ id: s[b].orderId, buyer: b, approvalItemId: s[b].id, exportItemId: s[b].exportItemId, versionId: s.versionId, live: s.live });
    return approved(buyer, source);
  };
  /** An order with one carrier row that was written directly. */
  const withRow = async (status: string, held: Held = {}, buyer?: Buyer) => {
    const o = await approved(buyer, held.channel ? 'MANUAL_IMPORT' : 'API');
    return { ...o, result: await insertCarrierRow(admin, { versionId: o.versionId, approvalItemId: o.approvalItemId, staffId: x.a.staff.id, accountId: x.account.id }, status, held) };
  };
  /** Statements that leave out the rules of the database, for a state that would take many steps. */
  const directly = async (sql: string, params: unknown[]) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL session_replication_role = replica');
      expect((await c.query(sql, params)).rowCount).toBe(1);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  };
  /** Does something as a build before step E3 of 11.E does it: nobody asks whether a carrier has the order. */
  const withoutLock = async <T>(act: () => Promise<T>): Promise<T> => {
    const orders = h.app.get(OrderRepository);
    const answers = [vi.spyOn(orders, 'lockedOrders').mockResolvedValue(new Set()), vi.spyOn(orders, 'cancelLock').mockResolvedValue({ requestId: null, locked: false })];
    try {
      return await act();
    } finally {
      for (const a of answers) a.mockRestore();
    }
  };
  const setParcel = (orderId: string, state: string) => directly('UPDATE shipments SET status = $2 WHERE order_id = $1', [orderId, state]);
  /** An order that the carrier has, with a parcel in this state. */
  const sent = async (state = 'CREATED', buyer?: Buyer) => {
    const o = await approved(buyer);
    const r = await x.submit(o.approvalItemId);
    if (r.outcome !== 'SUCCEEDED') throw new Error(JSON.stringify(r));
    if (state !== 'NO_SHIPMENT') await h.app.get(CreateShipment).execute(x.actor, r.resultId);
    if (state !== 'NO_SHIPMENT' && state !== 'CREATED') await setParcel(o.id, state);
    return { ...o, result: r.resultId };
  };
  /** From now on a kept late waybill is the parcel that counts, here without its shipment. How it gets there: late-waybill-keep.test.ts. */
  const keepLate = async (o: Approved & { result: string }) => {
    const id = randomUUID();
    await directly(
      `INSERT INTO late_waybill_adoptions (id, tenant_id, order_id, hold_id, case_no, resolved_event_id, source_result_id, source_attempts, version_id, export_item_id, shipping_account_id, carrier_code, waybill,
         cod_sent, cod_accepted, cod_accepted_source, payment_review_required, cod_change_acknowledged, evidence_grade, evidence_storage_key, evidence_sha256, attested_cancelled, reason, resolved_by, is_simulated)
       SELECT $2, tenant_id, order_id, gen_random_uuid(), 1, gen_random_uuid(), id, 1, version_id, export_item_id, shipping_account_id, carrier_code, 'LATE' || left(id::text, 8),
         cod_sent, cod_sent, 'COD_SENT_DEFAULT', false, true, 'OPERATOR_STATEMENT', 'k', repeat('a', 64), '[]', 'test', $3, is_simulated FROM carrier_batch_results WHERE id = $1`,
      [o.result, id, x.a.owner.id],
    );
    return id;
  };
  /** The shipment of a kept late waybill. */
  const lateParcel = async (adoptionId: string) =>
    (
      await admin.query<{ id: string }>(
        `INSERT INTO shipments (tenant_id, origin, adoption_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated)
         SELECT tenant_id, 'LATE_WAYBILL_ADOPTION', id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_accepted, is_simulated FROM late_waybill_adoptions WHERE id = $1 RETURNING id`,
        [adoptionId],
      )
    ).rows[0]!.id;

  const post = async (path: string, token: string, body: object, key: string = randomUUID()) => {
    const r = await h.http().post(path).set(bearer(token)).set('Idempotency-Key', key).send(body);
    return { status: r.status, body: r.body as ChangeAnswer, replayed: r.headers['idempotent-replayed'] === 'true' };
  };
  const get = async <T = ChangeAnswer & Record<string, unknown>>(path: string, token = x.staff) => {
    const r = await h.http().get(path).set(bearer(token));
    return { status: r.status, body: r.body as T };
  };
  const versionOf = async (orderId: string) => (await admin.query<{ version: number }>('SELECT version FROM orders WHERE id = $1', [orderId])).rows[0]?.version ?? 1;
  const ask = async (orderId: string, body: object, token = x.staff, key?: string) => post(`/orders/${orderId}/change-requests`, token, { orderVersion: await versionOf(orderId), reason: 'khách nhắn xin đổi', ...body }, key);
  const decide = (id: string, body: object = { decision: 'APPROVE' }, token = approver.token, key?: string) => post(`/order-change-requests/${id}/decision`, token, body, key);
  const record = (id: string, body: object, token = x.staff) => post(`/order-change-requests/${id}/outcomes`, token, body);
  /** The same calls where they have to succeed. */
  const asked = async (orderId: string, body: object): Promise<string> => {
    const r = await ask(orderId, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id;
  };
  const applied = async (orderId: string, body: object): Promise<string> => {
    const id = await asked(orderId, body);
    const r = await decide(id);
    expect([r.status, r.body.status], JSON.stringify(r.body)).toEqual([200, 'APPLIED']);
    return id;
  };
  const recorded = async (id: string, body: object) => {
    const r = await record(id, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };

  const askCancel = async (orderId: string, token = x.staff, key?: string) => post(`/orders/${orderId}/cancellation-requests`, token, { orderVersion: await versionOf(orderId), reason: 'khách không mua nữa' }, key);
  /** A request to cancel the order, and with `cancelling` one that a second person has approved. */
  const cancelAsked = async (orderId: string): Promise<string> => {
    const r = await askCancel(orderId);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id;
  };
  const cancelling = async (orderId: string): Promise<string> => {
    const id = await cancelAsked(orderId);
    const r = await decide(id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return id;
  };
  /** What came of a cancellation at the carrier. */
  const portal = (id: string, body: object, token = x.staff, key?: string) => post(`/order-change-requests/${id}/cancellation-outcomes`, token, body, key);
  const parcelOf = async (orderId: string) =>
    (
      await admin.query<{ id: string; waybill: string; status: string; last: Date | null; marked: Date | null }>(
        'SELECT id, waybill, status, last_event_at AS last, end_unconfirmed_since AS marked FROM shipments WHERE order_id = $1 ORDER BY created_at',
        [orderId],
      )
    ).rows[0]!;
  /** The carrier reports these states of the parcel, in this order and a minute apart; the last one at `last`. */
  const carrierSays = async (shipmentId: string, states: string[], last = new Date()) =>
    h.app.get(IngestTrackingEvents).execute(
      x.actor,
      shipmentId,
      'POLL',
      states.map((s, i) => ({ carrierEventId: randomUUID(), rawStatus: `sim.${s}`, occurredAt: new Date(last.getTime() - (states.length - 1 - i) * 60_000) })),
    );
  const handled = new Set<string>();
  /** The worker takes every event about the order that it has not taken yet, and what follows from them. Gives their topics. */
  const work = async (orderId: string): Promise<string[]> => {
    const topics: string[] = [];
    for (;;) {
      const events = (
        await admin.query<{ id: string; topic: string; payload: Record<string, unknown> }>("SELECT id, topic, payload FROM outbox_events WHERE tenant_id = $1 AND payload->>'orderId' = $2 ORDER BY created_at, id", [x.a.id, orderId])
      ).rows.filter((e) => !handled.has(e.id));
      if (events.length === 0) return topics;
      for (const e of events) {
        handled.add(e.id);
        topics.push(e.topic);
        await buildHandlers(h.app)[e.topic]!({ ...e, tenantId: x.a.id, attempts: 0 });
      }
    }
  };
  let finance: Promise<Member> | undefined;
  /** What a buyer had paid goes back: the owner writes it down (`refund`), and somebody of the finances confirms it (`refunded`). */
  const refund = async (orderId: string, type: 'REFUND' | 'REVERSAL' = 'REFUND') => {
    const paid = (await admin.query<{ id: string; amount: string }>("SELECT id, amount::text FROM payment_transactions WHERE order_id = $1 AND type = 'PAYMENT' AND status = 'VERIFIED'", [orderId])).rows[0]!;
    const r = await h
      .http()
      .post(`/payments/${paid.id}/refunds`)
      .set(bearer(x.owner))
      .set('Idempotency-Key', randomUUID())
      .send({ type, amount: paid.amount, method: 'BANK_TRANSFER', occurredAt: new Date().toISOString(), reason: 'trả lại tiền cho khách' });
    return { status: r.status, body: r.body as { code?: string; meta?: Record<string, unknown>; transaction: { id: string } } };
  };
  const settle = async (paymentId: string, what: 'verify' | 'reject') => {
    const { token } = await (finance ??= join('finance', ['finance_reviewer']));
    const r = await h.http().post(`/payments/${paymentId}/${what}`).set(bearer(token)).send(what === 'verify' ? { evidenceRef: 'uy-nhiem-chi#1' } : { reason: 'chưa chuyển' });
    return { status: r.status, body: r.body as { code?: string; meta?: Record<string, unknown> } };
  };
  const refunded = async (orderId: string, type?: 'REFUND' | 'REVERSAL') => {
    const r = await refund(orderId, type);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const v = await settle(r.body.transaction.id, 'verify');
    expect(v.status, JSON.stringify(v.body)).toBe(200);
  };

  return {
    ...x,
    join,
    grant,
    approver,
    hat,
    approved,
    withRow,
    sent,
    directly,
    withoutLock,
    setParcel,
    keepLate,
    lateParcel,
    post,
    get,
    ask,
    asked,
    decide,
    applied,
    record,
    recorded,
    askCancel,
    cancelAsked,
    cancelling,
    portal,
    finish: (id: string, token = x.staff) => post(`/order-change-requests/${id}/finish`, token, {}),
    parcelOf,
    carrierSays,
    work,
    refund,
    settle,
    refunded,
    withdraw: (id: string, token = x.staff) => post(`/order-change-requests/${id}/withdraw`, token, { reason: 'khách thôi không đổi nữa' }),
    versionOf,
    /** The lines of an order by product. */
    linesOf: async (orderId: string) => {
      const rows = (await admin.query<{ id: string; hat: boolean }>('SELECT id, variant_id = $2 AS hat FROM order_items WHERE order_id = $1', [orderId, hat])).rows;
      return { shirt: rows.find((r) => !r.hat)!.id, hat: rows.find((r) => r.hat)!.id };
    },
    /** One more address of the buyer. */
    otherAddress: async (orderId: string, line = '9 Tràng Tiền') => {
      const customerId = (await admin.query<{ id: string }>('SELECT customer_id AS id FROM orders WHERE id = $1', [orderId])).rows[0]!.id;
      return (await x.created(`/customers/${customerId}/addresses`, { recipientName: 'Người nhận thay', phone: '0987654321', provinceCode: '01', wardCode: '00004', line })).id;
    },
    /** What the order says, with the stock that its lines hold. */
    orderNow: async (orderId: string) => {
      const o = (
        await admin.query<{ status: string; version: number; content: number; fee: string; discount: string; notes: string | null; cod: string; lines: string[] }>(
          `SELECT o.status, o.version, o.content_version AS content, o.shipping_fee::text AS fee, o.order_discount::text AS discount, o.notes,
                  (SELECT s.final_cod::text FROM order_payment_summaries s WHERE s.order_id = o.id) AS cod,
                  (SELECT array_agg(concat_ws(' ', CASE WHEN i.variant_id = $2 THEN 'hat' ELSE 'shirt' END, i.status, i.quantity || ' x ' || i.unit_price || ' - ' || i.line_discount, 'holds',
                            coalesce((SELECT sum(r.quantity) FROM stock_reservations r WHERE r.order_item_id = i.id AND r.status = 'RESERVED'), 0)) ORDER BY i.variant_id = $2)
                     FROM order_items i WHERE i.order_id = o.id) AS lines
             FROM orders o WHERE o.id = $1`,
          [orderId, hat],
        )
      ).rows[0]!;
      const shown = (await h.http().get(`/orders/${orderId}`).set(bearer(x.owner))).body as { shipTo: { line: string; phone: string } | null };
      return { ...o, address: shown.shipTo && `${shown.shipTo.line}, ${shown.shipTo.phone}` };
    },
    /** The records of the approval, of the carrier and of the parcel, with the transaction that wrote each one last. */
    frozen: async (orderId: string) =>
      (
        await admin.query(
          `SELECT 'export item' AS what, id, xmin::text FROM order_export_items WHERE order_id = $1 UNION ALL SELECT 'approval item', id, xmin::text FROM approval_items WHERE order_id = $1
           UNION ALL SELECT 'carrier row', id, xmin::text FROM carrier_batch_results WHERE order_id = $1 UNION ALL SELECT 'shipment', id, xmin::text FROM shipments WHERE order_id = $1 ORDER BY 1, 2`,
          [orderId],
        )
      ).rows,
    requestRow: async (id: string) => (await admin.query<Record<string, unknown>>('SELECT * FROM order_change_requests WHERE id = $1', [id])).rows[0]!,
    /** Audit entries about the order or one of its requests, without the trace of the request. */
    auditOf: async (entityId: string) =>
      (await admin.query<{ action: string; by: string | null; data: Record<string, unknown> }>("SELECT action, actor_user_id AS by, data - '_trace' AS data FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2 ORDER BY seq", [x.a.id, entityId])).rows,
    eventsOf: async (topic: string, orderId: string) =>
      (await admin.query<{ id: string; payload: Record<string, unknown> }>("SELECT id, payload FROM outbox_events WHERE tenant_id = $1 AND topic = $2 AND payload->>'orderId' = $3 ORDER BY created_at", [x.a.id, topic, orderId])).rows,
  };
}
export type ChangeShop = Awaited<ReturnType<typeof openChangeShop>>;

/** Status and code of a refusal, the status alone of the rest. */
export const answer = (r: { status: number; body: { code?: string } }): string => (r.body.code ? `${r.status} ${r.body.code}` : `${r.status}`);
