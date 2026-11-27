import type { Permission } from './permissions';

export type TokenScope = 'full' | 'mfa_enroll';

/** Who is acting: a shop's own staff, or a Central Operations operator acting in an authorized shop (ADR-005). */
export type Actor = { kind: 'user' } | { kind: 'operator'; assignmentId: string; homeTenantId: string };

/** The authenticated caller, attached to each request by the auth guard. Permissions are loaded fresh per request. */
export interface AuthContext {
  userId: string;
  tenantId: string;
  membershipId: string;
  scope: TokenScope;
  permissions: ReadonlySet<Permission>;
  totpEnabled: boolean;
  actor: Actor;
}
