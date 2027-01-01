import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { expect } from 'vitest';
import { TransactionRunner } from '../../src/shared/application/transaction';
import type { SocialPlatform } from '../../src/modules/integrations/application/ports';
import { CommentProcessor } from '../../src/modules/live/application/comment-processor';
import { answer, type ChangeShop } from './changes';
import { addressOnEveryOrder } from './flows';
import type { Harness } from './harness';

export type Order = { id: string; live: string };
export type Review = { id: string; comment: string; reasons: string[] };
/** What the tests read of the answer to a resolution. */
export type Resolved = { code?: string; status: string; order: { id: string; isNew: boolean } | null; comment: { id: string; orderItemId: string | null } };

export const WHY = 'khách nhắn thêm sau khi đơn đã gửi';
/** What a decision says to open one more order. */
export const NEW = { newOrder: true, note: WHY };

/** Buyers who write comments in the shop of `openChangeShop`, and what staff do with those that wait. `at` is asked at each call, because a test file makes the shop later. */
export function buyersOf(at: () => { h: Harness; admin: pg.Pool; x: ChangeShop }) {
  const one = async <T>(sql: string, params: unknown[]) => (await at().admin.query<T & pg.QueryResultRow>(sql, params)).rows[0]!;
  const authorOf = async (orderId: string) => (await one<{ a: string }>('SELECT c.author_platform_id AS a FROM live_comments c JOIN order_items i ON i.id = c.order_item_id WHERE i.order_id = $1 LIMIT 1', [orderId])).a;
  const itemOf = (comment: string) => one<{ line: string | null; status: string; order: string | null }>('SELECT c.order_item_id AS line, c.parse_status AS status, i.order_id AS order FROM live_comments c LEFT JOIN order_items i ON i.id = c.order_item_id WHERE c.id = $1', [comment]);

  /** A comment as the platform sends it, also after the end of the livestream; with the id of an earlier one it is an edit of that. Gives the review item that it opened. */
  const says = async (live: string, author: string, text: string, platformCommentId: string = randomUUID(), platform: SocialPlatform = 'MANUAL'): Promise<Review & { platformCommentId: string }> => {
    const { h, admin, x } = at();
    const processor = h.app.get(CommentProcessor);
    const now = new Date();
    const comment = await h.app.get(TransactionRunner).inTenant(x.actor, async (t) => {
      await processor.lockLive(t, live);
      const c = { livestreamId: live, platform, platformCommentId, authorPlatformId: author, authorName: 'Chị Lan', rawText: text, platformCreatedAt: now, webhookEventId: null, isSimulated: false };
      const { commentId } = await processor.intake(t, x.actor, c, now);
      await processor.processPending(t, x.actor, live);
      return commentId;
    });
    const open = (await admin.query<{ id: string; reasons: string[] }>("SELECT id, reasons FROM review_queue_items WHERE comment_id = $1 AND status = 'OPEN'", [comment])).rows[0];
    return { id: open?.id ?? '', reasons: open?.reasons ?? [], comment, platformCommentId };
  };
  /** The same for the buyer of this order. */
  const saysMore = async (o: Order, text = 'A12') => says(o.live, await authorOf(o.id), text);

  const resolve = async (review: Pick<Review, 'id'>, body: object, token = at().x.staff, key?: string) => {
    const r = await at().x.post(`/review-queue/${review.id}/resolve`, token, { action: 'CREATE_ITEM', quantity: 1, ...body }, key);
    return { ...r, body: r.body as unknown as Resolved };
  };
  /** Opens the later order, where that has to succeed. */
  const opened = async (review: Pick<Review, 'id'>, variantId: string, more: object = {}): Promise<string> => {
    const r = await resolve(review, { variantId, ...NEW, ...more });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.order).toEqual({ id: expect.any(String) as string, isNew: true });
    return r.body.order!.id;
  };
  /** The shirt that this order has, with more of them in stock than the scenario leaves. */
  const moreShirts = async (orderId: string) => {
    const { admin, x } = at();
    const { v } = await one<{ v: string }>('SELECT variant_id AS v FROM order_items WHERE order_id = $1 AND variant_id <> $2 LIMIT 1', [orderId, x.hat]);
    await admin.query('UPDATE product_variants SET sellable_qty = 50 WHERE id = $1', [v]);
    return v;
  };
  const hold = async (orderId: string) => expect(answer(await at().x.post(`/orders/${orderId}/hold-reports`, at().x.owner, { carrierCode: 'GHN', waybill: `GHN-${randomUUID().slice(0, 6)}`, reason: 'khách báo có hai vận đơn' }))).toBe('201');
  /** The hold ends and the order is free again. How that really happens: order-hold-resolution.test.ts. */
  const release = (orderId: string) => at().x.directly("UPDATE order_holds SET state = 'RESOLVED', resolved_at = now(), resolved_by = $2 WHERE order_id = $1", [orderId, at().x.a.owner.id]);
  const cancel = (orderId: string) => at().x.act(orderId, 'post', `/orders/${orderId}/cancel`, { reason: 'Khách đổi ý' });

  /** A running livestream that sells `stock` pieces under the code A1, with a first comment of Lan. */
  const running = async (stock = 50, author?: string, platform?: SocialPlatform) => {
    const { h, admin, x } = at();
    const product = await x.created<{ id: string; variants: { id: string }[] }>('/products', { name: 'Áo', variants: [{ sku: `AO-${randomUUID().slice(0, 8)}`, price: '200000', sellableQty: stock }] });
    const live = (await x.created('/livestreams', { socialAccountId: x.seller.socialAccountId, title: 'Live' })).id;
    expect((await x.post(`/livestreams/${live}/items`, x.owner, { liveCode: 'A1', productId: product.id })).status).toBe(201);
    expect((await x.post(`/livestreams/${live}/start`, x.owner, {})).status).toBeLessThan(300);
    const lan = author ?? `lan-${live}`;
    const first = await itemOf((await says(live, lan, 'chốt A1', undefined, platform)).comment);
    await addressOnEveryOrder(h, admin, x.owner)(live);
    return { live, author: lan, variantId: product.variants[0]!.id, id: first.order!, lan: (text = 'chốt A1', platformCommentId?: string) => says(live, lan, text, platformCommentId, platform) };
  };
  /** The same, and Lan has a second order because the first one was cancelled. */
  const withSecond = async () => {
    const o = await running();
    await cancel(o.id);
    return { ...o, second: await opened(await o.lan(), o.variantId) };
  };

  return { one, authorOf, itemOf, says, saysMore, resolve, opened, moreShirts, hold, release, cancel, running, withSecond };
}
