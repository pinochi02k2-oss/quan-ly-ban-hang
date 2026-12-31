import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TransactionRunner } from '../src/shared/application/transaction';
import { AiProviders } from '../src/modules/ai/application/ports';
import type { BoundAiProviders } from '../src/modules/ai/infrastructure/providers';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { CreateBatchForRun } from '../src/modules/exports/application/versions';
import { ApplyAiReview, type ReviewDecided } from '../src/modules/live/application/apply-ai-review';
import { CommentProcessor } from '../src/modules/live/application/comment-processor';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import type { SocialPlatform } from '../src/modules/integrations/application/ports';
import { insertResolvedHold } from './support/carrier-rows';
import { answer, openChangeShop, type Buyer, type ChangeShop } from './support/changes';
import { addressOnEveryOrder, approveAll, startDispatch } from './support/flows';
import { adminPool, bearer, createHarness, type Harness } from './support/harness';
import type { Decided } from './support/shop';
import { truncateAnswer } from './support/truncate';
import { expectNotInAuditLog } from './support/typed-texts';

type Order = { id: string; live: string };
type Review = { id: string; comment: string; reasons: string[] };
/** What the tests read of the answer to a resolution. */
type Resolved = { code?: string; status: string; order: { id: string; isNew: boolean } | null; comment: { id: string; orderItemId: string | null } };
interface Shown {
  id: string;
  customerId: string;
  livestreamId: string | null;
  source: string;
  status: string;
  shippingFee: string;
  orderDiscount: string;
  notes: string | null;
  shipTo: { line: string } | null;
  items: { variantId: string; quantity: number; status: string; sourceCommentId: string | null }[];
  follows: { orderId: string; no: number; reason: string | null; by: string; at: string } | null;
  followedBy: { orderId: string; no: number; status: string; at: string }[];
}

const WHY = 'khách nhắn thêm sau khi đơn đã gửi';

/**
 * Part 2 of 11.F (STEP_11F2_PLAN; ADR-016 §2 and §3.3, T-11): a buyer wants more when none of their orders in the livestream takes goods any
 * more. A person opens one more order for them.
 */
