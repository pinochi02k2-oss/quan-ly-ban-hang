import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { conflict, unauthenticated } from '../../../../shared/application/errors';
import { TransactionRunner } from '../../../../shared/application/transaction';
import { AuditLog } from '../../../audit/application/audit-log.port';
import { CredentialCrypto, IdentityRepository } from '../ports';
import { SessionIssuer, type Session } from '../session-issuer';
import { TotpChecker } from '../totp-checker';

@Injectable()
export class BeginMfaEnrollment {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly identity: IdentityRepository,
    private readonly crypto: CredentialCrypto,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext): Promise<{ secret: string; otpauthUrl: string }> {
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
  ) {}

  execute(auth: AuthContext, code: string): Promise<Session> {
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
