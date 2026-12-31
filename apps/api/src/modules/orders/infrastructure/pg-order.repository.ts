import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Money } from '../../../shared/domain/money';
import { conflict } from '../../../shared/application/errors';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import { contentLockedSql } from '../../../shared/infrastructure/db/carrier-locked';
import { keysetAtSql } from '../../../shared/infrastructure/db/keyset';
import { endedByCarrier } from '../../../shared/infrastructure/db/secondary-shipment';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { hasWordsSql } from '../../../shared/infrastructure/db/unaccented';
import type { FinancialSummary, LedgerTransaction } from '../../payments/application/order-financials';
import { OrderRepository, type CancelLock, type ItemRow, type ItemStatus, type LaterOrderRow, type NewItemRow, type NewLaterOrder, type NewOrderRow, type OrderRow, type OrderSource, type OrderStatus, type ShipAddressSnapshot, type WorklistQuery, type WorklistRow } from '../application/ports';

const orderRow = z
  .object({
    id: z.string(),
    customerId: z.string(),
    livestreamId: z.string().nullable(),
    source: z.enum(['MANUAL', 'COMMENT', 'REVIEW']),
    sourceRef: z.string().nullable(),
    status: z.enum(['DRAFT', 'CONFIRMED', 'CANCELLED']),
    shipAddressId: z.string().nullable(),
    shipAddressEnc: z.string().nullable(),
    shippingFee: z.string(),
    orderDiscount: z.string(),
    notes: z.string().nullable(),
    exceptionCodes: z.array(z.string()),
    cancelReason: z.string().nullable(),
    cancelledAt: z.date().nullable(),
    version: z.number().int(),
    contentVersion: z.number().int(),
    createdAt: z.date(),
    updatedAt: z.date(),
  })
  .transform((r): OrderRow => ({ ...r, shippingFee: Money.parse(r.shippingFee), orderDiscount: Money.parse(r.orderDiscount) }));

const itemRow = z
  .object({
    id: z.string(),
    orderId: z.string(),
    variantId: z.string(),
    sku: z.string(),
    productName: z.string(),
    quantity: z.number().int(),
    unitPrice: z.string(),
    lineDiscount: z.string(),
    sourceCommentId: z.string().nullable(),
    status: z.enum(['ACTIVE', 'WAITLISTED', 'REMOVED']),
  })
  .transform((r): ItemRow => ({ ...r, unitPrice: Money.parse(r.unitPrice), lineDiscount: Money.parse(r.lineDiscount) }));

const ledgerRow = z
  .object({
    id: z.string(),
    orderId: z.string(),
    type: z.enum(['PAYMENT', 'REFUND', 'REVERSAL', 'CHARGEBACK', 'TRANSFER_IN', 'TRANSFER_OUT']),
    purpose: z.enum(['DEPOSIT', 'BALANCE', 'FULL', 'OTHER']),
    status: z.enum(['PENDING', 'VERIFIED', 'FAILED', 'REJECTED', 'DISPUTED']),
    reconciliationStatus: z.enum(['UNRECONCILED', 'MATCHED', 'MISMATCH', 'MANUALLY_CONFIRMED']),
    amount: z.string(),
    method: z.string(),
    providerRef: z.string().nullable(),
    occurredAt: z.date(),
  })
  .transform((r): LedgerTransaction & { orderId: string } => ({ ...r, amount: Money.parse(r.amount) }));

const laterOrderRow = z.object({
  orderId: z.string(),
  originalOrderId: z.string(),
  no: z.number().int(),
  status: z.enum(['DRAFT', 'CONFIRMED', 'CANCELLED']),
  reason: z.string().nullable(),
  createdBy: z.string(),
  createdAt: z.date(),
});

const worklistRow = z.object({ id: z.string(), name: z.string(), platforms: z.array(z.string()), livestreamTitle: z.string().nullable() });

