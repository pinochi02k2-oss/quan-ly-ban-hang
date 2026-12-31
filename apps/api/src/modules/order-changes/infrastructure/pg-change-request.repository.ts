import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import { keysetAtSql, toKeysetPage } from '../../../shared/infrastructure/db/keyset';
import { parcelAtCarrier } from '../../../shared/infrastructure/db/secondary-shipment';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { ChangeRequestRepository, type ChangeRequestRow, type NewChangeRequest, type NewOutcome, type OutcomeRow, type PortalPart, type WorkList } from '../application/ports';
import { PARCEL_ENDS, type ParcelEnd } from '../domain/cancellation';
import { PARCEL_STATES, PARTS, type Outcome, type ParcelRef } from '../domain/change';

const part = z.enum(PARTS);
const outcome = z.enum(['SUCCEEDED', 'FAILED', 'UNKNOWN']);
const parcelEnd = z.enum(PARCEL_ENDS).nullable();
const requestRow = z.object({
  id: z.string(),
  orderId: z.string(),
  kind: z.enum(['CHANGE', 'CANCEL_AFTER_SUBMISSION']),
  status: z.enum(['REQUESTED', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'APPLIED', 'FAILED']),
  orderVersion: z.number().int(),
  exportItemId: z.string(),
  resultId: z.string().nullable(),
  adoptionId: z.string().nullable(),
  carrierCode: z.string(),
  waybill: z.string().nullable(),
  codSent: z.string(),
  parcelState: z.enum(PARCEL_STATES),
  parcelTracked: z.boolean(),
  noPickupStated: z.boolean(),
  parts: z.array(part),
  undoParts: z.array(part),
  before: z.unknown(),
  beforeEnc: z.string().nullable(),
  proposed: z.unknown(),
  proposedEnc: z.string().nullable(),
  erased: z.boolean(),
  reason: z.string(),
  requestedBy: z.string(),
  requestedAt: z.date(),
  decidedBy: z.string().nullable(),
  decidedAt: z.date().nullable(),
  decisionNote: z.string().nullable(),
  withdrawnBy: z.string().nullable(),
  withdrawnAt: z.date().nullable(),
  withdrawReason: z.string().nullable(),
  appliedAt: z.date().nullable(),
  codAfter: z.string().nullable(),
}) satisfies z.ZodType<ChangeRequestRow>;
const COLUMNS = `q.id, q.order_id AS "orderId", q.kind, q.status, q.order_version AS "orderVersion", q.export_item_id AS "exportItemId", q.carrier_result_id AS "resultId", q.adoption_id AS "adoptionId",
  q.carrier_code AS "carrierCode", q.waybill, q.cod_sent::text AS "codSent", q.parcel_state AS "parcelState", q.parcel_tracked AS "parcelTracked", q.no_pickup_stated AS "noPickupStated",
  q.parts, q.undo_parts AS "undoParts", q.before, q.before_enc AS "beforeEnc", q.proposed, q.proposed_enc AS "proposedEnc", q.redacted_at IS NOT NULL AS erased, q.reason, q.requested_by AS "requestedBy", q.requested_at AS "requestedAt",
  q.decided_by AS "decidedBy", q.decided_at AS "decidedAt", q.decision_note AS "decisionNote", q.withdrawn_by AS "withdrawnBy", q.withdrawn_at AS "withdrawnAt", q.withdraw_reason AS "withdrawReason",
  q.applied_at AS "appliedAt", q.cod_after::text AS "codAfter"`;

/**
 * The parts of the applied changes `q` that a parcel does not have in its content: the parcel that counts now (the kept late waybill, or
 * else the row that succeeded), the latest outcome for it, and whether somebody still has to do something on the portal of the carrier.
 * Nothing is to do for a part that the carrier has changed, that a later request undid or changed again, or whose parcel ended elsewhere;
 * nor once the buyer was erased: the order cannot be changed any more, and nobody can read what the portal should say.
 */