describe('a later order of a buyer in a livestream (T-11)', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;
  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'later');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const one = async <T>(sql: string, params: unknown[]) => (await admin.query<T & pg.QueryResultRow>(sql, params)).rows[0]!;
  const show = async (id: string) => (await x.get<Shown>(`/orders/${id}`)).body;
  const authorOf = async (orderId: string) => (await one<{ a: string }>('SELECT c.author_platform_id AS a FROM live_comments c JOIN order_items i ON i.id = c.order_item_id WHERE i.order_id = $1 LIMIT 1', [orderId])).a;
  const itemOf = (comment: string) => one<{ line: string | null; status: string; order: string | null }>('SELECT c.order_item_id AS line, c.parse_status AS status, i.order_id AS order FROM live_comments c LEFT JOIN order_items i ON i.id = c.order_item_id WHERE c.id = $1', [comment]);

  /** A comment as the platform sends it, also after the end of the livestream; with the id of an earlier one it is an edit of that. Gives the review item that it opened. */
  const says = async (live: string, author: string, text: string, platformCommentId: string = randomUUID(), platform: SocialPlatform = 'MANUAL'): Promise<Review & { platformCommentId: string }> => {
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

  const resolve = async (review: Pick<Review, 'id'>, body: object, token = x.staff, key?: string) => {
    const r = await x.post(`/review-queue/${review.id}/resolve`, token, { action: 'CREATE_ITEM', quantity: 1, ...body }, key);
    return { ...r, body: r.body as unknown as Resolved };
  };
  const NEW = { newOrder: true, note: WHY };
  /** Opens the later order, where that has to succeed. */
  const opened = async (review: Pick<Review, 'id'>, variantId: string, more: object = {}): Promise<string> => {
    const r = await resolve(review, { variantId, ...NEW, ...more });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.order).toEqual({ id: expect.any(String) as string, isNew: true });
    return r.body.order!.id;
  };
  /** What the carrier has of an approved item. */
  const carried = async (approvalItemId: string) => (await admin.query<{ status: string; cod: string }>('SELECT status, cod_sent::text AS cod FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows;
  /** The shirt that this order has, with more of them in stock than the scenario leaves. */
  const moreShirts = async (orderId: string) => {
    const { v } = await one<{ v: string }>('SELECT variant_id AS v FROM order_items WHERE order_id = $1 AND variant_id <> $2 LIMIT 1', [orderId, x.hat]);
    await admin.query('UPDATE product_variants SET sellable_qty = 50 WHERE id = $1', [v]);
    return v;
  };
  const hold = async (orderId: string) => expect(answer(await x.post(`/orders/${orderId}/hold-reports`, x.owner, { carrierCode: 'GHN', waybill: `GHN-${randomUUID().slice(0, 6)}`, reason: 'khách báo có hai vận đơn' }))).toBe('201');
  const release = (orderId: string) => x.directly("UPDATE order_holds SET state = 'RESOLVED', resolved_at = now(), resolved_by = $2 WHERE order_id = $1", [orderId, x.a.owner.id]);
  const cancel = (orderId: string) => x.act(orderId, 'post', `/orders/${orderId}/cancel`, { reason: 'Khách đổi ý' });

  /** A running livestream that sells `stock` pieces under the code A1, with a first comment of Lan. */
  const running = async (stock = 50, author?: string, platform?: SocialPlatform) => {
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

  describe('CHG-13 the first order takes nothing any more, whatever the reason', () => {
    it.each<{ first: string; bring: () => Promise<Order & { result?: string }>; refused?: string; was?: string }>([
      { first: 'is at the carrier', bring: () => x.sent('CREATED', 'deposit') },
      { first: 'has reached the buyer', bring: () => x.sent('DELIVERED', 'deposit') },
      { first: 'may be at the carrier (its answer was lost)', bring: () => x.withRow('UNKNOWN_NEEDS_RECONCILIATION', { uncertain: true }, 'deposit') },
      {
        first: 'is being sent',
        bring: async () => {
          const o = await x.approved('deposit');
          await startDispatch(h, admin, { ...x.seller, shippingAccountId: x.account.id }, o.versionId);
          return o;
        },
      },
      { first: 'has an open hold', bring: async () => x.approved('deposit').then(async (o) => (await hold(o.id), o)) },
      { first: 'has a late waybill that was kept', bring: async () => x.withRow('FAILED_FINAL', {}, 'deposit').then(async (o) => (await x.keepLate(o), o)) },
      { first: 'was cancelled', bring: async () => x.approved('unpaid').then(async (o) => (await cancel(o.id), o)), refused: 'ORDER_NOT_DRAFT', was: 'CANCELLED' },
    ])('it $first: a person opens a second one with these goods and a reason, and the first stays as it is', async ({ bring, refused = 'REVIEW_AFTER_SUBMISSION', was = 'SUBMITTED' }) => {
      const o = await bring();
      const review = await saysMore(o);
      expect(review.reasons).toEqual(['LIVESTREAM_NOT_LIVE']);
      const variantId = await moreShirts(o.id);
      expect(answer(await resolve(review, { variantId }))).toBe(`409 ${refused}`);

      const stock = () => one<{ q: number }>('SELECT sellable_qty AS q FROM product_variants WHERE id = $1', [variantId]);
      const money = () => admin.query('SELECT id, status, amount::text, xmin::text FROM payment_transactions WHERE order_id = $1 ORDER BY id', [o.id]).then((r) => r.rows);
      const seen = async () => ({ order: await x.orderNow(o.id), frozen: await x.frozen(o.id), money: await money(), row: (await one<{ x: string }>('SELECT xmin::text AS x FROM orders WHERE id = $1', [o.id])).x });
      const [before, had, shownBefore] = [await seen(), await stock(), await show(o.id)];
      const id = await opened(review, variantId, { quantity: 2 });
      expect(await seen(), 'the first order, its version, its parcel and its money').toEqual(before);
      expect(await stock()).toEqual({ q: had.q - 2 });

      const later = await show(id);
      expect(later).toMatchObject({ customerId: shownBefore.customerId, livestreamId: o.live, source: 'REVIEW', status: 'DRAFT', shippingFee: '0', orderDiscount: '0', notes: null });
      expect(later.items).toMatchObject([{ variantId, quantity: 2, status: 'ACTIVE', sourceCommentId: review.comment }]);
      expect(later.shipTo, 'the address of the first order').toEqual(shownBefore.shipTo);
      expect(later.follows).toEqual({ orderId: o.id, no: 2, reason: WHY, by: x.a.staff.id, at: expect.any(String) as string });
      expect(later.followedBy).toEqual([]);
      expect(await show(o.id)).toEqual({ ...shownBefore, follows: null, followedBy: [{ orderId: id, no: 2, status: 'DRAFT', at: later.follows!.at }] });
      expect((await x.orderNow(id)).cod).toBe('1000000');
      expect(await x.frozen(id), 'nothing has approved or sent it').toEqual([]);

      const record = await one<Record<string, unknown>>('SELECT original_content_version AS content, original_was AS was, livestream_id AS live, review_item_id AS review, created_by AS by FROM later_orders WHERE order_id = $1', [id]);
      expect(record).toEqual({ content: before.order.content, was, live: o.live, review: review.id, by: x.a.staff.id });
      expect(await one('SELECT created_by AS by, source_ref AS ref FROM orders WHERE id = $1', [id])).toEqual({ by: x.a.staff.id, ref: `review:${review.id}` });
      expect(await itemOf(review.comment)).toMatchObject({ status: 'ORDERED', order: id });
      expect(await x.auditOf(id)).toEqual([
        {
          action: 'order.opened_later',
          by: x.a.staff.id,
          data: { no: 2, originalOrderId: o.id, originalContentVersion: before.order.content, originalWas: was, livestreamId: o.live, reviewItemId: review.id, commentId: review.comment, itemId: (await itemOf(review.comment)).line, variantId, quantity: 2 },
        },
      ]);
      expect((await x.auditOf(review.id)).at(-1)).toMatchObject({ action: 'review.resolved', data: { orderId: id, newOrder: true } });
      expect((await x.eventsOf('order.changed', id)).map((e) => e.payload)).toEqual([{ orderId: id, version: (await x.orderNow(id)).version }]);
    });

    it('no fee, no discount, no notes and no money of the first order come along', async () => {
      const o = await running();
      await x.act(o.id, 'patch', `/orders/${o.id}`, { shippingFee: '30000', orderDiscount: '5000', notes: 'Gọi trước khi giao' });
      await hold(o.id);
      const later = await show(await opened(await o.lan(), o.variantId));
      expect(later).toMatchObject({ shippingFee: '0', orderDiscount: '0', notes: null });
      expect((await x.orderNow(later.id)).cod).toBe('200000');
    });

    it('the reason is in no audit entry', () => expectNotInAuditLog(admin, x.a.id, 'review_queue_items.resolution'));

    it('the whole way: the next consolidation makes a version in which the carrier has the first order, and the second one alone is approved and sent, with a COD of its own', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const first = await carried(o.approvalItemId);
      const id = await opened(await saysMore(o), await moreShirts(o.id));
      const run = await h.app.get(ConsolidateLivestream).execute(x.actor, o.live, 'MANUAL');
      const { batch } = await h.app.get(CreateBatchForRun).execute(x.actor, { runId: run.id, livestreamId: o.live });
      const version = batch.currentVersionId!;
      await h.app.get(GenerateExportFiles).execute(x.actor, version);
      await h.app.get(OpenApprovalRequest).execute(x.actor, version);
      const codes = async (order: string) => (await one<{ c: string[] }>('SELECT exception_codes AS c FROM order_export_items WHERE version_id = $1 AND order_id = $2', [version, order])).c;
      expect([await codes(o.id), await codes(id)]).toEqual([['ALREADY_SUBMITTED'], []]);
      const d = await approveAll(h, x.owner, version);
      expect(d.status, JSON.stringify(d.body)).toBe(201);
      const itemFor = (order: string) => (d.body as Decided).items.find((i) => i.orderId === order)!;
      expect(itemFor(o.id).outcome).not.toBe('APPROVED');
      expect(itemFor(id)).toMatchObject({ outcome: 'APPROVED' });
      expect(await x.submit(itemFor(id).id)).toMatchObject({ outcome: 'SUCCEEDED' });
      expect(await carried(itemFor(id).id)).toEqual([{ status: 'SUCCEEDED', cod: '500000' }]);
      expect(await carried(o.approvalItemId), 'the parcel of the first one').toEqual(first);
      const waybills = await admin.query('SELECT DISTINCT waybill FROM carrier_batch_results WHERE order_id = ANY($1::uuid[])', [[o.id, id]]);
      expect(waybills.rowCount).toBe(2);
    });
  });

  describe('CHG-35 where the next goods of the buyer go', () => {
    it('into the open second order, without anybody: from the rules, and from a proposal of the AI that a person accepts', async () => {
      const o = await withSecond();
      const byRules = await o.lan();
      expect([byRules.reasons, (await itemOf(byRules.comment)).order]).toEqual([[], o.second]);
      (h.app.get(AiProviders) as BoundAiProviders).simulator!.enqueue({ kind: 'OK', output: { isOrder: true, liveCode: 'A1', quantity: 1, variantHint: null }, confidence: 0.7, model: 'sim-1', inputTokens: 1, outputTokens: 1 });
      const byAi = await o.lan('chốt Z9');
      const proposal = (await one<{ id: string }>("SELECT parse_result->'ai'->>'reviewId' AS id FROM live_comments WHERE id = $1", [byAi.comment])).id;
      expect(answer(await x.post(`/ai-reviews/${proposal}/decide`, x.owner, { decision: 'ACCEPT' }))).toBe('200');
      const event = (await one<{ payload: ReviewDecided }>("SELECT payload FROM outbox_events WHERE topic = 'ai.review_decided' AND payload->>'reviewId' = $1", [proposal])).payload;
      expect(await h.app.get(ApplyAiReview).execute(x.a.id, event)).toMatchObject({ applied: true });
      expect((await itemOf(byAi.comment)).order).toBe(o.second);
      expect((await show(o.second)).items).toHaveLength(3);
      expect((await show(o.id)).items).toHaveLength(1);
    });

    it('to a person when the second one is confirmed, who then puts them into it', async () => {
      const o = await withSecond();
      await x.confirmByHand(o.second);
      const review = await o.lan();
      expect(review.reasons).toEqual(['ORDER_NOT_DRAFT']);
      expect(answer(await resolve(review, { variantId: o.variantId, ...NEW }))).toBe('409 ORDER_TAKES_GOODS');
      const r = await resolve(review, { variantId: o.variantId });
      expect([r.status, r.body.order]).toEqual([200, { id: o.second, isNew: false }]);
    });

    it('into the first one when that is free again, and the second is confirmed or not free', async () => {
      const o = await running();
      await hold(o.id);
      const second = await opened(await o.lan(), o.variantId);
      await release(o.id);
      expect((await itemOf((await o.lan()).comment)).order, 'both are open: the newest one').toBe(second);
      await x.confirmByHand(second);
      expect((await itemOf((await o.lan()).comment)).order, 'a confirmed one takes nothing without a person').toBe(o.id);
      await hold(second);
      expect((await itemOf((await o.lan()).comment)).order).toBe(o.id);
    });

    it('into the first one by a person, when that is confirmed and free and the second is not: a new order is refused', async () => {
      const o = await running();
      await hold(o.id);
      const second = await opened(await o.lan(), o.variantId);
      await release(o.id);
      await x.confirmByHand(o.id);
      await hold(second);
      const review = await o.lan();
      expect(review.reasons, 'the answer of the newest one').toEqual(['REVIEW_AFTER_SUBMISSION']);
      expect(answer(await resolve(review, { variantId: o.variantId, ...NEW }))).toBe('409 ORDER_TAKES_GOODS');
      const r = await resolve(review, { variantId: o.variantId });
      expect([r.status, r.body.order]).toEqual([200, { id: o.id, isNew: false }]);
    });

    it('nowhere when none of the two takes them; a third order is one more beside the first, and the next goods go into that', async () => {
      const o = await running();
      await hold(o.id);
      const second = await opened(await o.lan(), o.variantId);
      await hold(second);
      const review = await o.lan();
      expect(review.reasons).toEqual(['REVIEW_AFTER_SUBMISSION']);
      expect(answer(await resolve(review, { variantId: o.variantId }))).toBe('409 REVIEW_AFTER_SUBMISSION');
      const third = await opened(review, o.variantId);
      expect((await show(third)).follows).toMatchObject({ orderId: o.id, no: 3 });
      expect((await show(o.id)).followedBy.map((f) => [f.orderId, f.no])).toEqual([[second, 2], [third, 3]]);
      expect((await show(second)).followedBy).toEqual([]);
      expect((await itemOf((await o.lan()).comment)).order).toBe(third);
    });

    it('past a cancelled one: the answer is that of an order that still counts, and only when all are cancelled that they are', async () => {
      const o = await running();
      await hold(o.id);
      const second = await opened(await o.lan(), o.variantId);
      await cancel(second);
      const review = await o.lan();
      expect(review.reasons).toEqual(['REVIEW_AFTER_SUBMISSION']);
      const third = await opened(review, o.variantId);
      await cancel(third);
      await release(o.id);
      expect((await itemOf((await o.lan()).comment)).order, 'the first one is free again').toBe(o.id);
      await cancel(o.id);
      expect((await o.lan()).reasons).toEqual(['ORDER_NOT_DRAFT']);
    });

    it('never into an order of another livestream, however open that is', async () => {
      const [earlier, o] = [await running(), await running()];
      const next = await running(50, o.author);
      expect((await show(next.id)).customerId).toBe((await show(o.id)).customerId);
      await hold(o.id);
      const review = await o.lan();
      expect(review.reasons).toEqual(['REVIEW_AFTER_SUBMISSION']);
      const second = await show(await opened(review, o.variantId));
      expect([second.livestreamId, second.follows]).toEqual([o.live, expect.objectContaining({ orderId: o.id, no: 2 })]);
      expect((await show(next.id)).items).toHaveLength(1);
      expect((await show(earlier.id)).items).toHaveLength(1);
    });

    it('a consolidation shares the stock between the two orders as between two buyers: the older comment first', async () => {
      const o = await running(3);
      await hold(o.id);
      const second = await opened(await o.lan(), o.variantId, { quantity: 2 });
      expect((await show(second)).items).toMatchObject([{ status: 'ACTIVE' }]);
      const mai = await says(o.live, `mai-${o.live}`, 'chốt A1');
      const waits = async () => (await one<{ s: string }>('SELECT i.status AS s FROM order_items i JOIN live_comments c ON c.order_item_id = i.id WHERE c.id = $1', [mai.comment])).s;
      expect(await waits()).toBe('WAITLISTED');
      expect((await x.post(`/livestreams/${o.live}/end`, x.owner, {})).status).toBeLessThan(300);
      await h.app.get(ConsolidateLivestream).execute(x.actor, o.live, 'MANUAL');
      expect([(await show(second)).items[0]!.status, await waits()]).toEqual(['ACTIVE', 'WAITLISTED']);
    });
  });

  describe('CHG-36 what is refused, and then nothing is written', () => {
    /** The answer to this call. A refusal has written nothing. */
    const refusal = async (review: Pick<Review, 'id'>, body: object, token?: string) => {
      const before = await x.written();
      const a = answer(await resolve(review, body, token));
      expect(await x.written(), a).toEqual(before);
      return a;
    };

    it('no reason, a reason without a new order, a blank one, one that is too long, and one that holds a way to reach the buyer', async () => {
      const o = await running();
      await hold(o.id);
      const review = await o.lan();
      const { variantId } = o;
      for (const body of [{ newOrder: true }, { newOrder: true, note: null }, { newOrder: true, note: '   ' }, { newOrder: true, note: 'a'.repeat(501) }, { note: WHY }, { newOrder: false, note: WHY }, { newOrder: 'yes', note: WHY }])
        expect(await refusal(review, { variantId, ...body }), JSON.stringify(body)).toMatch(/^400 /);
      for (const note of ['gọi 0912 345 678', 'lan@example.com nhắn']) expect(await refusal(review, { variantId, newOrder: true, note })).toBe('400 CONTACT_DATA_IN_NOTE');
      expect((await show(await opened(review, variantId, { note: `  ${'a'.repeat(500)}  ` }))).follows!.reason).toBe('a'.repeat(500));
    });

    it('a variant that does not belong to the livestream, one that is not sold any more, more than there is in stock, and somebody who may not change orders', async () => {
      const o = await running(3);
      await hold(o.id);
      const review = await o.lan();
      const finance = await x.join('finance-only', ['finance_reviewer']);
      expect(await refusal(review, { variantId: x.hat, ...NEW })).toBe('409 REVIEW_VARIANT_NOT_ALLOWED');
      expect(await refusal(review, { variantId: o.variantId, ...NEW }, finance.token)).toMatch(/^403 /);
      expect(await refusal({ id: x.others.review_item[0]! }, { variantId: o.variantId, ...NEW }), 'an item of another shop').toMatch(/^404 /);
      expect(await refusal(review, { variantId: o.variantId, ...NEW, quantity: 3 })).toBe('409 INSUFFICIENT_STOCK');
      await admin.query("UPDATE product_variants SET status = 'archived' WHERE id = $1", [o.variantId]);
      expect(await refusal(review, { variantId: o.variantId, ...NEW })).toBe('409 VARIANT_NOT_SELLABLE');
      await admin.query("UPDATE product_variants SET status = 'active' WHERE id = $1", [o.variantId]);
      await opened(review, o.variantId, { quantity: 2 });
      expect(await refusal(review, { variantId: o.variantId, ...NEW })).toBe('409 REVIEW_ALREADY_CLOSED');
    });

    it.each<[string, (o: Awaited<ReturnType<typeof running>>) => Promise<Review>]>([
      ['a draft', (o) => o.lan('chốt Z9')],
      ['confirmed, and not sent', async (o) => (await x.confirmByHand(o.id), o.lan())],
    ])('the order of the buyer takes the goods, for it is %s: ORDER_TAKES_GOODS, and without a new order they go into it', async (_what, wait) => {
      const o = await running();
      const review = await wait(o);
      expect(review.id).not.toBe('');
      expect(await refusal(review, { variantId: o.variantId, ...NEW })).toBe('409 ORDER_TAKES_GOODS');
      const r = await resolve(review, { variantId: o.variantId });
      expect([r.status, r.body.order]).toEqual([200, { id: o.id, isNew: false }]);
    });

    it('the buyer has no order in this livestream yet: ORDER_TAKES_GOODS, and without a new order they get their first one', async () => {
      const o = await running();
      const review = await says(o.live, `moi-${o.live}`, 'chốt Z9');
      expect(review.id).not.toBe('');
      expect(await refusal(review, { variantId: o.variantId, ...NEW })).toBe('409 ORDER_TAKES_GOODS');
      const r = await resolve(review, { variantId: o.variantId });
      expect([r.status, r.body.order?.isNew]).toEqual([200, true]);
      expect((await show(r.body.order!.id)).follows).toBeNull();
    });

    it('an edited comment: what the edit adds goes into a new order when the first one takes nothing any more, and nowhere else', async () => {
      const o = await running();
      const said = await o.lan('A1 x1');
      const line = (await itemOf(said.comment)).line;
      const edited = await o.lan('A1 x3', said.platformCommentId);
      expect(edited.reasons).toEqual(['EDITED_AFTER_ORDER']);
      expect(await refusal(edited, { variantId: o.variantId })).toBe('409 REVIEW_NOT_ORDERABLE');
      expect(await refusal(edited, { variantId: o.variantId, ...NEW }), 'staff change the first order themselves').toBe('409 ORDER_TAKES_GOODS');
      await hold(o.id);
      expect(await refusal(edited, { variantId: o.variantId })).toBe('409 REVIEW_NOT_ORDERABLE');
      const id = await opened(edited, o.variantId, { quantity: 2 });
      expect((await show(id)).items).toMatchObject([{ quantity: 2, sourceCommentId: null }]);
      expect(await itemOf(said.comment), 'the comment keeps its own line').toEqual({ line, status: 'ORDERED', order: o.id });
      expect((await one<{ c: string }>('SELECT r.comment_id AS c FROM later_orders l JOIN review_queue_items r ON r.id = l.review_item_id WHERE l.order_id = $1', [id])).c).toBe(said.comment);

      const again = await o.lan('A1 x5', said.platformCommentId);
      expect(again.reasons).toEqual(['EDITED_AFTER_ORDER']);
      expect(await refusal(again, { variantId: o.variantId, ...NEW }), 'the second order is open: staff change that one themselves').toBe('409 ORDER_TAKES_GOODS');
      expect(await refusal(again, { variantId: o.variantId })).toBe('409 REVIEW_NOT_ORDERABLE');
    });

    it('a reference that LSC gives its own orders, for an order made by hand', async () => {
      const { customerId } = await show((await running()).id);
      const make = async (sourceRef: string) => answer(await x.post('/orders', x.staff, { customerId, items: [], source: 'REVIEW', sourceRef }));
      for (const ref of [`live:${randomUUID()}:${customerId}`, `review:${randomUUID()}`, 'Review:1']) expect(await make(ref), ref).toMatch(/^400 /);
      expect(await make(`reviewed-${randomUUID()}`)).toBe('201');
    });
  });

  describe('CHG-37 one resolution, one order', () => {
    const ordersOf = async (o: Order) => (await admin.query('SELECT id FROM orders WHERE livestream_id = $1 AND customer_id = (SELECT customer_id FROM orders WHERE id = $2)', [o.live, o.id])).rowCount;

    it('the same key again gives the same answer and no second order', async () => {
      const o = await running();
      await hold(o.id);
      const [review, key] = [await o.lan(), randomUUID()];
      const [first, again] = [await resolve(review, { variantId: o.variantId, ...NEW }, x.staff, key), await resolve(review, { variantId: o.variantId, ...NEW }, x.staff, key)];
      expect([first.status, again.status, again.replayed]).toEqual([200, 200, true]);
      expect(again.body).toEqual(first.body);
      expect(JSON.stringify(first.body), 'the kept answer holds no text').not.toContain(WHY);
      expect(await ordersOf(o)).toBe(2);
    });

    it('two people with the same item at the same moment: one order, and the other one hears that it is closed', async () => {
      const o = await running();
      await hold(o.id);
      const review = await o.lan();
      const both = await Promise.all([resolve(review, { variantId: o.variantId, ...NEW }), resolve(review, { variantId: o.variantId, ...NEW }, x.owner)]);
      expect(both.map(answer).sort()).toEqual(['200', '409 REVIEW_ALREADY_CLOSED']);
      expect(await ordersOf(o)).toBe(2);
    });

    it('two items of one buyer at the same moment: one order, and the goods of the other item can go into that', async () => {
      const o = await running();
      await hold(o.id);
      const reviews = [await o.lan(), await o.lan()] as const;
      const both = await Promise.all(reviews.map((r) => resolve(r, { variantId: o.variantId, ...NEW })));
      expect(both.map(answer).sort()).toEqual(['200', '409 ORDER_TAKES_GOODS']);
      const rest = await resolve(reviews[both.findIndex((r) => r.status !== 200)]!, { variantId: o.variantId });
      expect([rest.status, rest.body.order]).toEqual([200, { id: both.find((r) => r.status === 200)!.body.order!.id, isNew: false }]);
      expect(await ordersOf(o)).toBe(2);
    });
  });

  describe('CHG-38 the record itself, past every use case', () => {
    /** With the rights of the application, by this person; everything is taken back. Gives the rule that stops the statement. */
    const refused = async (sql: string, params: unknown[], by: string | null = x.a.staff.id, first: [string, unknown[]][] = [], triggers = true): Promise<string> => {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [x.a.id, by ?? '']);
        if (!triggers) await c.query('SET LOCAL session_replication_role = replica');
        await c.query('SET LOCAL ROLE lsc_app');
        for (const [s, p] of first) await c.query(s, p);
        await c.query(sql, params);
        return 'not refused';
      } catch (err) {
        const e = err as { code: string; constraint?: string; message: string };
        return `${e.code} ${e.constraint ?? e.message}`;
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    };
    /** Two orders of Lan, an order of Mai, and what a third order of Lan needs: a review item, the order as the use case makes it, and its record. */
    const world = async () => {
      const o = await withSecond();
      const review = await o.lan('chốt Z9');
      const third = randomUUID();
      const order = (p: { of?: string; live?: string | null; source?: string; ref?: string } = {}): [string, unknown[]] => [
        'INSERT INTO orders (id, tenant_id, customer_id, livestream_id, source, source_ref, shipping_fee, order_discount) SELECT $1, tenant_id, customer_id, $3, $4, $5, 0, 0 FROM orders WHERE id = $2',
        [third, p.of ?? o.id, p.live === undefined ? o.live : p.live, p.source ?? 'REVIEW', p.ref ?? `review:${review.id}`],
      ];
      const { content } = await x.orderNow(o.id);
      const record = (more: Record<string, unknown> = {}): [string, unknown[]] => {
        const row = { tenant_id: x.a.id, order_id: third, original_order_id: o.id, original_content_version: content, original_was: 'CANCELLED', no: 3, livestream_id: o.live, review_item_id: review.id, created_by: x.a.staff.id, ...more };
        return [`INSERT INTO later_orders (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map((_c, n) => `$${n + 1}`).join(', ')})`, Object.values(row)];
      };
      const mai = (text = 'chốt A1', platformCommentId?: string) => says(o.live, `mai-${o.live}`, text, platformCommentId);
      const maiSaid = await mai();
      return { ...o, review, order, record, content, mai, maiSaid, ofMai: (await itemOf(maiSaid.comment)).order! };
    };

    it('is written once: nobody changes or removes it, not even the owner of the table', async () => {
      const o = await withSecond();
      expect(await refused('UPDATE later_orders SET no = 7 WHERE order_id = $1', [o.second])).toMatch(/^42501 permission denied/);
      expect(await refused('DELETE FROM later_orders WHERE order_id = $1', [o.second])).toMatch(/^42501 permission denied/);
      for (const sql of ['UPDATE later_orders SET no = 7 WHERE order_id = $1', 'DELETE FROM later_orders WHERE order_id = $1']) await expect(admin.query(sql, [o.second]), sql).rejects.toThrow(/append-only|not allowed|immutable/i);
      expect(await truncateAnswer(admin, 'later_orders')).toMatch(/^42501 TRUNCATE is not allowed on append-only table later_orders/);
    });

    it('names two orders and a review item, all of one buyer and one livestream, and the person who acts', async () => {
      const w = await world();
      const [other, by] = [await running(50, w.author), x.a.staff.id];
      const make = (more?: Record<string, unknown>, order = w.order(), who: string | null = by) => refused(...w.record(more), who, [order]);
      const forItem = (id: string, live = w.live) => make({ review_item_id: id, livestream_id: live }, w.order({ ref: `review:${id}`, live }));
      expect(await make()).toBe('not refused');
      const said = await w.lan();
      expect(await forItem((await w.lan('A1 x2', said.platformCommentId)).id), 'an edited comment of the buyer').toBe('not refused');

      const SAME = '23000 T-11: both orders and the review item are of one buyer and one livestream';
      expect(await make({}, w.order({ of: w.ofMai })), 'an order of another buyer').toBe(SAME);
      expect(await make({ original_order_id: w.ofMai }), 'beside the order of another buyer').toBe(SAME);
      expect(await make({}, w.order({ live: other.live })), 'an order of another livestream').toBe(SAME);
      expect(await make({}, w.order({ live: null })), 'an order without a livestream').toBe(SAME);
      expect(await make({ livestream_id: other.live })).toBe(SAME);
      const elsewhere = (await other.lan('chốt Z9')).id;
      expect(await forItem(elsewhere), 'a review item of another livestream').toBe(SAME);
      expect(await make({ review_item_id: elsewhere, livestream_id: other.live }, w.order({ ref: `review:${elsewhere}` })), 'two orders of another livestream').toBe(SAME);
      expect(await forItem(elsewhere, other.live), 'only the first order of another livestream').toBe(SAME);
      expect(await forItem((await w.mai('chốt Z9')).id), 'a comment of another buyer that waits').toBe(SAME);
      expect(await forItem((await w.mai('A1 x2', w.maiSaid.platformCommentId)).id), 'an edited comment of another buyer').toBe(SAME);
      expect(await forItem((await says(w.live, `ai-${w.live}`, 'chốt Z9')).id), 'a comment of somebody who has bought nothing yet').toBe(SAME);
      for (const who of [x.a.owner.id, null]) expect(await make({}, undefined, who)).toBe('23000 T-11: a later order is opened by the acting user');
    });

    it('names an order that was made for this review item, and beside it the first one, which was made for none', async () => {
      const w = await world();
      const make = (more?: Record<string, unknown>, order = w.order()) => refused(...w.record(more), x.a.staff.id, [order]);
      const MADE = '23000 T-11: the new order was made for this review item, and the original for none';
      expect(await make({}, w.order({ ref: `review:${randomUUID()}` })), 'made for another item').toBe(MADE);
      expect(await make({}, w.order({ source: 'MANUAL' })), 'made by hand').toBe(MADE);
      expect(await make({ original_order_id: w.second, original_was: 'SUBMITTED', original_content_version: (await x.orderNow(w.second)).content }), 'beside a later order').toBe(MADE);
      expect(await make({ order_id: w.id }), 'the first order itself').toBe(MADE);
    });

    it('is right for a buyer of a TikTok shop too, whose account may have the same id as that of somebody elsewhere', async () => {
      const o = await running(50, undefined, 'TIKTOK_SHOP');
      const namesake = (await itemOf((await says(o.live, o.author, 'chốt A1')).comment)).order!;
      expect((await show(namesake)).customerId).not.toBe((await show(o.id)).customerId);
      await hold(o.id);
      const second = await opened({ id: (await o.lan()).id.toUpperCase() }, o.variantId);
      expect((await show(second)).follows).toMatchObject({ orderId: o.id, no: 2 });
    });

    it('says of the first order what that is at this moment', async () => {
      const w = await world();
      const make = (more: Record<string, unknown>) => refused(...w.record(more), x.a.staff.id, [w.order()]);
      const NOW = '23000 T-11: the record says of the original what that is now';
      for (const n of [w.content - 1, w.content + 1]) expect(await make({ original_content_version: n })).toBe(NOW);
      expect(await make({ original_was: 'SUBMITTED' })).toBe(NOW);
      await x.directly("UPDATE orders SET status = 'CONFIRMED', cancelled_at = NULL, cancel_reason = NULL, version = version + 1 WHERE id = $1", [w.id]);
      const { content } = await x.orderNow(w.id);
      expect(await make({ original_content_version: content })).toBe(NOW);
      expect(await make({ original_content_version: content, original_was: 'SUBMITTED' })).toBe('not refused');
    });

    it('is one for each order, for each review item and for each number, also without the trigger', async () => {
      const w = await world();
      const make = (more: Record<string, unknown>) => refused(...w.record(more), x.a.staff.id, [], false);
      const review = (await one<{ r: string }>('SELECT review_item_id AS r FROM later_orders WHERE order_id = $1', [w.second])).r;
      expect(await make({})).toBe('not refused');
      expect(await make({ no: 2 })).toBe('23505 later_orders_tenant_id_original_order_id_no_key');
      expect(await make({ review_item_id: review })).toBe('23505 later_orders_tenant_id_review_item_id_key');
      expect(await make({ order_id: w.second })).toBe('23505 later_orders_tenant_id_order_id_key');
      expect(await make({ no: 1 })).toBe('23514 later_orders_no_check');
      expect(await make({ order_id: w.id })).toBe('23514 later_orders_check');
      expect(await make({ original_was: 'DRAFT' })).toBe('23514 later_orders_original_was_check');
    });

    it('belongs to its shop', async () => {
      const o = await withSecond();
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [x.a.id]);
        await c.query('SET LOCAL ROLE lsc_app');
        expect((await c.query('SELECT 1 FROM later_orders WHERE order_id = $1', [o.second])).rowCount).toBe(1);
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [randomUUID()]);
        expect((await c.query('SELECT 1 FROM later_orders')).rowCount).toBe(0);
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    });
  });

  describe('CHG-39 the buyer asks for their data, or to be forgotten', () => {
    const erase = async (customerId: string) => (await x.post(`/customers/${customerId}/dsr/erase`, x.owner, { confirm: true })).body as unknown as { status: string; refusalReason?: string };

    it('the export has both orders; an erasure waits for the second one, and afterwards nobody can read the reason', async () => {
      const o = await withSecond();
      const { customerId } = await show(o.id);
      const exported = await x.post(`/customers/${customerId}/dsr/export`, x.owner, {});
      const orders = (exported.body as unknown as { orders: { id: string }[] }).orders.map((r) => r.id);
      expect(orders.sort()).toEqual([o.id, o.second].sort());
      expect(await erase(customerId)).toMatchObject({ status: 'REFUSED', refusalReason: 'OPEN_ORDERS' });
      await cancel(o.second);
      expect(await erase(customerId)).toMatchObject({ status: 'COMPLETED' });
      const { follows } = await show(o.second);
      expect(follows).toMatchObject({ orderId: o.id, no: 2, by: x.a.staff.id });
      expect(follows!.reason).not.toContain('khách');
      expect(JSON.stringify((await admin.query('SELECT resolution FROM review_queue_items r JOIN later_orders l ON l.review_item_id = r.id WHERE l.order_id = $1', [o.second])).rows)).not.toContain(WHY);
    });
  });

  describe('the address of the later order', () => {
    const addressOf = async (o: Order & { buyer?: Buyer }) => (await one<{ a: string }>('SELECT ship_address_id AS a FROM orders WHERE id = $1', [o.id])).a;
    const line = async (id: string) => (await show(id)).shipTo?.line;

    it('is the one that the first order names, as the buyer has it today', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const [address, other] = [await addressOf(o), await x.otherAddress(o.id)];
      const change = async (id: string, body: object) => {
        const { version } = await one<{ version: number }>('SELECT version FROM customer_addresses WHERE id = $1', [id]);
        const r = await h.http().patch(`/addresses/${id}`).set(bearer(x.owner)).set('If-Match', `"${version}"`).send(body);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
      };
      await change(other, { isDefault: true });
      await change(address, { line: '7 Hàng Bài' });
      expect(await line(await opened(await saysMore(o), await moreShirts(o.id)))).toBe('7 Hàng Bài');
      expect(await line(o.id), 'the parcel goes where it went').toBe('5 Hàng Bài');
    });

    it('is the default one when the buyer does not use that any more, and none when there is none', async () => {
      const o = await x.sent('CREATED', 'deposit');
      const other = await x.otherAddress(o.id);
      await admin.query("UPDATE customer_addresses SET is_default = false, status = 'archived' WHERE id = $1", [await addressOf(o)]);
      await admin.query('UPDATE customer_addresses SET is_default = true WHERE id = $1', [other]);
      const second = await opened(await saysMore(o), await moreShirts(o.id));
      expect(await line(second)).toBe('9 Tràng Tiền');
      await hold(second);
      await admin.query("UPDATE customer_addresses SET is_default = false, status = 'archived' WHERE id = $1", [other]);
      expect(await line(await opened(await saysMore(o), await moreShirts(o.id)))).toBeUndefined();
    });
  });

  it('a hold that was taken back does not stand in the way: the first order takes the goods', async () => {
    const o = await x.approved('deposit');
    await insertResolvedHold(admin, { tenantId: x.a.id, orderId: o.id, userId: x.a.owner.id });
    const review = await saysMore(o);
    const variantId = await moreShirts(o.id);
    expect(answer(await resolve(review, { variantId, ...NEW }))).toBe('409 ORDER_TAKES_GOODS');
    expect((await resolve(review, { variantId })).body.order).toEqual({ id: o.id, isNew: false });
  });
});
