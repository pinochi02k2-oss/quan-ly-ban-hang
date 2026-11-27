import type { Permission } from './permissions';

export type TokenScope = 'full' | 'mfa_enroll';

/** The authenticated caller, attached to each request by the auth guard. Permissions are loaded fresh per request. */
export interface AuthContext {
  userId: string;
  tenantId: string;
  membershipId: string;
  scope: TokenScope;
  permissions: ReadonlySet<Permission>;
  totpEnabled: boolean;
}
