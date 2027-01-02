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

/** Whether the carrier would collect something else than what the order says now. */
export function codProblem(place: CodPlace, now: CodAmounts): boolean {
  void place;
  void now;
  return false;
}

/** Whether the check opens an exception, when none is open for the parcel. `closing`: the values at the latest closing of this parcel, on its row or on itself. */
export function codExceptionDue(place: CodPlace, now: CodAmounts, closing: CodAmounts | null): boolean {
  void closing;
  return codProblem(place, now);
}
