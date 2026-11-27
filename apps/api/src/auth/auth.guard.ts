import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC, MFA_ENROLLMENT_ALLOWED, REQUIRED_PERMISSIONS } from '../common/decorators';
import { Db } from '../db/db.service';
import type { AuthContext } from './auth-context';
import type { Permission } from './permissions';
import { TokenService } from './token.service';

/**
 * Global guard. Authenticates the bearer token, then reloads membership state and permissions
 * from the database on every request (so disabling a member or removing a role takes effect
 * immediately), enforces mandatory 2FA for privileged roles, and checks @RequirePermission.
 * Tenant identity comes only from the signed token, never from client-supplied headers or body.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly db: Db,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    const claims = token ? this.tokens.verifyAccess(token) : null;
    if (!claims) throw new UnauthorizedException({ error: 'unauthenticated' });

    const state = await this.db.withTenant({ tenantId: claims.tid, userId: claims.sub }, async (tx) => {
      const { rows } = await tx.query(
        `SELECT m.status AS membership_status, t.status AS tenant_status, u.status AS user_status,
                u.totp_enabled,
                coalesce(array_agg(DISTINCT rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions,
                coalesce(bool_or(p.is_privileged), false) AS privileged
           FROM memberships m
           JOIN tenants t ON t.id = m.tenant_id
           JOIN users u ON u.id = m.user_id
           LEFT JOIN membership_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
           LEFT JOIN role_permissions rp ON rp.tenant_id = mr.tenant_id AND rp.role_id = mr.role_id
           LEFT JOIN permissions p ON p.code = rp.permission_code
          WHERE m.id = $1 AND m.user_id = $2
          GROUP BY m.status, t.status, u.status, u.totp_enabled`,
        [claims.mid, claims.sub],
      );
      return rows[0] as
        | { membership_status: string; tenant_status: string; user_status: string; totp_enabled: boolean; permissions: Permission[]; privileged: boolean }
        | undefined;
    });
    if (!state || state.membership_status !== 'active' || state.tenant_status !== 'active' || state.user_status !== 'active') {
      throw new UnauthorizedException({ error: 'unauthenticated' });
    }

    const enrollmentRoute = this.reflector.getAllAndOverride<boolean>(MFA_ENROLLMENT_ALLOWED, targets) ?? false;
    const needsEnrollment = claims.scope !== 'full' || (state.privileged && !state.totp_enabled);
    if (needsEnrollment && !enrollmentRoute) throw new ForbiddenException({ error: 'mfa_enrollment_required' });

    const auth: AuthContext = {
      userId: claims.sub,
      tenantId: claims.tid,
      membershipId: claims.mid,
      scope: claims.scope,
      permissions: new Set(state.permissions),
      totpEnabled: state.totp_enabled,
    };
    const required = this.reflector.getAllAndOverride<Permission[]>(REQUIRED_PERMISSIONS, targets) ?? [];
    const missing = required.filter((p) => !auth.permissions.has(p));
    if (missing.length) throw new ForbiddenException({ error: 'forbidden', missing });

    req.auth = auth;
    return true;
  }
}
