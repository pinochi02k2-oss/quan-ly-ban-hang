/**
 * The lookup schedule of an UNKNOWN carrier row (ADR-016 §3.3 "Lookup schedule"; N-3 provisional; NR-1, NR-2, OD-1,
 * OD-2; Phase 11 step 11.B.8b). Pure. The row is only ever looked up on this schedule, never resent.
 */

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** N-3: 30 s, 2 min, 10 min, 30 min, 1 h after `uncertain_at`, then every hour. */
export const LOOKUP_SLOTS_MS: readonly number[] = Object.freeze([30 * SECOND, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE, HOUR]);
/** NR-2: 24 hours after the first uncertain outcome, never reset. */
export const LOOKUP_THRESHOLD_MS = 24 * HOUR;
/** OD-2: the first lookup of a new send. */
export const FIRST_LOOKUP_AFTER_SEND_MS = 30 * SECOND;
/** Founder decision 11.B.8b Q3 (code constants): the job runs every 30 s and holds a claimed row for 2 min. */
export const LOOKUP_JOB_INTERVAL_MS = 30 * SECOND;
export const LOOKUP_LEASE_MS = 2 * MINUTE;

/** The slot `k` (0-based) after `uncertainAt`: the five fixed slots, then hourly. */
function slot(uncertainAt: number, k: number): number {
  return k < LOOKUP_SLOTS_MS.length ? uncertainAt + LOOKUP_SLOTS_MS[k]! : uncertainAt + HOUR * (k - LOOKUP_SLOTS_MS.length + 2);
}

/**
 * When to look the row up next, from `now`.
 * - After a send that no lookup has followed yet: 30 s after that send (OD-2), or now if that time has passed.
 * - Otherwise the first schedule slot strictly after `now` (NR-1: missed slots are not replayed one by one; the job
 *   makes one catch-up lookup when it runs, then this gives the next future slot).
 */
export function nextLookupAt(p: { uncertainAt: Date; lastSentAt: Date | null; lookupsSinceSend: number; now: Date }): Date {
  const now = p.now.getTime();
  if (p.lastSentAt && p.lookupsSinceSend === 0) return new Date(Math.max(now, p.lastSentAt.getTime() + FIRST_LOOKUP_AFTER_SEND_MS));
  const u = p.uncertainAt.getTime();
  let k = 0;
  while (slot(u, k) <= now) k++;
  return new Date(slot(u, k));
}

/**
 * After a lookup that could not decide (the carrier's lookup failed), does the row leave UNKNOWN for
 * MANUAL_RECONCILIATION? Only past the threshold (NR-2), and never on the first lookup of the latest send: that one
 * keeps the row UNKNOWN for one more scheduled lookup (OD-1). `lookupsSinceSend` counts this lookup too.
 */
export function thresholdReached(p: { uncertainAt: Date; lookupsSinceSend: number; now: Date }): boolean {
  return p.now.getTime() - p.uncertainAt.getTime() >= LOOKUP_THRESHOLD_MS && p.lookupsSinceSend >= 2;
}

/**
 * After an attempt that made no lookup at all (the account or the adapter cannot be used, or LSC itself failed), does the row
 * leave UNKNOWN for MANUAL_RECONCILIATION? (ADR-016 N-3: after 24 hours, whatever the number of attempts; step 13.F.)
 * As with `thresholdReached`, one attempt alone is not enough: an earlier one could not decide either, by a lookup since the
 * latest send or by an attempt like this one. So a row whose job stood still for a day keeps one more slot (OD-1).
 */
export function undecidedThresholdReached(p: { uncertainAt: Date; lookupsSinceSend: number; attemptedBefore: boolean; now: Date }): boolean {
  return p.now.getTime() - p.uncertainAt.getTime() >= LOOKUP_THRESHOLD_MS && (p.lookupsSinceSend >= 1 || p.attemptedBefore);
}

/** Why an attempt made no lookup. Written as the row's last error, so that the next attempt knows of it; every answer of the carrier overwrites it. */
export type NoLookup = 'LOOKUP_NOT_POSSIBLE' | 'LOOKUP_ERROR';
export const isNoLookup = (code: string | null): code is NoLookup => code === 'LOOKUP_NOT_POSSIBLE' || code === 'LOOKUP_ERROR';
/** The reason of the reconciliation request when such an attempt ends the row's time in UNKNOWN. */
export const NO_LOOKUP_THRESHOLD: Readonly<Record<NoLookup, string>> = Object.freeze({ LOOKUP_NOT_POSSIBLE: 'LOOKUP_THRESHOLD_NO_ACCOUNT', LOOKUP_ERROR: 'LOOKUP_THRESHOLD_ERROR' });

/** A claimed row that cannot be looked up now (no usable account or adapter, or the lookup threw) waits this long. */
export const LOOKUP_DEFER_MS = HOUR;
