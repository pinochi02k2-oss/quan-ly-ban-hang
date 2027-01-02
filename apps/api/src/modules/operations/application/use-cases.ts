import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { containsContactData } from '../../../shared/domain/contact-data';
import { forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { UsageReader } from '../../billing/application/billing';
import { ImportWarnings } from './import-warning';
import { OperationsRepository, type OperatorShopView, type ServiceAuthorizationView, type ShopSummaryView } from './ports';

const MAX_AUTHORIZATION_DAYS = 366;

const requireOwnStaff = (auth: AuthContext) => {
  // Operators can never manage a shop's authorizations, even if a scope were misconfigured.
  if (auth.actor.kind !== 'user') throw forbidden('OPERATORS_CANNOT_MANAGE_AUTHORIZATIONS');
};

/** Shop owner grants our company managed-operations access (scoped, time-boxed, revocable). */
@Injectable()
export class GrantServiceAuthorization {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly ops: OperationsRepository,
    private readonly audit: AuditLog,
    private readonly warnings: ImportWarnings,
  ) {}

  /**
   * O-42: a reason is required; a grant made after an earlier authorization ended (revoked or expired) is a re-grant
   * and names it. The insert takes the shop's authorization lock exclusively (trigger of 0045), so it is serialised
   * with any running File B result import.
   */
  execute(auth: AuthContext, p: { scopes: string[]; validUntil: Date; termsVersion: string; reason: string }): Promise<ServiceAuthorizationView> {
    requireOwnStaff(auth);
    const days = (p.validUntil.getTime() - Date.now()) / 86_400_000;
    if (days <= 0 || days > MAX_AUTHORIZATION_DAYS) throw invalid('INVALID_VALIDITY', { maxDays: MAX_AUTHORIZATION_DAYS });
    if (containsContactData(p.reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      const allowed = new Set(await this.ops.delegableScopes(t));
      const scopes = [...new Set(p.scopes)].sort();
      const rejected = scopes.filter((s) => !allowed.has(s));
      if (rejected.length) throw invalid('SCOPE_NOT_DELEGABLE', { scopes: rejected });
      await this.ops.lockAuthorizations(t, auth.tenantId); // before the predecessor is read: no revoke can slip in between
      const previous = (await this.ops.latestEndedAuthorization(t)) ?? null;
      const created = await this.ops.createAuthorization(t, {
        tenantId: auth.tenantId,
        scopes,
        validUntil: p.validUntil,
        termsVersion: p.termsVersion,
        grantedBy: auth.userId,
        reason: p.reason,
        previousAuthorizationId: previous,
      });
      await this.warnings.open(t, auth, 'AUTHORIZATION_GRANTED'); // rows of a File B may wait for an import that is blocked from now on (OD-8)
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'service_authorization.granted',
        entityType: 'service_authorization',
        entityId: created.id,
        data: { kind: previous ? 'REGRANT' : 'GRANT', scopes, validUntil: p.validUntil.toISOString(), termsVersion: p.termsVersion, reason: p.reason, previousAuthorizationId: previous },
      });
      return created;
    });
  }
}

@Injectable()
export class ListServiceAuthorizations {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly ops: OperationsRepository,
  ) {}

  execute(auth: AuthContext): Promise<ServiceAuthorizationView[]> {
    return this.tx.inTenant(auth, (t) => this.ops.listAuthorizations(t));
  }
}

/** Revocation takes effect on the operator's next request (access is evaluated per request). */
@Injectable()
export class RevokeServiceAuthorization {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly ops: OperationsRepository,
    private readonly audit: AuditLog,
    private readonly warnings: ImportWarnings,
  ) {}

  /** O-42: a reason is required; the update takes the shop's authorization lock exclusively (trigger of 0045). */
  execute(auth: AuthContext, id: string, reason: string): Promise<ServiceAuthorizationView> {
    requireOwnStaff(auth);
    if (containsContactData(reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      const existing = await this.ops.getAuthorization(t, id);
      if (!existing) throw notFound();
      const revoked = existing.status === 'revoked' ? existing : await this.ops.revokeAuthorization(t, id, auth.userId, reason);
      if (!revoked) throw notFound();
      if (existing.status !== 'revoked') {
        await this.warnings.endIfOver(t, auth, 'ROWS_OR_BLOCK');
        await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'service_authorization.revoked', entityType: 'service_authorization', entityId: id, data: { reason, scopes: existing.scopes } });
      }
      return revoked;
    });
  }
}

