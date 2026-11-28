import type { Tx } from '../../../shared/application/transaction';

export interface OperatorAccessGrant {
  assignmentId: string;
  operatorRole: string;
  /** operator role permissions ∩ the shop's authorized scopes */
  permissions: string[];
}

/**
 * Resolves whether a platform operator may act in a shop right now (ADR-005). Used by the
 * authentication use case on every request that targets another tenant.
 */
export abstract class OperatorAccess {
  abstract resolve(tx: Tx, p: { userId: string; homeTenantId: string; targetTenantId: string }): Promise<OperatorAccessGrant | undefined>;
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
  abstract createAuthorization(tx: Tx, p: { tenantId: string; scopes: string[]; validUntil: Date; termsVersion: string; grantedBy: string }): Promise<ServiceAuthorizationView>;
  abstract listAuthorizations(tx: Tx): Promise<ServiceAuthorizationView[]>;
  abstract getAuthorization(tx: Tx, id: string): Promise<ServiceAuthorizationView | undefined>;
  abstract revokeAuthorization(tx: Tx, id: string, revokedBy: string): Promise<ServiceAuthorizationView | undefined>;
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
