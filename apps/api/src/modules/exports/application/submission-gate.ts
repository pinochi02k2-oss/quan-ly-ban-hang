import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PiiCipher } from '../../../shared/application/pii';
import type { Tx } from '../../../shared/application/transaction';
import { MONEY_POLICIES, PolicyReader } from '../../policies/application/policies';
import { contentHash, sameAsFrozen, type FrozenRow } from '../domain/snapshot';
import { ApprovalRepository, type SubmissionFacts } from './approval-ports';
import { ExportRepository } from './ports';
import { R13Switch } from './r13-switch';
import { SnapshotBuilder } from './snapshot-builder';

const frozenRow: z.ZodType<FrozenRow> = z.object({
  orderRef: z.string(),
  customerName: z.string(),
  phone: z.string(),
  provinceCode: z.string(),
  provinceName: z.string(),
  districtCode: z.string(),
  wardCode: z.string(),
  wardName: z.string(),
  addressLine: z.string(),
  products: z.array(z.string()),
  variants: z.array(z.string()),
  quantities: z.array(z.number().int()),
  deliveryNotes: z.string(),
  shippingPreference: z.string(),
});

/** Version statuses during which an approved item may be submitted. */
const SUBMITTABLE_VERSION = new Set(['APPROVED', 'PARTIALLY_APPROVED', 'SUBMITTING', 'PARTIALLY_SUBMITTED']);

export type GateRefusal = 'NOT_FOUND' | 'ITEM_NOT_APPROVED' | 'DECISION_NOT_APPROVING' | 'APPROVAL_INVALIDATED' | 'VERSION_NOT_CURRENT' | 'VERSION_NOT_SUBMITTABLE';

export type FileBTargetRefusal = 'NOT_FOUND' | 'VERSION_NOT_CURRENT' | 'NOT_APPROVED' | 'APPROVAL_INVALIDATED' | 'VERSION_CHANNEL_API' | 'VERSION_NOT_DISPATCHABLE' | 'NOTHING_TO_SUBMIT';

/** A version locked for a File B start (11.B.6b), with its approved items. */
export interface FileBTarget {
  versionId: string;
  batchId: string;
  livestreamId: string;
  versionStatus: string;
  contentHash: string;
  orderIds: string[];
  decisionId: string;
  isSimulated: boolean;
  generatedBy: string | null;
  items: { approvalItemId: string; exportItemId: string; orderId: string; finalCod: string }[];
}

export interface OpenedSubmission extends SubmissionFacts {
  row: FrozenRow;
}

/**
 * The approval side of carrier submission (ORDER_APPROVAL §7): layer 1 checks that an approval item may
 * be submitted at all, and layer 2 re-computes the order from live data and compares it with the frozen
 * item. The exports module owns this data; the shipping module only asks.
 */
@Injectable()
export class SubmissionGate {
  constructor(
    private readonly approvals: ApprovalRepository,
    private readonly builder: SnapshotBuilder,
    private readonly pii: PiiCipher,
    private readonly exports: ExportRepository,
    private readonly r13: R13Switch,
    private readonly policies: PolicyReader,
  ) {}

  /**
   * Starts (or, for a retry of failed items, restarts) the submission of a whole version: the batch's
   * current version, with an effective approving decision, moves to SUBMITTING. Locks batch then version,
   * the same order as approval and invalidation.
   */
  async beginSubmission(
    tx: Tx,
    actor: { tenantId: string; userId: string | null },
    versionId: string,
    kind: 'INITIAL' | 'RETRY_FAILED',
  ): Promise<{ ok: true; decisionId: string; isSimulated: boolean; approvedItemIds: string[] } | { ok: false; refusal: 'NOT_FOUND' | 'VERSION_NOT_CURRENT' | 'NOT_APPROVED' | 'APPROVAL_INVALIDATED' | 'VERSION_NOT_DISPATCHABLE' }> {
    const v0 = await this.exports.getVersion(tx, versionId);
    if (!v0) return { ok: false, refusal: 'NOT_FOUND' };
    const batch = await this.exports.getBatch(tx, v0.batchId, true);
    const v = await this.exports.getVersion(tx, versionId, true);
    if (!batch || !v) return { ok: false, refusal: 'NOT_FOUND' };
    if (batch.currentVersionId !== v.id) return { ok: false, refusal: 'VERSION_NOT_CURRENT' };
    const d = await this.approvals.decisionForVersion(tx, v.id);
    if (!d || d.resultingStatus === 'REJECTED') return { ok: false, refusal: 'NOT_APPROVED' };
    if (d.effectiveState === 'INVALIDATED') return { ok: false, refusal: 'APPROVAL_INVALIDATED' };
    const allowed = kind === 'INITIAL' ? ['APPROVED', 'PARTIALLY_APPROVED'] : ['PARTIALLY_SUBMITTED'];
    if (!allowed.includes(v.status)) return { ok: false, refusal: 'VERSION_NOT_DISPATCHABLE' };
    await this.exports.setStatus(tx, v.id, 'SUBMITTING');
    await this.exports.addEvent(tx, { tenantId: actor.tenantId, versionId: v.id, fromStatus: v.status, toStatus: 'SUBMITTING', reason: kind === 'INITIAL' ? 'dispatched to the carrier' : 'retry of failed items', actorUserId: actor.userId });
    return { ok: true, decisionId: d.id, isSimulated: v.isSimulated, approvedItemIds: await this.approvals.approvedItemIds(tx, d.id) };
  }

