import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { ApprovalRepository, type ApprovalDecisionRow, type ApprovalItemRow, type ApprovalRequestRow, type NewDecision, type SubmissionFacts } from '../application/approval-ports';

const requestRow: z.ZodType<ApprovalRequestRow> = z.object({
  id: z.string(),
  batchId: z.string(),
  versionId: z.string(),
  status: z.enum(['OPEN', 'DECIDED', 'CLOSED']),
  closeReason: z.string().nullable(),
  createdAt: z.date(),
  closedAt: z.date().nullable(),
});
const decisionRow: z.ZodType<ApprovalDecisionRow> = z.object({
  id: z.string(),
  requestId: z.string(),
  exportBatchId: z.string(),
  exportVersionId: z.string(),
  versionNo: z.number().int(),
  decision: z.enum(['APPROVE_ALL', 'APPROVE_SELECTED', 'REJECT_VERSION']),
  resultingStatus: z.enum(['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED']),
  reason: z.string().nullable(),
  approvedBy: z.string(),
  actorKind: z.enum(['shop_user', 'operator']),
  operatorAssignmentId: z.string().nullable(),
  sodWaived: z.boolean(),
  approvedAt: z.date(),
  contentHashSeen: z.string(),
  financialSnapshot: z.record(z.string(), z.unknown()),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  sessionId: z.string().nullable(),
  idempotencyKey: z.string(),
  effectiveState: z.enum(['EFFECTIVE', 'INVALIDATED']),
  invalidatedAt: z.date().nullable(),
  invalidationCause: z.string().nullable(),
});
const itemRow: z.ZodType<ApprovalItemRow> = z.object({ id: z.string(), exportItemId: z.string(), orderId: z.string(), outcome: z.enum(['APPROVED', 'REJECTED']), reason: z.string().nullable() });
const idRow = z.object({ id: z.string() });

const REQUEST_SELECT = `SELECT id, batch_id AS "batchId", version_id AS "versionId", status, close_reason AS "closeReason", created_at AS "createdAt", closed_at AS "closedAt" FROM order_approval_requests`;

@Injectable()
export class PgApprovalRepository extends ApprovalRepository {
  async openRequest(tx: Tx, p: { tenantId: string; batchId: string; versionId: string }): Promise<string | undefined> {
    return (
      await queryOne(tx, idRow, 'INSERT INTO order_approval_requests (tenant_id, batch_id, version_id) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, version_id) DO NOTHING RETURNING id', [
        p.tenantId,
        p.batchId,
        p.versionId,
      ])
    )?.id;
  }

  requestForVersion(tx: Tx, versionId: string, lock = false): Promise<ApprovalRequestRow | undefined> {
    return queryOne(tx, requestRow, `${REQUEST_SELECT} WHERE version_id = $1${lock ? ' FOR UPDATE' : ''}`, [versionId]);
  }

  async closeRequest(tx: Tx, id: string, status: 'DECIDED' | 'CLOSED', reason: string | null): Promise<void> {
    await execute(tx, "UPDATE order_approval_requests SET status = $2, close_reason = $3, closed_at = now() WHERE id = $1 AND status = 'OPEN'", [id, status, reason?.slice(0, 500) ?? null]);
  }

  async insertDecision(tx: Tx, d: NewDecision): Promise<string> {
    const r = await queryOne(
      tx,
      idRow,
      `INSERT INTO approval_decisions (tenant_id, request_id, export_batch_id, export_version_id, version_no, decision, resulting_status, reason, approved_by, actor_kind,
                                       operator_assignment_id, sod_waived, content_hash_seen, financial_snapshot, ip, user_agent, session_id, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, $16, $17, $18) RETURNING id`,
      [
        d.tenantId,
        d.requestId,
        d.exportBatchId,
        d.exportVersionId,
        d.versionNo,
        d.decision,
        d.resultingStatus,
        d.reason,
        d.approvedBy,
        d.actorKind,
        d.operatorAssignmentId,
        d.sodWaived,
        d.contentHashSeen,
        JSON.stringify(d.financialSnapshot),
        d.ip,
        d.userAgent?.slice(0, 500) ?? null,
        d.sessionId,
        d.idempotencyKey,
      ],
    );
    if (!r) throw new Error('decision insert returned no id');
    return r.id;
  }

