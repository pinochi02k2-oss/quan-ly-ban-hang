import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { KeysetPage } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import { keysetAtSql, toKeysetPage } from '../../../shared/infrastructure/db/keyset';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { AWAITING_RECONCILIATION_STATUSES, ResolutionRepository, type AwaitingQuery, type AwaitingResultRow, type ReconciliationRequestRow } from '../application/resolution-ports';
import { OUTCOME_RESOLVER_ROLE, RESOLVER_BASE_ROLES, RESOLVER_CONFLICTING_ROLES } from '../domain/resolution';

const requestRow: z.ZodType<ReconciliationRequestRow> = z.object({
  id: z.string(),
  resultId: z.string(),
  requestedBy: z.string().nullable(),
  reason: z.string(),
  status: z.enum(['OPEN', 'RESOLVED']),
  createdAt: z.date(),
  resolvedAt: z.date().nullable(),
  resolvedBy: z.string().nullable(),
  resolutionId: z.string().nullable(),
});
const REQUEST = `SELECT id, result_id AS "resultId", requested_by AS "requestedBy", reason, status, created_at AS "createdAt",
  resolved_at AS "resolvedAt", resolved_by AS "resolvedBy", resolution_id AS "resolutionId" FROM carrier_reconciliation_requests`;

/** A membership holds one of the role codes in `$n`. */
export const holds = (codes: string) =>
  `EXISTS (SELECT 1 FROM tenant_member_roles mr JOIN roles ro ON ro.tenant_id = mr.tenant_id AND ro.id = mr.role_id WHERE mr.membership_id = m.id AND ro.code = ANY(${codes}))`;

/** The persons the separation of duties excludes for a row and request (0050 trigger, O-13, A-5); `result` and `request` are SQL expressions. */
const excluded = (result: string, request: string) => `
  SELECT r.created_by AS user_id FROM carrier_batch_results r WHERE r.id = ${result} AND r.created_by IS NOT NULL
  UNION SELECT q.requested_by FROM carrier_reconciliation_requests q WHERE q.id = ${request} AND q.requested_by IS NOT NULL
  UNION SELECT d.requested_by FROM carrier_dispatch_items i JOIN carrier_dispatches d ON d.tenant_id = i.tenant_id AND d.id = i.dispatch_id
         JOIN carrier_batch_results r ON r.tenant_id = i.tenant_id AND r.approval_item_id = i.approval_item_id WHERE r.id = ${result}`;

/**
 * O-17, O-25: a member other than `except` (SQL null: anyone) could resolve this row now. One expression for the single
 * row (`anotherEligibleResolver`) and the list (`awaitingPage`), so both read the same rule. `roles` are the parameters of
 * the resolver role, the base roles and the conflicting roles, in that order.
 */
const eligibleResolverExists = (result: string, request: string, except: string, roles: [string, string, string]) => `EXISTS (
         SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id
          WHERE m.tenant_id = app_current_tenant() AND m.status = 'active' AND u.status = 'active' AND u.totp_enabled AND (${except} IS NULL OR m.user_id <> ${except})
            AND ${holds(roles[0])} AND ${holds(roles[1])} AND NOT ${holds(roles[2])}
            AND NOT EXISTS (SELECT 1 FROM operator_assignments a WHERE a.operator_user_id = m.user_id AND a.status = 'active' AND (a.valid_until IS NULL OR a.valid_until > clock_timestamp()))
            AND m.user_id NOT IN (SELECT user_id FROM (${excluded(result, request)}) x WHERE user_id IS NOT NULL))`;

const RESOLVER_ROLE_PARAMS = () => [[OUTCOME_RESOLVER_ROLE], [...RESOLVER_BASE_ROLES], [...RESOLVER_CONFLICTING_ROLES]];

