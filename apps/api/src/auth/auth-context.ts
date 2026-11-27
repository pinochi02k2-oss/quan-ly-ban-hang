import type { Permission } from './permissions';

export type TokenScope = 'full' | 'mfa_enroll';

/** Attached to every authenticated request by AuthGuard. Permissions are loaded fresh per request. */
export interface AuthContext {
  userId: string;
  tenantId: string;
  membershipId: string;
  scope: TokenScope;
  permissions: ReadonlySet<Permission>;
  totpEnabled: boolean;
}

export const TOTP_CLOCK = Symbol('TOTP_CLOCK');
export type Clock = () => number;
