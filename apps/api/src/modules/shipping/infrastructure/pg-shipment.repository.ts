import { notSecondaryShipment } from '../../../shared/infrastructure/db/secondary-shipment';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { ShipmentRepository, type ExceptionKind, type LiveCarrierRow, type ShipmentEventRow, type ShipmentExceptionRow, type ShipmentRow } from '../application/shipment-ports';
import { SHIPMENT_STATUSES, TERMINAL, WATCHED_DAYS, type ShipmentStatus } from '../domain/tracking';

const status = z.enum(SHIPMENT_STATUSES);
const shipmentRow: z.ZodType<ShipmentRow> = z.object({
  id: z.string(),
  resultId: z.string().nullable(),
  origin: z.enum(['CARRIER_RESULT', 'LATE_WAYBILL_ADOPTION']),
  adoptionId: z.string().nullable(),
  secondary: z.boolean(),
  versionId: z.string(),
  exportItemId: z.string(),
  orderId: z.string(),
  shippingAccountId: z.string().nullable(),
  carrierCode: z.string(),
  waybill: z.string(),
  status,
  codAmount: z.string(),
  lastEventAt: z.date().nullable(),
  endUnconfirmedSince: z.date().nullable(),
  isSimulated: z.boolean(),
  createdAt: z.date(),
  updatedAt: z.date(),
});
const eventRow: z.ZodType<ShipmentEventRow> = z.object({
  id: z.string(),
  source: z.enum(['WEBHOOK', 'POLL', 'MANUAL']),
  carrierEventId: z.string(),
  carrierStatusRaw: z.string(),
  normalizedStatus: status.nullable(),
  occurredAt: z.date(),
  outcome: z.enum(['APPLIED', 'NO_CHANGE', 'OUT_OF_ORDER', 'INVALID_TRANSITION', 'UNKNOWN_STATUS']),
  receivedAt: z.date(),
});
const exceptionRow: z.ZodType<ShipmentExceptionRow> = z.object({
  id: z.string(),
  shipmentId: z.string(),
  waybill: z.string(),
  kind: z.enum(['INVALID_TRANSITION', 'UNKNOWN_CARRIER_STATUS', 'CARRIER_COD_MISMATCH', 'POST_SUBMISSION_FINANCIAL_CHANGE', 'COD_REMITTANCE_DIFFERENCE', 'SECONDARY_SHIPMENT_MOVED', 'MOVED_AFTER_CANCELLATION']),
  detail: z.record(z.string(), z.unknown()),
  status: z.enum(['OPEN', 'RESOLVED']),
  resolution: z.string().nullable(),
  resolvedBy: z.string().nullable(),
  createdAt: z.date(),
  resolvedAt: z.date().nullable(),
});
const S_SELECT = `SELECT id, result_id AS "resultId", origin, adoption_id AS "adoptionId", version_id AS "versionId", export_item_id AS "exportItemId", order_id AS "orderId", shipping_account_id AS "shippingAccountId",
  carrier_code AS "carrierCode", waybill, status, cod_amount::text AS "codAmount", last_event_at AS "lastEventAt", end_unconfirmed_since AS "endUnconfirmedSince", is_simulated AS "isSimulated", created_at AS "createdAt", updated_at AS "updatedAt",
  NOT ${notSecondaryShipment('shipments')} AS secondary FROM shipments`;
const X_SELECT = `SELECT x.id, x.shipment_id AS "shipmentId", s.waybill, x.kind, x.detail, x.status, x.resolution, x.resolved_by AS "resolvedBy", x.created_at AS "createdAt", x.resolved_at AS "resolvedAt"
  FROM shipment_exceptions x JOIN shipments s ON s.tenant_id = x.tenant_id AND s.id = x.shipment_id`;

