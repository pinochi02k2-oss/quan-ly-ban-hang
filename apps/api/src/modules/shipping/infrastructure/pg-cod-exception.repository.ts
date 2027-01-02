import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import { keysetAtSql, toKeysetPage } from '../../../shared/infrastructure/db/keyset';
import { notSecondaryShipment } from '../../../shared/infrastructure/db/secondary-shipment';
import { queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { CodExceptionRepository, type CodCase, type CodHolding, type ExceptionHome, type MoneyExceptionRow } from '../application/cod-exception-ports';
import { MONEY_EXCEPTIONS, PAYMENT_REVIEWS, type CodAmounts } from '../domain/cod-exception';
import { TERMINAL } from '../domain/tracking';

const SWEPT_DAYS = 30;

/** `r` is a carrier row that stands for a parcel which does not exist yet (O-07). */
const ROW_WITHOUT_PARCEL = `r.status IN ('REQUESTING', 'SUCCEEDED', 'FAILED_RETRYABLE', 'UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING')
  AND NOT EXISTS (SELECT 1 FROM shipments rs WHERE rs.tenant_id = r.tenant_id AND rs.result_id = r.id)`;
/** The carrier row `r` of the parcel `s`; for a kept late waybill the row it was created for. */
const ROW_OF_PARCEL = `LEFT JOIN late_waybill_adoptions a ON a.tenant_id = s.tenant_id AND a.id = s.adoption_id
  JOIN carrier_batch_results r ON r.tenant_id = s.tenant_id AND r.id = coalesce(s.result_id, a.source_result_id)`;

const TABLE: Record<ExceptionHome, string> = { CARRIER_ROW: 'carrier_result_exceptions', PARCEL: 'shipment_exceptions' };
const id = z.object({ id: z.string() });

const holding: z.ZodType<CodHolding> = z.object({
  place: z.enum(['ROW', 'PARCEL']),
  resultId: z.string(),
  resultStatus: z.string(),
  shipmentId: z.string().nullable(),
  shipmentStatus: z.string().nullable(),
  sent: z.string(),
  accepted: z.string().nullable(),
});

const CLOSING = `x.status, x.detail->>'liveFinalCod' AS named, x.resolved_at, x.closed_live_cod::text AS "closedLive", x.closed_cod_sent::text AS "closedSent", x.closed_cod_accepted::text AS "closedAccepted"`;
const caseRow = z.object({
  id: z.string(),
  kind: z.enum(['POST_SUBMISSION_FINANCIAL_CHANGE', 'CARRIER_COD_MISMATCH']),
  resultId: z.string().nullable(),
  shipmentId: z.string().nullable(),
  status: z.enum(['OPEN', 'RESOLVED']),
  named: z.string().nullable(),
  closedLive: z.string().nullable(),
  closedSent: z.string().nullable(),
  closedAccepted: z.string().nullable(),
});

const moneyRow = z.object({
  id: z.string(),
  place: z.enum(['CARRIER_ROW', 'PARCEL']),
  kind: z.enum(MONEY_EXCEPTIONS),
  status: z.enum(['OPEN', 'RESOLVED']),
  orderId: z.string(),
  resultId: z.string(),
  shipmentId: z.string().nullable(),
  carrierCode: z.string(),
  waybill: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()),
  codSent: z.string(),
  codAccepted: z.string().nullable(),
  openedAt: z.date(),
  closedAt: z.date().nullable(),
  closedBy: z.string().nullable(),
  reason: z.string().nullable(),
  closedLiveCod: z.string().nullable(),
  closedCodSent: z.string().nullable(),
  closedCodAccepted: z.string().nullable(),
  evidenceStorageKey: z.string().nullable(),
});
const X_COLUMNS = `x.detail, x.created_at AS "openedAt", x.resolved_at AS "closedAt", x.resolved_by AS "closedBy", x.resolution AS reason, x.closed_live_cod::text AS "closedLiveCod",
  x.closed_cod_sent::text AS "closedCodSent", x.closed_cod_accepted::text AS "closedCodAccepted", x.evidence_storage_key AS "evidenceStorageKey"`;
