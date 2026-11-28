import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { AppError, conflict, invalid, notFound } from '../../../shared/application/errors';
import { Clock } from '../../../shared/application/clock';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { Outbox } from '../../outbox/application/outbox.port';
import { PlanLimits } from '../../billing/application/billing';
import { CredentialVault, SocialAccountRepository, WEBHOOK_SOURCES, WebhookEventRepository, type SocialAccountRow, type SocialPlatform, type WebhookSource } from './ports';

/** Readiness provider key per platform (integration_readiness). */
const READINESS_PROVIDER: Record<Exclude<SocialPlatform, 'MANUAL'>, string> = { FACEBOOK_PAGE: 'facebook_page_live', TIKTOK_SHOP: 'tiktok_shop' };
const USABLE_LEVELS = new Set(['SANDBOX_VERIFIED', 'CONTRACT_SIGNED', 'PRODUCTION_VERIFIED']);
/** Replay window for signed webhooks (SECURITY_AND_PRIVACY §1: signatures + replay window). */
export const WEBHOOK_WINDOW_MS = 5 * 60_000;

export type SocialAccountView = SocialAccountRow & { hasWebhookSecret: boolean };

@Injectable()
export class ConnectSocialAccount {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: SocialAccountRepository,
    private readonly vault: CredentialVault,
    private readonly audit: AuditLog,
    private readonly limits: PlanLimits,
  ) {}

  /**
   * Honesty rule (directive §2, ADR-010): a real platform connection is refused until the integration
   * is at least SANDBOX_VERIFIED. Today that leaves MANUAL accounts and simulated ones (dev/test only).
   */
  execute(auth: AuthContext, p: { platform: SocialPlatform; externalId: string; displayName: string; simulated: boolean; webhookSecret: string | null }): Promise<SocialAccountView> {
    return this.tx.inTenant(auth, async (t) => {
      if (p.platform === 'MANUAL' && p.simulated) throw invalid('MANUAL_ACCOUNTS_ARE_REAL');
      if (p.platform !== 'MANUAL' && !p.simulated) {
        const provider = READINESS_PROVIDER[p.platform];
        const level = await this.accounts.readiness(t, provider);
        if (!level || !USABLE_LEVELS.has(level)) throw conflict('INTEGRATION_NOT_VERIFIED', { provider, level: level ?? 'UNKNOWN' });
      }
      if (p.platform === 'FACEBOOK_PAGE' && !p.webhookSecret) throw invalid('WEBHOOK_SECRET_REQUIRED');
      // FR-BIL-1: the plan's channel limit (the database refuses it too).
      await this.limits.assertCanAddChannel(t);
      const id = await this.accounts.insert(t, { tenantId: auth.tenantId, platform: p.platform, externalId: p.externalId, displayName: p.displayName, isSimulated: p.simulated, connectedBy: auth.userId });
      if (p.webhookSecret) {
        await this.vault.store(t, { tenantId: auth.tenantId, ownerKind: 'social_account', ownerId: id, purpose: 'webhook_secret', secret: p.webhookSecret, createdBy: auth.userId });
      }
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'integration.social_account_connected',
        entityType: 'social_account',
        entityId: id,
        data: { platform: p.platform, simulated: p.simulated, webhookSecret: p.webhookSecret !== null },
      });
      const row = await this.accounts.get(t, id);
      if (!row) throw notFound();
      return { ...row, hasWebhookSecret: p.webhookSecret !== null };
    });
  }
}

@Injectable()
export class ListSocialAccounts {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: SocialAccountRepository,
    private readonly vault: CredentialVault,
  ) {}

  execute(auth: AuthContext): Promise<SocialAccountView[]> {
    return this.tx.inTenant(auth, async (t) => {
      const rows = await this.accounts.list(t);
      const out: SocialAccountView[] = [];
      for (const r of rows) out.push({ ...r, hasWebhookSecret: (await this.vault.purposesFor(t, { kind: 'social_account', id: r.id })).includes('webhook_secret') });
      return out;
    });
  }
}

@Injectable()
export class DisconnectSocialAccount {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: SocialAccountRepository,
    private readonly vault: CredentialVault,
    private readonly audit: AuditLog,
  ) {}

  /** Stops routing webhooks to the shop and revokes every stored secret of the account. */
  execute(auth: AuthContext, id: string): Promise<SocialAccountView> {
    return this.tx.inTenant(auth, async (t) => {
      const before = await this.accounts.get(t, id);
      if (!before) throw notFound();
      if (before.status === 'disconnected') throw conflict('ALREADY_DISCONNECTED');
      await this.accounts.disconnect(t, id);
      const revoked = await this.vault.revokeAll(t, { kind: 'social_account', id });
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'integration.social_account_disconnected', entityType: 'social_account', entityId: id, data: { revokedCredentials: revoked } });
      const row = await this.accounts.get(t, id);
      if (!row) throw notFound();
      return { ...row, hasWebhookSecret: false };
    });
  }
}

export type WebhookOutcome = { status: 'accepted'; id: string } | { status: 'duplicate' } | { status: 'ignored' };

const unauthorized = (code: string) => new AppError('UNAUTHENTICATED', code);

/**
 * Public webhook intake: route by account → verify the signature with the account's secret (from the
 * vault) → enforce the replay window → store once per provider event → outbox for processing (6.4).
 * Unknown or disconnected accounts get 202 "ignored" and nothing is stored (no enumeration, no flood).
 */
@Injectable()
export class IngestWebhook {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: SocialAccountRepository,
    private readonly vault: CredentialVault,
    private readonly events: WebhookEventRepository,
    private readonly outbox: Outbox,
    private readonly clock: Clock,
    @Inject(WEBHOOK_SOURCES) private readonly sources: readonly WebhookSource[],
  ) {}

  async execute(provider: string, rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<WebhookOutcome> {
    const source = this.sources.find((s) => s.provider === provider);
    if (!source) throw notFound();
    const parsed = source.parse(rawBody);
    if (!parsed) throw invalid('MALFORMED_WEBHOOK');
    const account = await this.tx.withoutTenant((t) => this.accounts.resolve(t, source.platform, parsed.accountExternalId));
    if (!account) return { status: 'ignored' };

    const scope = { tenantId: account.tenantId, userId: null };
    const secret = await this.tx.inTenant(scope, (t) => this.vault.reveal(t, account.tenantId, { kind: 'social_account', id: account.socialAccountId }, 'webhook_secret', `webhook_verify:${provider}`));
    if (!secret) return { status: 'ignored' };
    if (!source.verify(rawBody, headers, secret)) throw unauthorized('WEBHOOK_SIGNATURE_INVALID');
    if (Math.abs(this.clock.now() - parsed.sentAt.getTime()) > WEBHOOK_WINDOW_MS) throw unauthorized('WEBHOOK_STALE');

    return this.tx.inTenant(scope, async (t) => {
      const id = await this.events.insert(t, {
        tenantId: account.tenantId,
        provider,
        providerEventId: parsed.eventId,
        socialAccountId: account.socialAccountId,
        eventType: parsed.eventType,
        sentAt: parsed.sentAt,
        payloadHash: createHash('sha256').update(rawBody).digest('hex'),
        payload: parsed.payload,
        isSimulated: source.simulated || account.isSimulated,
      });
      if (!id) return { status: 'duplicate' } as const;
      await this.outbox.enqueue(t, account.tenantId, 'webhook.received', { webhookEventId: id, provider, eventType: parsed.eventType });
      return { status: 'accepted', id } as const;
    });
  }
}
