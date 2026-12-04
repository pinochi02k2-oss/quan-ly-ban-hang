import { Injectable } from '@nestjs/common';
import { unauthenticated } from '../../../../shared/application/errors';
import { AUTH_LIMITS, RateLimiter, rateLimited } from '../../../../shared/application/rate-limiter';
import { TransactionRunner } from '../../../../shared/application/transaction';
import { AuditLog } from '../../../audit/application/audit-log.port';
import { CredentialCrypto, IdentityRepository, TokenIssuer } from '../ports';
import { SessionIssuer, type Session } from '../session-issuer';

export type LoginResult =
  | Session
  | { status: 'mfa_required'; mfaToken: string }
  | { status: 'mfa_enrollment_required'; accessToken: string; expiresIn: number };

/** Password step. One indistinguishable error for unknown e-mail, wrong password or wrong tenant. */
@Injectable()
export class Login {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly identity: IdentityRepository,
    private readonly crypto: CredentialCrypto,
    private readonly tokens: TokenIssuer,
    private readonly sessions: SessionIssuer,
    private readonly audit: AuditLog,
    private readonly limiter: RateLimiter,
  ) {}

  async execute(email: string, password: string, tenantSlug: string, clientIp: string): Promise<LoginResult> {
    const acctKey = `login:acct:${email.trim().toLowerCase()}`;
    const ip = await this.limiter.hit(`login:ip:${clientIp}`, AUTH_LIMITS.loginPerIp.limit, AUTH_LIMITS.loginPerIp.windowSeconds);
    if (!ip.allowed) throw rateLimited(ip.retryAfterSeconds);
    // Checked before the password, so a locked account stays locked even with the right password (RATE-01).
    const acct = await this.limiter.peek(acctKey, AUTH_LIMITS.loginPerAccount.windowSeconds);
    if (acct.count >= AUTH_LIMITS.loginPerAccount.limit) throw rateLimited(acct.retryAfterSeconds);
    try {
      const result = await this.attempt(email, password, tenantSlug);
      await this.limiter.reset(acctKey);
      return result;
    } catch (err) {
      await this.limiter.hit(acctKey, AUTH_LIMITS.loginPerAccount.limit, AUTH_LIMITS.loginPerAccount.windowSeconds);
      throw err;
    }
  }

  private async attempt(email: string, password: string, tenantSlug: string): Promise<LoginResult> {
    const user = await this.tx.withoutTenant((t) => this.identity.findUserForLogin(t, email));
    if (!user) {
      await this.crypto.burnPasswordCheck(password);
      throw unauthenticated('INVALID_CREDENTIALS');
    }
    const passwordOk = await this.crypto.verifyPassword(password, user.passwordHash);
    if (!passwordOk || user.status !== 'active') throw unauthenticated('INVALID_CREDENTIALS');

    const membership = await this.tx.withoutTenant((t) => this.identity.findMembershipForLogin(t, user.userId, tenantSlug));
    if (!membership) throw unauthenticated('INVALID_CREDENTIALS');

    const ids = { userId: user.userId, tenantId: membership.tenantId, membershipId: membership.membershipId };
    if (user.totpEnabled) return { status: 'mfa_required', mfaToken: this.tokens.issueMfa(ids) };

    if (membership.requires2fa) {
      await this.tx.inTenant(ids, (t) =>
        this.audit.record(t, {
          tenantId: ids.tenantId,
          actorUserId: ids.userId,
          action: 'auth.login.enrollment_required',
          entityType: 'membership',
          entityId: ids.membershipId,
        }),
      );
      return {
        status: 'mfa_enrollment_required',
        accessToken: this.tokens.issueAccess({ ...ids, scope: 'mfa_enroll' }),
        expiresIn: this.tokens.accessTtlSeconds,
      };
    }
    return this.tx.inTenant(ids, (t) => this.sessions.start(t, ids, 'password'));
  }
}