  /**
   * R-13 (11.B.4): an API dispatch claims the version's API channel, once. A FILE_B version, or a version that already
   * holds portal-imported rows, is refused (`VERSION_CHANNEL_FILE_B`): one version never mixes the channels. Does
   * nothing while the R-13 switch is off (every version keeps a NULL channel, O-30). Call after `beginSubmission`, in
   * the same transaction, so a refusal also rolls back the status change.
   */
  async claimApiChannel(tx: Tx, versionId: string): Promise<'VERSION_CHANNEL_FILE_B' | null> {
    if (!this.r13.on) return null;
    const v = await this.exports.getVersion(tx, versionId, true);
    if (!v || v.submissionChannel === 'API') return null;
    if (v.submissionChannel === 'FILE_B' || (await this.exports.versionHasResultsOfSource(tx, versionId, 'MANUAL_IMPORT'))) return 'VERSION_CHANNEL_FILE_B';
    await this.exports.setSubmissionChannel(tx, versionId, 'API');
    return null;
  }

  /**
   * File B start, first half (11.B.6b, ADR-016 §3.4): locks the batch, then the version (the order of approval and
   * invalidation, so a decision on the batch either committed before and is seen, or waits: ONE-48), and checks that the
   * version may start a File B submission: current, an effective approving decision, APPROVED or PARTIALLY_APPROVED,
   * no channel yet. Returns the approved items. Writes nothing.
   */
  async lockFileBTarget(tx: Tx, versionId: string): Promise<{ ok: true; target: FileBTarget } | { ok: false; refusal: FileBTargetRefusal }> {
    const v0 = await this.exports.getVersion(tx, versionId);
    if (!v0) return { ok: false, refusal: 'NOT_FOUND' };
    const batch = await this.exports.getBatch(tx, v0.batchId, true);
    const v = await this.exports.getVersion(tx, versionId, true);
    if (!batch || !v) return { ok: false, refusal: 'NOT_FOUND' };
    if (batch.currentVersionId !== v.id) return { ok: false, refusal: 'VERSION_NOT_CURRENT' };
    const d = await this.approvals.decisionForVersion(tx, v.id);
    if (!d || d.resultingStatus === 'REJECTED') return { ok: false, refusal: 'NOT_APPROVED' };
    if (d.effectiveState === 'INVALIDATED') return { ok: false, refusal: 'APPROVAL_INVALIDATED' };
    if (v.submissionChannel === 'API') return { ok: false, refusal: 'VERSION_CHANNEL_API' };
    if (!['APPROVED', 'PARTIALLY_APPROVED'].includes(v.status) || v.submissionChannel === 'FILE_B') return { ok: false, refusal: 'VERSION_NOT_DISPATCHABLE' };
    const items = [...(await this.importTargets(tx, v.id, d.id)).values()]
      .filter((i) => i.outcome === 'APPROVED' && i.approvalItemId !== null)
      .map((i) => ({ approvalItemId: i.approvalItemId!, exportItemId: i.exportItemId, orderId: i.orderId, finalCod: i.finalCod }));
    if (items.length === 0) return { ok: false, refusal: 'NOTHING_TO_SUBMIT' };
    return { ok: true, target: { versionId: v.id, batchId: batch.id, livestreamId: batch.livestreamId, versionStatus: v.status, contentHash: v.contentHash, orderIds: v.orderIds, decisionId: d.id, isSimulated: v.isSimulated, generatedBy: v.generatedBy, items } };
  }

  /**
   * File B start, second half (NR-5, OD-6): locks the policies the money depends on, then the version's orders (Round 27
   * ranks 6 and 7), recomputes the version from live data and refuses `STALE_VERSION` when anything changed, a COD changed
   * only by a policy included. Writes nothing.
   */
  async checkFileBFresh(tx: Tx, actor: { tenantId: string; userId: string }, t: FileBTarget): Promise<'STALE_VERSION' | null> {
    await this.lockMoneyPolicies(tx);
    await this.exports.lockOrders(tx, t.orderIds);
    return contentHash(await this.builder.build(tx, actor, t.livestreamId, t.versionId)) === t.contentHash ? null : 'STALE_VERSION';
  }

