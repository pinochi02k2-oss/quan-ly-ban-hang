import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { expect } from 'vitest';
import { bearer, type Harness } from './harness';
import type { openShop } from './shop';

interface Product {
  id: string;
  variants: { id: string; sku: string }[];
}
type NewVariant = { sku?: string; price?: string; sellableQty?: number; attributes?: Record<string, string> };

/** Livestreams of the shop of `openShop`, and the orders that comments make in them. `at` is asked at each call, because a test file makes the shop later. */
export function liveOrdersOf(at: () => { h: Harness; admin: pg.Pool; x: Awaited<ReturnType<typeof openShop>> }) {
  const product = (name: string, ...variants: NewVariant[]) =>
    at().x.created<Product>('/products', { name, variants: (variants.length > 0 ? variants : [{}]).map((v) => ({ sku: `SP-${randomUUID().slice(0, 8)}`, price: '200000', sellableQty: 50, ...v })) });
  const does = async (path: string, body: object = {}) => {
    const { h, x } = at();
    const r = await h.http().post(path).set(bearer(x.owner)).set('Idempotency-Key', randomUUID()).send(body);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    return r.body as Record<string, unknown>;
  };
  /** A running livestream that sells these products under these codes. */
  const livestream = async (codes: Record<string, string>, title = 'Live') => {
    const { x } = at();
    const { id } = await x.created('/livestreams', { socialAccountId: x.seller.socialAccountId, title });
    for (const [liveCode, productId] of Object.entries(codes)) await does(`/livestreams/${id}/items`, { liveCode, productId });
    await does(`/livestreams/${id}/start`);
    return id;
  };
  /** Each of these buyers, whom nobody knows yet, writes one comment that orders something. All come in one import. Gives their orders. */
  const buy = async (live: string, ...comments: [name: string, text: string][]): Promise<string[]> => {
    const authors = comments.map(() => randomUUID());
    await does(`/livestreams/${live}/comments/import`, {
      comments: comments.map(([authorName, text], i) => ({ platformCommentId: randomUUID(), authorPlatformId: authors[i], authorName, text, platformCreatedAt: new Date(Date.now() - 60_000 + i * 1000).toISOString() })),
    });
    const { rows } = await at().admin.query<{ id: string }>(
      `SELECT o.id FROM unnest($1::text[]) WITH ORDINALITY a(author, n)
         JOIN customer_identities i ON i.platform_user_id = a.author JOIN orders o ON o.tenant_id = i.tenant_id AND o.customer_id = i.customer_id ORDER BY a.n`,
      [authors],
    );
    expect(rows).toHaveLength(comments.length);
    return rows.map((r) => r.id);
  };
  const buyerOf = async (orderId: string) => (await at().admin.query<{ c: string }>('SELECT customer_id AS c FROM orders WHERE id = $1', [orderId])).rows[0]!.c;
  return { product, livestream, buy, does, buyerOf };
}
