import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiProviders } from '../src/modules/ai/application/ports';
import type { BoundAiProviders } from '../src/modules/ai/infrastructure/providers';
import { ApplyAiReview, type ReviewDecided } from '../src/modules/live/application/apply-ai-review';
import type { ReviewPage, ReviewView } from '../src/modules/live/application/review-queue';
import type { OrderView } from '../src/modules/orders/application/order-service';
import { buyersOf, NEW, WHY, type Review } from './support/buyers';
import { answer, openChangeShop, type ChangeShop } from './support/changes';
import { startDispatch } from './support/flows';
import { adminPool, createHarness, type Harness } from './support/harness';

type List = { items: ReviewView[]; nextCursor: string | null; code?: string };
type Status = 'OPEN' | 'RESOLVED' | 'DISMISSED';

/** The screen for the comments that wait (STEP_REVIEW_SCREEN_PLAN §3.1): the list, one comment, and what became of it. */
describe('the page of the comments that wait for a person', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;
  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'rvpage');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const { one, itemOf, says, saysMore, resolve, opened, moreShirts, hold, release, cancel, running, withSecond } = buyersOf(() => ({ h, admin, x }));
  const list = async (query: string, token = x.staff) => x.get<List>(`/review-queue${query}`, token);
  const read = async (review: Pick<Review, 'id'>): Promise<ReviewPage> => {
    const r = await x.get<ReviewPage>(`/review-queue/${review.id}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  const dismiss = (review: Pick<Review, 'id'>, note: string | null = null, more: object = {}) => x.post(`/review-queue/${review.id}/resolve`, x.staff, { action: 'DISMISS', note, ...more });
  const show = async (id: string) => (await x.get<OrderView>(`/orders/${id}`)).body;
  /** One more code of this livestream, whose product comes in these sizes. */
  const sells = async (live: string, liveCode: string, sizes: string[], price = '150000') => {
    const variants = sizes.map((size) => ({ sku: `${liveCode}-${size}-${randomUUID().slice(0, 6)}`, attributes: { size }, price, sellableQty: 20 }));
    const product = await x.created<{ id: string; variants: { id: string; attributes: { size: string } }[] }>('/products', { name: `Quần ${liveCode}`, variants });
    expect(answer(await x.post(`/livestreams/${live}/items`, x.owner, { liveCode, productId: product.id }))).toBe('201');
    return { productId: product.id, of: (size: string) => product.variants.find((v) => v.attributes.size === size)!.id };
  };
  /** What the AI proposes for the next comment that the rules do not understand. It is too unsure of it to go without a person. */
  const aiProposes = (output: object) => (h.app.get(AiProviders) as BoundAiProviders).simulator!.enqueue({ kind: 'OK', output, confidence: 0.7, model: 'sim-1', inputTokens: 1, outputTokens: 1 });

  describe('RVW-10 the list', () => {
    /** Every page of one tab, two items at a time. */
    const walk = async (status: Status) => {
      const all: ReviewView[] = [];
      for (let cursor: string | null = ''; cursor !== null; ) {
        const { status: code, body }: { status: number; body: List } = await list(`?status=${status}&limit=2${cursor && `&cursor=${cursor}`}`);
        expect(code, JSON.stringify(body)).toBe(200);
        expect(body.items.length).toBeLessThanOrEqual(2);
        all.push(...body.items);
        cursor = body.nextCursor;
      }
      return all;
    };
    const stored = async (status: Status, order: string) => (await admin.query<{ id: string }>(`SELECT id FROM review_queue_items WHERE tenant_id = $1 AND status = $2 ORDER BY ${order}`, [x.a.id, status])).rows.map((r) => r.id);
    /** All but the first of these items are of one moment, and that is later by a difference that a clock of milliseconds does not see. */
    const atOneMoment = (column: 'created_at' | 'resolved_at', ids: string[]) =>
      Promise.all(ids.map((id, n) => admin.query(`UPDATE review_queue_items SET ${column} = '2026-05-01T10:00:00.123Z'::timestamptz + $2 * interval '1 microsecond' WHERE id = $1`, [id, Math.ceil(n / 4)])));

    it('gives each item once, also when several are of one moment: what waits with the oldest first, what is closed with the last decision first', async () => {
      const o = await running();
      const reviews: Review[] = [];
      for (let n = 0; n < 15; n++) reviews.push(await says(o.live, `khach-${n}-${o.live}`, 'chốt Z9'));
      expect(new Set(reviews.map((r) => r.id)).size).toBe(15);
      for (const r of reviews.slice(0, 5)) expect(answer(await resolve(r, { variantId: o.variantId }))).toBe('200');
      for (const r of reviews.slice(5, 10)) expect(answer(await dismiss(r))).toBe('200');
      await atOneMoment('resolved_at', reviews.slice(0, 5).map((r) => r.id));
      await atOneMoment('resolved_at', reviews.slice(5, 10).map((r) => r.id));
      await atOneMoment('created_at', reviews.slice(10).map((r) => r.id));

      for (const [status, order, n] of [['OPEN', 'created_at, id', 10], ['RESOLVED', 'resolved_at DESC, id DESC', 0], ['DISMISSED', 'resolved_at DESC, id DESC', 5]] as const) {
        const items = await walk(status);
        expect(items.map((i) => i.id), status).toEqual(await stored(status, order));
        expect(items.map((i) => i.id), status).toEqual(expect.arrayContaining(reviews.slice(n, n + 5).map((r) => r.id)));
        expect(new Set(items.map((i) => i.status)), status).toEqual(new Set([status]));
      }
      expect((await list('')).body.items.map((i) => i.id), 'without a choice: what waits').toEqual(await stored('OPEN', 'created_at, id'));
    });

    it('marks what sounds like a cancellation or a change, as long as it waits, also after the livestream', async () => {
      const o = await running();
      const found = async (review: Review, status: Status) => (await walk(status)).find((i) => i.id === review.id)!;
      const unknown = await o.lan('huỷ Z9 giúp em');
      expect(answer(await x.post(`/livestreams/${o.live}/end`, x.owner, {}))).toBe('200');
      const less = await o.lan('thôi em không mua nữa');
      const thanks = await o.lan('cảm ơn shop nhiều');
      expect([unknown.reasons, less.reasons, thanks.reasons]).toEqual([['CANCEL_REQUEST'], ['LIVESTREAM_NOT_LIVE'], ['LIVESTREAM_NOT_LIVE']]);
      expect([(await found(unknown, 'OPEN')).cancels, (await found(less, 'OPEN')).cancels, (await found(thanks, 'OPEN')).cancels]).toEqual([true, true, false]);
      expect(answer(await dismiss(less))).toBe('200');
      expect((await found(less, 'DISMISSED')).cancels).toBe(false);
    });

    it('says who wrote what and when, in which livestream, why it waits, and what became of it', async () => {
      const o = await running();
      const review = await says(o.live, `mai-${o.live}`, 'lấy Z9 nha shop');
      const found = async (status: Status) => (await walk(status)).find((i) => i.id === review.id)!;
      expect(await found('OPEN')).toMatchObject({
        kind: 'COMMENT_PARSE',
        reasons: ['UNKNOWN_CODE'],
        outcome: null,
        resolvedBy: null,
        comment: { id: review.comment, rawText: 'lấy Z9 nha shop', authorName: 'Chị Lan', editSeq: 0, platform: 'MANUAL' },
        livestream: { id: o.live, title: 'Live', status: 'LIVE' },
      });
      expect(answer(await x.post(`/livestreams/${o.live}/end`, x.owner, {}))).toBe('200');
      expect((await found('OPEN')).livestream.status).toBe('ENDED');
      const order = (await resolve(review, { variantId: o.variantId })).body.order!;
      expect(await found('RESOLVED')).toMatchObject({ outcome: { how: 'GOODS', orderId: order.id, newOrder: false, note: null }, resolvedBy: x.a.staff.id, resolvedAt: expect.any(String) as string });
    });

    it('only for this shop and for people who may change orders; a cursor of nobody is refused', async () => {
      const mine = new Set((await admin.query<{ id: string }>('SELECT id FROM review_queue_items WHERE tenant_id = $1', [x.a.id])).rows.map((r) => r.id));
      for (const status of ['OPEN', 'RESOLVED', 'DISMISSED'] as const) for (const { id } of await walk(status)) expect(mine).toContain(id);
      expect((await list('', (await x.join('money', ['finance_reviewer'])).token)).status).toBe(403);
      for (const q of ['?cursor=abc', '?limit=0', '?limit=201', '?status=ALL']) expect((await list(q)).body.code, q).toBe('VALIDATION_FAILED');
    });
  });

  describe('RVW-11 one comment: what the page says is what the decision then does', () => {
    interface Waiting {
      review: Review;
      variantId: string;
    }
    /** Lan writes after the livestream has ended, about her shirt. Everything goes to a person then. */
    const after = async (o: { id: string; live: string }): Promise<Waiting> => ({ review: await saysMore(o), variantId: await moreShirts(o.id) });
    /** Lan writes something that the rules do not understand, while the livestream runs. */
    const unclear = async (o: Awaited<ReturnType<typeof running>>): Promise<Waiting> => ({ review: await o.lan('chốt Z9'), variantId: o.variantId });
    /** Lan has ordered with a comment, and now she changes that. */
    const edits = async (o: Awaited<ReturnType<typeof running>>, meanwhile: () => Promise<unknown>): Promise<Waiting> => {
      const said = await o.lan('A1 x1');
      await meanwhile();
      return { review: await o.lan('A1 x3', said.platformCommentId), variantId: o.variantId };
    };

    /** "INTO 2, short: waits | 2 DRAFT, 1 CANCELLED: ORDER_NOT_DRAFT" */
    const inWords = ({ now, orders }: ReviewPage): string => {
      const at = orders.find((o) => o.id === now!.orderId);
      const each = orders.map((o) => `${o.no} ${o.status}${o.refusal ? `: ${o.refusal}` : ''}`);
      return `${now!.way}${at ? ` ${at.no}` : ''}, short: ${now!.waitsForStock ? 'waits' : 'refused'} | ${each.join(', ') || 'no order'}`;
    };

    const SITUATIONS: [what: string, make: () => Promise<Waiting>, page: string][] = [
      ['has no order yet', async () => running().then(async (o) => ({ review: await says(o.live, `moi-${o.live}`, 'chốt Z9'), variantId: o.variantId })), 'FIRST, short: waits | no order'],
      ['has a draft', async () => unclear(await running()), 'INTO 1, short: waits | 1 DRAFT'],
      ['has confirmed', async () => running().then(async (o) => (await x.confirmByHand(o.id), unclear(o))), 'INTO 1, short: refused | 1 CONFIRMED'],
      ['has an order that is approved and not sent', async () => after(await x.approved('unpaid')), 'INTO 1, short: refused | 1 CONFIRMED'],
      ['has an order that the carrier refused for good', async () => after(await x.withRow('FAILED_FINAL')), 'INTO 1, short: refused | 1 CONFIRMED'],
      ['has an order that is being sent', async () => x.approved('unpaid').then(async (o) => (await startDispatch(h, admin, { ...x.seller, shippingAccountId: x.account.id }, o.versionId), after(o))), 'NEW_ORDER, short: refused | 1 CONFIRMED: REVIEW_AFTER_SUBMISSION'],
      ['has an order at the carrier', async () => after(await x.sent('CREATED')), 'NEW_ORDER, short: refused | 1 CONFIRMED: REVIEW_AFTER_SUBMISSION'],
      ['has their parcel', async () => after(await x.sent('DELIVERED')), 'NEW_ORDER, short: refused | 1 CONFIRMED: REVIEW_AFTER_SUBMISSION'],
      ['has an order that may be at the carrier', async () => after(await x.withRow('UNKNOWN_NEEDS_RECONCILIATION', { uncertain: true })), 'NEW_ORDER, short: refused | 1 CONFIRMED: REVIEW_AFTER_SUBMISSION'],
      ['has an order with a late waybill that was kept', async () => x.withRow('FAILED_FINAL').then(async (o) => (await x.keepLate(o), after(o))), 'NEW_ORDER, short: refused | 1 CONFIRMED: REVIEW_AFTER_SUBMISSION'],
      ['has an order on hold', async () => running().then(async (o) => (await hold(o.id), unclear(o))), 'NEW_ORDER, short: refused | 1 DRAFT: REVIEW_AFTER_SUBMISSION'],
      ['has cancelled', async () => running().then(async (o) => (await cancel(o.id), unclear(o))), 'NEW_ORDER, short: refused | 1 CANCELLED: ORDER_NOT_DRAFT'],
      ['has a second order', async () => unclear(await withSecond()), 'INTO 2, short: waits | 2 DRAFT, 1 CANCELLED: ORDER_NOT_DRAFT'],
      [
        'has a third order',
        async () =>
          withSecond().then(async (o) => {
            await cancel(o.second);
            await opened(await o.lan(), o.variantId);
            return unclear(o);
          }),
        'INTO 3, short: waits | 3 DRAFT, 2 CANCELLED: ORDER_NOT_DRAFT, 1 CANCELLED: ORDER_NOT_DRAFT',
      ],
      ['has a second order and has confirmed it', async () => withSecond().then(async (o) => (await x.confirmByHand(o.second), unclear(o))), 'INTO 2, short: refused | 2 CONFIRMED, 1 CANCELLED: ORDER_NOT_DRAFT'],
      [
        'has two orders, of which only the first takes goods',
        async () => {
          const o = await running();
          await hold(o.id);
          const second = await opened(await o.lan(), o.variantId);
          await release(o.id);
          await hold(second);
          return unclear(o);
        },
        'INTO 1, short: waits | 2 DRAFT: REVIEW_AFTER_SUBMISSION, 1 DRAFT',
      ],
      [
        'has two orders, and both take goods',
        async () => {
          const o = await running();
          await hold(o.id);
          await opened(await o.lan(), o.variantId);
          await release(o.id);
          return unclear(o);
        },
        'INTO 2, short: waits | 2 DRAFT, 1 DRAFT',
      ],
      [
        'has two orders, and none takes goods',
        async () => withSecond().then(async (o) => (await hold(o.second), unclear(o))),
        'NEW_ORDER, short: refused | 2 DRAFT: REVIEW_AFTER_SUBMISSION, 1 CANCELLED: ORDER_NOT_DRAFT',
      ],
      ['changes a comment, and the order is open', async () => running().then((o) => edits(o, async () => {})), 'BY_HAND 1, short: waits | 1 DRAFT'],
      ['changes a comment, and the order is confirmed', async () => running().then((o) => edits(o, () => x.confirmByHand(o.id))), 'BY_HAND 1, short: waits | 1 CONFIRMED'],
      ['changes a comment, and the order is on hold', async () => running().then((o) => edits(o, () => hold(o.id))), 'NEW_ORDER, short: refused | 1 DRAFT: REVIEW_AFTER_SUBMISSION'],
      [
        'changes a comment of the first order, and the second is open',
        async () =>
          running().then((o) =>
            edits(o, async () => {
              await hold(o.id);
              await opened(await o.lan('chốt Z9'), o.variantId);
            }),
          ),
        'BY_HAND 2, short: waits | 2 DRAFT, 1 DRAFT: REVIEW_AFTER_SUBMISSION',
      ],
      [
        'changes a comment of the first order, and both orders are open',
        async () =>
          running().then((o) =>
            edits(o, async () => {
              await hold(o.id);
              await opened(await o.lan('chốt Z9'), o.variantId);
              await release(o.id);
            }),
          ),
        'BY_HAND 1, short: waits | 2 DRAFT, 1 DRAFT',
      ],
    ];

    it.each(SITUATIONS)('the buyer %s', async (_what, make, expected) => {
      const { review, variantId } = await make();
      const before = await x.written();
      const page = await read(review);
      expect(await x.written(), 'it only reads').toEqual(before);
      expect(inWords(page)).toBe(expected);
      const { way, orderId, waitsForStock } = page.now!;
      const { stock, allowed } = page.goods.find((g) => g.variantId === variantId)!;
      expect(allowed).toBe(true);

      const decide = (newOrder: boolean, quantity = 1) => resolve(review, { variantId, quantity, editSeq: page.comment.editSeq, ...(newOrder ? NEW : {}) });
      const newestThatCounts = page.orders.find((o) => o.status !== 'CANCELLED') ?? page.orders[0];
      const otherWay = answer(await decide(way !== 'NEW_ORDER'));
      const edited = page.kind === 'COMMENT_EDITED';
      expect(otherWay, 'the way that the page does not offer').toBe(`409 ${way !== 'NEW_ORDER' ? 'ORDER_TAKES_GOODS' : edited ? 'REVIEW_NOT_ORDERABLE' : newestThatCounts!.refusal!}`);

      if (way === 'BY_HAND') {
        expect(answer(await decide(false))).toBe('409 REVIEW_NOT_ORDERABLE');
        const tooMany = page.orders.find((o) => o.id === orderId)!.status === 'DRAFT';
        const line = x.act(orderId!, 'post', `/orders/${orderId}/items`, { variantId, quantity: stock + 1 }, x.staff);
        if (tooMany) await line;
        else await expect(line, 'only a draft waits for goods').rejects.toThrow('INSUFFICIENT_STOCK');
        expect((await show(orderId!)).items.find((i) => i.quantity === stock + 1)?.status).toBe(tooMany ? 'WAITLISTED' : undefined);
      } else {
        const tooMany = await decide(way === 'NEW_ORDER', stock + 1);
        expect(answer(tooMany), 'more than there is').toBe(waitsForStock ? '200' : '409 INSUFFICIENT_STOCK');
        const done = waitsForStock ? tooMany : await decide(way === 'NEW_ORDER');
        expect([done.status, done.body.order?.isNew], JSON.stringify(done.body)).toEqual([200, way !== 'INTO']);
        const got = done.body.order!.id;
        if (orderId) expect(got).toBe(orderId);
        const line = (await read(review)).orders.find((o) => o.id === got)!.lines.find((l) => l.ofThisComment);
        if (edited) expect(line, 'an edited comment keeps its own line').toBeUndefined();
        else expect(line).toMatchObject({ variantId, quantity: waitsForStock ? stock + 1 : 1, status: waitsForStock ? 'WAITLISTED' : 'ACTIVE' });
      }

      // The page offers lines by hand for the orders that take goods, and these take them.
      for (const o of page.orders.filter((o) => o.refusal === null)) await x.act(o.id, 'post', `/orders/${o.id}/items`, { variantId: x.hat, quantity: 1 }, x.staff);
    });

    it('the orders say what the page of the order says, and the line of this comment is marked', async () => {
      const o = await running(1);
      const said = await o.lan('A1 x2');
      const review = await o.lan('A1 x5', said.platformCommentId);
      const page = await read(review);
      const order = await show(o.id);
      const lines = order.items.map((i) => ({ id: i.id, variantId: i.variantId, sku: i.sku, productName: i.productName, quantity: i.quantity, status: i.status, ofThisComment: i.sourceCommentId === review.comment }));
      expect(lines.map((l) => [l.quantity, l.status, l.ofThisComment]).sort()).toEqual([[1, 'ACTIVE', false], [2, 'WAITLISTED', true]]);
      expect(page.orders).toEqual([
        { id: o.id, no: 1, status: 'DRAFT', version: order.version, createdAt: order.createdAt, refusal: null, warnings: order.warnings, blocksSubmission: order.financial.blocksSubmission, lines: expect.arrayContaining(lines) as unknown[] },
      ]);
      expect(page.orders[0]!.warnings).toEqual(['STOCK_SHORTAGE']);
    });

    it('each of two orders says what its own page says', async () => {
      const o = await running();
      await hold(o.id);
      const second = await opened(await o.lan(), o.variantId);
      await x.act(second, 'post', `/orders/${second}/items`, { variantId: o.variantId, quantity: 900 }, x.staff);
      expect(answer(await x.post(`/orders/${second}/payments`, x.staff, { amount: '100000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() }))).toBe('201');
      const said = (await read(await o.lan('chốt Z9'))).orders.map(({ id, warnings, blocksSubmission }) => ({ id, warnings, blocksSubmission }));
      const own = await Promise.all([second, o.id].map(show));
      expect(said).toEqual(own.map(({ id, warnings, financial }) => ({ id, warnings, blocksSubmission: financial.blocksSubmission })));
      expect(said).toEqual([
        { id: second, warnings: ['STOCK_SHORTAGE'], blocksSubmission: true },
        { id: o.id, warnings: [], blocksSubmission: false },
      ]);
    });

    it('finds the orders of a buyer of a TikTok shop, and none for somebody elsewhere whose account has the same id', async () => {
      const o = await running(50, undefined, 'TIKTOK_SHOP');
      expect((await read(await o.lan('chốt Z9'))).orders.map((order) => order.id)).toEqual([o.id]);
      expect((await read(await says(o.live, o.author, 'chốt Z9'))).orders).toEqual([]);
    });

    it('the goods are those of the livestream that can be sold, each once; a decision may take those that are allowed, and no other', async () => {
      const o = await running();
      const jeans = await sells(o.live, 'B7', ['M', 'L', 'XL']);
      expect(answer(await x.post(`/livestreams/${o.live}/items`, x.owner, { liveCode: 'B8', productId: jeans.productId }))).toBe('201');
      const gone = await sells(o.live, 'C1', ['S']);
      const old = await sells(o.live, 'C2', ['S', 'M']);
      const review = await o.lan('lấy B7');
      expect(review.reasons).toEqual(['VARIANT_AMBIGUOUS']);
      await admin.query("UPDATE products SET status = 'archived' WHERE id = $1", [gone.productId]);
      await admin.query("UPDATE product_variants SET status = 'archived' WHERE id = ANY($1::uuid[])", [[old.of('S'), jeans.of('XL')]]);

      const page = await read(review);
      expect(page.goods.map((g) => [g.variantId, g.liveCodes, g.allowed])).toEqual(
        expect.arrayContaining([
          [o.variantId, ['A1'], false],
          [jeans.of('M'), ['B7', 'B8'], true],
          [jeans.of('L'), ['B7', 'B8'], true],
          [old.of('M'), ['C2'], false],
        ]),
      );
      expect(page.goods).toHaveLength(4);
      expect(page.goods.find((g) => g.variantId === jeans.of('M'))).toMatchObject({ productName: 'Quần B7', attributes: { size: 'M' }, price: '150000', stock: 20 });
      for (const variantId of [...page.goods.filter((g) => !g.allowed).map((g) => g.variantId), gone.of('S'), old.of('S'), x.hat]) expect(answer(await resolve(review, { variantId })), variantId).toBe('409 REVIEW_VARIANT_NOT_ALLOWED');
      expect(answer(await resolve(review, { variantId: jeans.of('XL') })), 'allowed once, and not sold any more').toBe('409 VARIANT_NOT_SELLABLE');
      expect(answer(await resolve(review, { variantId: jeans.of('L') }))).toBe('200');
    });

    it('fills in what the rules are sure of, else what the AI proposes and is allowed; and nothing for a comment that was changed', async () => {
      const o = await running();
      const jeans = await sells(o.live, 'B7', ['M', 'L']);
      const filled = async (review: Review) => (await read(review)).suggestion;
      await x.confirmByHand(o.id);
      expect(await filled(await o.lan('chốt A1')), 'a sure text for a confirmed order').toEqual({ by: 'RULES', variantId: o.variantId, quantity: 1 });
      expect(await filled(await o.lan('lấy B7 x2')), 'the size is missing').toEqual({ by: 'RULES', variantId: null, quantity: 2 });
      aiProposes({ isOrder: true, liveCode: 'B7', quantity: 3, variantHint: 'L' });
      const byAi = await o.lan('lấy B7 x3 như lần trước');
      expect(await filled(byAi)).toEqual({ by: 'AI', variantId: jeans.of('L'), quantity: 3 });
      aiProposes({ isOrder: true, liveCode: 'A1', quantity: 1, variantHint: null });
      expect(await filled(await o.lan('lấy B7')), 'the proposal names goods that this comment does not').toEqual({ by: 'RULES', variantId: null, quantity: 1 });
      aiProposes({ isOrder: false, liveCode: 'B7', quantity: 1, variantHint: 'L' });
      expect(await filled(await o.lan('lấy B7')), 'the AI sees no order').toEqual({ by: 'RULES', variantId: null, quantity: 1 });
      const wantsLess = await o.lan('huỷ A1');
      expect((await read(wantsLess)).reading).toEqual({ liveCodes: ['A1'], cancels: true, asks: false });
      const wantsToKnow = await o.lan('B7 còn không shop');
      expect((await read(wantsToKnow)).reading).toEqual({ liveCodes: ['B7'], cancels: false, asks: true });
      expect([await filled(wantsLess), await filled(wantsToKnow)]).toEqual([null, null]);

      expect(answer(await resolve(byAi, { variantId: jeans.of('L'), quantity: 3 }))).toBe('200');
      const changed = await o.lan('B7 L x2', byAi.platformCommentId);
      const page = await read(changed);
      expect([page.kind, page.suggestion, page.reading.liveCodes]).toEqual(['COMMENT_EDITED', null, ['B7']]);
      expect((await read(byAi)).suggestion, 'closed').toBeNull();
    });

    it('for this shop, for people who may change orders, and without the text, the orders and the goods when the buyer was forgotten', async () => {
      expect((await x.get(`/review-queue/${x.others.review_item[0]!}`)).status).toBe(404);
      expect((await x.get(`/review-queue/${randomUUID()}`)).status).toBe(404);
      const o = await running();
      const review = await o.lan('chốt Z9 cho chị Lan');
      expect((await x.get(`/review-queue/${review.id}`, (await x.join('money-2', ['finance_reviewer'])).token)).status).toBe(403);
      await cancel(o.id);
      const { customerId } = await show(o.id);
      expect((await x.post(`/customers/${customerId}/dsr/erase`, x.owner, { confirm: true })).body).toMatchObject({ status: 'COMPLETED' });
      const page = await read(review);
      expect(page).toMatchObject({ status: 'DISMISSED', outcome: { how: 'ERASED', orderId: null, note: null }, now: null, suggestion: null, reading: { liveCodes: [], cancels: false, asks: false }, orders: [], goods: [], comment: { erased: true, edits: [] } });
      expect(JSON.stringify(page)).not.toContain('Lan');
    });
  });

  describe('RVW-12 a comment that changes while somebody looks at it', () => {
    it.each(['CREATE_ITEM', 'DISMISS'] as const)('%s: COMMENT_CHANGED for the text of before, nothing is written and the item stays open; then the new text decides', async (action) => {
      const o = await running();
      const said = await o.lan('A1 x1');
      const review = await o.lan('A1 x2', said.platformCommentId);
      await hold(o.id);
      const seen = await read(review);
      expect([seen.comment.rawText, seen.comment.editSeq, seen.comment.edits.map((e) => e.previousText)]).toEqual(['A1 x2', 1, ['A1 x1']]);
      expect(await o.lan('thôi không lấy nữa', said.platformCommentId), 'it is the same item').toMatchObject({ id: review.id });
      const decide = (editSeq?: number) => (action === 'DISMISS' ? dismiss(review, null, { editSeq }) : resolve(review, { variantId: o.variantId, ...NEW, editSeq }));
      const before = await x.written();
      expect(answer(await decide(seen.comment.editSeq))).toBe('409 COMMENT_CHANGED');
      expect(await x.written()).toEqual(before);
      const now = await read(review);
      expect([now.status, now.comment.rawText, now.comment.editSeq, now.comment.edits.map((e) => e.previousText), now.reading.cancels]).toEqual(['OPEN', 'thôi không lấy nữa', 2, ['A1 x1', 'A1 x2'], true]);
      expect(answer(await decide(now.comment.editSeq))).toBe('200');
      expect(answer(await decide(seen.comment.editSeq)), 'closed counts first').toBe('409 REVIEW_ALREADY_CLOSED');
    });

    it('a comment without a line is read again when it changes: its item is closed, and a decision about it is too late', async () => {
      const o = await running();
      const review = await o.lan('chốt Z9');
      expect(await o.lan('chốt A1', review.platformCommentId)).toMatchObject({ id: '', reasons: [] });
      expect(answer(await resolve(review, { variantId: o.variantId, editSeq: 0 }))).toBe('409 REVIEW_ALREADY_CLOSED');
      expect(await read(review)).toMatchObject({ status: 'DISMISSED', resolvedBy: null, outcome: { how: 'EDITED', orderId: null }, now: null });
    });

    it('without a text number nothing is checked, and a wrong one is refused', async () => {
      const o = await running();
      const said = await o.lan('A1 x1');
      const review = await o.lan('A1 x2', said.platformCommentId);
      for (const editSeq of [-1, 1.5, '1']) expect(answer(await dismiss(review, null, { editSeq }))).toMatch(/^400 /);
      for (const editSeq of [0, 7]) expect(answer(await dismiss(review, null, { editSeq })), `text ${editSeq}`).toBe('409 COMMENT_CHANGED');
      expect(answer(await dismiss(review))).toBe('200');
    });
  });

  describe('RVW-14 what became of a closed item', () => {
    const became = async (review: Pick<Review, 'id'>) => {
      const { status, outcome, resolvedBy, now, suggestion } = await read(review);
      expect([now, suggestion]).toEqual([null, null]);
      return { status, ...outcome, resolvedBy };
    };

    it('goods in an order, in one more order with its reason, or closed with a note', async () => {
      const o = await running();
      const [first, more, closed] = [await o.lan('chốt Z9'), await o.lan('chốt Z9'), await o.lan('chốt Z9 nha, cảm ơn shop')];
      expect(answer(await resolve(first, { variantId: o.variantId }))).toBe('200');
      expect(await became(first)).toEqual({ status: 'RESOLVED', how: 'GOODS', orderId: o.id, newOrder: false, note: null, resolvedBy: x.a.staff.id });
      await hold(o.id);
      const second = await opened(more, o.variantId);
      expect(await became(more)).toEqual({ status: 'RESOLVED', how: 'GOODS', orderId: second, newOrder: true, note: WHY, resolvedBy: x.a.staff.id });
      expect(answer(await dismiss(closed, 'chỉ cảm ơn'))).toBe('200');
      expect(await became(closed)).toEqual({ status: 'DISMISSED', how: 'CLOSED', orderId: null, newOrder: false, note: 'chỉ cảm ơn', resolvedBy: x.a.staff.id });
      const stored = await one<{ r: Record<string, unknown> }>('SELECT resolution AS r FROM review_queue_items WHERE id = $1', [first.id]);
      expect(stored.r).toEqual({ action: 'CREATE_ITEM', variantId: o.variantId, quantity: 1, newOrder: false, note: null, orderId: o.id, itemId: (await itemOf(first.comment)).line });
    });

    it('it stays as it is when the buyer changes the comment afterwards, and the new text waits', async () => {
      const o = await running();
      const review = await o.lan('chốt Z9');
      expect(answer(await dismiss(review, 'không bán mã này'))).toBe('200');
      const before = await read(review);
      const again = await o.lan('chốt Z8', review.platformCommentId);
      expect(await read(review)).toMatchObject({ status: 'DISMISSED', resolvedAt: before.resolvedAt, resolvedBy: x.a.staff.id, outcome: before.outcome });
      expect(await read(again)).toMatchObject({ status: 'OPEN', comment: { id: review.comment, rawText: 'chốt Z8' } });
    });

    it('a proposal of the AI that somebody accepted: resolved by them, with the order and the line', async () => {
      const o = await running();
      aiProposes({ isOrder: true, liveCode: 'A1', quantity: 2, variantHint: null });
      const review = await o.lan('chốt Z9 hai cái');
      const proposal = (await one<{ id: string }>("SELECT parse_result->'ai'->>'reviewId' AS id FROM live_comments WHERE id = $1", [review.comment])).id;
      expect(answer(await x.post(`/ai-reviews/${proposal}/decide`, x.owner, { decision: 'ACCEPT' }))).toBe('200');
      const { payload } = await one<{ payload: ReviewDecided }>("SELECT payload FROM outbox_events WHERE topic = 'ai.review_decided' AND payload->>'reviewId' = $1", [proposal]);
      expect(await h.app.get(ApplyAiReview).execute(x.a.id, payload)).toMatchObject({ applied: true });
      expect(await became(review)).toEqual({ status: 'RESOLVED', how: 'AI_PROPOSAL', orderId: o.id, newOrder: false, note: null, resolvedBy: x.a.owner.id });
      const { r } = await one<{ r: Record<string, unknown> }>('SELECT resolution AS r FROM review_queue_items WHERE id = $1', [review.id]);
      expect(r).toEqual({ reason: 'ai_review_accepted', aiReviewId: proposal, variantId: o.variantId, quantity: 2, orderId: o.id, itemId: (await itemOf(review.comment)).line });
    });

    it('the note is gone when the buyer is forgotten, and so are their orders; the one that got the goods is still named', async () => {
      const o = await running();
      const review = await o.lan('chốt Z9');
      await cancel(o.id);
      const second = await opened(review, o.variantId);
      await cancel(second);
      const { customerId } = await show(o.id);
      expect((await x.post(`/customers/${customerId}/dsr/erase`, x.owner, { confirm: true })).body).toMatchObject({ status: 'COMPLETED' });
      const { note, ...rest } = await became(review);
      expect(rest).toEqual({ status: 'RESOLVED', how: 'GOODS', orderId: second, newOrder: true, resolvedBy: x.a.staff.id });
      expect(note).not.toContain('khách');
      expect(await read(review)).toMatchObject({ orders: [], goods: [], comment: { erased: true } });
    });
  });
});
