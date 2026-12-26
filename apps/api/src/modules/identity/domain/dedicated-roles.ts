/**
 * The dedicated roles (ADR-016 §3.6): the three for the carrier (amendment of 2026-12-07 A-1 to A-4; step 11.B.2), the one for
 * confirming orders by hand and the one for deciding about changes of sent orders (X-1, Z-3; step 5 of 11.D, step E1 of 11.E). Pure.
 * The database holds the same rules in `dedicated_roles` and `dedicated_role_permissions` (migrations 0042, 0064 and 0065) and
 * enforces them with triggers; test/dedicated-roles.test.ts asserts that this copy equals the database.
 *
 * Each role is given and taken one at a time (O-20), only by a `shop_owner`, never to oneself (O-27, O-29, O-31),
 * only to an eligible member (O-17, O-32), never by `SetMemberRoles`, and a member holds at most one of the
 * roles of an exclusive group (O-34, A-3).
 */
export interface DedicatedRole {
  readonly code: string;
  readonly permissions: readonly string[];
  readonly exclusiveGroup: string;
  /** The recipient holds at least one of these roles when the role is granted. */
  readonly eligibleRoles: readonly string[];
  /** Who grants or revokes it for another member. */
  readonly grantorRole: string;
}

export const OWNER_ROLE = 'shop_owner';

export const DEDICATED_ROLES: readonly DedicatedRole[] = Object.freeze([
  { code: 'carrier_file_submitter', permissions: ['batches.submit_file_b'], exclusiveGroup: 'carrier_duty', eligibleRoles: ['order_staff', 'shop_manager'], grantorRole: OWNER_ROLE },
  {
    code: 'carrier_reconciliation_resolver',
    permissions: ['shipments.reconciliation.read_evidence', 'shipments.reconciliation.resolve'],
    exclusiveGroup: 'carrier_duty',
    eligibleRoles: ['shop_owner', 'shop_manager'],
    grantorRole: OWNER_ROLE,
  },
  { code: 'carrier_outcome_resolver', permissions: ['carrier.reconciliation.resolve'], exclusiveGroup: 'carrier_duty', eligibleRoles: ['shop_owner', 'shop_manager'], grantorRole: OWNER_ROLE },
  {
    code: 'order_confirmer',
    permissions: ['orders.confirm'],
    exclusiveGroup: 'order_confirmation', // of its own: it can be held next to a role for the carrier
    eligibleRoles: ['shop_owner', 'shop_admin', 'shop_manager', 'order_staff', 'customer_service'], // the ones with `orders.manage`
    grantorRole: OWNER_ROLE,
  },
  { code: 'order_change_approver', permissions: ['orders.change_request.approve'], exclusiveGroup: 'order_change_approval', eligibleRoles: ['shop_owner', 'shop_manager'], grantorRole: OWNER_ROLE },
]);

export function dedicatedRole(code: string): DedicatedRole | undefined {
  return DEDICATED_ROLES.find((r) => r.code === code);
}

export function isDedicatedRole(code: string): boolean {
  return dedicatedRole(code) !== undefined;
}

export type GrantRefusal = 'GRANTOR_NOT_OWNER' | 'SELF_GRANT_NOT_ALLOWED' | 'RECIPIENT_NOT_ELIGIBLE' | 'ROLE_CONFLICT' | 'MEMBER_NOT_ACTIVE';

/**
 * Why a grant of `role` is refused, or null when it may go ahead (the caller already knows the role is dedicated).
 * `recipientRoles` are the recipient's current roles; holding `role` already is not a refusal (the grant is idempotent).
 */
export function grantRefusal(
  role: DedicatedRole,
  p: { callerRoles: readonly string[]; callerUserId: string; recipientUserId: string; recipientRoles: readonly string[]; recipientActive: boolean },
): GrantRefusal | null {
  if (!p.callerRoles.includes(role.grantorRole)) return 'GRANTOR_NOT_OWNER';
  if (p.callerUserId === p.recipientUserId) return 'SELF_GRANT_NOT_ALLOWED';
  if (!p.recipientActive) return 'MEMBER_NOT_ACTIVE';
  if (p.recipientRoles.includes(role.code)) return null;
  const conflicting = DEDICATED_ROLES.some((r) => r.code !== role.code && r.exclusiveGroup === role.exclusiveGroup && p.recipientRoles.includes(r.code));
  if (conflicting) return 'ROLE_CONFLICT';
  if (!role.eligibleRoles.some((e) => p.recipientRoles.includes(e))) return 'RECIPIENT_NOT_ELIGIBLE';
  return null;
}
