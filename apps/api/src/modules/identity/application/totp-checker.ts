import { Injectable } from '@nestjs/common';
import { Clock } from '../../../shared/application/clock';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { CredentialCrypto, IdentityRepository } from './ports';

/** Verifies a TOTP code and atomically consumes its time step, so a code can never be replayed. */
@Injectable()
export class TotpChecker {
  constructor(
    private readonly identity: IdentityRepository,
    private readonly crypto: CredentialCrypto,
    private readonly clock: Clock,
  ) {}

  async check(tx: Tx, userId: string, code: string, opts: { enable?: boolean } = {}): Promise<boolean> {
    const sealed = await this.identity.getSealedTotpSecret(tx, userId);
    if (!sealed) throw conflict('MFA_NOT_ENROLLED');
    const step = this.crypto.verifyTotp(this.crypto.openTotpSecret(sealed, userId), code, this.clock.now());
    if (step === null) return false;
    return this.identity.consumeTotpStep(tx, userId, step, opts.enable ?? false);
  }
}
