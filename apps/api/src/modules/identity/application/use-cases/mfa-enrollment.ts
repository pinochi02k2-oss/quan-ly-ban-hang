import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { conflict, unauthenticated } from '../../../../shared/application/errors';
import { AUTH_LIMITS, RateLimiter, rateLimited } from '../../../../shared/application/rate-limiter';
import { TransactionRunner } from '../../../../shared/application/transaction';
import { AuditLog } from '../../../audit/application/audit-log.port';
import { CredentialCrypto, IdentityRepository } from '../ports';
import { SessionIssuer, type Session } from '../session-issuer';
import { TotpChecker } from '../totp-checker';

/** STP-10: at most 30 calls per minute per user on each enrolment route; refused with RATE_LIMITED. Separate from the TOTP counter. */
async function enforceEnrollmentLimit(limiter: RateLimiter, route: 'begin' | 'activate', userId: string): Promise<void> {
  const { limit, windowSeconds } = AUTH_LIMITS.enrollmentPerUser;
  const d = await limiter.hit(`mfa-enroll:${route}:${userId}`, limit, windowSeconds);
  if (!d.allowed) throw rateLimited(d.retryAfterSeconds);
}

@Injectable()
export class BeginMfaEnrollment {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly identity: IdentityRepository,
    private readonly crypto: CredentialCrypto,
    private readonly audit: AuditLog,
    private readonly limiter: RateLimiter,
  ) {}

  async execute(auth: AuthContext): Promise<{ secret: string; otpauthUrl: string }> {
    await enforceEnrollmentLimit(this.limiter, 'begin', auth.userId);
    if (auth.totpEnabled) throw conflict('MFA_ALREADY_ENABLED');
    const secret = this.crypto.generateTotpSecret();
    return this.tx.inTenant(auth, async (t) => {
      const email = await this.identity.getEmail(t, auth.userId);
      await this.identity.storePendingTotpSecret(t, auth.userId, this.crypto.sealTotpSecret(secret, auth.userId));
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'auth.mfa.enrollment_started',
        entityType: 'user',
        entityId: auth.userId,
      });
      return { secret: this.crypto.encodeTotpSecret(secret), otpauthUrl: this.crypto.otpauthUrl(secret, email) };
    });
  }
}

/** Confirms the authenticator app works, enables 2FA and upgrades to a full session. */
@Injectable()
export class ActivateMfa {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly totp: TotpChecker,
    private readonly sessions: SessionIssuer,
    private readonly audit: AuditLog,
    private readonly limiter: RateLimiter,
  ) {}

  async execute(auth: AuthContext, code: string): Promise<Session> {
    await enforceEnrollmentLimit(this.limiter, 'activate', auth.userId);
    if (auth.totpEnabled) throw conflict('MFA_ALREADY_ENABLED');
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.totp.check(t, auth.userId, code, { enable: true }))) throw unauthenticated('INVALID_MFA_CODE');
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'auth.mfa.enabled',
        entityType: 'user',
        entityId: auth.userId,
      });
      return this.sessions.start(t, auth, 'password+totp');
    });
  }
}