@Injectable()
export class PgResolutionRepository extends ResolutionRepository {
  getRequest(tx: Tx, id: string, lock = false): Promise<ReconciliationRequestRow | undefined> {
    return queryOne(tx, requestRow, `${REQUEST} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  openRequestOf(tx: Tx, resultId: string): Promise<ReconciliationRequestRow | undefined> {
    return queryOne(tx, requestRow, `${REQUEST} WHERE result_id = $1 AND status = 'OPEN'`, [resultId]);
  }

  async insertRequest(tx: Tx, r: { tenantId: string; resultId: string; requestedBy: string; reason: string }): Promise<string> {
    const row = await queryOne(tx, z.object({ id: z.string() }), 'INSERT INTO carrier_reconciliation_requests (tenant_id, result_id, requested_by, reason) VALUES ($1, $2, $3, $4) RETURNING id', [
      r.tenantId,
      r.resultId,
      r.requestedBy,
      r.reason,
    ]);
    if (!row) throw new Error('request insert returned no id');
    return row.id;
  }

  async sodRefusal(tx: Tx, resultId: string, requestId: string, userId: string): Promise<'CREATOR' | 'REQUESTER' | 'DISPATCH_REQUESTER' | null> {
    const r = await queryOne(
      tx,
      z.object({ creator: z.boolean(), requester: z.boolean(), dispatcher: z.boolean() }),
      `SELECT EXISTS (SELECT 1 FROM carrier_batch_results r WHERE r.id = $1 AND r.created_by = $3) AS creator,
              EXISTS (SELECT 1 FROM carrier_reconciliation_requests q WHERE q.id = $2 AND q.requested_by = $3) AS requester,
              EXISTS (SELECT 1 FROM carrier_dispatch_items i JOIN carrier_dispatches d ON d.tenant_id = i.tenant_id AND d.id = i.dispatch_id
                        JOIN carrier_batch_results r ON r.tenant_id = i.tenant_id AND r.approval_item_id = i.approval_item_id
                       WHERE r.id = $1 AND d.requested_by = $3) AS dispatcher`,
      [resultId, requestId, userId],
    );
    return r?.creator ? 'CREATOR' : r?.requester ? 'REQUESTER' : r?.dispatcher ? 'DISPATCH_REQUESTER' : null;
  }

  async anotherEligibleResolver(tx: Tx, resultId: string, requestId: string | null, exceptUserId: string | null): Promise<boolean> {
    const r = await queryOne(
      tx,
      z.object({ ok: z.boolean() }),
      `SELECT ${eligibleResolverExists('$1::uuid', '$2::uuid', '$3::uuid', ['$4::text[]', '$5::text[]', '$6::text[]'])} AS ok`,
      [resultId, requestId, exceptUserId, ...RESOLVER_ROLE_PARAMS()],
    );
    return r?.ok ?? false;
  }

  async insertResolution(
    tx: Tx,
    r: { tenantId: string; resultId: string; requestId: string; outcome: 'FOUND' | 'CONFIRMED_ABSENT'; waybill: string | null; codAccepted: string | null; reason: string; storageKey: string; sha256: string; resolvedBy: string; step: number },
  ): Promise<string> {
    const row = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO carrier_result_resolutions (tenant_id, result_id, request_id, outcome, waybill, cod_accepted, reason, evidence_storage_key, evidence_sha256, resolved_by, step_up_step)
       VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8, $9, $10, $11) RETURNING id`,
      [r.tenantId, r.resultId, r.requestId, r.outcome, r.waybill, r.codAccepted, r.reason, r.storageKey, r.sha256, r.resolvedBy, r.step],
    );
    if (!row) throw new Error('resolution insert returned no id');
    return row.id;
  }

  async closeRequest(tx: Tx, id: string, r: { resolvedBy: string; resolutionId: string }): Promise<void> {
    await execute(tx, "UPDATE carrier_reconciliation_requests SET status = 'RESOLVED', resolved_at = clock_timestamp(), resolved_by = $2, resolution_id = $3 WHERE id = $1 AND status = 'OPEN'", [
      id,
      r.resolvedBy,
      r.resolutionId,
    ]);
  }

