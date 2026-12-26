import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { containsContactData } from '../../../shared/domain/contact-data';
import { conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { OrderRepository } from '../../orders/application/ports';
import { Outbox } from '../../outbox/application/outbox.port';
import { MONEY_POLICIES, PolicyReader } from '../../policies/application/policies';
import { financialSnapshot, planDecision, sodCheck, type DecisionRequest } from '../domain/approval';
import { sameAsFrozen } from '../domain/snapshot';
import { ApprovalRepository, type ApprovalDecisionRow, type ApprovalItemRow, type ApprovalRequestRow } from './approval-ports';
import { ExportRepository } from './ports';
import { SnapshotBuilder } from './snapshot-builder';
import { VersionService, type Actor } from './versions';

/**
 * `export.files_generated` consumer (ORDER_APPROVAL §3.2 step 3): the version gets its approval request
 * and moves GENERATED → PENDING_APPROVAL. Only the batch's current version, and only once.
 */
@Injectable()
export class OpenApprovalRequest {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
    private readonly approvals: ApprovalRepository,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(actor: Actor, versionId: string): Promise<{ requestId: string | null; skipped: string | null }> {
    return this.tx.inTenant(actor, async (t) => {
      const v0 = await this.repo.getVersion(t, versionId);
      if (!v0) throw notFound();
      const batch = await this.repo.getBatch(t, v0.batchId, true);
      const v = await this.repo.getVersion(t, versionId, true);
      if (!batch || !v) throw notFound();
      const existing = await this.approvals.requestForVersion(t, v.id);
      if (existing) return { requestId: existing.id, skipped: null };
      if (batch.currentVersionId !== v.id || v.status !== 'GENERATED') return { requestId: null, skipped: `version is ${v.status}${batch.currentVersionId === v.id ? '' : ' and not current'}` };
      if ((await this.repo.filesOf(t, v.id)).length === 0) return { requestId: null, skipped: 'files missing' };
      const id = await this.approvals.openRequest(t, { tenantId: actor.tenantId, batchId: batch.id, versionId: v.id });
      if (!id) return { requestId: (await this.approvals.requestForVersion(t, v.id))?.id ?? null, skipped: null };
      await this.repo.setStatus(t, v.id, 'PENDING_APPROVAL');
      await this.repo.addEvent(t, { tenantId: actor.tenantId, versionId: v.id, fromStatus: 'GENERATED', toStatus: 'PENDING_APPROVAL', reason: 'approval requested', actorUserId: actor.userId });
      await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'approval.requested', entityType: 'approval_request', entityId: id, data: { versionId: v.id, versionNo: v.versionNo, batchId: batch.id } });
      await this.outbox.enqueue(t, actor.tenantId, 'approval.requested', { requestId: id, versionId: v.id, batchId: batch.id });
      return { requestId: id, skipped: null };
    });
  }
}

export interface DecisionMeta {
  ip: string | null;
  userAgent: string | null;
  idempotencyKey: string;
}

export type DecisionInput = DecisionRequest & { contentHashSeen: string };

export interface DecisionResult {
  decision: ApprovalDecisionRow;
  items: ApprovalItemRow[];
}

/**
 * A manager's decision on one exact version (ORDER_APPROVAL §4). Every check runs in one transaction,
 * with the batch and the version locked in the same order as invalidation, so an approval and a
 * change underneath serialize: either the approval sees the change (STALE_VERSION) or the change sees
 * the approval (invalidation). V-9 (idempotency) is the Idempotency-Key interceptor on the route.
 * The orders it approves are confirmed in the same transaction (ADR-016 §3.1, D1.5): locked, compared once more, DRAFT → CONFIRMED.
 */
