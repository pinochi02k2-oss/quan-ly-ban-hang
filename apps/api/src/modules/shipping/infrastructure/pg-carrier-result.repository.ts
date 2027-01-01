import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { CarrierResultRepository, ChangeRequestOpenError, OrderAlreadySubmittedError, OrderHoldOpenError, type CarrierResultRow, type KeptWaybill, type RecordOutcome } from '../application/ports';
import type { NoLookup } from '../domain/lookup-schedule';

/** How long a REQUESTING row is protected from a concurrent reconciliation (one carrier call's worth). */
const LEASE = "interval '2 minutes'";

/** The partial unique index of migration 0041 (ADR-016 D2.2): one live submission per order. */
const ONE_LIVE_PER_ORDER = 'carrier_batch_results_one_live_per_order';

/** A unique violation on that index, and nothing else (other unique keys keep their own meaning). */
function isOneLivePerOrder(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === '23505' && 'constraint' in err && err.constraint === ONE_LIVE_PER_ORDER;
}

/**
 * The trigger that lets no carrier row be created or restarted, by the rule that its message begins with: the hold of the order is OPEN
 * (HD-3, 0052), its late waybill was kept (K-2, 0055), or a request to change it is open (B-8, 0065).
 */
function refusedBy(err: unknown, rule: 'HD-3' | 'K-2' | 'B-8'): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === '23000' && 'message' in err && typeof err.message === 'string' && err.message.startsWith(`${rule}:`);
}

/** Runs an insert and turns a refusal of the one-live-per-order index or of that trigger into its error. */
async function guardOneLive<T>(orderId: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (isOneLivePerOrder(err) || refusedBy(err, 'K-2')) throw new OrderAlreadySubmittedError(orderId);
    if (refusedBy(err, 'HD-3')) throw new OrderHoldOpenError(orderId);
    if (refusedBy(err, 'B-8')) throw new ChangeRequestOpenError(orderId);
    throw err;
  }
}

const row: z.ZodType<CarrierResultRow> = z.object({
  id: z.string(),
  approvalItemId: z.string(),
  decisionId: z.string(),
  versionId: z.string(),
  exportItemId: z.string(),
  orderId: z.string(),
  shippingAccountId: z.string().nullable(),
  carrierCode: z.string(),
  source: z.enum(['API', 'MANUAL_IMPORT']),
  isSimulated: z.boolean(),
  clientOrderCode: z.string(),
  status: z.enum(['REQUESTING', 'SUCCEEDED', 'FAILED_RETRYABLE', 'FAILED_FINAL', 'UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING']),
  codSent: z.string(),
  codAccepted: z.string().nullable(),
  waybill: z.string().nullable(),
  lastErrorCode: z.string().nullable(),
  exceptionCode: z.string().nullable(),
  attempts: z.number().int(),
  leaseActive: z.boolean(),
  uncertainAt: z.date().nullable(),
  absenceVerifiedAt: z.date().nullable(),
  duplicateCodeSeenAt: z.date().nullable(),
  lastSentAt: z.date().nullable(),
  lookupsSinceSend: z.number().int(),
  nextLookupAt: z.date().nullable(),
  lookupLeaseUntil: z.date().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
});
const SELECT = `SELECT id, approval_item_id AS "approvalItemId", decision_id AS "decisionId", version_id AS "versionId", export_item_id AS "exportItemId", order_id AS "orderId",
  shipping_account_id AS "shippingAccountId", carrier_code AS "carrierCode", source, is_simulated AS "isSimulated", client_order_code AS "clientOrderCode", status, cod_sent::text AS "codSent",
  cod_accepted::text AS "codAccepted", waybill, last_error_code AS "lastErrorCode", exception_code AS "exceptionCode", attempts,
  coalesce(lease_until > clock_timestamp(), false) AS "leaseActive", uncertain_at AS "uncertainAt", absence_verified_at AS "absenceVerifiedAt", duplicate_code_seen_at AS "duplicateCodeSeenAt", last_sent_at AS "lastSentAt", lookups_since_send AS "lookupsSinceSend", next_lookup_at AS "nextLookupAt", lookup_lease_until AS "lookupLeaseUntil", created_at AS "createdAt", updated_at AS "updatedAt" FROM carrier_batch_results`;

@Injectable()
export class PgCarrierResultRepository extends CarrierResultRepository {
  forExportItem(tx: Tx, exportItemId: string, lock = false): Promise<CarrierResultRow | undefined> {
    return queryOne(tx, row, `${SELECT} WHERE export_item_id = $1${lock ? ' FOR UPDATE' : ''}`, [exportItemId]);
  }

  liveForOrder(tx: Tx, orderId: string, exceptExportItemId?: string): Promise<CarrierResultRow | undefined> {
    return queryOne(tx, row, `${SELECT} WHERE order_id = $1 AND export_item_id IS DISTINCT FROM $2 AND status <> 'FAILED_FINAL' LIMIT 1`, [orderId, exceptExportItemId ?? null]);
  }

