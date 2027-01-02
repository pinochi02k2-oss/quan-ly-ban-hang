import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { expect } from 'vitest';
import { AiProviders } from '../../src/modules/ai/application/ports';
import type { BoundAiProviders } from '../../src/modules/ai/infrastructure/providers';
import { signSimulatedWebhook } from '../../src/modules/integrations/infrastructure/adapters/facebook-page-sim/webhook-source';
import type { ReviewDecided } from '../../src/modules/live/application/apply-ai-review';
import { bearer, login, type Harness } from './harness';
import { createWorld } from './world';

export interface Answer {
  status: number;
  body: Record<string, unknown>;
}
/** A product with its variants, which livestreams show under a code. */
export interface Goods {
  productId: string;
  variants: string[];
}
export type LiveShop = Awaited<ReturnType<typeof openLiveShop>>;

/** What the simulated AI answers to the next question. With this confidence a person decides about it. */
export const proposes = (h: Harness, intent: { liveCode: string; quantity: number; variantHint: string | null }, confidence = 0.7) =>
  (h.app.get(AiProviders) as BoundAiProviders).simulator!.enqueue({ kind: 'OK', output: { isOrder: true, ...intent }, confidence, model: 'sim-1', inputTokens: 10, outputTokens: 5 });

/** A shop for one test that sells in livestreams of a simulated Facebook page, for flows that meet each other. */
export async function openLiveShop(h: Harness, admin: pg.Pool, label: string) {
  const { a } = await createWorld(admin, label);
  const owner = (await login(h, a.owner, a.slug)).accessToken;
  const send = (method: 'post' | 'patch', url: string, body: object, version?: unknown): Promise<Answer> => {
    const r = h.http()[method](url).set(bearer(owner)).set('Idempotency-Key', randomUUID());
    if (version !== undefined) void r.set('If-Match', `"${String(version)}"`);
    return r.send(body).then((x) => ({ status: x.status, body: x.body as Record<string, unknown> }));
  };
  const post = (url: string, body: object = {}, version?: unknown) => send('post', url, body, version);
  const ok = async (answer: Promise<Answer>) => {
    const r = await answer;
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    return r.body;
  };
  const idOf = async (answer: Promise<Answer>) => (await ok(answer)).id as string;
  const secret = randomUUID();
  const pageId = `page-${randomUUID().slice(0, 8)}`;
  const account = await idOf(post('/social-accounts', { platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Page', simulated: true, webhookSecret: secret }));

  /** One variant, or two that a comment does not tell apart. */
  const goods = async (code: string, variants: 1 | 2 = 1, sellableQty = 50): Promise<Goods> => {
    const sku = `${code}-${randomUUID().slice(0, 6)}`;
    const colors = ['Đỏ', 'Xanh'].slice(0, variants);
    const p = (await ok(post('/products', { name: sku, variants: colors.map((color, i) => ({ sku: `${sku}-${i}`, ...(variants > 1 ? { attributes: { color } } : {}), price: '200000', sellableQty })) }))) as { id: string; variants: { id: string }[] };
    return { productId: p.id, variants: p.variants.map((v) => v.id) };
  };
  /** A running livestream with these goods: new ones with that many variants, or ones that there are. `variants`: the first one of each code. */
  const live = async (codes: Record<string, 1 | 2 | Goods>) => {
    const platformLiveId = `live-${randomUUID().slice(0, 8)}`;
    const id = await idOf(post('/livestreams', { socialAccountId: account, title: 'Live', platformLiveId }));
    const variants: Record<string, string> = {};
    for (const [code, made] of Object.entries(codes)) {
      const g = typeof made === 'number' ? await goods(code, made) : made;
      variants[code] = g.variants[0]!;
      await ok(post(`/livestreams/${id}/items`, { liveCode: code, productId: g.productId }));
    }
    await ok(post(`/livestreams/${id}/start`));
    return { id, platformLiveId, variants };
  };
  /** Comments [author, text, id of the platform, how many seconds ago they were written]: in the order they were written, unless the seconds say otherwise. */
  const batch = (liveId: string, comments: [author: string, text: string, id?: string, secondsAgo?: number][]) =>
    post(`/livestreams/${liveId}/comments/import`, {
      comments: comments.map(([author, text, id, secondsAgo], i) => ({
        platformCommentId: id ?? `c-${randomUUID()}`,
        authorPlatformId: author,
        authorName: author,
        text,
        platformCreatedAt: new Date(Date.now() - (secondsAgo ?? 60 - i) * 1000).toISOString(),
      })),
    });
  /** A signed event as the platform delivers it: stored, not processed yet. */
  const arrive = async (at: { platformLiveId: string }, author: string, text: string, commentId = `c-${randomUUID()}`): Promise<string> => {
    const now = h.clock.now();
    const data = { liveId: at.platformLiveId, commentId, authorId: author, authorName: author, text, createdAt: new Date(now - 2000).toISOString() };
    const raw = JSON.stringify({ eventId: randomUUID(), pageId, sentAt: new Date(now).toISOString(), type: 'live_comment', data });
    const r = await h.http().post('/webhooks/facebook_page_sim').set('Content-Type', 'application/json').set('X-Sim-Signature-256', signSimulatedWebhook(raw, secret)).send(raw);
    expect(r.body.status, JSON.stringify(r.body)).toBe('accepted');
    return r.body.id as string;
  };
  /**
   * A comment that says A12, which has two colours. The AI proposes the red one, and a person has accepted that. Gives the event that says so,
   * for `ApplyAiReview`: it is not processed yet.
   */
  const accepted = async (liveId: string, id?: string): Promise<ReviewDecided> => {
    proposes(h, { liveCode: 'A12', quantity: 1, variantHint: 'đỏ' });
    await ok(batch(liveId, [['Lan', 'chốt A12', id]]));
    const c = (await admin.query<{ id: string; review: string }>("SELECT id, parse_result->'ai'->>'reviewId' AS review FROM live_comments WHERE livestream_id = $1", [liveId])).rows[0]!;
    await ok(post(`/ai-reviews/${c.review}/decide`, { decision: 'ACCEPT' }));
    return { reviewId: c.review, task: 'extractOrderIntent', subjectType: 'live_comment', subjectId: c.id, decision: 'ACCEPTED', decidedBy: a.staff.id };
  };
  return {
    tenantId: a.id,
    post,
    patch: (url: string, body: object, version: unknown) => send('patch', url, body, version),
    ok,
    idOf,
    goods,
    live,
    batch,
    arrive,
    accepted,
    customer: (name: string) => idOf(post('/customers', { displayName: name, phone: '0912345678' })),
    order: (customerId: string, ...variantIds: string[]) => post('/orders', { customerId, items: variantIds.map((variantId) => ({ variantId, quantity: 1 })) }),
    /** The review item of a livestream that waits for a person. */
    review: async (liveId: string) => (await admin.query<{ id: string }>("SELECT r.id FROM review_queue_items r JOIN live_comments c ON c.id = r.comment_id WHERE c.livestream_id = $1 AND r.status = 'OPEN'", [liveId])).rows[0]!.id,
  };
}