@Injectable()
export class DecideApproval {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
    private readonly approvals: ApprovalRepository,
    private readonly versions: VersionService,
    private readonly builder: SnapshotBuilder,
    private readonly orders: OrderRepository,
    private readonly policies: PolicyReader,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, versionId: string, input: DecisionInput, meta: DecisionMeta): Promise<DecisionResult> {
    const reasons = input.decision === 'REJECT_VERSION' ? [input.reason] : input.decision === 'APPROVE_SELECTED' ? input.rejectItems.map((r) => r.reason) : [];
    if (reasons.some(containsContactData)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      // V-1: RLS hides other shops' versions; not found is the only answer (no existence leak).
      const v0 = await this.repo.getVersion(t, versionId);
      if (!v0) throw notFound();
      const batch = await this.repo.getBatch(t, v0.batchId, true);
      const v = await this.repo.getVersion(t, versionId, true);
      if (!batch || !v) throw notFound();
      // V-2: the route requires batches.approve; checked again here (operators carry assignment ∩ authorization).
      if (!auth.permissions.has('batches.approve')) throw forbidden();
      // R-09: the policies this decision reads stay in force until its commit. Locked after the version and before the first of them is read
      // (ADR-016 §3.1, 11.D-A5).
      await this.policies.lock(t, ['approval', ...MONEY_POLICIES]);
      // V-3: SoD-2.
      const sod = sodCheck({ approverUserId: auth.userId, generatedBy: v.generatedBy, waiverActive: (await this.policies.get(t, 'approval')).value.sodWaiver });
      if (!sod.ok) throw forbidden('SOD_VIOLATION');
      // V-4: current version, waiting for approval.
      if (batch.currentVersionId !== v.id || v.status !== 'PENDING_APPROVAL') throw conflict('VERSION_NOT_CURRENT', { status: v.status, currentVersionId: batch.currentVersionId });
      // V-5: the hash the approver saw, and a fresh recomputation from live data.
      if (input.contentHashSeen !== v.contentHash) throw conflict('STALE_VERSION', { reason: 'CONTENT_HASH_SEEN_MISMATCH' });
      if ((await this.versions.liveHash(t, { tenantId: auth.tenantId, userId: auth.userId }, batch.livestreamId, v.id)) !== v.contentHash) throw conflict('STALE_VERSION', { reason: 'LIVE_DATA_CHANGED' });
      // V-6 / V-7.
      const plan = planDecision(await this.repo.itemsOf(t, v.id), input);
      if (!plan.ok) {
        if (plan.code === 'UNKNOWN_ITEM' || plan.code === 'DUPLICATE_ITEM') throw invalid(plan.code, { itemIds: plan.itemIds });
        if (plan.code === 'ITEM_NOT_ELIGIBLE') throw conflict(plan.code, { items: plan.items });
        throw conflict(plan.code);
      }
      // V-8: File A and File B exist with checksums.
      const files = await this.repo.filesOf(t, v.id);
      if (!files.some((f) => f.kind === 'SHOP_SUMMARY') || !files.some((f) => f.kind === 'CARRIER_IMPORT')) throw conflict('FILES_MISSING');
      const request = await this.approvals.requestForVersion(t, v.id, true);
      if (!request || request.status !== 'OPEN') throw conflict('VERSION_NOT_CURRENT', { status: v.status, request: request?.status ?? null });
      // R-07: from here no order that is approved can change before the commit. V-5 read them without a lock, so each is compared once more.
      // A carrier row can still come, from an import of portal results, which does not lock the order: the submission looks for it again.
      const approved = plan.outcomes.filter((o) => o.outcome === 'APPROVED');
      const orders = await this.orders.lockForDecision(t, approved.map((o) => o.item.orderId));
      const live = new Map((await this.builder.freeze(t, auth, orders, v.id)).map((i) => [i.orderId, i]));
      const changed = approved.find((o) => !sameAsFrozen(live.get(o.item.orderId), o.item));
      if (changed) throw conflict('STALE_VERSION', { reason: 'ORDER_CHANGED', orderId: changed.item.orderId });

      const decisionId = await this.approvals.insertDecision(t, {
        tenantId: auth.tenantId,
        requestId: request.id,
        exportBatchId: batch.id,
        exportVersionId: v.id,
        versionNo: v.versionNo,
        decision: input.decision,
        resultingStatus: plan.status,
        reason: input.decision === 'REJECT_VERSION' ? input.reason : null,
        approvedBy: auth.userId,
        actorKind: auth.actor.kind === 'operator' ? 'operator' : 'shop_user',
        operatorAssignmentId: auth.actor.kind === 'operator' ? auth.actor.assignmentId : null,
        sodWaived: sod.waived,
        contentHashSeen: input.contentHashSeen,
        financialSnapshot: financialSnapshot(plan.outcomes),
        ip: meta.ip,
        userAgent: meta.userAgent,
        sessionId: null,
        idempotencyKey: meta.idempotencyKey,
      });
      await this.approvals.insertItems(
        t,
        auth.tenantId,
        decisionId,
        v.id,
        plan.outcomes.map((o) => ({ exportItemId: o.item.id, orderId: o.item.orderId, outcome: o.outcome, reason: o.reason })),
      );
      await this.repo.setStatus(t, v.id, plan.status);
      await this.repo.addEvent(t, { tenantId: auth.tenantId, versionId: v.id, fromStatus: 'PENDING_APPROVAL', toStatus: plan.status, reason: `decision ${input.decision}`, actorUserId: auth.userId });
      await this.approvals.closeRequest(t, request.id, 'DECIDED', null);
      // D1.5. An order that somebody has confirmed by hand before stays as it is.
      const drafts = orders.filter((o) => o.status === 'DRAFT');
      if ((await this.orders.confirmDrafts(t, drafts.map((o) => o.id))) !== drafts.length) throw new Error('an order that the decision has locked is no draft any more');
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'approval.decided',
        entityType: 'approval_decision',
        entityId: decisionId,
        data: {
          versionId: v.id,
          versionNo: v.versionNo,
          decision: input.decision,
          status: plan.status,
          sodWaived: sod.waived,
          actorKind: auth.actor.kind,
          contentHash: v.contentHash,
          approved: approved.length,
          rejected: plan.outcomes.length - approved.length,
        },
      });
      for (const o of plan.outcomes.filter((x) => x.outcome === 'REJECTED')) {
        await this.audit.record(t, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'approval.item_rejected',
          entityType: 'export_item',
          entityId: o.item.id,
          data: { decisionId, orderId: o.item.orderId, reason: o.reason },
        });
      }
      // Phase 8 queues carrier submission for approved items only.
      if (approved.length > 0) await this.outbox.enqueue(t, auth.tenantId, 'approval.granted', { decisionId, versionId: v.id, approvedItemIds: approved.map((o) => o.item.id) });
      else await this.outbox.enqueue(t, auth.tenantId, 'approval.rejected', { decisionId, versionId: v.id });
      for (const o of drafts) {
        const by = { decisionId, source: 'approval' };
        await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'order.confirmed', entityType: 'order', entityId: o.id, data: by });
        await this.outbox.enqueue(t, auth.tenantId, 'order.confirmed', { orderId: o.id, version: o.version + 1, ...by });
      }
      const decision = await this.approvals.decisionForVersion(t, v.id);
      if (!decision) throw notFound();
      return { decision, items: await this.approvals.itemsOf(t, decisionId) };
    });
  }
}

export interface ApprovalView {
  request: ApprovalRequestRow | null;
  decision: ApprovalDecisionRow | null;
  items: ApprovalItemRow[];
}

@Injectable()
export class ReadApproval {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
    private readonly approvals: ApprovalRepository,
  ) {}

  execute(auth: AuthContext, versionId: string): Promise<ApprovalView> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.repo.getVersion(t, versionId))) throw notFound();
      const decision = (await this.approvals.decisionForVersion(t, versionId)) ?? null;
      return { request: (await this.approvals.requestForVersion(t, versionId)) ?? null, decision, items: decision ? await this.approvals.itemsOf(t, decision.id) : [] };
    });
  }
}