  adoptionOfOrder(tx: Tx, orderId: string): Promise<KeptWaybill | undefined> {
    return queryOne(
      tx,
      z.object({ id: z.string(), exportItemId: z.string(), carrierCode: z.string(), waybill: z.string(), codSent: z.string() }),
      'SELECT id, export_item_id AS "exportItemId", carrier_code AS "carrierCode", waybill, cod_sent::text AS "codSent" FROM late_waybill_adoptions WHERE order_id = $1',
      [orderId],
    );
  }

  openChangeRequest(tx: Tx, orderId: string): Promise<{ id: string } | undefined> {
    return queryOne(tx, z.object({ id: z.string() }), "SELECT id FROM order_change_requests WHERE order_id = $1 AND status IN ('REQUESTED', 'APPROVED')", [orderId]);
  }

  forOrderLocked(tx: Tx, orderId: string): Promise<CarrierResultRow[]> {
    return queryMany(tx, row, `${SELECT} WHERE order_id = $1 ORDER BY id FOR UPDATE`, [orderId]);
  }

  get(tx: Tx, id: string, lock = false): Promise<CarrierResultRow | undefined> {
    return queryOne(tx, row, `${SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  async insertRequesting(
    tx: Tx,
    r: Pick<CarrierResultRow, 'approvalItemId' | 'decisionId' | 'versionId' | 'exportItemId' | 'orderId' | 'clientOrderCode' | 'codSent'> & { shippingAccountId: string; carrierCode: string; tenantId: string; isSimulated: boolean; createdBy: string | null },
  ): Promise<string> {
    const res = await guardOneLive(r.orderId, () => queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code,
                                          status, cod_sent, lease_until, is_simulated, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'REQUESTING', $10::numeric, clock_timestamp() + ${LEASE}, $11, $12) RETURNING id`,
      [r.tenantId, r.approvalItemId, r.decisionId, r.versionId, r.exportItemId, r.orderId, r.shippingAccountId, r.carrierCode, r.clientOrderCode, r.codSent, r.isSimulated, r.createdBy],
    ));
    if (!res) throw new Error('carrier result insert returned no id');
    return res.id;
  }

  async insertImported(
    tx: Tx,
    r: Pick<CarrierResultRow, 'approvalItemId' | 'decisionId' | 'versionId' | 'exportItemId' | 'orderId' | 'carrierCode' | 'clientOrderCode' | 'codSent'> & { tenantId: string; waybill: string; codAccepted: string; exceptionCode: string | null; isSimulated: boolean; createdBy: string },
  ): Promise<string> {
    const res = await guardOneLive(r.orderId, () => queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code,
                                          status, cod_sent, cod_accepted, waybill, exception_code, source, is_simulated, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, $8, 'SUCCEEDED', $9::numeric, $10::numeric, $11, $12, 'MANUAL_IMPORT', $13, $14) RETURNING id`,
      [r.tenantId, r.approvalItemId, r.decisionId, r.versionId, r.exportItemId, r.orderId, r.carrierCode, r.clientOrderCode, r.codSent, r.codAccepted, r.waybill, r.exceptionCode, r.isSimulated, r.createdBy],
    ));
    if (!res) throw new Error('imported result insert returned no id');
    return res.id;
  }

  async insertPlaceholder(
    tx: Tx,
    r: Pick<CarrierResultRow, 'approvalItemId' | 'decisionId' | 'versionId' | 'exportItemId' | 'orderId' | 'carrierCode' | 'clientOrderCode' | 'codSent'> & { tenantId: string; isSimulated: boolean; createdBy: string },
  ): Promise<string> {
    const res = await guardOneLive(r.orderId, () => queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code,
                                          status, cod_sent, source, is_simulated, created_by, uncertain_at)
       VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, $8, 'MANUAL_SUBMITTING', $9::numeric, 'MANUAL_IMPORT', $10, $11, clock_timestamp()) RETURNING id`,
      [r.tenantId, r.approvalItemId, r.decisionId, r.versionId, r.exportItemId, r.orderId, r.carrierCode, r.clientOrderCode, r.codSent, r.isSimulated, r.createdBy],
    ));
    if (!res) throw new Error('placeholder insert returned no id');
    return res.id;
  }

  placeholdersForVersion(tx: Tx, versionId: string): Promise<CarrierResultRow[]> {
    return queryMany(tx, row, `${SELECT} WHERE version_id = $1 AND status = 'MANUAL_SUBMITTING' ORDER BY id FOR UPDATE`, [versionId]);
  }

  async completePlaceholder(tx: Tx, id: string, r: { waybill: string; codAccepted: string; exceptionCode: string | null; importId: string }): Promise<boolean> {
    return (
      (await execute(
        tx,
        `UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = $2, cod_accepted = $3::numeric, exception_code = $4, completed_import_id = $5, updated_at = now()
          WHERE id = $1 AND status = 'MANUAL_SUBMITTING'`,
        [id, r.waybill, r.codAccepted, r.exceptionCode, r.importId],
      )) === 1
    );
  }

  async waybillInUse(tx: Tx, carrierCode: string, waybill: string): Promise<boolean> {
    return (await queryOne(tx, z.object({ ok: z.boolean() }), `SELECT EXISTS (SELECT 1 FROM carrier_batch_results WHERE carrier_code = $1 AND waybill = $2)
           OR EXISTS (SELECT 1 FROM late_waybill_adoptions WHERE carrier_code = $1 AND waybill = $2) AS ok`, [carrierCode, waybill]))?.ok ?? false;
  }

  async restart(tx: Tx, id: string): Promise<void> {
    await execute(tx, `UPDATE carrier_batch_results SET status = 'REQUESTING', attempts = attempts + 1, lease_until = clock_timestamp() + ${LEASE}, updated_at = now() WHERE id = $1 AND status = 'FAILED_RETRYABLE'`, [id]);
  }

  async lease(tx: Tx, id: string): Promise<void> {
    await execute(tx, `UPDATE carrier_batch_results SET lease_until = clock_timestamp() + ${LEASE}, updated_at = now() WHERE id = $1`, [id]);
  }

  async record(tx: Tx, id: string, r: RecordOutcome): Promise<void> {
    await execute(
      tx,
      `UPDATE carrier_batch_results SET status = $2, waybill = coalesce($3, waybill), cod_accepted = coalesce($4::numeric, cod_accepted),
              last_error_code = $5, exception_code = coalesce($6, exception_code), lease_until = NULL, updated_at = now(),
              uncertain_at = CASE WHEN $7 THEN coalesce(uncertain_at, $10) ELSE uncertain_at END,
              absence_verified_at = CASE WHEN $8 THEN coalesce(absence_verified_at, $10) ELSE absence_verified_at END,
              duplicate_code_seen_at = CASE WHEN $9 THEN coalesce(duplicate_code_seen_at, $10) ELSE duplicate_code_seen_at END,
              lookups_since_send = lookups_since_send + CASE WHEN $11 THEN 1 ELSE 0 END,
              next_lookup_at = $12, lookup_lease_until = NULL
        WHERE id = $1`,
      [
        id,
        r.status,
        r.waybill ?? null,
        r.codAccepted ?? null,
        r.errorCode ?? null,
        r.exceptionCode ?? null,
        r.uncertain === true,
        r.absenceVerified === true,
        r.duplicateSeen === true,
        r.at,
        r.lookup === true,
        r.status === 'UNKNOWN_NEEDS_RECONCILIATION' ? (r.nextLookupAt ?? null) : null,
      ],
    );
  }

  async markUncertain(tx: Tx, id: string, at: Date): Promise<void> {
    await execute(tx, 'UPDATE carrier_batch_results SET uncertain_at = $2 WHERE id = $1 AND uncertain_at IS NULL', [id, at]);
  }

  async markSent(tx: Tx, id: string, at: Date): Promise<void> {
    await execute(tx, 'UPDATE carrier_batch_results SET last_sent_at = $2, lookups_since_send = 0, next_lookup_at = NULL WHERE id = $1', [id, at]);
  }

  async claimDueLookups(tx: Tx, now: Date, leaseUntil: Date, limit: number): Promise<string[]> {
    // Rows written before 11.B.8b have no schedule yet: they are due at once.
    const rows = await queryMany(
      tx,
      z.object({ id: z.string() }),
      `UPDATE carrier_batch_results SET lookup_lease_until = $2
        WHERE id IN (SELECT id FROM carrier_batch_results
                      WHERE status = 'UNKNOWN_NEEDS_RECONCILIATION' AND (next_lookup_at IS NULL OR next_lookup_at <= $1)
                        AND (lookup_lease_until IS NULL OR lookup_lease_until <= $1)
                      ORDER BY next_lookup_at NULLS FIRST, id LIMIT $3 FOR UPDATE SKIP LOCKED)
        RETURNING id`,
      [now, leaseUntil, limit],
    );
    return rows.map((r) => r.id);
  }

  async openReconciliationRequest(tx: Tx, r: { tenantId: string; resultId: string; requestedBy: string | null; reason: string }): Promise<boolean> {
    const n = await execute(
      tx,
      `INSERT INTO carrier_reconciliation_requests (tenant_id, result_id, requested_by, reason) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, result_id) WHERE status = 'OPEN' DO NOTHING`,
      [r.tenantId, r.resultId, r.requestedBy, r.reason.slice(0, 500)],
    );
    return n === 1;
  }

  async deferLookup(tx: Tx, id: string, d: { until: Date; cause: NoLookup; at: Date }): Promise<void> {
    // A row from before 0046 has no uncertain_at; without one its 24 hours would never begin.
    await execute(
      tx,
      `UPDATE carrier_batch_results SET next_lookup_at = $2, lookup_lease_until = NULL, last_error_code = $3, uncertain_at = coalesce(uncertain_at, $4), updated_at = now()
        WHERE id = $1 AND status = 'UNKNOWN_NEEDS_RECONCILIATION'`,
      [id, d.until, d.cause, d.at],
    );
  }

  listForVersion(tx: Tx, versionId: string): Promise<CarrierResultRow[]> {
    return queryMany(tx, row, `${SELECT} WHERE version_id = $1 ORDER BY created_at, id`, [versionId]);
  }
}
