/**
 * Who may resolve a carrier outcome, by role (ADR-016 §3.5 MR2, O-17, O-21, O-34; amendment of 2026-12-07 A-1, A-3, A-4,
 * A-5; founder decision 11.B.9 Q3; Phase 11 step 11.B.9b). What the evidence must be: shared/domain/evidence.ts. Pure. The
 * separation of duties against the row's creator, the dispatch requesters and the request's requester is the
 * database trigger of 0050 and its use-case copy.
 */
export const OUTCOME_RESOLVER_ROLE = 'carrier_outcome_resolver';
/** O-17, A-4: the resolver still holds one of these at the moment it acts (O-21). */
export const RESOLVER_BASE_ROLES: readonly string[] = Object.freeze(['shop_owner', 'shop_manager']);
/** A-3: the other roles of the exclusive group `carrier_duty`. */
export const RESOLVER_CONFLICTING_ROLES: readonly string[] = Object.freeze(['carrier_file_submitter', 'carrier_reconciliation_resolver']);

export type ResolverRefusal = 'OPERATOR_NOT_ALLOWED' | 'RESOLVER_ROLE_MISSING' | 'ROLE_CONFLICT' | 'RESOLVER_NOT_ELIGIBLE' | 'SEPARATION_OF_DUTIES' | 'NO_ELIGIBLE_RESOLVER';

/** O-21 in the order of §3.5: the resolver role, no other carrier role, then a base role. */
export function resolverRoleRefusal(roles: readonly string[]): 'RESOLVER_ROLE_MISSING' | 'ROLE_CONFLICT' | 'RESOLVER_NOT_ELIGIBLE' | null {
  if (!roles.includes(OUTCOME_RESOLVER_ROLE)) return 'RESOLVER_ROLE_MISSING';
  if (RESOLVER_CONFLICTING_ROLES.some((r) => roles.includes(r))) return 'ROLE_CONFLICT';
  if (!RESOLVER_BASE_ROLES.some((r) => roles.includes(r))) return 'RESOLVER_NOT_ELIGIBLE';
  return null;
}
