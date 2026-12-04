import { Injectable } from '@nestjs/common';
import { unauthenticated } from '../../../../shared/application/errors';
import { TransactionRunner } from '../../../../shared/application/transaction';
import { TokenIssuer } from '../ports';
import { SessionIssuer, type Session } from '../session-issuer';
import { TotpChecker } from '../totp-checker';

@Injectable()
export class CompleteMfaLogin {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly tokens: TokenIssuer,
    private readonly totp: TotpChecker,
    private readonly sessions: SessionIssuer,
  ) {}

  execute(mfaToken: string, code: string): Promise<Session> {
    const ids = this.tokens.verifyMfa(mfaToken);
    if (!ids) throw unauthenticated('INVALID_MFA_TOKEN');
    return this.tx.inTenant(ids, async (t) => {
      if (!(await this.totp.check(t, ids.userId, code))) throw unauthenticated('INVALID_MFA_CODE');
      return this.sessions.start(t, ids, 'password+totp');
    });
  }
}