const ORDER_SELECT = `SELECT id, customer_id AS "customerId", livestream_id AS "livestreamId", source, source_ref AS "sourceRef", status,
  ship_address_id AS "shipAddressId", ship_address_enc AS "shipAddressEnc", shipping_fee::text AS "shippingFee",
  order_discount::text AS "orderDiscount", notes, exception_codes AS "exceptionCodes", cancel_reason AS "cancelReason",
  cancelled_at AS "cancelledAt", version, content_version AS "contentVersion", created_at AS "createdAt", updated_at AS "updatedAt" FROM orders`;
const ITEM_SELECT = `SELECT id, order_id AS "orderId", variant_id AS "variantId", sku, product_name AS "productName", quantity,
  unit_price::text AS "unitPrice", line_discount::text AS "lineDiscount", source_comment_id AS "sourceCommentId", status FROM order_items`;

const idRow = z.object({ id: z.string() });

function pgCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

@Injectable()
export class PgOrderRepository extends OrderRepository {
  async insertOrder(tx: Tx, p: NewOrderRow): Promise<string | undefined> {
    const a = p.shipAddress;
    const r = await queryOne(
      tx,
      idRow,
      `INSERT INTO orders (tenant_id, customer_id, livestream_id, source, source_ref, ship_address_id, ship_address_enc, ship_province_code,
                           ship_ward_code, ship_phone_hmac, shipping_fee, order_discount, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::numeric, $12::numeric, $13, $14)
       ON CONFLICT (tenant_id, source, source_ref) WHERE source_ref IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        p.tenantId,
        p.customerId,
        p.livestreamId,
        p.source,
        p.sourceRef,
        a?.addressId ?? null,
        a?.enc ?? null,
        a?.provinceCode ?? null,
        a?.wardCode ?? null,
        a?.phoneHmac ?? null,
        p.shippingFee.toString(),
        p.orderDiscount.toString(),
        p.notes,
        p.createdBy,
      ],
    );
    return r?.id;
  }

  findBySource(tx: Tx, source: OrderSource, sourceRef: string): Promise<OrderRow | undefined> {
    return queryOne(tx, orderRow, `${ORDER_SELECT} WHERE source = $1 AND source_ref = $2`, [source, sourceRef]);
  }

  getOrder(tx: Tx, id: string, lock = false): Promise<OrderRow | undefined> {
    return queryOne(tx, orderRow, `${ORDER_SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  async getOrders(tx: Tx, ids: readonly string[], lock = false): Promise<OrderRow[]> {
    if (ids.length === 0) return [];
    return queryMany(tx, orderRow, `${ORDER_SELECT} WHERE id = ANY($1::uuid[]) ORDER BY id${lock ? ' FOR UPDATE' : ''}`, [ids]);
  }

  async lockForDecision(tx: Tx, ids: readonly string[]): Promise<OrderRow[]> {
    if (ids.length === 0) return [];
    return queryMany(tx, orderRow, `${ORDER_SELECT} WHERE id = ANY($1::uuid[]) AND status <> 'CANCELLED' ORDER BY id FOR NO KEY UPDATE`, [ids]);
  }

  async confirmDrafts(tx: Tx, ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0;
    return execute(tx, "UPDATE orders SET status = 'CONFIRMED', version = version + 1, updated_at = now() WHERE id = ANY($1::uuid[]) AND status = 'DRAFT'", [ids]);
  }

  async lockedOrders(tx: Tx, ids: readonly string[]): Promise<ReadonlySet<string>> {
    if (ids.length === 0) return new Set();
    return new Set((await queryMany(tx, z.object({ id: z.string() }), contentLockedSql('$1::uuid[]'), [ids])).map((r) => r.id));
  }

  async cancelLock(tx: Tx, id: string): Promise<CancelLock> {
    const r = await queryOne(
      tx,
      z.object({ requestId: z.string().nullable(), locked: z.boolean() }),
      `SELECT (SELECT q.id FROM order_change_requests q WHERE q.order_id = $1 AND q.status IN ('REQUESTED', 'APPROVED')) AS "requestId",
              EXISTS (${contentLockedSql('ARRAY[$1::uuid]')})
                AND (EXISTS (SELECT 1 FROM order_holds h WHERE h.order_id = $1 AND h.state = 'OPEN') OR NOT ${endedByCarrier('$1')}) AS locked`,
      [id],
    );
    return r!;
  }

  async mayHaveParcel(tx: Tx, id: string): Promise<boolean> {
    const r = await queryOne(
      tx,
      z.object({ may: z.boolean() }),
      `SELECT EXISTS (${contentLockedSql('ARRAY[$1::uuid]')})
           OR EXISTS (SELECT 1 FROM orders o
                        JOIN order_export_batches b ON b.tenant_id = o.tenant_id AND b.livestream_id = o.livestream_id
                        JOIN order_export_versions v ON v.tenant_id = b.tenant_id AND v.batch_id = b.id AND v.status = 'SUBMITTING'
                        JOIN approval_decisions d ON d.tenant_id = v.tenant_id AND d.export_version_id = v.id
                        JOIN approval_items a ON a.tenant_id = d.tenant_id AND a.decision_id = d.id AND a.order_id = o.id AND a.outcome = 'APPROVED'
                       WHERE o.id = $1 AND NOT EXISTS (SELECT 1 FROM carrier_batch_results r WHERE r.tenant_id = a.tenant_id AND r.approval_item_id = a.id)) AS may`,
      [id],
    );
    return r?.may ?? false;
  }

  async openOrderIds(tx: Tx): Promise<string[]> {
    return (await queryMany(tx, z.object({ id: z.string() }), "SELECT id FROM orders WHERE status IN ('DRAFT', 'CONFIRMED') ORDER BY created_at, id")).map((r) => r.id);
  }

  livestreamOrders(tx: Tx, livestreamId: string, lock = false): Promise<OrderRow[]> {
    // The rows are locked in the order the inner query returns them; outside it, "orders" is that query.
    const scope = `SELECT * FROM orders WHERE livestream_id = $1 AND status <> 'CANCELLED'${lock ? ' ORDER BY id FOR KEY SHARE' : ''}`;
    return queryMany(tx, orderRow, `WITH orders AS (${scope}) ${ORDER_SELECT} ORDER BY created_at, id`, [livestreamId]);
  }

  async lockLivestreamOrders(tx: Tx, livestreamId: string, customerIds?: readonly string[]): Promise<void> {
    if (customerIds?.length === 0) return;
    const those = customerIds ? ' AND customer_id = ANY($2::uuid[])' : '';
    await execute(tx, `SELECT 1 FROM orders WHERE livestream_id = $1${those} ORDER BY id FOR UPDATE`, customerIds ? [livestreamId, customerIds] : [livestreamId]);
  }

  ordersOfBuyer(tx: Tx, livestreamId: string, customerId: string): Promise<OrderRow[]> {
    return queryMany(
      tx,
      orderRow,
      `${ORDER_SELECT} WHERE livestream_id = $1 AND customer_id = $2
        ORDER BY (SELECT l.no FROM later_orders l WHERE l.tenant_id = orders.tenant_id AND l.order_id = orders.id) DESC NULLS LAST, id`,
      [livestreamId, customerId],
    );
  }

  async addLaterOrder(tx: Tx, p: NewLaterOrder): Promise<number> {
    const r = await queryOne(
      tx,
      z.object({ no: z.number().int() }),
      `INSERT INTO later_orders (tenant_id, order_id, original_order_id, original_content_version, original_was, livestream_id, review_item_id, created_by, no)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, coalesce(max(l.no), 1) + 1 FROM later_orders l WHERE l.original_order_id = $3
       RETURNING no`,
      [p.tenantId, p.orderId, p.original.id, p.original.contentVersion, p.original.was, p.livestreamId, p.reviewItemId, p.createdBy],
    );
    if (!r) throw new Error('the record of a later order returned no number');
    return r.no;
  }

  laterOrders(tx: Tx, orderId: string): Promise<LaterOrderRow[]> {
    return queryMany(
      tx,
      laterOrderRow,
      `SELECT l.order_id AS "orderId", l.original_order_id AS "originalOrderId", l.no, o.status, r.resolution->>'note' AS reason, l.created_by AS "createdBy", l.created_at AS "createdAt"
         FROM later_orders l
         JOIN orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
         JOIN review_queue_items r ON r.tenant_id = l.tenant_id AND r.id = l.review_item_id
        WHERE l.order_id = $1 OR l.original_order_id = $1 ORDER BY l.no`,
      [orderId],
    );
  }

  async listOrders(tx: Tx, p: { status?: OrderStatus; customerId?: string; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<OrderRow>> {
    const rows = await queryMany(
      tx,
      orderRow,
      `${ORDER_SELECT} WHERE ($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR customer_id = $2)
          AND ($3::timestamptz IS NULL OR (created_at, id) < ($3::timestamptz, $4::uuid))
        ORDER BY created_at DESC, id DESC LIMIT $5`,
      [p.status ?? null, p.customerId ?? null, p.after?.at ?? null, p.after?.id ?? null, p.limit + 1],
    );
    return this.page(tx, rows, p.limit, (o) => o.id);
  }

  async worklist(tx: Tx, q: WorklistQuery): Promise<KeysetPage<WorklistRow>> {
    const { buyer, after } = q;
    const rows = await queryMany(
      tx,
      worklistRow,
      `SELECT o.id, c.display_name AS name, l.title AS "livestreamTitle",
              ARRAY(SELECT DISTINCT i.platform FROM customer_identities i WHERE i.tenant_id = c.tenant_id AND i.customer_id = c.id ORDER BY i.platform) AS platforms
         FROM orders o
         JOIN customers c ON c.tenant_id = o.tenant_id AND c.id = o.customer_id
         LEFT JOIN livestreams l ON l.tenant_id = o.tenant_id AND l.id = o.livestream_id
        WHERE ($1::timestamptz IS NULL OR (o.created_at, o.id) < ($1::timestamptz, $2::uuid))
          AND (NOT $3::boolean OR (o.ship_address_enc IS NULL AND o.status <> 'CANCELLED' AND o.livestream_id IS NOT NULL
                                   AND EXISTS (SELECT 1 FROM order_items i WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id AND i.status <> 'REMOVED')))
          AND ($4::text IS NULL
               OR o.id IN (SELECT id FROM orders WHERE ship_phone_hmac = $4
                           UNION SELECT theirs.id FROM orders theirs
                                   JOIN (SELECT id FROM customers WHERE phone_hmac = $4 UNION SELECT customer_id FROM customer_addresses WHERE phone_hmac = $4) b ON b.id = theirs.customer_id))
          AND ($5::text[] IS NULL
               OR o.customer_id IN (SELECT id FROM customers WHERE ${hasWordsSql('display_name', '$5')}
                                    UNION SELECT customer_id FROM customer_addresses WHERE ${hasWordsSql('recipient_name', '$5')}))
          AND ($6::uuid IS NULL OR o.customer_id = $6)
        ORDER BY o.created_at DESC, o.id DESC LIMIT $7`,
      [after?.at ?? null, after?.id ?? null, q.withoutAddress, buyer && 'phoneHmac' in buyer ? buyer.phoneHmac : null, buyer && 'words' in buyer ? buyer.words : null, q.customerId, q.limit + 1],
    );
    const { items, next } = await this.page(tx, rows, q.limit, (r) => r.id);
    const orders = new Map((await this.getOrders(tx, items.map((r) => r.id))).map((o) => [o.id, o]));
    return { items: items.map(({ id, name, platforms, livestreamTitle }) => ({ order: orders.get(id)!, buyer: { name, platforms }, livestreamTitle })), next };
  }

  positionOf(tx: Tx, id: string): Promise<KeysetPosition | undefined> {
    return queryOne(tx, z.object({ at: z.string(), id: z.string() }), `SELECT ${keysetAtSql('created_at')} AS at, id FROM orders WHERE id = $1`, [id]);
  }

  /** The page of what a query read with one row more than its limit. */
  private async page<R>(tx: Tx, rows: R[], limit: number, idOf: (r: R) => string): Promise<KeysetPage<R>> {
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return { items, next: (rows.length > limit && last && (await this.positionOf(tx, idOf(last)))) || null };
  }

  async liveCodesOf(tx: Tx, orderIds: string[]): Promise<Map<string, string[]>> {
    if (orderIds.length === 0) return new Map();
    const rows = await queryMany(
      tx,
      z.object({ id: z.string(), codes: z.array(z.string()) }),
      `SELECT i.id, array_agg(li.live_code ORDER BY li.live_code) AS codes
         FROM order_items i
         JOIN orders o ON o.tenant_id = i.tenant_id AND o.id = i.order_id
         JOIN product_variants v ON v.tenant_id = i.tenant_id AND v.id = i.variant_id
         JOIN livestream_items li ON li.tenant_id = i.tenant_id AND li.livestream_id = o.livestream_id AND li.product_id = v.product_id
        WHERE i.order_id = ANY($1::uuid[]) GROUP BY i.id`,
      [orderIds],
    );
    return new Map(rows.map((r) => [r.id, r.codes]));
  }

  async updateOrder(
    tx: Tx,
    id: string,
    expectedVersion: number,
    patch: { shipAddress?: ShipAddressSnapshot; shippingFee?: Money; orderDiscount?: Money; notes?: string | null; status?: OrderStatus; cancelReason?: string },
  ): Promise<boolean> {
    const a = patch.shipAddress;
    const n = await execute(
      tx,
      `UPDATE orders SET
              ship_address_id = coalesce($3, ship_address_id), ship_address_enc = coalesce($4, ship_address_enc),
              ship_province_code = coalesce($5, ship_province_code), ship_ward_code = coalesce($6, ship_ward_code),
              ship_phone_hmac = coalesce($7, ship_phone_hmac),
              shipping_fee = coalesce($8::numeric, shipping_fee), order_discount = coalesce($9::numeric, order_discount),
              notes = CASE WHEN $10::boolean THEN $11 ELSE notes END,
              status = coalesce($12, status),
              cancel_reason = coalesce($13, cancel_reason),
              cancelled_at = CASE WHEN $12 = 'CANCELLED' THEN now() ELSE cancelled_at END,
              version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2`,
      [
        id,
        expectedVersion,
        a?.addressId ?? null,
        a?.enc ?? null,
        a?.provinceCode ?? null,
        a?.wardCode ?? null,
        a?.phoneHmac ?? null,
        patch.shippingFee?.toString() ?? null,
        patch.orderDiscount?.toString() ?? null,
        patch.notes !== undefined,
        patch.notes ?? null,
        patch.status ?? null,
        patch.cancelReason ?? null,
      ],
    );
    return n === 1;
  }

  async itemsFor(tx: Tx, orderIds: string[]): Promise<ItemRow[]> {
    if (orderIds.length === 0) return [];
    return queryMany(tx, itemRow, `${ITEM_SELECT} WHERE order_id = ANY($1) ORDER BY created_at, id`, [orderIds]);
  }

  getItem(tx: Tx, id: string): Promise<ItemRow | undefined> {
    return queryOne(tx, itemRow, `${ITEM_SELECT} WHERE id = $1`, [id]);
  }

  async addItem(tx: Tx, p: NewItemRow): Promise<string> {
    try {
      const r = await queryOne(
        tx,
        idRow,
        `INSERT INTO order_items (tenant_id, order_id, variant_id, sku, product_name, quantity, unit_price, line_discount, source_comment_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9, $10) RETURNING id`,
        [p.tenantId, p.orderId, p.variantId, p.sku, p.productName, p.quantity, p.unitPrice.toString(), p.lineDiscount.toString(), p.sourceCommentId, p.status],
      );
      if (!r) throw new Error('order item insert returned no id');
      return r.id;
    } catch (err) {
      if (pgCode(err) === '23505') throw conflict('COMMENT_ALREADY_ORDERED', { sourceCommentId: p.sourceCommentId });
      throw err;
    }
  }

  async updateItem(tx: Tx, id: string, patch: { quantity?: number; lineDiscount?: Money; status?: ItemStatus }): Promise<void> {
    await execute(
      tx,
      `UPDATE order_items SET quantity = coalesce($2, quantity), line_discount = coalesce($3::numeric, line_discount),
              status = coalesce($4, status), updated_at = now() WHERE id = $1`,
      [id, patch.quantity ?? null, patch.lineDiscount?.toString() ?? null, patch.status ?? null],
    );
  }

  activeReservation(tx: Tx, itemId: string): Promise<{ id: string; quantity: number } | undefined> {
    return queryOne(tx, z.object({ id: z.string(), quantity: z.number().int() }), "SELECT id, quantity FROM stock_reservations WHERE order_item_id = $1 AND status = 'RESERVED'", [
      itemId,
    ]);
  }

  async createReservation(tx: Tx, p: { tenantId: string; variantId: string; itemId: string; quantity: number }): Promise<void> {
    await execute(tx, 'INSERT INTO stock_reservations (tenant_id, variant_id, order_item_id, quantity) VALUES ($1, $2, $3, $4)', [p.tenantId, p.variantId, p.itemId, p.quantity]);
  }

  async setReservationQuantity(tx: Tx, reservationId: string, quantity: number): Promise<void> {
    await execute(tx, "UPDATE stock_reservations SET quantity = $2 WHERE id = $1 AND status = 'RESERVED'", [reservationId, quantity]);
  }

  async releaseReservation(tx: Tx, reservationId: string): Promise<void> {
    await execute(tx, "UPDATE stock_reservations SET status = 'RELEASED', released_at = now() WHERE id = $1 AND status = 'RESERVED'", [reservationId]);
  }

  async ledgerFor(tx: Tx, orderIds: string[]): Promise<(LedgerTransaction & { orderId: string })[]> {
    if (orderIds.length === 0) return [];
    return queryMany(
      tx,
      ledgerRow,
      `SELECT id, order_id AS "orderId", type, purpose, status, reconciliation_status AS "reconciliationStatus", amount::text AS amount,
              method, provider_transaction_ref AS "providerRef", occurred_at AS "occurredAt"
         FROM payment_transactions WHERE order_id = ANY($1) ORDER BY occurred_at, id`,
      [orderIds],
    );
  }

  async saveSummaries(tx: Tx, tenantId: string, summaries: ReadonlyMap<string, FinancialSummary>): Promise<void> {
    if (summaries.size === 0) return;
    await execute(
      tx,
      `INSERT INTO order_payment_summaries (tenant_id, order_id, calc_version, merchandise_total, net_verified_paid, outstanding_merchandise,
                                            final_cod, payment_status, blocks_submission, reason_codes, input_hash, computed_at)
       SELECT $1, s.*, now()
         FROM jsonb_to_recordset($2::jsonb) AS s(order_id uuid, calc_version text, merchandise_total numeric, net_verified_paid numeric, outstanding_merchandise numeric,
                                                 final_cod numeric, payment_status text, blocks_submission boolean, reason_codes text[], input_hash text)
        ORDER BY s.order_id
       ON CONFLICT (tenant_id, order_id) DO UPDATE SET calc_version = EXCLUDED.calc_version, merchandise_total = EXCLUDED.merchandise_total,
         net_verified_paid = EXCLUDED.net_verified_paid, outstanding_merchandise = EXCLUDED.outstanding_merchandise, final_cod = EXCLUDED.final_cod,
         payment_status = EXCLUDED.payment_status, blocks_submission = EXCLUDED.blocks_submission, reason_codes = EXCLUDED.reason_codes,
         input_hash = EXCLUDED.input_hash, computed_at = now()`,
      [
        tenantId,
        JSON.stringify(
          [...summaries].map(([orderId, s]) => ({
            order_id: orderId,
            calc_version: s.calcVersion,
            // Decimal strings, which numeric reads exactly.
            merchandise_total: s.merchandiseTotal.toString(),
            net_verified_paid: s.netVerifiedPaid.toString(),
            outstanding_merchandise: s.outstandingMerchandise.toString(),
            final_cod: s.finalCod.toString(),
            payment_status: s.paymentStatus,
            blocks_submission: s.blocksSubmission,
            reason_codes: s.reasonCodes,
            input_hash: s.inputHash,
          })),
        ),
      ],
    );
  }
}