@Injectable()
export class PgShipmentRepository extends ShipmentRepository {
  async insertAdopted(tx: Tx, s: Omit<ShipmentRow, 'id' | 'resultId' | 'origin' | 'secondary' | 'status' | 'lastEventAt' | 'endUnconfirmedSince' | 'createdAt' | 'updatedAt'> & { tenantId: string; adoptionId: string; shippingAccountId: string }): Promise<string> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO shipments (tenant_id, origin, adoption_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated)
       VALUES ($1, 'LATE_WAYBILL_ADOPTION', $2, $3, $4, $5, $6, $7, $8, $9::numeric, $10) RETURNING id`,
      [s.tenantId, s.adoptionId, s.versionId, s.exportItemId, s.orderId, s.shippingAccountId, s.carrierCode, s.waybill, s.codAmount, s.isSimulated],
    );
    if (!r) throw new Error('adopted shipment insert returned no id');
    return r.id;
  }

  async insert(tx: Tx, s: Omit<ShipmentRow, 'id' | 'resultId' | 'origin' | 'adoptionId' | 'secondary' | 'status' | 'lastEventAt' | 'endUnconfirmedSince' | 'createdAt' | 'updatedAt'> & { tenantId: string; resultId: string }): Promise<string | undefined> {
    return (
      await queryOne(
        tx,
        z.object({ id: z.string() }),
        `INSERT INTO shipments (tenant_id, result_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::numeric, $10) ON CONFLICT (tenant_id, result_id) DO NOTHING RETURNING id`,
        [s.tenantId, s.resultId, s.versionId, s.exportItemId, s.orderId, s.shippingAccountId, s.carrierCode, s.waybill, s.codAmount, s.isSimulated],
      )
    )?.id;
  }

  get(tx: Tx, id: string, lock = false): Promise<ShipmentRow | undefined> {
    return queryOne(tx, shipmentRow, `${S_SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  forResult(tx: Tx, resultId: string): Promise<ShipmentRow | undefined> {
    return queryOne(tx, shipmentRow, `${S_SELECT} WHERE result_id = $1`, [resultId]);
  }

  forOrder(tx: Tx, orderId: string): Promise<ShipmentRow[]> {
    return queryMany(tx, shipmentRow, `${S_SELECT} WHERE order_id = $1 ORDER BY created_at`, [orderId]);
  }

  byWaybill(tx: Tx, carrierCode: string, waybill: string): Promise<ShipmentRow | undefined> {
    return queryOne(tx, shipmentRow, `${S_SELECT} WHERE carrier_code = $1 AND waybill = $2`, [carrierCode, waybill]);
  }

  list(tx: Tx, p: { statuses: ShipmentStatus[] | null; limit: number }): Promise<ShipmentRow[]> {
    return queryMany(tx, shipmentRow, `${S_SELECT} WHERE ($1::text[] IS NULL OR status = ANY($1::text[])) ORDER BY created_at DESC, id LIMIT $2`, [p.statuses, p.limit]);
  }

  active(tx: Tx, limit: number): Promise<ShipmentRow[]> {
    return queryMany(
      tx,
      shipmentRow,
      `${S_SELECT} WHERE shipping_account_id IS NOT NULL AND (NOT (status = ANY($1::text[])) OR (status = 'CANCELLED' AND end_unconfirmed_since > now() - make_interval(days => $3)))
        ORDER BY coalesce(last_event_at, created_at), id LIMIT $2`,
      [TERMINAL, limit, WATCHED_DAYS],
    );
  }

  async holdOrder(tx: Tx, id: string): Promise<void> {
    await execute(tx, 'SELECT 1 FROM orders WHERE id = (SELECT order_id FROM shipments WHERE id = $1) FOR KEY SHARE', [id]);
  }

  async setStatus(tx: Tx, id: string, s: ShipmentStatus, lastEventAt: Date): Promise<void> {
    await execute(tx, 'UPDATE shipments SET status = $2, last_event_at = $3, end_unconfirmed_since = NULL, updated_at = now() WHERE id = $1', [id, s, lastEventAt]);
  }

  async touch(tx: Tx, id: string, lastEventAt: Date): Promise<void> {
    await execute(tx, 'UPDATE shipments SET last_event_at = greatest(coalesce(last_event_at, $2), $2), end_unconfirmed_since = NULL, updated_at = now() WHERE id = $1', [id, lastEventAt]);
  }

  async recordEnd(tx: Tx, id: string, end: 'CANCELLED' | 'RETURNED', at: Date): Promise<void> {
    await execute(tx, 'UPDATE shipments SET status = $2, end_unconfirmed_since = $3, updated_at = now() WHERE id = $1', [id, end, at]);
  }

  async insertEvent(tx: Tx, e: Omit<ShipmentEventRow, 'id' | 'receivedAt'> & { tenantId: string; shipmentId: string }): Promise<boolean> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO shipment_events (tenant_id, shipment_id, source, carrier_event_id, carrier_status_raw, normalized_status, occurred_at, outcome)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (tenant_id, shipment_id, carrier_event_id) DO NOTHING RETURNING id`,
      [e.tenantId, e.shipmentId, e.source, e.carrierEventId, e.carrierStatusRaw, e.normalizedStatus, e.occurredAt, e.outcome],
    );
    return r !== undefined;
  }

  events(tx: Tx, shipmentId: string): Promise<ShipmentEventRow[]> {
    return queryMany(
      tx,
      eventRow,
      `SELECT id, source, carrier_event_id AS "carrierEventId", carrier_status_raw AS "carrierStatusRaw", normalized_status AS "normalizedStatus", occurred_at AS "occurredAt", outcome, received_at AS "receivedAt"
         FROM shipment_events WHERE shipment_id = $1 ORDER BY occurred_at, received_at`,
      [shipmentId],
    );
  }

  async mapStatus(tx: Tx, profile: string, raw: string): Promise<ShipmentStatus | null> {
    return (await queryOne(tx, z.object({ n: status }), 'SELECT normalized AS n FROM carrier_status_mappings WHERE profile = $1 AND raw_status = $2', [profile, raw]))?.n ?? null;
  }

  async openException(tx: Tx, e: { tenantId: string; shipmentId: string; kind: ExceptionKind; detail: Record<string, unknown>; dedupeKey: string }): Promise<boolean> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO shipment_exceptions (tenant_id, shipment_id, kind, detail, dedupe_key) VALUES ($1, $2, $3, $4::jsonb, $5)
       ON CONFLICT (tenant_id, shipment_id, dedupe_key) DO NOTHING RETURNING id`,
      [e.tenantId, e.shipmentId, e.kind, JSON.stringify(e.detail), e.dedupeKey.slice(0, 200)],
    );
    return r !== undefined;
  }

  liveRowsWithoutShipment(tx: Tx, orderId: string): Promise<LiveCarrierRow[]> {
    return queryMany(
      tx,
      z.object({ id: z.string(), status: z.string(), codSent: z.string(), codAccepted: z.string().nullable() }),
      `SELECT r.id, r.status, r.cod_sent::text AS "codSent", r.cod_accepted::text AS "codAccepted"
         FROM carrier_batch_results r
        WHERE r.order_id = $1
          AND r.status IN ('REQUESTING', 'SUCCEEDED', 'FAILED_RETRYABLE', 'UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING')
          AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.tenant_id = r.tenant_id AND s.result_id = r.id)
        ORDER BY r.id`,
      [orderId],
    );
  }

  async openResultException(tx: Tx, e: { tenantId: string; resultId: string; orderId: string; detail: Record<string, unknown>; dedupeKey: string }): Promise<boolean> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO carrier_result_exceptions (tenant_id, result_id, order_id, kind, detail, dedupe_key)
       VALUES ($1, $2, $3, 'POST_SUBMISSION_FINANCIAL_CHANGE', $4::jsonb, $5)
       ON CONFLICT (tenant_id, result_id, dedupe_key) DO NOTHING RETURNING id`,
      [e.tenantId, e.resultId, e.orderId, JSON.stringify(e.detail), e.dedupeKey.slice(0, 200)],
    );
    return r !== undefined;
  }

  async ordersWithLiveRows(tx: Tx, after: string | null, limit: number): Promise<string[]> {
    const rows = await queryMany(
      tx,
      z.object({ orderId: z.string() }),
      `SELECT "orderId" FROM (
         SELECT r.order_id AS "orderId" FROM carrier_batch_results r
          WHERE r.status IN ('REQUESTING', 'SUCCEEDED', 'FAILED_RETRYABLE', 'UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING')
         UNION
         SELECT a.order_id FROM late_waybill_adoptions a) o
        WHERE ($1::uuid IS NULL OR "orderId" > $1) ORDER BY "orderId" LIMIT $2`,
      [after, limit],
    );
    return rows.map((r) => r.orderId);
  }

  exceptions(tx: Tx, p: { shipmentId?: string; status?: 'OPEN' | 'RESOLVED'; limit: number }): Promise<ShipmentExceptionRow[]> {
    return queryMany(tx, exceptionRow, `${X_SELECT} WHERE ($1::uuid IS NULL OR x.shipment_id = $1) AND ($2::text IS NULL OR x.status = $2) ORDER BY x.created_at DESC, x.id LIMIT $3`, [
      p.shipmentId ?? null,
      p.status ?? null,
      p.limit,
    ]);
  }

  getException(tx: Tx, id: string, lock = false): Promise<ShipmentExceptionRow | undefined> {
    return queryOne(tx, exceptionRow, `${X_SELECT} WHERE x.id = $1${lock ? ' FOR UPDATE OF x' : ''}`, [id]);
  }

  async resolveException(tx: Tx, id: string, by: string, resolution: string): Promise<void> {
    await execute(tx, "UPDATE shipment_exceptions SET status = 'RESOLVED', resolution = $3, resolved_by = $2, resolved_at = now() WHERE id = $1 AND status = 'OPEN'", [id, by, resolution]);
  }
}
