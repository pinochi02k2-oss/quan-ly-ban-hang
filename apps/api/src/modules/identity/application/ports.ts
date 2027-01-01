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
  /** The user's membership in the current shop, whatever its status. */
  abstract findMembershipOf(tx: Tx, userId: string): Promise<string | undefined>;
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
  /** The same lock, shared: no role of the tenant changes until the transaction ends. */
  abstract holdRoles(tx: Tx, tenantId: string): Promise<void>;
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

export interface StepUpChallengeRow {
  id: string;
  actorUserId: string;
  stepUpPolicyId: string;
  policyVersion: string;
  permission: string;
  targetType: string;
  targetId: string;
  action: string;
  attemptCount: number;
  issuedAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
  correlationId: string;
  quotaRefusalAuditedAt: Date | null;
}

/** Storage of step-up TOTP (migration 0043). Tenant-scoped through RLS. */
export abstract class StepUpRepository {
  /** Serialises the step-up counts and the issuing of challenges of one actor (D6): `SELECT … FOR NO KEY UPDATE` on the user's row (ADR-023 LO-2). */
  abstract lockActor(tx: Tx, userId: string): Promise<void>;
  /** The challenge, locked (rank 1 of the lock order on verification). */
  abstract getForUpdate(tx: Tx, id: string): Promise<StepUpChallengeRow | undefined>;
  /** An unexpired, unconsumed challenge with attempts left for exactly this binding, if any. */
  abstract findReusable(tx: Tx, b: { actorUserId: string; action: string; targetType: string; targetId: string; now: Date; maxAttempts: number }): Promise<StepUpChallengeRow | undefined>;
  abstract countIssuedSince(tx: Tx, actorUserId: string, stepUpPolicyId: string, since: Date): Promise<number>;
  /** The issue time of the `limit`-th newest challenge in the window: the quota frees a slot when it leaves the window. */
  abstract slotFreesAt(tx: Tx, actorUserId: string, stepUpPolicyId: string, since: Date, limit: number): Promise<Date | undefined>;
  /** The latest challenge of the binding (actor, tenant, policy), which carries `quota_refusal_audited_at` (Round 26). */
  abstract latest(tx: Tx, actorUserId: string, stepUpPolicyId: string): Promise<StepUpChallengeRow | undefined>;
  abstract insert(tx: Tx, c: Omit<StepUpChallengeRow, 'id' | 'attemptCount' | 'consumedAt' | 'quotaRefusalAuditedAt'> & { tenantId: string }): Promise<StepUpChallengeRow>;
  abstract countAttempt(tx: Tx, id: string): Promise<void>;
  abstract consume(tx: Tx, id: string, at: Date): Promise<void>;
  /** Sets `quota_refusal_audited_at` unless the row is locked by a running verification; true when set. */
  abstract markQuotaAudited(tx: Tx, id: string, at: Date): Promise<boolean>;
  abstract countFailuresSince(tx: Tx, actorUserId: string, since: Date): Promise<number>;
  abstract recordFailure(tx: Tx, f: { tenantId: string; actorUserId: string; challengeId: string; stepUpPolicyId: string; occurredAt: Date; reasonCode: 'WRONG_CODE' | 'STEP_ALREADY_USED'; correlationId: string }): Promise<void>;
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
