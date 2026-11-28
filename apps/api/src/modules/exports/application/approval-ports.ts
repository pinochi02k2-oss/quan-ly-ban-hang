import type { Tx } from '../../../shared/application/transaction';
import type { DecisionKind } from '../domain/approval';

export interface ApprovalRequestRow {
  id: string;
  batchId: string;
  versionId: string;
  status: 'OPEN' | 'DECIDED' | 'CLOSED';
  closeReason: string | null;
  createdAt: Date;
  closedAt: Date | null;
}

export interface ApprovalDecisionRow {
  id: string;
  requestId: string;
  exportBatchId: string;
  exportVersionId: string;
  versionNo: number;
  decision: DecisionKind;
  resultingStatus: 'APPROVED' | 'PARTIALLY_APPROVED' | 'REJECTED';
  reason: string | null;
  approvedBy: string;
  actorKind: 'shop_user' | 'operator';
  operatorAssignmentId: string | null;
  sodWaived: boolean;
  approvedAt: Date;
  contentHashSeen: string;
  financialSnapshot: Record<string, unknown>;
  ip: string | null;
  userAgent: string | null;
  sessionId: string | null;
  idempotencyKey: string;
  /** §6: effective state. */
  effectiveState: 'EFFECTIVE' | 'INVALIDATED';
  invalidatedAt: Date | null;
  invalidationCause: string | null;
}

export interface ApprovalItemRow {
  id: string;
  exportItemId: string;
  orderId: string;
  outcome: 'APPROVED' | 'REJECTED';
  reason: string | null;
}

/** Everything the carrier submission needs about one approval item, read in one query (ORDER_APPROVAL §7 layer 1). */
export interface SubmissionFacts {
  approvalItemId: string;
  outcome: 'APPROVED' | 'REJECTED';
  decisionId: string;
  resultingStatus: 'APPROVED' | 'PARTIALLY_APPROVED' | 'REJECTED';
  invalidated: boolean;
  versionId: string;
  versionStatus: string;
  isCurrent: boolean;
  isSimulated: boolean;
  batchId: string;
  livestreamId: string;
  exportItemId: string;
  orderId: string;
  orderVersion: number;
  itemHash: string;
  finalCod: string;
  merchandiseTotal: string;
  rowEnc: string;
}

export type NewDecision = Omit<ApprovalDecisionRow, 'id' | 'approvedAt' | 'effectiveState' | 'invalidatedAt' | 'invalidationCause'> & { tenantId: string };

export abstract class ApprovalRepository {
  /** Undefined when the version already has a request (idempotent). */
  abstract openRequest(tx: Tx, p: { tenantId: string; batchId: string; versionId: string }): Promise<string | undefined>;
  abstract requestForVersion(tx: Tx, versionId: string, lock?: boolean): Promise<ApprovalRequestRow | undefined>;
  abstract closeRequest(tx: Tx, id: string, status: 'DECIDED' | 'CLOSED', reason: string | null): Promise<void>;
  abstract insertDecision(tx: Tx, d: NewDecision): Promise<string>;
  abstract insertItems(tx: Tx, tenantId: string, decisionId: string, versionId: string, items: Omit<ApprovalItemRow, 'id'>[]): Promise<void>;
  abstract decisionForVersion(tx: Tx, versionId: string): Promise<ApprovalDecisionRow | undefined>;
  abstract itemsOf(tx: Tx, decisionId: string): Promise<ApprovalItemRow[]>;
  /** False when the decision was already invalidated. */
  abstract invalidate(tx: Tx, p: { tenantId: string; decisionId: string; cause: string }): Promise<boolean>;
  abstract submissionFacts(tx: Tx, approvalItemId: string): Promise<SubmissionFacts | undefined>;
  /** Approved items of a decision, in export order. */
  abstract approvedItemIds(tx: Tx, decisionId: string): Promise<string[]>;
}
