import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { isPermission, type Permission } from '../../../../shared/domain/permissions';
import { forbidden, notFound, unauthenticated } from '../../../../shared/application/errors';
import { TransactionRunner } from '../../../../shared/application/transaction';
import { AuditLog } from '../../../audit/application/audit-log.port';
import { OperatorAccess } from '../../../operations/application/ports';
import { IdentityRepository, TokenIssuer } from '../ports';

export interface RouteRequirements {
  /** Route is reachable with the restricted token of a privileged user who has not enrolled 2FA yet. */
  enrollmentRoute: boolean;
  required: Permission[];
  /** X-Tenant-Id: a Central Operations operator selecting a shop (ADR-005). */
  requestedTenantId?: string;
  method: string;
  path: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Authenticates a bearer token, then reloads membership state and permissions from the database on
 * every request (disabling a member, removing a role or revoking a shop authorization takes effect
 * immediately), enforces mandatory 2FA, and checks required permissions. The tenant comes from the
 * signed token; X-Tenant-Id is honoured only for platform operators with a valid assignment.
 */
@Injectable()
export class AuthenticateRequest {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly tokens: TokenIssuer,
    private readonly identity: IdentityRepository,
    private readonly operatorAccess: OperatorAccess,
    private readonly audit: AuditLog,
  ) {}

  async execute(bearerToken: string | undefined, route: RouteRequirements): Promise<AuthContext> {
    const claims = bearerToken ? this.tokens.verifyAccess(bearerToken) : null;
    if (!claims) throw unauthenticated();

    const state = await this.tx.inTenant(claims, (t) => this.identity.loadRequestState(t, claims.membershipId, claims.userId));
    if (!state || state.membershipStatus !== 'active' || state.tenantStatus !== 'active' || state.userStatus !== 'active') {
      throw unauthenticated();
    }

    const target = route.requestedTenantId;
    if (target && target !== claims.tenantId) return this.asOperator(claims, state.totpEnabled, target, route);

    const needsEnrollment = claims.scope !== 'full' || (state.privileged && !state.totpEnabled);
    if (needsEnrollment && !route.enrollmentRoute) throw forbidden('MFA_ENROLLMENT_REQUIRED');
    return this.authorize(
      { userId: claims.userId, tenantId: claims.tenantId, membershipId: claims.membershipId, scope: claims.scope, totpEnabled: state.totpEnabled, actor: { kind: 'user' } },
      state.permissions,
      route.required,
    );
  }

  private async asOperator(
    claims: { userId: string; tenantId: string; scope: 'full' | 'mfa_enroll' },
    totpEnabled: boolean,
    target: string,
    route: RouteRequirements,
  ): Promise<AuthContext> {
    // Unknown shop, no assignment, revoked or expired authorization: indistinguishable 404 (no existence leak).
    if (!UUID.test(target)) throw notFound();
    const grant = await this.tx.withoutTenant((t) =>
      this.operatorAccess.resolve(t, { userId: claims.userId, homeTenantId: claims.tenantId, targetTenantId: target }),
    );
    if (!grant) throw notFound();
    if (claims.scope !== 'full' || !totpEnabled) throw forbidden('MFA_ENROLLMENT_REQUIRED');

    const auth = this.authorize(
      {
        userId: claims.userId,
        tenantId: target,
        membershipId: grant.assignmentId,
        scope: claims.scope,
        totpEnabled,
        actor: { kind: 'operator', assignmentId: grant.assignmentId, homeTenantId: claims.tenantId },
      },
      grant.permissions.filter(isPermission),
      route.required,
    );
    // Every operator request is recorded in the shop's own audit log (Directive §4B).
    await this.tx.inTenant({ tenantId: target, userId: claims.userId }, (t) =>
      this.audit.record(t, {
        tenantId: target,
        actorUserId: claims.userId,
        action: 'ops.request',
        entityType: 'operator_assignment',
        entityId: grant.assignmentId,
        data: { method: route.method, path: route.path, operatorRole: grant.operatorRole },
      }),
    );
    return auth;
  }

  private authorize(base: Omit<AuthContext, 'permissions'>, granted: Permission[], required: Permission[]): AuthContext {
    const permissions = new Set(granted);
    const missing = required.filter((p) => !permissions.has(p));
    if (missing.length) throw forbidden('FORBIDDEN', { missing });
    return { ...base, permissions };
  }
}
