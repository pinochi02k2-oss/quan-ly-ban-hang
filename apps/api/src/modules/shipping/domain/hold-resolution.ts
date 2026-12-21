import { RESOLVER_BASE_ROLES, type ResolverRefusal } from './resolution';

/**
 * Who may resolve an order hold, and what the decision is (ADR-016 amendment of 2026-12-07 A-1 … A-6; amendment of
 * 2026-12-12 H-3, H-6; docs/phase-11/HOLD_DESIGN_12A.md §6; Phase 11 step 12d). Pure. The same role rules as the
 * outcome resolution, with the hold's own dedicated role: `carrier_reconciliation_resolver`.
 */
export const HOLD_RESOLVER_ROLE = 'carrier_reconciliation_resolver';
/** A-3: the other roles of the exclusive group `carrier_duty`. */
export const HOLD_RESOLVER_CONFLICTING_ROLES: readonly string[] = Object.freeze(['carrier_file_submitter', 'carrier_outcome_resolver']);
export { RESOLVER_BASE_ROLES as HOLD_RESOLVER_BASE_ROLES };

/** O-21 in the order of §3.5: the resolver role, no other carrier role, then a base role. */
export function holdResolverRoleRefusal(roles: readonly string[]): Extract<ResolverRefusal, 'RESOLVER_ROLE_MISSING' | 'ROLE_CONFLICT' | 'RESOLVER_NOT_ELIGIBLE'> | null {
  if (!roles.includes(HOLD_RESOLVER_ROLE)) return 'RESOLVER_ROLE_MISSING';
  if (HOLD_RESOLVER_CONFLICTING_ROLES.some((r) => roles.includes(r))) return 'ROLE_CONFLICT';
  if (!RESOLVER_BASE_ROLES.some((r) => roles.includes(r))) return 'RESOLVER_NOT_ELIGIBLE';
  return null;
}

/**
 * H-6: what the resolver decided. Neither creates or changes a carrier row: the decision and its evidence are recorded and
 * the hold is released. The third decision, KEEP_LATE_WAYBILL (amendment of 2026-12-21, K-1), has its own route and use case
 * (`AdoptLateWaybill`) and creates no carrier row either.
 */
export const HOLD_DECISIONS = ['EXTRA_WAYBILL_CANCELLED', 'NO_DUPLICATE'] as const;
export type HoldDecision = (typeof HOLD_DECISIONS)[number];

/** Why the separation of duties excluded a person (A-5: the order's carrier rows; H-3: the case's own events). */
export type HoldSodRule = 'CREATOR' | 'REQUESTER' | 'DISPATCH_REQUESTER' | 'HOLD_REPORTER';