  /**
   * File B start, the writes on the version: SUBMITTING and the channel FILE_B (the 0044 trigger refuses a version that
   * holds rows of the other channel; the 0046 trigger re-checks the starter, who must be the transaction's acting user).
   * The caller writes the placeholder rows next.
   */
  async markFileBStarted(tx: Tx, actor: { tenantId: string; userId: string }, t: FileBTarget): Promise<void> {
    await this.exports.setStatus(tx, t.versionId, 'SUBMITTING');
    await this.exports.addEvent(tx, { tenantId: actor.tenantId, versionId: t.versionId, fromStatus: t.versionStatus, toStatus: 'SUBMITTING', reason: 'manual File B submission started', actorUserId: actor.userId });
    await this.exports.setSubmissionChannel(tx, t.versionId, 'FILE_B');
  }

  /** R-13 (11.B.7): is the switch on? The import then accepts FILE_B versions only (founder decision 11.B.7 Q1). */
  get r13On(): boolean {
    return this.r13.on;
  }

  /** R-13 (11.B.4): a portal result import into an API version is refused (`VERSION_CHANNEL_API`). Nothing while R-13 is off. */
  async importRefusedByChannel(tx: Tx, versionId: string, lock = false): Promise<'VERSION_CHANNEL_API' | null> {
    if (!this.r13.on) return null;
    return (await this.exports.getVersion(tx, versionId, lock))?.submissionChannel === 'API' ? 'VERSION_CHANNEL_API' : null;
  }

  /** The order's final COD computed now from live data (post-submission change detection, ORDER_APPROVAL §6). */
  async liveFinalCod(tx: Tx, actor: { tenantId: string; userId: string | null }, orderId: string): Promise<string | undefined> {
    return (await this.builder.buildOrder(tx, actor, orderId, null))?.money.finalCod;
  }

  /**
   * The order's live money now (ADR-016 K-6): the final COD from OrderFinancialCalculator and the payment status, or undefined when it
   * cannot be computed. Read only; money stays a decimal string.
   */
  async liveMoney(tx: Tx, actor: { tenantId: string; userId: string | null }, orderId: string): Promise<{ finalCod: string; paymentStatus: string } | undefined> {
    const o = await this.builder.buildOrder(tx, actor, orderId, null);
    return o ? { finalCod: o.money.finalCod, paymentStatus: o.money.paymentStatus } : undefined;
  }

  /** For the manual result import (EXCEL §7): the version's state and its effective decision, without changing anything. */
  async versionState(tx: Tx, versionId: string, lock = false): Promise<{ status: string; isCurrent: boolean; isSimulated: boolean; decisionId: string | null; effective: boolean; channel: 'API' | 'FILE_B' | null } | undefined> {
    const v = await this.exports.getVersion(tx, versionId, lock);
    if (!v) return undefined;
    const batch = await this.exports.getBatch(tx, v.batchId);
    const d = await this.approvals.decisionForVersion(tx, v.id);
    return {
      status: v.status,
      isCurrent: batch?.currentVersionId === v.id,
      isSimulated: v.isSimulated,
      decisionId: d?.id ?? null,
      effective: d !== undefined && d.effectiveState === 'EFFECTIVE' && d.resultingStatus !== 'REJECTED',
      channel: v.submissionChannel,
    };
  }

  /** Order reference → the export item and its approval outcome (null when it was never decided). */
  async importTargets(tx: Tx, versionId: string, decisionId: string | null): Promise<Map<string, { exportItemId: string; orderId: string; finalCod: string; approvalItemId: string | null; outcome: 'APPROVED' | 'REJECTED' | null }>> {
    const outcomes = new Map((decisionId ? await this.approvals.itemsOf(tx, decisionId) : []).map((a) => [a.exportItemId, a]));
    const out = new Map<string, { exportItemId: string; orderId: string; finalCod: string; approvalItemId: string | null; outcome: 'APPROVED' | 'REJECTED' | null }>();
    for (const i of await this.exports.itemsOf(tx, versionId)) {
      const a = outcomes.get(i.id);
      out.set(i.orderRef, { exportItemId: i.id, orderId: i.orderId, finalCod: i.finalCod, approvalItemId: a?.id ?? null, outcome: a?.outcome ?? null });
    }
    return out;
  }

  /** RLS-scoped: another shop's version does not exist here (no existence leak through empty lists). */
  async versionExists(tx: Tx, versionId: string): Promise<boolean> {
    return (await this.exports.getVersion(tx, versionId)) !== undefined;
  }

