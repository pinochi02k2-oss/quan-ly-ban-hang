import { Money } from '../../../shared/domain/money';

/**
 * The approval decision rules that need no I/O (ORDER_APPROVAL_WORKFLOW §4 V-3, V-6, V-7; §5). Pure.
 * The I/O checks (V-1 tenant, V-2 permission, V-4 current version, V-5 live hash, V-8 files, V-9
 * idempotency) live in the use case; this module decides what each item's outcome is.
 */

/** V-6: an item carrying any of these may not be approved. Hard-coded, not configurable. */
export const CRITICAL_EXCEPTIONS: readonly string[] = ['ALREADY_SUBMITTED', 'ADDRESS_INVALID', 'PAYMENT_REVIEW_REQUIRED', 'REFUND_PENDING', 'DEPOSIT_REQUIRED_MISSING', 'STOCK_CONFLICT', 'NO_ITEMS', 'DUPLICATE_ORDER_SUSPECTED'];

export interface DecisionItem {
  id: string;
  orderId: string;
  orderRef: string;
  finalCod: string;
  netVerifiedPaid: string;
  paymentStatus: string;
  calcVersion: string;
  blocksSubmission: boolean;
  exceptionCodes: readonly string[];
}

/** Why an item may not be approved; empty when it may. */
export function ineligibility(i: Pick<DecisionItem, 'blocksSubmission' | 'exceptionCodes'>): string[] {
  const out = i.exceptionCodes.filter((c) => CRITICAL_EXCEPTIONS.includes(c));
  if (i.blocksSubmission) out.push('BLOCKS_SUBMISSION');
  return [...new Set(out)];
}

export type DecisionKind = 'APPROVE_ALL' | 'APPROVE_SELECTED' | 'REJECT_VERSION';

export type DecisionRequest =
  | { decision: 'APPROVE_ALL' }
  | { decision: 'APPROVE_SELECTED'; approveItemIds: readonly string[]; rejectItems: readonly { itemId: string; reason: string }[] }
  | { decision: 'REJECT_VERSION'; reason: string };

export interface ItemOutcome<T extends DecisionItem = DecisionItem> {
  item: T;
  outcome: 'APPROVED' | 'REJECTED';
  reason: string | null;
}

export type DecisionPlan<T extends DecisionItem = DecisionItem> =
  | { ok: true; status: 'APPROVED' | 'PARTIALLY_APPROVED' | 'REJECTED'; outcomes: ItemOutcome<T>[] }
  | { ok: false; code: 'UNKNOWN_ITEM'; itemIds: string[] }
  | { ok: false; code: 'ITEM_NOT_ELIGIBLE'; items: { itemId: string; orderRef: string; reasons: string[] }[] }
  | { ok: false; code: 'NOTHING_TO_APPROVE' }
  | { ok: false; code: 'DUPLICATE_ITEM'; itemIds: string[] };

/**
 * Outcome per item. Every item of the version gets an outcome:
 * - APPROVE_ALL: eligible items APPROVED, ineligible REJECTED with their reasons;
 * - APPROVE_SELECTED: listed items APPROVED (each must be eligible), listed rejections with the given
 *   reason, every other item REJECTED as NOT_SELECTED;
 * - REJECT_VERSION: all REJECTED with the version reason.
 */
export function planDecision<T extends DecisionItem>(items: readonly T[], req: DecisionRequest): DecisionPlan<T> {
  if (req.decision === 'REJECT_VERSION') return { ok: true, status: 'REJECTED', outcomes: items.map((item) => ({ item, outcome: 'REJECTED', reason: req.reason })) };
  let outcomes: ItemOutcome<T>[];
  if (req.decision === 'APPROVE_ALL') {
    outcomes = items.map((item) => {
      const why = ineligibility(item);
      return why.length === 0 ? { item, outcome: 'APPROVED', reason: null } : { item, outcome: 'REJECTED', reason: `NOT_ELIGIBLE: ${why.join(', ')}` };
    });
  } else {
    const named = [...req.approveItemIds, ...req.rejectItems.map((r) => r.itemId)];
    const dup = named.filter((id, n) => named.indexOf(id) !== n);
    if (dup.length > 0) return { ok: false, code: 'DUPLICATE_ITEM', itemIds: [...new Set(dup)] };
    const known = new Set(items.map((i) => i.id));
    const unknown = named.filter((id) => !known.has(id));
    if (unknown.length > 0) return { ok: false, code: 'UNKNOWN_ITEM', itemIds: unknown }; // V-7
    const approve = new Set(req.approveItemIds);
    const notEligible = items.filter((i) => approve.has(i.id)).map((i) => ({ itemId: i.id, orderRef: i.orderRef, reasons: ineligibility(i) })).filter((x) => x.reasons.length > 0);
    if (notEligible.length > 0) return { ok: false, code: 'ITEM_NOT_ELIGIBLE', items: notEligible }; // V-6
    const rejected = new Map(req.rejectItems.map((r) => [r.itemId, r.reason]));
    outcomes = items.map((item) => (approve.has(item.id) ? { item, outcome: 'APPROVED', reason: null } : { item, outcome: 'REJECTED', reason: rejected.get(item.id) ?? 'NOT_SELECTED' }));
  }
  const approved = outcomes.filter((o) => o.outcome === 'APPROVED').length;
  if (approved === 0) return { ok: false, code: 'NOTHING_TO_APPROVE' };
  return { ok: true, status: approved === items.length ? 'APPROVED' : 'PARTIALLY_APPROVED', outcomes };
}

/** V-3 SoD-2: the approver did not generate the version, or the shop's owner-approved waiver is on. */
export function sodCheck(p: { approverUserId: string; generatedBy: string | null; waiverActive: boolean }): { ok: boolean; waived: boolean } {
  if (p.generatedBy === null || p.generatedBy !== p.approverUserId) return { ok: true, waived: false };
  return p.waiverActive ? { ok: true, waived: true } : { ok: false, waived: false };
}

/** §5 financial_snapshot: per approved item the frozen money facts, plus totals (sums of frozen values only). */
export function financialSnapshot(outcomes: readonly ItemOutcome[]): Record<string, unknown> {
  const approved = outcomes.filter((o) => o.outcome === 'APPROVED').map((o) => o.item);
  return {
    items: approved.map((i) => ({ itemId: i.id, orderId: i.orderId, orderRef: i.orderRef, finalCod: i.finalCod, netVerifiedPaid: i.netVerifiedPaid, paymentStatus: i.paymentStatus, calcVersion: i.calcVersion })),
    totals: {
      approvedCount: approved.length,
      rejectedCount: outcomes.length - approved.length,
      finalCod: Money.sum(approved.map((i) => Money.parse(i.finalCod))).toString(),
      netVerifiedPaid: Money.sum(approved.map((i) => Money.parse(i.netVerifiedPaid))).toString(),
    },
  };
}
