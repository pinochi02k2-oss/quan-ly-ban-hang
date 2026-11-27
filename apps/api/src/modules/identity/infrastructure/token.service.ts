import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../../config';
import { signJwt, verifyJwt } from '../../../shared/infrastructure/security/jwt';
import { TokenIssuer, type AccessClaims, type SessionIds } from '../application/ports';

const AUDIENCE = 'lsc-api';

const accessSchema = z.object({
  sub: z.string(),
  tid: z.string(),
  mid: z.string(),
  scope: z.enum(['full', 'mfa_enroll']),
});
const mfaSchema = z.object({ sub: z.string(), tid: z.string(), mid: z.string() });

@Injectable()
export class TokenService extends TokenIssuer {
  readonly accessTtlSeconds: number;
  readonly refreshTtlSeconds: number;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    super();
    this.accessTtlSeconds = config.ACCESS_TOKEN_TTL_SECONDS;
    this.refreshTtlSeconds = config.REFRESH_TOKEN_TTL_SECONDS;
  }

  private now(): number {
    return Math.floor(Date.now() / 1000);
  }

  issueAccess(p: AccessClaims): string {
    const iat = this.now();
    return signJwt(
      { typ: 'access', aud: AUDIENCE, sub: p.userId, tid: p.tenantId, mid: p.membershipId, scope: p.scope, jti: randomUUID(), iat, exp: iat + this.accessTtlSeconds },
      this.config.JWT_SECRET,
    );
  }

  verifyAccess(token: string): AccessClaims | null {
    const raw = verifyJwt(token, this.config.JWT_SECRET, { aud: AUDIENCE, typ: 'access' });
    const parsed = raw ? accessSchema.safeParse(raw) : null;
    return parsed?.success ? { userId: parsed.data.sub, tenantId: parsed.data.tid, membershipId: parsed.data.mid, scope: parsed.data.scope } : null;
  }

  issueMfa(p: SessionIds): string {
    const iat = this.now();
    return signJwt(
      { typ: 'mfa', aud: AUDIENCE, sub: p.userId, tid: p.tenantId, mid: p.membershipId, iat, exp: iat + this.config.MFA_TOKEN_TTL_SECONDS },
      this.config.JWT_SECRET,
    );
  }

  verifyMfa(token: string): SessionIds | null {
    const raw = verifyJwt(token, this.config.JWT_SECRET, { aud: AUDIENCE, typ: 'mfa' });
    const parsed = raw ? mfaSchema.safeParse(raw) : null;
    return parsed?.success ? { userId: parsed.data.sub, tenantId: parsed.data.tid, membershipId: parsed.data.mid } : null;
  }

  newRefreshToken(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: this.hashRefreshToken(token) };
  }

  hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
