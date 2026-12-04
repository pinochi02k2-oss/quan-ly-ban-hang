import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { WebhookSource, type ParsedWebhook } from '../../../application/ports';

/**
 * SIMULATOR (ADR-010) — not Facebook. A Facebook-like webhook source for development and tests.
 * Facebook Page live comments are only DOCUMENTED (integration_readiness); this format is our own and
 * makes no claim about Meta's real payloads. Never bound in production (IntegrationsModule).
 *
 * Request: POST /api/v1/webhooks/facebook_page_sim
 *   X-Sim-Signature-256: sha256=<hex HMAC-SHA256 of the raw body with the account's webhook secret>
 *   { "eventId": "...", "pageId": "...", "sentAt": "<ISO-8601>", "type": "live_comment", "data": { ... } }
 */
const body = z.object({
  eventId: z.string().min(1).max(200),
  pageId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
  sentAt: z.iso.datetime({ offset: true }),
  type: z.string().regex(/^[a-z_]{1,50}$/),
  data: z.record(z.string(), z.unknown()),
});

export class FacebookPageSimWebhookSource extends WebhookSource {
  readonly provider = 'facebook_page_sim';
  readonly platform = 'FACEBOOK_PAGE' as const;
  readonly simulated = true;

  parse(rawBody: Buffer): ParsedWebhook | undefined {
    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return undefined;
    }
    const r = body.safeParse(json);
    if (!r.success) return undefined;
    return { accountExternalId: r.data.pageId, eventId: r.data.eventId, eventType: r.data.type, sentAt: new Date(r.data.sentAt), payload: r.data };
  }

  verify(rawBody: Buffer, headers: Record<string, string | string[] | undefined>, secret: string): boolean {
    const header = headers['x-sim-signature-256'];
    if (typeof header !== 'string' || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
    const expected = createHmac('sha256', secret).update(rawBody).digest();
    return timingSafeEqual(expected, Buffer.from(header.slice('sha256='.length), 'hex'));
  }
}

/** Signs a body the way the simulator expects (tests and local tooling). */
export function signSimulatedWebhook(rawBody: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}
