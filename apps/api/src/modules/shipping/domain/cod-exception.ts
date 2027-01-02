/**
 * When a COD at the carrier needs a person (ADR-016 §3.2 N-2, OD-4; docs/phase-13/STEP_13F_PLAN.md §2.2). Pure, and no arithmetic: the amounts
 * are whole đồng as decimal strings, all made by `OrderFinancialCalculator` or read from the carrier row, and are only compared.
 * The values come by name, so that the COD that staff declared on the portal of the carrier (NR-3, step 13.G) can become one more.
 */
export interface CodAmounts {
  /** Computed now from the order. Null when it cannot be computed. */
  live: string | null;
  sent: string;
  /** Null until the carrier has accepted one. */
  accepted: string | null;
}

/** ROW: the carrier row has no parcel yet. PARCEL: the carrier collects `accepted`. */
export type CodPlace = 'ROW' | 'PARCEL';

/** The exceptions about money: a person closes them with a reason and a file (OD-4). */
export const MONEY_EXCEPTIONS = ['POST_SUBMISSION_FINANCIAL_CHANGE', 'CARRIER_COD_MISMATCH', 'COD_REMITTANCE_DIFFERENCE'] as const;
export type MoneyException = (typeof MONEY_EXCEPTIONS)[number];
export const isMoneyException = (kind: string): kind is MoneyException => (MONEY_EXCEPTIONS as readonly string[]).includes(kind);

/** A payment state in which nobody may take the COD for settled, although it has not changed (ONE-63). */
export const PAYMENT_REVIEWS: readonly string[] = ['PAYMENT_REVIEW_REQUIRED', 'REFUND_PENDING'];

/** Whether the carrier would collect something else than what the order says now. On a row the COD that was sent counts too (ONE-25). */
export function codProblem(place: CodPlace, { live, sent, accepted }: CodAmounts): boolean {
  if (live === null) return false;
  if (place === 'PARCEL') return live !== (accepted ?? sent);
  return live !== sent || (accepted !== null && live !== accepted);
}

/** Whether the check opens an exception, when none is open for the parcel. `closing`: the values at the latest closing of this parcel, on its row or on itself. */
export function codExceptionDue(place: CodPlace, now: CodAmounts, closing: CodAmounts | null): boolean {
  if (now.live === null) return false;
  if (!closing) return codProblem(place, now);
  if (now.live === closing.live && now.sent === closing.sent && now.accepted === closing.accepted) return false;
  // F-1: another COD than at the closing is a question again, also when it is the one that was sent: the carrier may have been told the other.
  return codProblem(place, now) || (closing.live !== null && now.live !== closing.live);
}
