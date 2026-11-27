import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { unauthenticated } from '../../../../shared/application/errors';
import { TransactionRunner } from '../../../../shared/application/transaction';
import { AuditLog } from '../../../audit/application/audit-log.port';
import { SessionRepository, TokenIssuer } from '../ports';
import type { Session } from '../session-issuer';

/** Refresh-token rotation; reuse of a rotated token revokes the whole family and is audited. */
@Injectable()
export class RefreshSession {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly sessions: SessionRepository,
    private readonly tokens: TokenIssuer,
    private readonly audit: AuditLog,
  ) {}

  async execute(refreshToken: string): Promise<Session> {
    const next = this.tokens.newRefreshToken();
    const r = await this.tx.withoutTenant((t) =>
      this.sessions.rotate(t, this.tokens.hashRefreshToken(refreshToken), next.hash, this.tokens.refreshTtlSeconds),
    );
    if (r.status === 'reused' && r.tenantId && r.userId) {
      const { tenantId, userId } = r;
      await this.tx.inTenant({ tenantId, userId }, (t) =>
        this.audit.record(t, { tenantId, actorUserId: userId, action: 'auth.refresh.reuse_detected', entityType: 'user', entityId: userId }),
      );
    }
    if (r.status !== 'ok' || !r.userId || !r.tenantId || !r.membershipId) throw unauthenticated('INVALID_REFRESH_TOKEN');
    return {
      status: 'ok',
      accessToken: this.tokens.issueAccess({ userId: r.userId, tenantId: r.tenantId, membershipId: r.membershipId, scope: 'full' }),
      refreshToken: next.token,
      expiresIn: this.tokens.accessTtlSeconds,
    };
  }
}

/** Revokes every refresh token of the caller in the current tenant. */
@Injectable()
export class Logout {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly sessions: SessionRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext): Promise<void> {
    return this.tx.inTenant(auth, async (t) => {
      await this.sessions.revokeAllForUser(t, auth.userId);
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'auth.logout', entityType: 'user', entityId: auth.userId });
    });
  }
}