/**
 * Operations administrator assigns an operator to a shop under one of that shop's active
 * authorizations. Audited in both the shop and the platform tenant.
 */
@Injectable()
export class AssignOperator {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly ops: OperationsRepository,
    private readonly audit: AuditLog,
  ) {}

  async execute(
    auth: AuthContext,
    p: { tenantId: string; operatorUserId: string; operatorRole: string; serviceAuthorizationId: string; validUntil: Date | null },
  ): Promise<{ id: string }> {
    if (auth.actor.kind !== 'user') throw forbidden();
    await this.tx.inTenant(auth, async (t) => {
      if (!(await this.ops.isPlatformTenant(t, auth.tenantId)) || !(await this.ops.isOperationsAdmin(t, auth.userId))) {
        throw forbidden('OPERATIONS_ADMIN_REQUIRED');
      }
    });
    const created = await this.tx.inTenant({ tenantId: p.tenantId, userId: auth.userId }, async (t) => {
      const authorization = await this.ops.getAuthorization(t, p.serviceAuthorizationId);
      const usable = authorization && authorization.status === 'active' && authorization.validUntil.getTime() > Date.now();
      if (!usable) throw notFound();
      const a = await this.ops.createAssignment(t, { ...p, assignedBy: auth.userId });
      await this.audit.record(t, {
        tenantId: p.tenantId,
        actorUserId: auth.userId,
        action: 'operator.assigned',
        entityType: 'operator_assignment',
        entityId: a.id,
        data: { operatorUserId: p.operatorUserId, operatorRole: p.operatorRole, serviceAuthorizationId: p.serviceAuthorizationId },
      });
      return a;
    });
    await this.tx.inTenant(auth, (t) =>
      this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'ops.assignment_created',
        entityType: 'operator_assignment',
        entityId: created.id,
        data: { shopTenantId: p.tenantId, operatorUserId: p.operatorUserId, operatorRole: p.operatorRole },
      }),
    );
    return created;
  }
}

/** Shops the calling operator may currently operate (computed in the database from the caller alone). */
@Injectable()
export class ListMyShops {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly ops: OperationsRepository,
  ) {}

  execute(auth: AuthContext): Promise<OperatorShopView[]> {
    return this.tx.inTenant(auth, (t) => this.ops.operatorShops(t));
  }
}

/** Central dashboard: aggregates across authorized shops; every included shop records the read (OPS-07). */
@Injectable()
export class OpsDashboardSummary {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly ops: OperationsRepository,
    private readonly audit: AuditLog,
    private readonly usage: UsageReader,
  ) {}

  async execute(auth: AuthContext): Promise<ShopSummaryView[]> {
    const rows = await this.tx.inTenant(auth, (t) => this.ops.shopSummaries(t));
    const out: ShopSummaryView[] = [];
    for (const r of rows) {
      const u = await this.tx.inTenant({ tenantId: r.tenantId, userId: auth.userId }, async (t) => {
        await this.audit.record(t, { tenantId: r.tenantId, actorUserId: auth.userId, action: 'ops.dashboard_read', entityType: 'tenant', entityId: r.tenantId });
        return this.usage.summary(t);
      });
      out.push({ ...r, plan: u.plan?.code ?? null, ordersThisMonth: u.usage.orders, ordersPerMonthLimit: u.plan?.ordersPerMonth ?? null, overLimit: u.overLimit });
    }
    return out;
  }
}
