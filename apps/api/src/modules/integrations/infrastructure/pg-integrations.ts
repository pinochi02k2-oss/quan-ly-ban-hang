import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../../../config';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { isSimulationGuardRefusal } from '../../../shared/infrastructure/db/simulation-guard';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { SecretBox } from '../../../shared/infrastructure/security/secretbox';
import {
  CredentialVault,
  SocialAccountRepository,
  WebhookEventRepository,
  type CredentialOwner,
  type CredentialPurpose,
  type NewWebhookEvent,
  type ReadinessLevel,
  type SocialAccountRow,
  type SocialPlatform,
} from '../application/ports';

function pgCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

@Injectable()
export class PgCredentialVault extends CredentialVault {
  private readonly box: SecretBox;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    super();
    this.box = new SecretBox(config.CREDENTIAL_ENCRYPTION_KEY);
  }

  private static aad(tenantId: string, id: string): string {
    return `credential:v1:${tenantId}:${id}`;
  }

  async store(tx: Tx, p: { tenantId: string; ownerKind: CredentialOwner; ownerId: string; purpose: CredentialPurpose; secret: string; createdBy: string | null }): Promise<string> {
    const id = randomUUID();
    await execute(
      tx,
      'INSERT INTO integration_credentials (tenant_id, id, owner_kind, owner_id, purpose, ciphertext, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [p.tenantId, id, p.ownerKind, p.ownerId, p.purpose, this.box.seal(Buffer.from(p.secret, 'utf8'), PgCredentialVault.aad(p.tenantId, id)), p.createdBy],
    );
    return id;
  }

  async reveal(tx: Tx, tenantId: string, owner: { kind: CredentialOwner; id: string }, purpose: CredentialPurpose, reason: string): Promise<string | undefined> {
    const cred = await queryOne(
      tx,
      z.object({ id: z.string() }),
      'SELECT id FROM integration_credentials WHERE owner_kind = $1 AND owner_id = $2 AND purpose = $3 AND revoked_at IS NULL',
      [owner.kind, owner.id, purpose],
    );
    if (!cred) return undefined;
    const r = await queryOne(tx, z.object({ c: z.string().nullable() }), 'SELECT credential_reveal($1, $2) AS c', [cred.id, reason]);
    if (!r?.c) return undefined;
    return this.box.open(r.c, PgCredentialVault.aad(tenantId, cred.id)).toString('utf8');
  }

  revokeAll(tx: Tx, owner: { kind: CredentialOwner; id: string }): Promise<number> {
    return execute(tx, 'UPDATE integration_credentials SET revoked_at = now() WHERE owner_kind = $1 AND owner_id = $2 AND revoked_at IS NULL', [owner.kind, owner.id]);
  }

  async purposesFor(tx: Tx, owner: { kind: CredentialOwner; id: string }): Promise<CredentialPurpose[]> {
    const rows = await queryMany(
      tx,
      z.object({ purpose: z.enum(['access_token', 'webhook_secret', 'api_token']) }),
      'SELECT purpose FROM integration_credentials WHERE owner_kind = $1 AND owner_id = $2 AND revoked_at IS NULL ORDER BY purpose',
      [owner.kind, owner.id],
    );
    return rows.map((r) => r.purpose);
  }
}

const accountRow: z.ZodType<SocialAccountRow> = z.object({
  id: z.string(),
  platform: z.enum(['FACEBOOK_PAGE', 'TIKTOK_SHOP', 'MANUAL']),
  externalId: z.string(),
  displayName: z.string(),
  status: z.enum(['active', 'disconnected']),
  isSimulated: z.boolean(),
  connectedAt: z.date(),
  disconnectedAt: z.date().nullable(),
});
const ACCOUNT_SELECT = `SELECT id, platform, external_id AS "externalId", display_name AS "displayName", status, is_simulated AS "isSimulated",
  connected_at AS "connectedAt", disconnected_at AS "disconnectedAt" FROM social_accounts`;

@Injectable()
export class PgSocialAccountRepository extends SocialAccountRepository {
  async insert(tx: Tx, p: { tenantId: string; platform: SocialPlatform; externalId: string; displayName: string; isSimulated: boolean; connectedBy: string }): Promise<string> {
    try {
      const r = await queryOne(
        tx,
        z.object({ id: z.string() }),
        'INSERT INTO social_accounts (tenant_id, platform, external_id, display_name, is_simulated, connected_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [p.tenantId, p.platform, p.externalId, p.displayName, p.isSimulated, p.connectedBy],
      );
      if (!r) throw new Error('social account insert returned no id');
      return r.id;
    } catch (err) {
      // Deliberately generic: do not reveal which shop holds the account.
      if (pgCode(err) === '23505') throw conflict('SOCIAL_ACCOUNT_UNAVAILABLE');
      if (isSimulationGuardRefusal(err)) throw conflict('SIMULATION_NOT_ALLOWED');
      throw err;
    }
  }

  get(tx: Tx, id: string): Promise<SocialAccountRow | undefined> {
    return queryOne(tx, accountRow, `${ACCOUNT_SELECT} WHERE id = $1`, [id]);
  }

  list(tx: Tx): Promise<SocialAccountRow[]> {
    return queryMany(tx, accountRow, `${ACCOUNT_SELECT} ORDER BY status, connected_at DESC, id`);
  }

  async disconnect(tx: Tx, id: string): Promise<void> {
    await execute(tx, "UPDATE social_accounts SET status = 'disconnected', disconnected_at = now() WHERE id = $1 AND status = 'active'", [id]);
  }

  resolve(tx: Tx, platform: SocialPlatform, externalId: string): Promise<{ tenantId: string; socialAccountId: string; isSimulated: boolean } | undefined> {
    return queryOne(
      tx,
      z.object({ tenantId: z.string(), socialAccountId: z.string(), isSimulated: z.boolean() }),
      'SELECT tenant_id AS "tenantId", social_account_id AS "socialAccountId", is_simulated AS "isSimulated" FROM webhook_resolve_social_account($1, $2)',
      [platform, externalId],
    );
  }

  async readiness(tx: Tx, provider: string): Promise<ReadinessLevel | undefined> {
    const r = await queryOne(
      tx,
      z.object({ level: z.enum(['NOT_VERIFIED', 'DOCUMENTED', 'SANDBOX_VERIFIED', 'CONTRACT_SIGNED', 'PRODUCTION_VERIFIED']) }),
      'SELECT level FROM integration_readiness WHERE provider = $1',
      [provider],
    );
    return r?.level;
  }
}

@Injectable()
export class PgWebhookEventRepository extends WebhookEventRepository {
  async insert(tx: Tx, e: NewWebhookEvent): Promise<string | undefined> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO webhook_events (tenant_id, provider, provider_event_id, social_account_id, event_type, sent_at, payload_hash, payload, is_simulated)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
       ON CONFLICT (tenant_id, provider, provider_event_id) DO NOTHING RETURNING id`,
      [e.tenantId, e.provider, e.providerEventId, e.socialAccountId, e.eventType, e.sentAt, e.payloadHash, JSON.stringify(e.payload), e.isSimulated],
    );
    return r?.id;
  }
}