  async insertItems(tx: Tx, tenantId: string, decisionId: string, versionId: string, items: Omit<ApprovalItemRow, 'id'>[]): Promise<void> {
    for (const i of items) {
      await execute(tx, 'INSERT INTO approval_items (tenant_id, decision_id, version_id, export_item_id, order_id, outcome, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
        tenantId,
        decisionId,
        versionId,
        i.exportItemId,
        i.orderId,
        i.outcome,
        i.reason?.slice(0, 500) ?? null,
      ]);
    }
  }

  decisionForVersion(tx: Tx, versionId: string): Promise<ApprovalDecisionRow | undefined> {
    return queryOne(
      tx,
      decisionRow,
      `SELECT d.id, d.request_id AS "requestId", d.export_batch_id AS "exportBatchId", d.export_version_id AS "exportVersionId", d.version_no AS "versionNo", d.decision,
              d.resulting_status AS "resultingStatus", d.reason, d.approved_by AS "approvedBy", d.actor_kind AS "actorKind", d.operator_assignment_id AS "operatorAssignmentId",
              d.sod_waived AS "sodWaived", d.approved_at AS "approvedAt", d.content_hash_seen AS "contentHashSeen", d.financial_snapshot AS "financialSnapshot", d.ip,
              d.user_agent AS "userAgent", d.session_id AS "sessionId", d.idempotency_key AS "idempotencyKey",
              CASE WHEN i.id IS NULL THEN 'EFFECTIVE' ELSE 'INVALIDATED' END AS "effectiveState", i.created_at AS "invalidatedAt", i.cause AS "invalidationCause"
         FROM approval_decisions d LEFT JOIN approval_invalidations i ON i.tenant_id = d.tenant_id AND i.decision_id = d.id
        WHERE d.export_version_id = $1`,
      [versionId],
    );
  }

  itemsOf(tx: Tx, decisionId: string): Promise<ApprovalItemRow[]> {
    return queryMany(
      tx,
      itemRow,
      `SELECT a.id, a.export_item_id AS "exportItemId", a.order_id AS "orderId", a.outcome, a.reason
         FROM approval_items a JOIN order_export_items e ON e.tenant_id = a.tenant_id AND e.id = a.export_item_id
        WHERE a.decision_id = $1 ORDER BY e.position`,
      [decisionId],
    );
  }

  async invalidate(tx: Tx, p: { tenantId: string; decisionId: string; cause: string }): Promise<boolean> {
    const r = await queryOne(tx, idRow, 'INSERT INTO approval_invalidations (tenant_id, decision_id, cause) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, decision_id) DO NOTHING RETURNING id', [
      p.tenantId,
      p.decisionId,
      p.cause.slice(0, 500),
    ]);
    return r !== undefined;
  }

  submissionFacts(tx: Tx, approvalItemId: string): Promise<SubmissionFacts | undefined> {
    return queryOne(
      tx,
      z.object({
        approvalItemId: z.string(),
        outcome: z.enum(['APPROVED', 'REJECTED']),
        decisionId: z.string(),
        resultingStatus: z.enum(['APPROVED', 'PARTIALLY_APPROVED', 'REJECTED']),
        invalidated: z.boolean(),
        versionId: z.string(),
        versionStatus: z.string(),
        isCurrent: z.boolean(),
        isSimulated: z.boolean(),
        batchId: z.string(),
        livestreamId: z.string(),
        exportItemId: z.string(),
        orderId: z.string(),
        orderVersion: z.number().int(),
        itemHash: z.string(),
        finalCod: z.string(),
        merchandiseTotal: z.string(),
        rowEnc: z.string(),
      }),
      `SELECT ai.id AS "approvalItemId", ai.outcome, d.id AS "decisionId", d.resulting_status AS "resultingStatus", (inv.id IS NOT NULL) AS invalidated,
              v.id AS "versionId", v.status AS "versionStatus", (b.current_version_id = v.id) AS "isCurrent", v.is_simulated AS "isSimulated",
              b.id AS "batchId", b.livestream_id AS "livestreamId", e.id AS "exportItemId", e.order_id AS "orderId", e.order_version AS "orderVersion",
              e.item_hash AS "itemHash", e.final_cod::text AS "finalCod", e.merchandise_total::text AS "merchandiseTotal", e.row_enc AS "rowEnc"
         FROM approval_items ai
         JOIN approval_decisions d ON d.tenant_id = ai.tenant_id AND d.id = ai.decision_id
         LEFT JOIN approval_invalidations inv ON inv.tenant_id = d.tenant_id AND inv.decision_id = d.id
         JOIN order_export_versions v ON v.tenant_id = ai.tenant_id AND v.id = ai.version_id
         JOIN order_export_batches b ON b.tenant_id = v.tenant_id AND b.id = v.batch_id
         JOIN order_export_items e ON e.tenant_id = ai.tenant_id AND e.id = ai.export_item_id
        WHERE ai.id = $1`,
      [approvalItemId],
    );
  }

  async approvedItemIds(tx: Tx, decisionId: string): Promise<string[]> {
    const rows = await queryMany(
      tx,
      z.object({ id: z.string() }),
      `SELECT a.id FROM approval_items a JOIN order_export_items e ON e.tenant_id = a.tenant_id AND e.id = a.export_item_id
        WHERE a.decision_id = $1 AND a.outcome = 'APPROVED' ORDER BY e.position`,
      [decisionId],
    );
    return rows.map((r) => r.id);
  }
}
