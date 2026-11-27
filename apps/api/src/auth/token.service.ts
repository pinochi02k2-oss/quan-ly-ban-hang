import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config';
import type { TokenScope } from './auth-context';
import { signJwt, verifyJwt, type BaseClaims } from './jwt';

const AUDIENCE = 'lsc-api';

export interface AccessClaims extends BaseClaims {
  typ: 'access';
  sub: string;
  tid: string;
  mid: string;
  scope: TokenScope;
  jti: string;
}

export interface MfaClaims extends BaseClaims {
  typ: 'mfa';
  sub: string;
  tid: string;
  mid: string;
}

@Injectable()
export class TokenService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private now(): number {
    return Math.floor(Date.now() / 1000);
  }

  issueAccess(p: { userId: string; tenantId: string; membershipId: string; scope: TokenScope }): string {
    const iat = this.now();
    const claims: AccessClaims = {
      typ: 'access',
      aud: AUDIENCE,
      sub: p.userId,
      tid: p.tenantId,
      mid: p.membershipId,
      scope: p.scope,
      jti: randomUUID(),
      iat,
      exp: iat + this.config.ACCESS_TOKEN_TTL_SECONDS,
    };
    return signJwt({ ...claims }, this.config.JWT_SECRET);
  }

  verifyAccess(token: string): AccessClaims | null {
    return verifyJwt<AccessClaims>(token, this.config.JWT_SECRET, { aud: AUDIENCE, typ: 'access' });
  }

  issueMfa(p: { userId: string; tenantId: string; membershipId: string }): string {
    const iat = this.now();
    const claims: MfaClaims = {
      typ: 'mfa',
      aud: AUDIENCE,
      sub: p.userId,
      tid: p.tenantId,
      mid: p.membershipId,
      iat,
      exp: iat + this.config.MFA_TOKEN_TTL_SECONDS,
    };
    return signJwt({ ...claims }, this.config.JWT_SECRET);
  }

  verifyMfa(token: string): MfaClaims | null {
    return verifyJwt<MfaClaims>(token, this.config.JWT_SECRET, { aud: AUDIENCE, typ: 'mfa' });
  }

  /** Opaque refresh token; only its SHA-256 is stored. */
  newRefreshToken(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: TokenService.hashRefresh(token) };
  }

  static hashRefresh(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  get refreshTtlSeconds(): number {
    return this.config.REFRESH_TOKEN_TTL_SECONDS;
  }
}
