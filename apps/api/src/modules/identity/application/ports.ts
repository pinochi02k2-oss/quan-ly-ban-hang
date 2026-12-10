import type { TokenScope } from '../../../shared/domain/auth-context';
import type { Permission } from '../../../shared/domain/permissions';
import type { Tx } from '../../../shared/application/transaction';

// ---------------------------------------------------------------- persistence ports

export interface LoginUser {
  userId: string;
  passwordHash: string;
  totpEnabled: boolean;
  status: string;
}

export interface LoginMembership {
  tenantId: string;
  membershipId: string;
  requires2fa: boolean;
}

export interface RequestState {
  membershipStatus: string;
  tenantStatus: string;
  userStatus: string;
  totpEnabled: boolean;
  permissions: Permission[];
  privileged: boolean;
}

export interface MeProfile {
  userId: string;
  email: string;
  displayName: string;
  totpEnabled: boolean;
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
}

export abstract class IdentityRepository {
  /** SECURITY DEFINER lookup before any tenant context exists. */
  abstract findUserForLogin(tx: Tx, email: string): Promise<LoginUser | undefined>;
  abstract findMembershipForLogin(tx: Tx, userId: string, tenantSlug: string): Promise<LoginMembership | undefined>;
  abstract loadRequestState(tx: Tx, membershipId: string, userId: string): Promise<RequestState | undefined>;
  abstract getSealedTotpSecret(tx: Tx, userId: string): Promise<string | null>;
  abstract storePendingTotpSecret(tx: Tx, userId: string, sealed: string): Promise<void>;
  /** Atomically records a used TOTP step; false if the step (or a later one) was already used. */
  abstract consumeTotpStep(tx: Tx, userId: string, step: number, enable: boolean): Promise<boolean>;
  abstract getEmail(tx: Tx, userId: string): Promise<string>;
  abstract getProfile(tx: Tx, userId: string, tenantId: string): Promise<MeProfile>;
}

export type RotationStatus = 'ok' | 'invalid' | 'reused' | 'expired' | 'inactive';

export interface RotationResult {
  status: RotationStatus;
  userId: string | null;
  tenantId: string | null;
  membershipId: string | null;
}

export abstract class SessionRepository {
  abstract create(tx: Tx, s: { tenantId: string; userId: string; familyId: string; tokenHash: string; ttlSeconds: number }): Promise<void>;
  abstract rotate(tx: Tx, oldHash: string, newHash: string, ttlSeconds: number): Promise<RotationResult>;
  abstract revokeAllForUser(tx: Tx, userId: string): Promise<void>;
}

export interface MemberView {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  status: string;
  createdAt: Date;
  roles: string[];
}

export interface RoleView {
  id: string;
  code: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
}

export abstract class MembersRepository {
  abstract list(tx: Tx): Promise<MemberView[]>;
  abstract get(tx: Tx, membershipId: string): Promise<MemberView | undefined>;
  abstract listRoles(tx: Tx): Promise<RoleView[]>;
  abstract getRole(tx: Tx, roleId: string): Promise<RoleView | undefined>;
  /** Serialises role changes within the tenant (protects the last-owner invariant). */
  abstract lockRoleChanges(tx: Tx, tenantId: string): Promise<void>;
  abstract lockMembership(tx: Tx, membershipId: string): Promise<boolean>;
  abstract findRolesByCodes(tx: Tx, codes: string[]): Promise<{ id: string; code: string }[]>;
  abstract roleCodesOf(tx: Tx, membershipId: string): Promise<string[]>;
  /** Replaces the member's ordinary roles. Rows of the dedicated roles (11.B.2) are left untouched, whatever the list. */
  abstract replaceRoles(tx: Tx, p: { tenantId: string; membershipId: string; roleIds: string[]; grantedBy: string }): Promise<void>;
  /** Adds one role row. A second role of the same exclusive group (unique index of 0042) is refused `ROLE_CONFLICT`. */
  abstract addRole(tx: Tx, p: { tenantId: string; membershipId: string; roleId: string; grantedBy: string }): Promise<void>;
  /** Removes one role row; false when the member did not hold it. */
  abstract removeRole(tx: Tx, membershipId: string, roleId: string): Promise<boolean>;
  abstract countActiveOwners(tx: Tx): Promise<number>;
}

// ---------------------------------------------------------------- security ports

export interface SessionIds {
  userId: string;
  tenantId: string;
  membershipId: string;
}

export interface AccessClaims extends SessionIds {
  scope: TokenScope;
}

export abstract class TokenIssuer {
  abstract readonly accessTtlSeconds: number;
  abstract readonly refreshTtlSeconds: number;
  abstract issueAccess(p: AccessClaims): string;
  abstract verifyAccess(token: string): AccessClaims | null;
  abstract issueMfa(p: SessionIds): string;
  abstract verifyMfa(token: string): SessionIds | null;
  /** Opaque refresh token plus the hash that is stored. */
  abstract newRefreshToken(): { token: string; hash: string };
  abstract hashRefreshToken(token: string): string;
}

export abstract class CredentialCrypto {
  abstract verifyPassword(password: string, hash: string): Promise<boolean>;
  /** Equalises timing when the e-mail is unknown. */
  abstract burnPasswordCheck(password: string): Promise<void>;
  abstract generateTotpSecret(): Uint8Array;
  abstract sealTotpSecret(secret: Uint8Array, userId: string): string;
  abstract openTotpSecret(sealed: string, userId: string): Uint8Array;
  /** Returns the matched time step, or null. */
  abstract verifyTotp(secret: Uint8Array, code: string, nowMs: number): number | null;
  abstract encodeTotpSecret(secret: Uint8Array): string;
  abstract otpauthUrl(secret: Uint8Array, accountName: string): string;
}