const PORTAL = `
  FROM order_change_requests q
  CROSS JOIN LATERAL unnest(q.parts) WITH ORDINALITY AS p (part, position)
  JOIN LATERAL (
    SELECT NULL::uuid AS result_id, a.id AS adoption_id, a.export_item_id FROM late_waybill_adoptions a WHERE a.order_id = q.order_id
    UNION ALL
    SELECT r.id, NULL, r.export_item_id FROM carrier_batch_results r
     WHERE r.order_id = q.order_id AND r.status = 'SUCCEEDED' AND NOT EXISTS (SELECT 1 FROM late_waybill_adoptions a WHERE a.order_id = q.order_id)
  ) c ON true
  JOIN order_export_items i ON i.id = c.export_item_id AND i.order_version < q.applied_content_version
  LEFT JOIN shipments s ON s.order_id = q.order_id AND (s.result_id = c.result_id OR s.adoption_id = c.adoption_id)
  LEFT JOIN LATERAL (
    SELECT e.outcome, e.reason_code, e.cod_on_portal, e.created_at FROM order_change_request_events e
     WHERE e.request_id = q.id AND e.part = p.part AND e.carrier_result_id IS NOT DISTINCT FROM c.result_id AND e.adoption_id IS NOT DISTINCT FROM c.adoption_id
     ORDER BY e.seq DESC LIMIT 1
  ) e ON true
  CROSS JOIN LATERAL (
    SELECT q.redacted_at IS NULL AND e.outcome IS DISTINCT FROM 'SUCCEEDED' AND coalesce(s.status NOT IN ('RETURNED', 'CANCELLED'), true)
       AND NOT EXISTS (SELECT 1 FROM order_change_requests later
                        WHERE later.order_id = q.order_id AND later.applied_content_version > q.applied_content_version AND p.part = ANY (later.parts || later.undo_parts)) AS to_do
  ) d`;

const AT_CARRIER = parcelAtCarrier('q.order_id');
const APPROVED_CANCELLATION = "q.kind = 'CANCEL_AFTER_SUBMISSION' AND q.status = 'APPROVED'";
const IN_LIST: Record<WorkList, string> = {
  to_decide: "q.status = 'REQUESTED'",
  on_portal: `(q.status = 'APPLIED' AND q.id IN (SELECT q.id ${PORTAL} WHERE q.status = 'APPLIED' AND d.to_do) OR ${APPROVED_CANCELLATION} AND ${AT_CARRIER})`,
  to_finish: `${APPROVED_CANCELLATION} AND NOT ${AT_CARRIER}`,
};