  async applyResolution(
    tx: Tx,
    resultId: string,
    r: { resolutionId: string } & ({ outcome: 'FOUND'; waybill: string; codAccepted: string; exceptionCode: string | null } | { outcome: 'CONFIRMED_ABSENT'; at: Date }),
  ): Promise<boolean> {
    const n =
      r.outcome === 'FOUND'
        ? await execute(
            tx,
            `UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = $2, cod_accepted = $3::numeric, exception_code = $4, resolution_id = $5,
                    next_lookup_at = NULL, lookup_lease_until = NULL, updated_at = now()
              WHERE id = $1 AND status IN ('MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING')`,
            [resultId, r.waybill, r.codAccepted, r.exceptionCode, r.resolutionId],
          )
        : await execute(
            tx,
            `UPDATE carrier_batch_results SET status = 'FAILED_FINAL', absence_verified_at = coalesce(absence_verified_at, $2), resolution_id = $3,
                    next_lookup_at = NULL, lookup_lease_until = NULL, updated_at = now()
              WHERE id = $1 AND status = 'MANUAL_RECONCILIATION'`,
            [resultId, r.at, r.resolutionId],
          );
    return n === 1;
  }

  async awaitingPage(tx: Tx, q: AwaitingQuery): Promise<KeysetPage<AwaitingResultRow>> {
    const rows = await queryMany(
      tx,
      z.object({
        id: z.string(),
        orderId: z.string(),
        batchId: z.string(),
        versionId: z.string(),
        carrierCode: z.string(),
        source: z.enum(['API', 'MANUAL_IMPORT']),
        status: z.enum(AWAITING_RECONCILIATION_STATUSES),
        clientOrderCode: z.string(),
        isSimulated: z.boolean(),
        createdAt: z.date(),
        uncertainAt: z.date().nullable(),
        requestId: z.string().nullable(),
        requestedBy: z.string().nullable(),
        requestReason: z.string().nullable(),
        requestCreatedAt: z.date().nullable(),
        awaitingIndependentResolver: z.boolean(),
        keysetAt: z.string(),
      }),
      `SELECT * FROM (
         SELECT cbr.id, cbr.order_id AS "orderId", v.batch_id AS "batchId", cbr.version_id AS "versionId", cbr.carrier_code AS "carrierCode", cbr.source, cbr.status,
                cbr.client_order_code AS "clientOrderCode", cbr.is_simulated AS "isSimulated", cbr.created_at AS "createdAt", cbr.uncertain_at AS "uncertainAt",
                oq.id AS "requestId", oq.requested_by AS "requestedBy", oq.reason AS "requestReason", oq.created_at AS "requestCreatedAt",
                (cbr.status IN ('MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING')
                  AND NOT ${eligibleResolverExists('cbr.id', 'oq.id', 'NULL::uuid', ['$7::text[]', '$8::text[]', '$9::text[]'])}) AS "awaitingIndependentResolver",
                ${keysetAtSql('cbr.created_at')} AS "keysetAt"
           FROM carrier_batch_results cbr
           JOIN order_export_versions v ON v.tenant_id = cbr.tenant_id AND v.id = cbr.version_id
           LEFT JOIN carrier_reconciliation_requests oq ON oq.tenant_id = cbr.tenant_id AND oq.result_id = cbr.id AND oq.status = 'OPEN'
          WHERE cbr.status = ANY($1::text[])
            AND ($2::text IS NULL OR cbr.carrier_code = $2)
            AND ($3::boolean IS NULL OR (oq.id IS NOT NULL) = $3)
            AND ($5::timestamptz IS NULL OR (cbr.created_at, cbr.id) > ($5::timestamptz, $6::uuid))
       ) s
       WHERE ($4::boolean IS NULL OR s."awaitingIndependentResolver" = $4)
       ORDER BY s."createdAt", s.id
       LIMIT $10`,
      [q.statuses, q.carrierCode, q.hasOpenRequest, q.awaitingIndependentResolver, q.after?.at ?? null, q.after?.id ?? null, ...RESOLVER_ROLE_PARAMS(), q.limit + 1],
    );
    return toKeysetPage(rows, q.limit, ({ keysetAt: _k, ...r }) => r);
  }
}
