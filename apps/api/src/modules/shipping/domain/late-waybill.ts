/**
 * Keeping a late waybill (ADR-016 amendment of 2026-12-21, K-1 … K-8; option B of docs/phase-11/LATE_WAYBILL_OPTIONS.md).
 * Pure rules shared by the use case and its tests. Money is compared as decimal strings only, never computed (K-6).
 */

/** The third decision of a hold (K-1). It is recorded in the RESOLVED event's `detail.decision`; `ResolveHold` keeps its two. */
export const KEEP_LATE_WAYBILL = 'KEEP_LATE_WAYBILL';

/** K-5: how W1 is known. Only a carrier lookup by the source row's client code is carrier evidence; RC-5 does not count the other as verified. */
export type EvidenceGrade = 'CARRIER_LOOKUP' | 'OPERATOR_STATEMENT';

/** K-6: where the shipment's COD comes from. Only the lookup is verified; the other two are marked unverified. */
export type CodAcceptedSource = 'CARRIER_LOOKUP' | 'OPERATOR_EVIDENCE' | 'COD_SENT_DEFAULT';

/** Why KEEP is refused (K-4, K-5, K-6). The hold stays OPEN in every case. */
export type KeepRefusal =
  | 'ADOPTION_EXISTS'
  | 'SOURCE_NOT_ADOPTABLE'
  | 'SOURCE_NEVER_SENT'
  | 'LATE_WAYBILL_MISMATCH'
  | 'WAYBILL_NOT_REPORTED'
  | 'WAYBILL_IN_USE'
  | 'OTHER_ROW_UNSETTLED'
  | 'OTHER_WAYBILL_NOT_ATTESTED'
  | 'SHIPMENT_PENDING'
  | 'OTHER_PARCEL_MOVING'
  | 'COD_CHANGED_SINCE_SUBMISSION';

/** A carrier row of the order as K-4 sees it. */
export interface KeepRowFacts {
  id: string;
  status: string;
  waybill: string | null;
  carrierCode: string;
  uncertainAt: Date | null;
  absenceVerifiedAt: Date | null;
  lastSentAt: Date | null;
  lastErrorCode: string | null;
}

/**
 * C-2 (amendment of 2026-12-17), as K-4.1 reuses it: nothing can exist at the carrier for a FAILED_RETRYABLE row when it was never
 * marked uncertain, or its absence was verified and either no send came after it or the later send failed with an error the
 * adapter declares pre-send (W-1). The same rule as `SubmitApprovedItem.closeFailedRetry`.
 */
export function nothingAtCarrier(row: Pick<KeepRowFacts, 'uncertainAt' | 'absenceVerifiedAt' | 'lastSentAt' | 'lastErrorCode'>, preSendErrors: readonly string[]): { ok: boolean; basis: 'NEVER_UNCERTAIN' | 'ABSENCE_VERIFIED_NO_LATER_SEND' | 'ABSENCE_VERIFIED_LATER_SEND_PRE_SEND' | null } {
  if (row.uncertainAt === null) return { ok: true, basis: 'NEVER_UNCERTAIN' };
  if (row.absenceVerifiedAt === null) return { ok: false, basis: null };
  if (row.lastSentAt === null || row.lastSentAt.getTime() <= row.absenceVerifiedAt.getTime()) return { ok: true, basis: 'ABSENCE_VERIFIED_NO_LATER_SEND' };
  if (row.lastErrorCode !== null && preSendErrors.includes(row.lastErrorCode)) return { ok: true, basis: 'ABSENCE_VERIFIED_LATER_SEND_PRE_SEND' };
  return { ok: false, basis: null };
}

/** K-4.1: is another row of the order unsettled? REQUESTING, UNKNOWN and MANUAL_* always are; FAILED_RETRYABLE unless C-2 would close it. */
export function unsettled(row: KeepRowFacts, preSendErrors: readonly string[]): boolean {
  if (['REQUESTING', 'UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING'].includes(row.status)) return true;
  return row.status === 'FAILED_RETRYABLE' && !nothingAtCarrier(row, preSendErrors).ok;
}

/** K-4.5: a parcel still waiting for pickup, or cancelled, is not moving. */
export const NOT_MOVING: readonly string[] = Object.freeze(['CREATED', 'PICKUP_PENDING', 'CANCELLED']);

export const sameWaybill = (a: { carrierCode: string; waybill: string }, b: { carrierCode: string; waybill: string }): boolean => a.carrierCode === b.carrierCode && a.waybill === b.waybill;

/**
 * K-6: does KEEP need the resolver's acknowledgement? Yes when the live COD from OrderFinancialCalculator differs from the frozen
 * snapshot (string comparison), when it cannot be computed, or under PAYMENT_REVIEW_REQUIRED (the comparison is then left to the sweep).
 */
export function codNeedsAcknowledgement(codSent: string, live: { finalCod: string; paymentStatus: string } | undefined): boolean {
  return live === undefined || live.paymentStatus === 'PAYMENT_REVIEW_REQUIRED' || live.finalCod !== codSent;
}