@Injectable()
export class PgChangeRequestRepository extends ChangeRequestRepository {
  get(tx: Tx, id: string, lock = false): Promise<ChangeRequestRow | undefined> {
    return queryOne(tx, requestRow, `SELECT ${COLUMNS} FROM order_change_requests q WHERE q.id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  openOf(tx: Tx, orderId: string): Promise<ChangeRequestRow | undefined> {
    return queryOne(tx, requestRow, `SELECT ${COLUMNS} FROM order_change_requests q WHERE q.order_id = $1 AND q.status IN ('REQUESTED', 'APPROVED')`, [orderId]);
  }

  ofOrder(tx: Tx, orderId: string): Promise<ChangeRequestRow[]> {
    return queryMany(tx, requestRow, `SELECT ${COLUMNS} FROM order_change_requests q WHERE q.order_id = $1 ORDER BY q.requested_at DESC, q.id DESC`, [orderId]);
  }

  async page(tx: Tx, list: WorkList, after: KeysetPosition | null, limit: number): Promise<KeysetPage<ChangeRequestRow>> {
    const rows = await queryMany(
      tx,
      requestRow.extend({ keysetAt: z.string() }),
      `SELECT ${COLUMNS}, ${keysetAtSql('q.requested_at')} AS "keysetAt" FROM order_change_requests q
        WHERE ${IN_LIST[list]} AND ($1::timestamptz IS NULL OR (q.requested_at, q.id) > ($1::timestamptz, $2::uuid))
        ORDER BY q.requested_at, q.id LIMIT $3`,
      [after?.at ?? null, after?.id ?? null, limit + 1],
    );
    return toKeysetPage(rows, limit, ({ keysetAt: _keysetAt, ...r }) => r);
  }

  appliedSince(tx: Tx, orderId: string, contentVersion: number): Promise<ChangeRequestRow[]> {
    return queryMany(tx, requestRow, `SELECT ${COLUMNS} FROM order_change_requests q WHERE q.order_id = $1 AND q.applied_content_version > $2 ORDER BY q.applied_content_version`, [orderId, contentVersion]);
  }

  async portalOf(tx: Tx, ids: readonly string[]): Promise<Map<string, PortalPart[]>> {
    if (ids.length === 0) return new Map();
    const rows = await queryMany(
      tx,
      z.object({ requestId: z.string(), part, outcome: outcome.nullable(), reason: z.string().nullable(), codOnPortal: z.string().nullable(), recordedAt: z.date().nullable(), toDo: z.boolean() }),
      `SELECT q.id AS "requestId", p.part, e.outcome, e.reason_code AS reason, e.cod_on_portal::text AS "codOnPortal", e.created_at AS "recordedAt", d.to_do AS "toDo" ${PORTAL}
        WHERE q.id = ANY ($1::uuid[]) AND q.status = 'APPLIED' ORDER BY q.id, p.position`,
      [[...ids]],
    );
    return new Map([...Map.groupBy(rows, (r) => r.requestId)].map(([id, of]) => [id, of.map(({ requestId: _requestId, ...p }) => p)]));
  }

  outcomesOf(tx: Tx, id: string): Promise<OutcomeRow[]> {
    return queryMany(
      tx,
      z.object({
        id: z.string(),
        part: part.nullable(),
        outcome,
        reason: z.string().nullable(),
        codOnPortal: z.string().nullable(),
        parcelEnd,
        hasEvidence: z.boolean(),
        note: z.string().nullable(),
        recordedBy: z.string().nullable(),
        recordedAt: z.date(),
      }),
      `SELECT id, part, outcome, reason_code AS reason, cod_on_portal::text AS "codOnPortal", parcel_end AS "parcelEnd", evidence_storage_key IS NOT NULL AS "hasEvidence", note, recorded_by AS "recordedBy", created_at AS "recordedAt"
         FROM order_change_request_events WHERE request_id = $1 ORDER BY seq`,
      [id],
    );
  }

  lastOutcome(tx: Tx, id: string, parcel: ParcelRef): Promise<{ outcome: Outcome; parcelEnd: ParcelEnd | null } | undefined> {
    return queryOne(
      tx,
      z.object({ outcome, parcelEnd }),
      'SELECT outcome, parcel_end AS "parcelEnd" FROM order_change_request_events WHERE request_id = $1 AND (carrier_result_id = $2 OR adoption_id = $3) ORDER BY seq DESC LIMIT 1',
      [id, parcel.resultId, parcel.adoptionId],
    );
  }

  evidenceOf(tx: Tx, id: string, outcomeId: string): Promise<{ storageKey: string; sha256: string } | undefined> {
    return queryOne(
      tx,
      z.object({ storageKey: z.string(), sha256: z.string() }),
      'SELECT evidence_storage_key AS "storageKey", evidence_sha256 AS sha256 FROM order_change_request_events WHERE request_id = $1 AND id = $2 AND evidence_storage_key IS NOT NULL',
      [id, outcomeId],
    );
  }

  async insert(tx: Tx, r: NewChangeRequest): Promise<string> {
    const { before, proposed, beforeEnc, proposedEnc } = r.content ? { ...r.content, before: JSON.stringify(r.content.before), proposed: JSON.stringify(r.content.proposed) } : { before: null, proposed: null, beforeEnc: null, proposedEnc: null };
    const made = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO order_change_requests (tenant_id, order_id, kind, order_version, export_item_id, item_hash, carrier_result_id, adoption_id, carrier_code, waybill, cod_sent,
                                          parcel_state, parcel_tracked, no_pickup_stated, parts, undo_parts, before, before_enc, proposed, proposed_enc, reason, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::numeric, $12, $13, $14, $15, $16, $17::jsonb, $18, $19::jsonb, $20, $21, $22) RETURNING id`,
      [
        r.tenantId, r.orderId, r.kind, r.orderVersion, r.exportItemId, r.itemHash, r.resultId, r.adoptionId, r.carrierCode, r.waybill, r.codSent,
        r.parcelState, r.parcelTracked, r.noPickupStated, r.parts, r.undoParts, before, beforeEnc, proposed, proposedEnc, r.reason, r.requestedBy,
      ],
    );
    if (!made) throw new Error('change request insert returned no id');
    return made.id;
  }

