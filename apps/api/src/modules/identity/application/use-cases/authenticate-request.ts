import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import type { Permission } from '../../../../shared/domain/permissions';
import { forbidden, unauthenticated } from '../../../../shared/application/errors';
import { TransactionRunner } from '../../../../shared/application/transaction';
import { IdentityRepository, TokenIssuer } from '../ports';

export interface RouteRequirements {
  /** Route is reachable with the restricted token of a privileged user who has not enrolled 2FA yet. */
  enrollmentRoute: boolean;
  required: Permission[];
}

/**
 * Authenticates a bearer token, then reloads membership state and permissions from the database
 * on every request (disabling a member or removing a role takes effect immediately), enforces
 * mandatory 2FA for privileged roles, and checks required permissions. The tenant comes only
 * from the signed token, never from client-supplied input.
 */
@Injectable()
export class AuthenticateRequest {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly tokens: TokenIssuer,
    private readonly identity: IdentityRepository,
  ) {}

  async execute(bearerToken: string | undefined, route: RouteRequirements): Promise<AuthContext> {
    const claims = bearerToken ? this.tokens.verifyAccess(bearerToken) : null;
    if (!claims) throw unauthenticated();

    const state = await this.tx.inTenant(claims, (t) => this.identity.loadRequestState(t, claims.membershipId, claims.userId));
    if (!state || state.membershipStatus !== 'active' || state.tenantStatus !== 'active' || state.userStatus !== 'active') {
      throw unauthenticated();
    }

    const needsEnrollment = claims.scope !== 'full' || (state.privileged && !state.totpEnabled);
    if (needsEnrollment && !route.enrollmentRoute) throw forbidden('MFA_ENROLLMENT_REQUIRED');

    const permissions = new Set(state.permissions);
    const missing = route.required.filter((p) => !permissions.has(p));
    if (missing.length) throw forbidden('FORBIDDEN', { missing });

    return {
      userId: claims.userId,
      tenantId: claims.tenantId,
      membershipId: claims.membershipId,
      scope: claims.scope,
      permissions,
      totpEnabled: state.totpEnabled,
    };
  }
}