  /**
   * OD-5 (11.B.8b): a PARTIALLY_SUBMITTED version becomes SUBMITTED once every approved item of its effective decision
   * has SUCCEEDED (a scheduled lookup found the last unknown one). `succeeded` holds the approval item ids that have.
   * Locks the version; changes nothing in any other status.
   */
  async completeIfAllSucceeded(tx: Tx, actor: { tenantId: string; userId: string | null }, versionId: string, succeeded: ReadonlySet<string>, reason = 'the last unknown item was found by a scheduled lookup'): Promise<boolean> {
    const v = await this.exports.getVersion(tx, versionId, true);
    if (!v || v.status !== 'PARTIALLY_SUBMITTED') return false;
    const d = await this.approvals.decisionForVersion(tx, v.id);
    if (!d) return false;
    const approved = await this.approvals.approvedItemIds(tx, d.id);
    if (approved.length === 0 || !approved.every((id) => succeeded.has(id))) return false;
    await this.exports.setStatus(tx, v.id, 'SUBMITTED');
    await this.exports.addEvent(tx, { tenantId: actor.tenantId, versionId: v.id, fromStatus: 'PARTIALLY_SUBMITTED', toStatus: 'SUBMITTED', reason, actorUserId: actor.userId });
    return true;
  }

  /** Ends a submission round: SUBMITTING → SUBMITTED (every approved item has a waybill) or PARTIALLY_SUBMITTED. */
  async finishSubmission(tx: Tx, actor: { tenantId: string; userId: string | null }, versionId: string, status: 'SUBMITTED' | 'PARTIALLY_SUBMITTED', reason: string): Promise<boolean> {
    const v = await this.exports.getVersion(tx, versionId, true);
    if (!v || v.status !== 'SUBMITTING') return false;
    await this.exports.setStatus(tx, v.id, status);
    await this.exports.addEvent(tx, { tenantId: actor.tenantId, versionId: v.id, fromStatus: 'SUBMITTING', toStatus: status, reason, actorUserId: actor.userId });
    return true;
  }

  async load(tx: Tx, tenantId: string, approvalItemId: string): Promise<{ ok: true; facts: OpenedSubmission } | { ok: false; refusal: GateRefusal; facts?: SubmissionFacts }> {
    const f = await this.approvals.submissionFacts(tx, approvalItemId);
    if (!f) return { ok: false, refusal: 'NOT_FOUND' };
    const refusal = layerOne(f);
    if (refusal) return { ok: false, refusal, facts: f };
    return { ok: true, facts: { ...f, row: frozenRow.parse(JSON.parse(this.pii.open(tenantId, 'export.row', f.rowEnc))) } };
  }

  /** R-09, 11.D-A7: the policies the money of an order depends on stay in force until the commit. Comes before the locks on orders. */
  lockMoneyPolicies(tx: Tx): Promise<void> {
    return this.policies.lock(tx, MONEY_POLICIES);
  }

  /** R-10 S1: see `ExportRepository.lockOrderShared`. */
  lockOrderShared(tx: Tx, orderId: string): Promise<void> {
    return this.exports.lockOrderShared(tx, orderId);
  }

  /** 12b: see `ExportRepository.lockOrderExclusive`. */
  lockOrderExclusive(tx: Tx, orderId: string): Promise<boolean> {
    return this.exports.lockOrderExclusive(tx, orderId);
  }

  /** Layer 2: does the order, computed now from live data, still equal what was approved? */
  async stillFresh(tx: Tx, actor: { tenantId: string; userId: string | null }, f: SubmissionFacts): Promise<boolean> {
    return sameAsFrozen(await this.builder.buildOrder(tx, actor, f.orderId, f.versionId), f);
  }

  approvedItemIds(tx: Tx, decisionId: string): Promise<string[]> {
    return this.approvals.approvedItemIds(tx, decisionId);
  }

  /** What a request to change a sent order needs of the frozen item behind its parcel: the content of the order at that moment, and the hash. */
  async frozenItem(tx: Tx, exportItemId: string): Promise<{ contentVersion: number; itemHash: string }> {
    const i = await this.exports.getItem(tx, exportItemId);
    if (!i) throw new Error(`export item ${exportItemId} not found`);
    return { contentVersion: i.orderVersion, itemHash: i.itemHash };
  }
}

export function layerOne(f: SubmissionFacts): GateRefusal | null {
  if (f.outcome !== 'APPROVED') return 'ITEM_NOT_APPROVED';
  if (f.resultingStatus === 'REJECTED') return 'DECISION_NOT_APPROVING';
  if (f.invalidated) return 'APPROVAL_INVALIDATED';
  if (!f.isCurrent) return 'VERSION_NOT_CURRENT';
  if (!SUBMITTABLE_VERSION.has(f.versionStatus)) return 'VERSION_NOT_SUBMITTABLE';
  return null;
}
