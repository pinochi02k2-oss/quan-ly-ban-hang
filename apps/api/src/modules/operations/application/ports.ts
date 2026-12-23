import type { Tx } from '../../../shared/application/transaction';

export interface OperatorAccessGrant {
  assignmentId: string;
  operatorRole: string;
  /** operator role permissions ∩ the shop's authorized scopes */
  permissions: string[];
}

/** The HTTP path checks these two of the user before it asks; a caller of `resolveCurrentUser` must check them itself. */
export interface CurrentOperatorGrant extends OperatorAccessGrant {
  userStatus: string;
  totpEnabled: boolean;
}

/**
 * Resolves whether a platform operator may act in a shop right now (ADR-005). Used by the
 * authentication use case on every request that targets another tenant.
 */
export abstract class OperatorAccess {
  abstract resolve(tx: Tx, p: { userId: string; homeTenantId: string; targetTenantId: string }): Promise<OperatorAccessGrant | undefined>;
  /** The same rule for the transaction's user, when the home tenant is not known (a command, 11.H.2b). */
  abstract resolveCurrentUser(tx: Tx, targetTenantId: string): Promise<CurrentOperatorGrant | undefined>;
}

export interface ServiceAuthorizationView {
  id: string;
  scopes: string[];
  status: 'active' | 'revoked';
  validFrom: Date;
  validUntil: Date;
  termsVersion: string;
  grantedBy: string;
  grantedAt: Date;
  revokedBy: string | null;
  revokedAt: Date | null;
  /** 11.B.5 (O-42): NULL for authorizations granted before reasons existed. */
  grantReason: string | null;
  revokeReason: string | null;
  previousAuthorizationId: string | null;
}

export interface OperatorShopView {
  tenantId: string;
  slug: string;
  name: string;
  assignmentId: string;
  operatorRole: string;
  scopes: string[];
  validUntil: Date | null;
}

export interface ShopSummaryView {
  tenantId: string;
  slug: string;
  name: string;
  activeMembers: number;
  auditEvents24h: number;
  /** Subscription usage (FR-ANA-2), read in the shop's own context. */
  plan?: string | null;
  ordersThisMonth?: number;
  ordersPerMonthLimit?: number | null;
  overLimit?: string[];
}

export abstract class OperationsRepository {
  abstract delegableScopes(tx: Tx): Promise<string[]>;
  abstract createAuthorization(
    tx: Tx,
    p: { tenantId: string; scopes: string[]; validUntil: Date; termsVersion: string; grantedBy: string; reason: string; previousAuthorizationId: string | null },
  ): Promise<ServiceAuthorizationView>;
  abstract listAuthorizations(tx: Tx): Promise<ServiceAuthorizationView[]>;
  abstract getAuthorization(tx: Tx, id: string): Promise<ServiceAuthorizationView | undefined>;
  abstract revokeAuthorization(tx: Tx, id: string, revokedBy: string, reason: string): Promise<ServiceAuthorizationView | undefined>;
  /** O-42: the shop's authorization lock, exclusively (the same key as the 0045 triggers). */
  abstract lockAuthorizations(tx: Tx, tenantId: string): Promise<void>;
  /** O-42: the shop's latest authorization that was revoked or has expired, which a new grant names as its predecessor. */
  abstract latestEndedAuthorization(tx: Tx): Promise<string | undefined>;
  /** Home-tenant checks for the caller (RLS: own tenant / own operator row only). */
  abstract isPlatformTenant(tx: Tx, tenantId: string): Promise<boolean>;
  abstract isOperationsAdmin(tx: Tx, userId: string): Promise<boolean>;
  abstract createAssignment(
    tx: Tx,
    p: { tenantId: string; operatorUserId: string; operatorRole: string; serviceAuthorizationId: string; validUntil: Date | null; assignedBy: string },
  ): Promise<{ id: string }>;
  abstract operatorShops(tx: Tx): Promise<OperatorShopView[]>;
  abstract shopSummaries(tx: Tx): Promise<ShopSummaryView[]>;
}
