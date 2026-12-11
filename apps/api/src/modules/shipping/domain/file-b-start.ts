/**
 * Who may start a manual File B submission, by role (ADR-016 §3.4 O-37, O-41, O-34; 11.B.6b). Pure. The separation of
 * duties against the version's creator and the batch's deciders is the database function `file_b_starter_refusal()`.
 */
export const FILE_B_SUBMITTER_ROLE = 'carrier_file_submitter';
/** O-37: the starter still holds one of these. */
export const FILE_B_BASE_ROLES: readonly string[] = Object.freeze(['order_staff', 'shop_manager']);
/** O-34, A-3: the other roles of the exclusive group `carrier_duty`. */
export const FILE_B_CONFLICTING_ROLES: readonly string[] = Object.freeze(['carrier_reconciliation_resolver', 'carrier_outcome_resolver']);

export type FileBStartRefusal = 'OPERATOR_NOT_ALLOWED' | 'IDENTITY_UNVERIFIED' | 'FILE_B_NOT_ELIGIBLE' | 'ROLE_CONFLICT' | 'SEPARATION_OF_DUTIES' | 'NO_ELIGIBLE_SUBMITTER';

/** The role conditions of O-37 at the moment of the start, in the order of §3.4: dedicated role, then resolver role, then base role. */
export function starterRoleRefusal(roles: readonly string[]): 'FILE_B_NOT_ELIGIBLE' | 'ROLE_CONFLICT' | null {
  if (!roles.includes(FILE_B_SUBMITTER_ROLE)) return 'FILE_B_NOT_ELIGIBLE';
  if (FILE_B_CONFLICTING_ROLES.some((r) => roles.includes(r))) return 'ROLE_CONFLICT';
  if (!FILE_B_BASE_ROLES.some((r) => roles.includes(r))) return 'FILE_B_NOT_ELIGIBLE';
  return null;
}
