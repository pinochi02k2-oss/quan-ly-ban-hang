import { Injectable } from '@nestjs/common';
import { Clock } from '../../../shared/application/clock';
import { conflict } from '../../../shared/application/errors';
import { AUTH_LIMITS, RateLimiter, rateLimited } from '../../../shared/application/rate-limiter';
import type { Tx } from '../../../shared/application/transaction';
import { CredentialCrypto, IdentityRepository } from './ports';

/** Verifies a TOTP code and atomically consumes its time step, so a code can never be replayed. */
@Injectable()
export class TotpChecker {
  constructor(
    private readonly identity: IdentityRepository,
    private readonly crypto: CredentialCrypto,
    private readonly clock: Clock,
    private readonly limiter: RateLimiter,
  ) {}

  /** At most AUTH_LIMITS.mfaPerUser wrong codes per window; a correct code resets the counter (RATE-02). */
  async check(tx: Tx, userId: string, code: string, opts: { enable?: boolean } = {}): Promise<boolean> {
    const key = `mfa:${userId}`;
    const { limit, windowSeconds } = AUTH_LIMITS.mfaPerUser;
    const before = await this.limiter.peek(key, windowSeconds);
    if (before.count >= limit) throw rateLimited(before.retryAfterSeconds);
    const ok = await this.verify(tx, userId, code, opts);
    if (ok) await this.limiter.reset(key);
    else await this.limiter.hit(key, limit, windowSeconds);
    return ok;
  }

  private async verify(tx: Tx, userId: string, code: string, opts: { enable?: boolean }): Promise<boolean> {
    const sealed = await this.identity.getSealedTotpSecret(tx, userId);
    if (!sealed) throw conflict('MFA_NOT_ENROLLED');
    const step = this.crypto.verifyTotp(this.crypto.openTotpSecret(sealed, userId), code, this.clock.now());
    if (step === null) return false;
    return this.identity.consumeTotpStep(tx, userId, step, opts.enable ?? false);
  }
}