/** The exceptions about money of both homes. What migration 0070 merged is not one of them. */
const MONEY = `(
  SELECT x.id, 'PARCEL' AS place, x.kind, x.status, s.order_id AS "orderId", r.id AS "resultId", s.id AS "shipmentId", s.carrier_code AS "carrierCode", s.waybill,
         r.cod_sent::text AS "codSent", s.cod_amount::text AS "codAccepted", ${X_COLUMNS}
    FROM shipment_exceptions x JOIN shipments s ON s.tenant_id = x.tenant_id AND s.id = x.shipment_id ${ROW_OF_PARCEL}
   WHERE x.kind IN (${MONEY_EXCEPTIONS.map((k) => `'${k}'`).join(', ')})
  UNION ALL
  SELECT x.id, 'CARRIER_ROW', x.kind, x.status, x.order_id, r.id, NULL, r.carrier_code, r.waybill, r.cod_sent::text, r.cod_accepted::text, ${X_COLUMNS}
    FROM carrier_result_exceptions x JOIN carrier_batch_results r ON r.tenant_id = x.tenant_id AND r.id = x.result_id
   WHERE x.status <> 'MERGED') m`;

@Injectable()
export class PgCodExceptionRepository extends CodExceptionRepository {
  holdings(tx: Tx, orderId: string): Promise<CodHolding[]> {
    return queryMany(
      tx,
      holding,
      `SELECT * FROM (
         SELECT 'ROW' AS place, r.id AS "resultId", r.status AS "resultStatus", NULL::uuid AS "shipmentId", NULL AS "shipmentStatus", r.cod_sent::text AS sent, r.cod_accepted::text AS accepted
           FROM carrier_batch_results r WHERE r.order_id = $1 AND ${ROW_WITHOUT_PARCEL}
         UNION ALL
         SELECT 'PARCEL', r.id, r.status, s.id, s.status, r.cod_sent::text, s.cod_amount::text
           FROM shipments s ${ROW_OF_PARCEL}
          WHERE s.order_id = $1 AND s.status NOT IN ('CANCELLED', 'RETURNED') AND ${notSecondaryShipment('s')}) h
        ORDER BY place DESC, coalesce("shipmentId", "resultId")`,
      [orderId],
    );
  }

  async cases(tx: Tx, orderId: string): Promise<CodCase[]> {
    const rows = await queryMany(
      tx,
      caseRow,
      `SELECT * FROM (
         SELECT x.id, x.kind, NULL::uuid AS "resultId", x.shipment_id AS "shipmentId", ${CLOSING}
           FROM shipment_exceptions x JOIN shipments s ON s.tenant_id = x.tenant_id AND s.id = x.shipment_id
          WHERE s.order_id = $1 AND x.kind IN ('POST_SUBMISSION_FINANCIAL_CHANGE', 'CARRIER_COD_MISMATCH')
         UNION ALL
         SELECT x.id, x.kind, x.result_id, NULL, ${CLOSING} FROM carrier_result_exceptions x WHERE x.order_id = $1 AND x.status <> 'MERGED') c
        ORDER BY resolved_at DESC NULLS LAST, id`,
      [orderId],
    );
    return rows.map(({ status, closedLive, closedSent, closedAccepted, ...c }) => {
      if (status === 'OPEN') return { ...c, closing: null };
      if (closedSent === null) throw new Error(`exception ${c.id} was closed without its values`);
      return { ...c, closing: { live: closedLive, sent: closedSent, accepted: closedAccepted } };
    });
  }

  async open(tx: Tx, e: { tenantId: string; holding: CodHolding; orderId: string; detail: Record<string, unknown>; dedupeKey: string }): Promise<string | undefined> {
    const detail = JSON.stringify(e.detail);
    const opened =
      e.holding.shipmentId === null
        ? await queryOne(
            tx,
            id,
            `INSERT INTO carrier_result_exceptions (tenant_id, result_id, order_id, kind, detail, dedupe_key)
             VALUES ($1, $2, $3, 'POST_SUBMISSION_FINANCIAL_CHANGE', $4::jsonb, $5) ON CONFLICT DO NOTHING RETURNING id`,
            [e.tenantId, e.holding.resultId, e.orderId, detail, e.dedupeKey],
          )
        : await queryOne(
            tx,
            id,
            `INSERT INTO shipment_exceptions (tenant_id, shipment_id, kind, detail, dedupe_key)
             VALUES ($1, $2, 'POST_SUBMISSION_FINANCIAL_CHANGE', $3::jsonb, $4) ON CONFLICT DO NOTHING RETURNING id`,
            [e.tenantId, e.holding.shipmentId, detail, e.dedupeKey],
          );
    return opened?.id;
  }

