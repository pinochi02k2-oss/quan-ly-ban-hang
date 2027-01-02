import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProposeWithAi } from '../src/modules/ai/application/ai';
import { CatalogRepository } from '../src/modules/catalog/application/ports';
import { CustomerRepository } from '../src/modules/customers/application/ports';
import { ApplyAiReview } from '../src/modules/live/application/apply-ai-review';
import { LiveRepository } from '../src/modules/live/application/ports';
import { ProcessWebhookEvent } from '../src/modules/live/application/use-cases';
import { PrivacyRepository, RunRetention } from '../src/modules/privacy/application/privacy';
import { TransactionRunner, type Tx } from '../src/shared/application/transaction';
import { adminPool, createHarness, type Harness } from './support/harness';
import { openLiveShop, proposes, type Answer, type LiveShop } from './support/live-shop';
import { holdNext, lockProbe } from './support/locks';

/**
 * ADR-023 §2, LO-3: every flow locks the livestream, its comments, their review items, the orders and the stock in one order, so that no two
 * of them wait for each other. Each meeting is forced: one side stands still while it holds its first locks, the other one runs until it
 * waits for that, and then both go on. Before LO-3, PostgreSQL ended one of them with `40P01`.
 */
describe('one order for the locks of comments, orders and stock (LOR-12 to 18)', { timeout: 60_000 }, () => {
  const admin: pg.Pool = adminPool();
  const { holding, waitsFor } = lockProbe(admin);
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const shop = () => openLiveShop(h, admin, 'order');
  const newId = () => `c-${randomUUID()}`;
  const values = async (sql: string, s: LiveShop) => (await admin.query<{ v: string }>(sql, [s.tenantId])).rows.map((r) => r.v);
  const lines = (s: LiveShop) => values("SELECT quantity || ' ' || status AS v FROM order_items WHERE tenant_id = $1 ORDER BY 1", s);
  const reviews = (s: LiveShop) => values("SELECT kind || ' ' || status AS v FROM review_queue_items WHERE tenant_id = $1 ORDER BY 1", s);
  const stock = (s: LiveShop) => values('SELECT sellable_qty::text AS v FROM product_variants WHERE tenant_id = $1 ORDER BY 1', s);
  const buyers = (s: LiveShop) => values('SELECT platform_user_id AS v FROM customer_identities WHERE tenant_id = $1 ORDER BY 1', s);
  const done = (...answers: Answer[]) => expect(answers.map((a) => a.status < 300 || a.body), 'both finish').toEqual(answers.map(() => true));

  // Where the first flow stands still: as soon as it has locked the livestream, a comment, or the first variant that it takes.
  const withLivestream = () => holdNext(h.app.get(LiveRepository), 'getLivestream', (args) => args[2] === true);
  const withComment = () => holdNext(h.app.get(LiveRepository), 'getComment', (args) => args[2] === true);
  const withStock = () => holdNext(h.app.get(CatalogRepository), 'takeStock');

  /** `first` stands still, `second` runs until it waits for it, and then both go on. */
  const meet = async <A, B>(held: ReturnType<typeof holdNext>, first: () => Promise<A>, second: () => Promise<B>): Promise<[A, B]> => {
    const one = first();
    let two!: Promise<B>;
    try {
      const pid = await Promise.race([held.pid, one.then((a) => Promise.reject(new Error(`the first one did not stand still: ${JSON.stringify(a)}`)))]);
      two = second();
      two.catch(() => undefined); // it is looked at below
      await waitsFor(pid);
    } finally {
      held.release();
    }
    return Promise.all([one, two]);
  };

  describe('LOR-12 two flows that need the same two things', () => {
    /** A comment that a person has to decide about, and what can happen to it. */
    const unclear = async () => {
      const s = await shop();
      const live = await s.live({ A12: 2 });
      const id = newId();
      return {
        s,
        live,
        id,
        edit: () => s.batch(live.id, [['Lan', 'chốt A12 x2', id]]),
        resolve: (review: string) => () => s.post(`/review-queue/${review}/resolve`, { action: 'CREATE_ITEM', variantId: live.variants.A12!, quantity: 1 }),
      };
    };

    it('(a) a person decides about a comment, and then its buyer edits it: the order keeps its line, and the edit goes to a person', async () => {
      const x = await unclear();
      await x.s.ok(x.s.batch(x.live.id, [['Lan', 'chốt A12', x.id]]));
      const [decided, edited] = await meet(withComment(), x.resolve(await x.s.review(x.live.id)), x.edit);
      done(decided, edited);
      expect(edited.body).toMatchObject({ outcomes: ['edited_after_order'] });
      expect([await lines(x.s), await reviews(x.s)]).toEqual([['1 ACTIVE'], ['COMMENT_EDITED OPEN', 'COMMENT_PARSE RESOLVED']]);
    });

    it('(a) the buyer edits a comment while a person decides about it: the person is told that the item is closed (LOR-18), and decides about the new text', async () => {
      const x = await unclear();
      await x.s.ok(x.s.batch(x.live.id, [['Lan', 'chốt A12', x.id]]));
      const [edited, decided] = await meet(withLivestream(), x.edit, x.resolve(await x.s.review(x.live.id)));
      done(edited);
      expect(decided).toMatchObject({ status: 409, body: { code: 'REVIEW_ALREADY_CLOSED' } });
      expect([await lines(x.s), await reviews(x.s)]).toEqual([[], ['COMMENT_PARSE DISMISSED', 'COMMENT_PARSE OPEN']]);
    });

    it('(b) an accepted proposal of the AI is carried out, and then the buyer edits the comment: as above', async () => {
      const x = await unclear();
      const event = await x.s.accepted(x.live.id, x.id);
      const [applied, edited] = await meet(withComment(), () => h.app.get(ApplyAiReview).execute(x.s.tenantId, event), x.edit);
      expect(applied).toEqual({ applied: true, reason: null });
      done(edited);
      expect([await lines(x.s), await reviews(x.s)]).toEqual([['1 ACTIVE'], ['COMMENT_EDITED OPEN', 'COMMENT_PARSE RESOLVED']]);
    });

    it('(b) the buyer edits the comment before the accepted proposal is carried out: the proposal was about the old text, so a person decides again', async () => {
      const x = await unclear();
      const event = await x.s.accepted(x.live.id, x.id);
      const [edited, applied] = await meet(withLivestream(), x.edit, () => h.app.get(ApplyAiReview).execute(x.s.tenantId, event));
      done(edited);
      expect(applied).toEqual({ applied: false, reason: 'COMMENT_NOT_WAITING' });
      expect([await lines(x.s), await reviews(x.s)]).toEqual([[], ['COMMENT_PARSE DISMISSED', 'COMMENT_PARSE OPEN']]);
    });

    it('(c) two batches of comments name the same two products in opposite order', async () => {
      const s = await shop();
      const goods = { B7: await s.goods('B7'), C8: await s.goods('C8') };
      const [one, two] = [await s.live(goods), await s.live(goods)];
      const first = () => s.batch(one.id, [['Lan', 'chốt B7'], ['Mai', 'chốt C8']]);
      const second = () => s.batch(two.id, [['Hoa', 'chốt C8'], ['Yen', 'chốt B7']]);
      const both = await meet(withStock(), first, second);
      done(...both);
      expect(both.map((r) => r.body.ordered)).toEqual([2, 2]);
      expect(await stock(s)).toEqual(['48', '48']);
    });

    it('(d) a batch of comments and an order made by hand, with the same two products in opposite order', async () => {
      const s = await shop();
      const [live, customer] = [await s.live({ B7: 1, C8: 1 }), await s.customer('Chị Hoa')];
      done(...(await meet(withStock(), () => s.batch(live.id, [['Lan', 'chốt B7'], ['Mai', 'chốt C8']]), () => s.order(customer, live.variants.C8!, live.variants.B7!))));
      expect(await stock(s)).toEqual(['48', '48']);
    });

    it('(e) a consolidation with a product that is not in the lineup, and an order made by hand', async () => {
      const s = await shop();
      const customer = await s.customer('Chị Hoa');
      // Its lines need the goods in this order: first those of the lineup, and then the hat, which has the lower id.
      const [low, high] = [await s.goods('MU', 1, 0), await s.goods('C8', 1, 0)].toSorted((a, b) => (a.variants[0]! < b.variants[0]! ? -1 : 1));
      const hat = low!.variants[0]!;
      const live = await s.live({ C8: high! });
      await s.ok(s.batch(live.id, [['Mai', 'chốt C8']]));
      const mai = (await admin.query<{ id: string; version: number }>('SELECT id, version FROM orders WHERE tenant_id = $1', [s.tenantId])).rows[0]!;
      await s.ok(s.post(`/orders/${mai.id}/items`, { variantId: hat, quantity: 1 }, mai.version));
      await s.ok(s.post(`/livestreams/${live.id}/end`));
      expect(await lines(s)).toEqual(['1 WAITLISTED', '1 WAITLISTED']);
      await admin.query('UPDATE product_variants SET sellable_qty = 50 WHERE tenant_id = $1', [s.tenantId]); // now there are goods for both lines
      const [run, ordered] = await meet(withStock(), () => s.post(`/livestreams/${live.id}/consolidate`), () => s.order(customer, hat, live.variants.C8!));
      done(run, ordered);
      expect(run.body).toMatchObject({ stats: { reallocation: { promoted: 2, shortfalls: 0 } } });
      expect([await lines(s), await stock(s)]).toEqual([Array(4).fill('1 ACTIVE'), ['48', '48']]);
    });

    it.each(['a batch of comments', 'an erasure'])('(f) %s comes first, and the other one needs the same two comments. The customer keeps them apart: the batch finishes, and the erasure finishes or says that the customer is busy', async (who) => {
      const s = await shop();
      const live = await s.live({ B7: 1 });
      const [first, last] = [newId(), newId()];
      await s.ok(s.batch(live.id, [['Lan', 'chốt B7', first], ['Lan', 'shop ơi', last]]));
      const lan = (await admin.query<{ id: string; customer: string; version: number }>('SELECT id, customer_id AS customer, version FROM orders WHERE tenant_id = $1', [s.tenantId])).rows[0]!;
      await s.ok(s.post(`/orders/${lan.id}/cancel`, { reason: 'khách đổi ý' }, lan.version));
      const batch = () => s.batch(live.id, [['Lan', 'shop ơi, đẹp quá', last], ['Lan', 'chốt B7 nhé', first]]);
      const erase = () => s.post(`/customers/${lan.customer}/dsr/erase`, { confirm: true });
      const [imported, erased] =
        who === 'an erasure'
          ? (await meet(holdNext(h.app.get(PrivacyRepository), 'lockForErasure'), erase, batch)).reverse()
          : await meet(holdNext(h.app.get(LiveRepository), 'findComment'), batch, erase);
      done(imported!);
      expect([200, 409]).toContain(erased!.status);
      expect(erased!.body).toMatchObject(erased!.status === 200 ? { status: 'COMPLETED' } : { code: 'CUSTOMER_BUSY' });
    });
  });

  describe('LOR-13 orders made by hand', () => {
    it('two of them with the same two products in opposite order both finish', async () => {
      const s = await shop();
      const [b7, c8] = [(await s.goods('B7')).variants[0]!, (await s.goods('C8')).variants[0]!];
      const [hoa, mai] = [await s.customer('Chị Hoa'), await s.customer('Chị Mai')];
      done(...(await meet(withStock(), () => s.order(hoa, b7, c8), () => s.order(mai, c8, b7))));
      expect(await stock(s)).toEqual(['48', '48']);
    });

    it('a cancellation that gives two products back, and a new order with the same two, both finish', async () => {
      const s = await shop();
      const goods = [(await s.goods('B7')).variants[0]!, (await s.goods('C8')).variants[0]!];
      const old = await s.ok(s.order(await s.customer('Chị Hoa'), ...goods));
      const mai = await s.customer('Chị Mai');
      const held = holdNext(h.app.get(CatalogRepository), 'returnStock');
      done(...(await meet(held, () => s.post(`/orders/${String(old.id)}/cancel`, { reason: 'khách đổi ý' }, old.version), () => s.order(mai, ...goods))));
      expect(await stock(s)).toEqual(['49', '49']);
    });

    it('the lines of an order still get their goods in the order in which they were written', async () => {
      const s = await shop();
      const [few, many] = [(await s.goods('B7', 1, 2)).variants[0]!, (await s.goods('C8')).variants[0]!];
      const order = (...quantities: number[]) => s.customer('Chị Hoa').then((customerId) => s.ok(s.post('/orders', { customerId, items: [...quantities.map((quantity) => ({ variantId: few, quantity })), { variantId: many, quantity: 5 }] })));
      await order(1, 2); // one piece is left for the second line, which wants two
      expect(await lines(s)).toEqual(['1 ACTIVE', '2 WAITLISTED', '5 ACTIVE']);
    });
  });

  describe('LOR-14 who waits for a running batch (P-1)', () => {
    /** What a change of each of these goods does while the batch stands still at `held`. */
    const during = async (s: LiveShop, held: ReturnType<typeof holdNext>, run: () => Promise<Answer>, variants: Record<string, string>) => {
      const importing = run();
      const changes: Promise<Answer>[] = [];
      const seen: Record<string, string> = {};
      try {
        const importer = await held.pid;
        for (const [name, id] of Object.entries(variants)) {
          const change = s.patch(`/variants/${id}`, { price: '210000' }, 1);
          changes.push(change);
          seen[name] = await Promise.race([change.then(() => 'done'), waitsFor(importer).then(() => 'waits', () => 'nobody waits')]);
        }
      } finally {
        held.release();
      }
      done(await importing, ...(await Promise.all(changes)));
      return seen;
    };

    it('only a change of goods that a comment of it names waits, also when another comment is not clear and nobody can ask an AI', async () => {
      const s = await shop();
      const live = await s.live({ B7: 1, C8: 1, D9: 1, E10: 2 });
      const { C8, D9, E10 } = live.variants as Record<string, string>;
      const batch = () => s.batch(live.id, [['Lan', 'chốt B7'], ['Hoa', 'chốt E10'], ['Mai', 'chốt C8']]);
      expect(await during(s, withStock(), batch, { 'not named': D9!, 'named, but not clear': E10!, 'named further down': C8! })).toEqual({ 'not named': 'done', 'named, but not clear': 'done', 'named further down': 'waits' });
    });

    it.each([
      { when: 'as long as it is asked', held: () => holdNext(h.app.get(ProposeWithAi), 'extractOrderIntent'), seen: { 'not named': 'done', 'named by the AI': 'done', 'named by a comment': 'done' } },
      { when: 'when the batch goes on with its answer', held: withStock, seen: { 'not named': 'done', 'named by the AI': 'waits', 'named by a comment': 'waits' } },
    ])('an AI is asked about a comment that is not clear before the stock is locked ($when)', async ({ held, seen }) => {
      const s = await shop();
      const live = await s.live({ B7: 1, D9: 1, E10: 2 });
      proposes(h, { liveCode: 'E10', quantity: 1, variantHint: 'đỏ' }, 0.95); // sure enough to order by itself
      const { B7, D9, E10 } = live.variants as Record<string, string>;
      const batch = () => s.batch(live.id, [['Hoa', 'chốt E10'], ['Lan', 'chốt B7']]);
      expect(await during(s, held(), batch, { 'not named': D9!, 'named by the AI': E10!, 'named by a comment': B7! })).toEqual(seen);
      expect(await lines(s)).toEqual(['1 ACTIVE', '1 ACTIVE']);
    });
  });

  describe('LOR-15 new buyers (P-2)', () => {
    it.each([
      { order: 'the first batch has them in the order of their names', one: ['Lan', 'Mai'] },
      { order: 'the first batch has them the other way round', one: ['Mai', 'Lan'] },
    ])('two livestreams get the same two new buyers in opposite order: both batches finish, and there are two customers ($order)', async ({ one }) => {
      const s = await shop();
      const [b7, c8] = [await s.live({ B7: 1 }), await s.live({ C8: 1 })];
      const buy = (live: string, code: string, who: string[]) => () => s.batch(live, who.map((name) => [name, `chốt ${code}`]));
      const both = await meet(holdNext(h.app.get(CustomerRepository), 'createFromPlatform'), buy(b7.id, 'B7', one), buy(c8.id, 'C8', one.toReversed()));
      done(...both);
      expect(both.map((r) => r.body.ordered)).toEqual([2, 2]);
      expect(await buyers(s)).toEqual(['Lan', 'Mai']);
      expect(await values('SELECT (SELECT count(*) FROM orders o WHERE o.customer_id = c.id)::text AS v FROM customers c WHERE c.tenant_id = $1', s)).toEqual(['2', '2']);
    });

    /** Flows of one livestream that store Lan as a new buyer and then take the red one of A12. */
    const storesLan: Record<string, (s: LiveShop, live: Awaited<ReturnType<LiveShop['live']>>) => Promise<() => Promise<Answer>>> = {
      'a batch of comments': (s, live) => Promise.resolve(() => s.batch(live.id, [['Lan', 'chốt A12 đỏ']])),
      'a person who decides': async (s, live) => {
        await s.ok(s.batch(live.id, [['Lan', 'chốt A12']]));
        const review = await s.review(live.id);
        return () => s.post(`/review-queue/${review}/resolve`, { action: 'CREATE_ITEM', variantId: live.variants.A12!, quantity: 1 });
      },
      'an accepted proposal of the AI': async (s, live) => {
        const event = await s.accepted(live.id);
        return () => h.app.get(ApplyAiReview).execute(s.tenantId, event).then((r) => ({ status: r.applied ? 200 : 409, body: { ...r } }));
      },
    };
    it.each(Object.keys(storesLan).flatMap((who) => [{ who, ai: false }, { who, ai: true }]))('$who and a batch of another livestream need one new buyer and one product in opposite order (the batch asks an AI: $ai)', async ({ who, ai }) => {
      const s = await shop();
      const shirt = { A12: await s.goods('A12', 2) };
      const [one, two] = [await s.live(shirt), await s.live(shirt)];
      const first = await storesLan[who]!(s, one);
      if (ai) proposes(h, { liveCode: 'A12', quantity: 1, variantHint: 'đỏ' }, 0.95); // sure enough to order by itself
      const both = await meet(holdNext(h.app.get(CustomerRepository), 'createFromPlatform'), first, () => s.batch(two.id, [['Mai', 'chốt A12 đỏ'], ['Lan', ai ? 'chốt A12' : 'chốt A12 đỏ']]));
      done(...both);
      expect(both[1].body).toMatchObject({ ordered: 2 });
      expect([await buyers(s), await stock(s)]).toEqual([['Lan', 'Mai'], ['47', '50']]);
    });

    it('a comment that leads to no line makes nobody a customer', async () => {
      const s = await shop();
      const live = await s.live({ A12: 2, B7: 1 });
      await s.ok(s.batch(live.id, [['Hoa', 'shop ơi'], ['Yen', 'chốt A12'], ['Lan', 'chốt B7']]));
      expect(await buyers(s)).toEqual(['Lan']);
    });
  });

  describe('LOR-16 the clean-up by age', () => {
    /** As if everything in the shop was past its period. */
    const cleanUp = (s: LiveShop) => () => h.app.get(RunRetention).execute({ tenantId: s.tenantId }, new Date(Date.now() + 2 * 365 * 86_400_000));
    const texts = (s: LiveShop) => values('SELECT raw_text AS v FROM live_comments WHERE tenant_id = $1 ORDER BY 1', s);

    it.each(['the clean-up', 'the event'])('meets an event of the platform about an old comment; %s comes first', async (who) => {
      const s = await shop();
      const live = await s.live({ B7: 1 });
      const id = newId();
      const process = (event: string) => () => h.app.get(ProcessWebhookEvent).execute(s.tenantId, event);
      expect(await process(await s.arrive(live, 'Lan', 'shop ơi', id))()).toBe('processed');
      const edit = process(await s.arrive(live, 'Lan', 'chốt B7', id));
      if (who === 'the event') {
        const [processed, cleaned] = await meet(holdNext(h.app.get(LiveRepository), 'getWebhookEvent'), edit, cleanUp(s));
        expect([processed, cleaned]).toMatchObject(['processed', { LIVE_COMMENT_TEXT: 1, WEBHOOK_PAYLOAD: 2 }]);
        expect(await lines(s)).toEqual(['1 ACTIVE']);
      } else {
        const [cleaned, processed] = await meet(holdNext(h.app.get(PrivacyRepository), 'redactCommentsBefore'), cleanUp(s), edit);
        expect([processed, cleaned]).toMatchObject(['failed', { LIVE_COMMENT_TEXT: 1, WEBHOOK_PAYLOAD: 2 }]); // nothing is left in the event
      }
      expect(await texts(s)).toEqual(['[đã xoá]']);
    });

    it('meets a file that names the same old comments in another order', async () => {
      const s = await shop();
      const live = await s.live({ B7: 1 });
      const old: [author: string, text: string, id: string, secondsAgo: number][] = [['Mai', 'đẹp quá', newId(), 30], ['Hoa', 'shop ơi', newId(), 60], ['Lan', 'đẹp quá', newId(), 90]];
      for (const c of old) await s.ok(s.batch(live.id, [c])); // so the table has them the other way round, too
      let both!: Promise<[Answer, Record<string, number>]>;
      // The one in the middle is held: whoever begins at the other end has got a comment by then that the other side still needs.
      await holding('SELECT 1 FROM live_comments WHERE platform_comment_id', old[1]![2], async (holder) => {
        const importing = s.batch(live.id, old.map(([author, text, id, ago]) => [author, `${text} shop`, id, ago]));
        const importer = await waitsFor(holder);
        both = Promise.all([importing, cleanUp(s)()]);
        both.catch(() => undefined); // it is looked at below
        await waitsFor(importer);
      });
      const [imported, cleaned] = await both;
      done(imported);
      expect(imported.body).toMatchObject({ outcomes: ['edited', 'edited', 'edited'] });
      expect(cleaned).toMatchObject({ LIVE_COMMENT_TEXT: 3 });
      expect(await texts(s)).toEqual(Array(3).fill('[đã xoá]'));
    });
  });

  describe('LOR-17 the stock of several products in one transaction', () => {
    const cases: { does: string; refused: boolean; work: (c: CatalogRepository, t: Tx, low: string, high: string) => Promise<unknown> }[] = [
      { does: 'takes the higher id first, and then the lower one', refused: true, work: async (c, t, low, high) => (await c.takeStock(t, high, 1), await c.takeStock(t, low, 1)) },
      { does: 'takes the higher id, and then gives the lower one back', refused: true, work: async (c, t, low, high) => (await c.takeStock(t, high, 1), await c.returnStock(t, low, 1)) },
      { does: 'locks the lower id only after the higher one', refused: true, work: async (c, t, low, high) => (await c.lockVariants(t, [high]), await c.lockVariants(t, [low])) },
      { does: 'takes the lower id first', refused: false, work: async (c, t, low, high) => (await c.takeStock(t, low, 1), await c.takeStock(t, high, 1), await c.returnStock(t, low, 1)) },
      { does: 'locks both first, and then takes them in any order', refused: false, work: async (c, t, low, high) => (await c.lockVariants(t, [high.toUpperCase(), low, high]), await c.takeStock(t, high, 1), await c.takeStock(t, low, 1)) },
      { does: 'asks for the higher id and gets nothing, and then takes the lower one', refused: true, work: async (c, t, low, high) => (await c.takeStock(t, high, 51), await c.takeStock(t, low, 1)) },
    ];
    it.each(cases)('a transaction that $does: refused $refused', async ({ refused, work }) => {
      const s = await shop();
      const [low, high] = (await s.goods('B7', 2)).variants.toSorted();
      const run = h.app.get(TransactionRunner).inTenant({ tenantId: s.tenantId }, (t) => work(h.app.get(CatalogRepository), t, low!, high!));
      if (refused) {
        await expect(run).rejects.toThrow('lockVariants');
        expect(await stock(s)).toEqual(['50', '50']);
      } else await run;
    });
  });

  describe('LOR-18 what changes between the first look at a review item and its lock', () => {
    /** Everything that a refused decision could have left behind. */
    const written = (s: LiveShop) => values("SELECT action || ' ' || count(*) AS v FROM audit_logs WHERE tenant_id = $1 AND action ~ '^(order|review|customer)[.]' GROUP BY action ORDER BY 1", s);

    it('somebody else has closed it: refused, and nothing is written', async () => {
      const s = await shop();
      const live = await s.live({ A12: 2 });
      await s.ok(s.batch(live.id, [['Lan', 'chốt A12']]));
      const review = await s.review(live.id);
      const create = () => s.post(`/review-queue/${review}/resolve`, { action: 'CREATE_ITEM', variantId: live.variants.A12!, quantity: 1 });
      const dismiss = () => s.post(`/review-queue/${review}/resolve`, { action: 'DISMISS' });
      const [created, dismissed] = await meet(holdNext(h.app.get(LiveRepository), 'closeReview'), create, dismiss);
      done(created);
      expect(dismissed).toMatchObject({ status: 409, body: { code: 'REVIEW_ALREADY_CLOSED', meta: { status: 'RESOLVED' } } });
      expect([await lines(s), await reviews(s)]).toEqual([['1 ACTIVE'], ['COMMENT_PARSE RESOLVED']]);
      expect(await written(s)).toEqual(['customer.created 1', 'order.item_added 1', 'review.resolved 1']);
    });

    it.each(['a dismissal', 'a new order'])('the buyer has changed the text that the person has read: %s is refused, and nothing is written', async (what) => {
      const s = await shop();
      const live = await s.live({ B7: 1 });
      const id = newId();
      await s.ok(s.batch(live.id, [['Lan', 'chốt B7', id]]));
      const lan = (await admin.query<{ id: string; version: number }>('SELECT id, version FROM orders WHERE tenant_id = $1', [s.tenantId])).rows[0]!;
      await s.ok(s.post(`/orders/${lan.id}/cancel`, { reason: 'khách đổi ý' }, lan.version)); // so the goods would need a new order
      await s.ok(s.batch(live.id, [['Lan', 'chốt B7 nhé', id]]));
      const before = await written(s);
      const review = await s.review(live.id);
      const decision = what === 'a dismissal' ? { action: 'DISMISS' } : { action: 'CREATE_ITEM', variantId: live.variants.B7!, quantity: 1, newOrder: true, note: 'khách nhắn thêm' };
      const held = holdNext(h.app.get(LiveRepository), 'applyEdit');
      const [edited, decided] = await meet(held, () => s.batch(live.id, [['Lan', 'thôi không lấy nữa', id]]), () => s.post(`/review-queue/${review}/resolve`, { ...decision, editSeq: 1 }));
      done(edited);
      expect(decided).toMatchObject({ status: 409, body: { code: 'COMMENT_CHANGED' } });
      expect([await reviews(s), await written(s)]).toEqual([['COMMENT_EDITED OPEN'], before]);
    });
  });
});