  decide(tx: Tx, id: string, p: { status: 'APPROVED' | 'REJECTED'; by: string; note: string | null }): Promise<void> {
    return this.write(tx, 'UPDATE order_change_requests SET status = $2, decided_by = $3, decided_at = clock_timestamp(), decision_note = $4 WHERE id = $1', [id, p.status, p.by, p.note]);
  }

  markApplied(tx: Tx, id: string, content: { contentVersion: number; codAfter: string } | null): Promise<void> {
    return this.write(tx, "UPDATE order_change_requests SET status = 'APPLIED', applied_at = clock_timestamp(), applied_content_version = $2, cod_after = $3::numeric WHERE id = $1", [id, content?.contentVersion ?? null, content?.codAfter ?? null]);
  }

  markFailed(tx: Tx, id: string): Promise<void> {
    return this.write(tx, "UPDATE order_change_requests SET status = 'FAILED' WHERE id = $1", [id]);
  }

  withdraw(tx: Tx, id: string, p: { by: string; reason: string }): Promise<void> {
    return this.write(tx, "UPDATE order_change_requests SET status = 'WITHDRAWN', withdrawn_by = $2, withdrawn_at = clock_timestamp(), withdraw_reason = $3 WHERE id = $1", [id, p.by, p.reason]);
  }

  async addOutcome(tx: Tx, o: NewOutcome): Promise<void> {
    await this.write(
      tx,
      `INSERT INTO order_change_request_events (tenant_id, request_id, seq, order_id, carrier_result_id, adoption_id, part, outcome, reason_code, cod_on_portal, note, recorded_by, id, parcel_end,
                                                evidence_storage_key, evidence_sha256, shipment_event_id)
       SELECT $1, $2, coalesce(max(e.seq), 0) + 1, $3, $4, $5, $6, $7, $8, $9::numeric, $10, $11, coalesce($12, gen_random_uuid()), $13, $14, $15, $16 FROM order_change_request_events e WHERE e.request_id = $2`,
      [
        o.tenantId, o.requestId, o.orderId, o.resultId, o.adoptionId, o.part ?? null, o.outcome, o.reason ?? null, o.codOnPortal ?? null, o.note ?? null, 'recordedBy' in o.source ? o.source.recordedBy : null, o.id ?? null, o.parcelEnd ?? null,
        o.evidence?.storageKey ?? null, o.evidence?.sha256 ?? null, 'shipmentEventId' in o.source ? o.source.shipmentEventId : null,
      ],
    );
    await this.write(
      tx,
      `UPDATE order_change_requests q SET carrier_portal_outcome = e.outcome, carrier_portal_recorded_by = e.recorded_by, carrier_portal_recorded_at = e.created_at
         FROM (SELECT outcome, recorded_by, created_at FROM order_change_request_events WHERE request_id = $1 ORDER BY seq DESC LIMIT 1) e WHERE q.id = $1`,
      [o.requestId],
    );
  }

  /** One row, which the caller has locked or is the first to write. */
  private async write(tx: Tx, text: string, params: unknown[]): Promise<void> {
    if ((await execute(tx, text, params)) !== 1) throw new Error('a write to a change request matched no row');
  }
}