  async rename(tx: Tx, c: CodCase, liveCod: string): Promise<boolean> {
    const r = await queryOne(
      tx,
      id,
      `UPDATE ${TABLE[c.shipmentId === null ? 'CARRIER_ROW' : 'PARCEL']} SET detail = detail || jsonb_build_object('liveFinalCod', $2::text)
        WHERE id = $1 AND status = 'OPEN' AND detail->>'liveFinalCod' IS DISTINCT FROM $2::text RETURNING id`,
      [c.id, liveCod],
    );
    return r !== undefined;
  }

  async ordersToSweep(tx: Tx, after: string | null, limit: number): Promise<string[]> {
    const rows = await queryMany(
      tx,
      z.object({ orderId: z.string() }),
      `SELECT "orderId" FROM (
         SELECT r.order_id AS "orderId" FROM carrier_batch_results r WHERE ${ROW_WITHOUT_PARCEL}
         UNION
         SELECT s.order_id FROM shipments s
          WHERE ${notSecondaryShipment('s')} AND (NOT (s.status = ANY($3::text[])) OR s.updated_at > now() - make_interval(days => $4))) o
        WHERE ($1::uuid IS NULL OR "orderId" > $1) ORDER BY "orderId" LIMIT $2`,
      [after, limit, TERMINAL, SWEPT_DAYS],
    );
    return rows.map((r) => r.orderId);
  }

  async list(tx: Tx, p: { status: 'OPEN' | 'RESOLVED'; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<MoneyExceptionRow>> {
    const rows = await queryMany(
      tx,
      moneyRow.extend({ keysetAt: z.string() }),
      `SELECT m.*, ${keysetAtSql('m."openedAt"')} AS "keysetAt" FROM ${MONEY}
        WHERE m.status = $1 AND ($2::timestamptz IS NULL OR (m."openedAt", m.id) > ($2::timestamptz, $3::uuid))
        ORDER BY m."openedAt", m.id LIMIT $4`,
      [p.status, p.after?.at ?? null, p.after?.id ?? null, p.limit + 1],
    );
    return toKeysetPage(rows, p.limit, ({ keysetAt: _k, ...r }) => r);
  }

  get(tx: Tx, exceptionId: string): Promise<MoneyExceptionRow | undefined> {
    return queryOne(tx, moneyRow, `SELECT m.* FROM ${MONEY} WHERE m.id = $1`, [exceptionId]);
  }

  async close(tx: Tx, x: { id: string; place: ExceptionHome; by: string; reason: string; amounts: CodAmounts; evidenceStorageKey: string }): Promise<boolean> {
    // clock_timestamp(): the closings of one order wait for each other, so this is their order. The start of the transactions is not.
    const r = await queryOne(
      tx,
      id,
      `UPDATE ${TABLE[x.place]} SET status = 'RESOLVED', resolution = $2, resolved_by = $3, resolved_at = clock_timestamp(),
              closed_live_cod = $4::numeric, closed_cod_sent = $5::numeric, closed_cod_accepted = $6::numeric, evidence_storage_key = $7
        WHERE id = $1 AND status = 'OPEN' RETURNING id`,
      [x.id, x.reason, x.by, x.amounts.live, x.amounts.sent, x.amounts.accepted, x.evidenceStorageKey],
    );
    return r !== undefined;
  }

  paymentReviews(tx: Tx, limit: number): Promise<{ orderId: string; paymentStatus: string }[]> {
    return queryMany(
      tx,
      z.object({ orderId: z.string(), paymentStatus: z.string() }),
      `SELECT p.order_id AS "orderId", p.payment_status AS "paymentStatus" FROM order_payment_summaries p
        WHERE p.payment_status = ANY($1::text[])
          AND (EXISTS (SELECT 1 FROM carrier_batch_results r WHERE r.tenant_id = p.tenant_id AND r.order_id = p.order_id AND ${ROW_WITHOUT_PARCEL})
               OR EXISTS (SELECT 1 FROM shipments s WHERE s.tenant_id = p.tenant_id AND s.order_id = p.order_id AND NOT (s.status = ANY($2::text[])) AND ${notSecondaryShipment('s')}))
        ORDER BY p.order_id LIMIT $3`,
      [PAYMENT_REVIEWS, TERMINAL, limit],
    );
  }
}
