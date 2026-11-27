import type { Tx } from '../../../shared/application/transaction';

export type SocialPlatform = 'FACEBOOK_PAGE' | 'TIKTOK_SHOP' | 'MANUAL';
export type CredentialOwner = 'social_account' | 'shipping_account' | 'payment_provider';
export type CredentialPurpose = 'access_token' | 'webhook_secret' | 'api_token';
export type ReadinessLevel = 'NOT_VERIFIED' | 'DOCUMENTED' | 'SANDBOX_VERIFIED' | 'CONTRACT_SIGNED' | 'PRODUCTION_VERIFIED';

export interface SocialAccountRow {
  id: string;
  platform: SocialPlatform;
  externalId: string;
  displayName: string;
  status: 'active' | 'disconnected';
  isSimulated: boolean;
  connectedAt: Date;
  disconnectedAt: Date | null;
}

/**
 * Write-only secret store (INTEGRATION_SPECIFICATION §2.5). Secrets are sealed in the API and only
 * the database function credential_reveal() returns the ciphertext, logging every call.
 */
export abstract class CredentialVault {
  abstract store(tx: Tx, p: { tenantId: string; ownerKind: CredentialOwner; ownerId: string; purpose: CredentialPurpose; secret: string; createdBy: string | null }): Promise<string>;
  /** Undefined when there is no live (unrevoked, unexpired) secret. `reason` is written to the access log. */
  abstract reveal(tx: Tx, tenantId: string, owner: { kind: CredentialOwner; id: string }, purpose: CredentialPurpose, reason: string): Promise<string | undefined>;
  abstract revokeAll(tx: Tx, owner: { kind: CredentialOwner; id: string }): Promise<number>;
  abstract purposesFor(tx: Tx, owner: { kind: CredentialOwner; id: string }): Promise<CredentialPurpose[]>;
}

export abstract class SocialAccountRepository {
  /** Throws a conflict when the platform account is already active in some shop. */
  abstract insert(tx: Tx, p: { tenantId: string; platform: SocialPlatform; externalId: string; displayName: string; isSimulated: boolean; connectedBy: string }): Promise<string>;
  abstract get(tx: Tx, id: string): Promise<SocialAccountRow | undefined>;
  abstract list(tx: Tx): Promise<SocialAccountRow[]>;
  abstract disconnect(tx: Tx, id: string): Promise<void>;
  /** Cross-tenant routing lookup (SECURITY DEFINER); run without a tenant context. */
  abstract resolve(tx: Tx, platform: SocialPlatform, externalId: string): Promise<{ tenantId: string; socialAccountId: string; isSimulated: boolean } | undefined>;
  abstract readiness(tx: Tx, provider: string): Promise<ReadinessLevel | undefined>;
}

export interface NewWebhookEvent {
  tenantId: string;
  provider: string;
  providerEventId: string;
  socialAccountId: string;
  eventType: string;
  sentAt: Date;
  payloadHash: string;
  payload: unknown;
  isSimulated: boolean;
}

export abstract class WebhookEventRepository {
  /** Undefined when the provider event was already stored (duplicate delivery). */
  abstract insert(tx: Tx, e: NewWebhookEvent): Promise<string | undefined>;
}

export interface ParsedWebhook {
  /** The platform account the event belongs to (e.g. a Page id). */
  accountExternalId: string;
  eventId: string;
  eventType: string;
  sentAt: Date;
  payload: unknown;
}

/** One webhook-delivering provider (ADR-010: simulators are marked and never bound in production). */
export abstract class WebhookSource {
  abstract readonly provider: string;
  abstract readonly platform: SocialPlatform;
  abstract readonly simulated: boolean;
  /** Undefined for a body that is not a well-formed event of this provider. */
  abstract parse(rawBody: Buffer): ParsedWebhook | undefined;
  /** Constant-time signature check of the exact raw body. */
  abstract verify(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, secret: string): boolean;
}

/** Injection token for the list of webhook sources bound in this environment. */
export const WEBHOOK_SOURCES = Symbol('WEBHOOK_SOURCES');
