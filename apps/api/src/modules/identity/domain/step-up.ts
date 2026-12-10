/**
 * The step-up TOTP policy (ADR-016 §3.4 O-18, O-22; design docs/phase-11/O22_STEP_UP_DESIGN.md Rounds 18–27).
 * Code constants, version-controlled (D8): a change of a limit is a change of this file and of `STEP_UP_POLICY_VERSION`.
 * Pure.
 */
export const STEP_UP_POLICY_VERSION = 'SU-1';

export interface ProtectedAction {
  /** Also the `step_up_policy_id` of its challenges: one policy per protected action (Round 19). */
  readonly action: string;
  readonly permission: string;
  readonly targetType: string;
}

/** Exactly three protected actions (Round 25; amendment of 2026-12-07 A-6). None is implemented yet (R-13). */
export const PROTECTED_ACTIONS: readonly ProtectedAction[] = Object.freeze([
  { action: 'file_b_start', permission: 'batches.submit_file_b', targetType: 'export_version' },
  { action: 'carrier_outcome_resolve', permission: 'carrier.reconciliation.resolve', targetType: 'carrier_result' },
  { action: 'shipment_hold_resolve', permission: 'shipments.reconciliation.resolve', targetType: 'shipment' },
]);

export function protectedAction(action: string): ProtectedAction | undefined {
  return PROTECTED_ACTIONS.find((a) => a.action === action);
}

export const STEP_UP_LIMITS = Object.freeze({
  /** A challenge lives five minutes. */
  challengeTtlMs: 5 * 60_000,
  /** At most five verification attempts per challenge. */
  attemptsPerChallenge: 5,
  /** At most five failed step-ups per actor per tenant in a rolling window (D2), counted from the failure records. */
  failuresPerActor: 5,
  /** At most three newly issued challenges per actor, tenant and protected action in a rolling window (D3). */
  challengesPerAction: 3,
  /** The rolling window of both limits, and of the quota refusal audit (Round 26). */
  windowMs: 15 * 60_000,
});

/** What a step-up verification decided. A refusal never tells why (a used step and a wrong code look the same). */
export type StepUpRefusal = 'NO_CHALLENGE' | 'BINDING_MISMATCH' | 'EXPIRED' | 'CONSUMED' | 'ATTEMPTS_EXHAUSTED' | 'LOCKED_OUT' | 'WRONG_CODE' | 'STEP_ALREADY_USED';
