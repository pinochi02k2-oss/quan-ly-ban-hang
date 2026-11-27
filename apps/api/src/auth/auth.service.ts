import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../config';
import { Db, type Tx } from '../db/db.service';
import { TOTP_CLOCK, type AuthContext, type Clock } from './auth-context';
import { burnPasswordCheck, verifyPassword } from './password';
import { SecretBox } from './secretbox';
import { TokenService } from './token.service';
import { base32Encode, generateTotpSecret, otpauthUrl, verifyTotp } from './totp';

export interface Session {
  status: 'ok';
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export type LoginResult =
  | Session
  | { status: 'mfa_required'; mfaToken: string }
  | { status: 'mfa_enrollment_required'; accessToken: string; expiresIn: number };

const INVALID_CREDENTIALS = { error: 'invalid_credentials' };
const TOTP_ISSUER = 'LSC Platform';

@Injectable()
export class AuthService {
  private readonly box: SecretBox;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(TOTP_CLOCK) private readonly clock: Clock,
    private readonly db: Db,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
  ) {
    this.box = new SecretBox(config.TOTP_ENCRYPTION_KEY);
  }

  async login(email: string, password: string, tenantSlug: string): Promise<LoginResult> {
    const user = await this.db.withoutTenant(async (tx) => {
      const { rows } = await tx.query('SELECT * FROM auth_find_user_by_email($1)', [email]);
      return rows[0] as { user_id: string; password_hash: string; totp_enabled: boolean; status: string } | undefined;
    });
    if (!user) {
      await burnPasswordCheck(password);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    const passwordOk = await verifyPassword(password, user.password_hash);
    if (!passwordOk || user.status !== 'active') throw new UnauthorizedException(INVALID_CREDENTIALS);

    const membership = await this.db.withoutTenant(async (tx) => {
      const { rows } = await tx.query('SELECT * FROM auth_find_membership($1, $2)', [user.user_id, tenantSlug]);
      return rows[0] as { tenant_id: string; membership_id: string; requires_2fa: boolean } | undefined;
    });
    if (!membership) throw new UnauthorizedException(INVALID_CREDENTIALS);

    const ids = { userId: user.user_id, tenantId: membership.tenant_id, membershipId: membership.membership_id };

    if (user.totp_enabled) {
      return { status: 'mfa_required', mfaToken: this.tokens.issueMfa(ids) };
    }
    if (membership.requires_2fa) {
      await this.db.withTenant(ids, (tx) =>
        this.audit.record(tx, { tenantId: ids.tenantId, actorUserId: ids.userId, action: 'auth.login.enrollment_required', entityType: 'membership', entityId: ids.membershipId }),
      );
      return {
        status: 'mfa_enrollment_required',
        accessToken: this.tokens.issueAccess({ ...ids, scope: 'mfa_enroll' }),
        expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      };
    }
    return this.db.withTenant(ids, (tx) => this.startSession(tx, ids, 'password'));
  }

  async completeMfa(mfaToken: string, code: string): Promise<Session> {
    const claims = this.tokens.verifyMfa(mfaToken);
    if (!claims) throw new UnauthorizedException({ error: 'invalid_mfa_token' });
    const ids = { userId: claims.sub, tenantId: claims.tid, membershipId: claims.mid };
    return this.db.withTenant(ids, async (tx) => {
      const step = await this.checkTotp(tx, ids.userId, code);
      if (step === null) {
        throw new UnauthorizedException({ error: 'invalid_mfa_code' });
      }
      return this.startSession(tx, ids, 'password+totp');
    });
  }

  async beginEnrollment(auth: AuthContext): Promise<{ secret: string; otpauthUrl: string }> {
    if (auth.totpEnabled) throw new ConflictException({ error: 'mfa_already_enabled' });
    const secret = generateTotpSecret();
    return this.db.withTenant(auth, async (tx) => {
      const { rows } = await tx.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [auth.userId]);
      await tx.query('UPDATE users SET totp_secret_enc = $2, totp_last_used_step = NULL WHERE id = $1 AND NOT totp_enabled', [
        auth.userId,
        this.box.seal(secret, `totp:${auth.userId}`),
      ]);
      await this.audit.record(tx, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'auth.mfa.enrollment_started', entityType: 'user', entityId: auth.userId });
      return { secret: base32Encode(secret), otpauthUrl: otpauthUrl(secret, rows[0]!.email, TOTP_ISSUER) };
    });
  }

  /** Confirms the authenticator app works, enables 2FA and upgrades to a full session. */
  async activateEnrollment(auth: AuthContext, code: string): Promise<Session> {
    if (auth.totpEnabled) throw new ConflictException({ error: 'mfa_already_enabled' });
    return this.db.withTenant(auth, async (tx) => {
      const step = await this.checkTotp(tx, auth.userId, code, { enable: true });
      if (step === null) throw new UnauthorizedException({ error: 'invalid_mfa_code' });
      await this.audit.record(tx, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'auth.mfa.enabled', entityType: 'user', entityId: auth.userId });
      return this.startSession(tx, auth, 'password+totp');
    });
  }

  async refresh(refreshToken: string): Promise<Session> {
    const next = this.tokens.newRefreshToken();
    const result = await this.db.withoutTenant(async (tx) => {
      const { rows } = await tx.query('SELECT * FROM auth_rotate_refresh_token($1, $2, $3)', [
        TokenService.hashRefresh(refreshToken),
        next.hash,
        this.tokens.refreshTtlSeconds,
      ]);
      return rows[0] as { o_status: string; o_user_id: string | null; o_tenant_id: string | null; o_membership_id: string | null };
    });
    if (result.o_status === 'reused' && result.o_tenant_id && result.o_user_id) {
      await this.db.withTenant({ tenantId: result.o_tenant_id, userId: result.o_user_id }, (tx) =>
        this.audit.record(tx, { tenantId: result.o_tenant_id!, actorUserId: result.o_user_id, action: 'auth.refresh.reuse_detected', entityType: 'user', entityId: result.o_user_id }),
      );
    }
    if (result.o_status !== 'ok') throw new UnauthorizedException({ error: 'invalid_refresh_token' });
    return {
      status: 'ok',
      accessToken: this.tokens.issueAccess({ userId: result.o_user_id!, tenantId: result.o_tenant_id!, membershipId: result.o_membership_id!, scope: 'full' }),
      refreshToken: next.token,
      expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  /** Revokes every refresh token of the caller in the current tenant. */
  async logout(auth: AuthContext): Promise<void> {
    await this.db.withTenant(auth, async (tx) => {
      await tx.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [auth.userId]);
      await this.audit.record(tx, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'auth.logout', entityType: 'user', entityId: auth.userId });
    });
  }

  private async startSession(
    tx: Tx,
    ids: { userId: string; tenantId: string; membershipId: string },
    method: string,
  ): Promise<Session> {
    const refresh = this.tokens.newRefreshToken();
    await tx.query(
      `INSERT INTO refresh_tokens (tenant_id, user_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
      [ids.tenantId, ids.userId, randomUUID(), refresh.hash, this.tokens.refreshTtlSeconds],
    );
    await this.audit.record(tx, { tenantId: ids.tenantId, actorUserId: ids.userId, action: 'auth.login.succeeded', entityType: 'membership', entityId: ids.membershipId, data: { method } });
    return {
      status: 'ok',
      accessToken: this.tokens.issueAccess({ ...ids, scope: 'full' }),
      refreshToken: refresh.token,
      expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  /** Verifies a TOTP code and atomically consumes its time step, so a code can never be replayed. */
  private async checkTotp(tx: Tx, userId: string, code: string, opts: { enable?: boolean } = {}): Promise<number | null> {
    const { rows } = await tx.query<{ secret: string | null }>('SELECT auth_user_totp_secret($1) AS secret', [userId]);
    const sealed = rows[0]?.secret;
    if (!sealed) throw new ConflictException({ error: 'mfa_not_enrolled' });
    const step = verifyTotp(this.box.open(sealed, `totp:${userId}`), code, this.clock());
    if (step === null) return null;
    const res = await tx.query(
      `UPDATE users SET totp_last_used_step = $2, totp_enabled = (totp_enabled OR $3)
        WHERE id = $1 AND (totp_last_used_step IS NULL OR totp_last_used_step < $2)`,
      [userId, step, opts.enable ?? false],
    );
    return res.rowCount === 1 ? step : null;
  }
}
