import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { RefreshOrderSummaries } from '../src/modules/orders/application/use-cases';
import { orderRef } from '../src/modules/payments/domain/vietqr';
import { letConfirm } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { lockProbe } from './support/locks';
import { createWorld, type World } from './support/world';

describe('post-livestream consolidation (7.1, EXCEL §2, AUTOMATION_WORKFLOWS §3)', () => {
  const admin: pg.Pool = adminPool();
  let h: Harness;
  let world: World;
  let owner: string;
  let confirmer: string;
  let accountId: string;

  beforeAll(async () => {
    world = await createWorld(admin, 'cons');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    confirmer = (await login(h, world.a.staff, world.a.slug)).accessToken;
    await letConfirm(h, owner, world.a.staff.membershipId);
    accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const setup = async (stock: number) => {
    const sfx = randomUUID().slice(0, 6);
    const p = (await h.http().post('/products').set(bearer(owner)).send({ name: `B7 ${sfx}`, variants: [{ sku: `B7-${sfx}`, price: '200000', sellableQty: stock }] })).body as { id: string; variants: { id: string }[] };
    const live = (await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: accountId, title: `Live ${sfx}` })).body as { id: string };
    await h.http().post(`/livestreams/${live.id}/items`).set(bearer(owner)).send({ liveCode: 'B7', productId: p.id });
    await h.http().post(`/livestreams/${live.id}/start`).set(bearer(owner));
    return { live: live.id, variant: p.variants[0]!.id };
  };
  const comment = (live: string, author: string, platformCommentId: string, at: number) =>
    h
      .http()
      .post(`/livestreams/${live}/comments/import`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ comments: [{ platformCommentId, authorPlatformId: author, authorName: author, text: 'chốt B7', platformCreatedAt: new Date(at).toISOString() }] });
  const end = (live: string) => h.http().post(`/livestreams/${live}/end`).set(bearer(owner));
  const consolidate = (live: string, trigger: 'LIVESTREAM_ENDED' | 'MANUAL' = 'LIVESTREAM_ENDED') => h.app.get(ConsolidateLivestream).execute({ tenantId: world.a.id, userId: null }, live, trigger);
  const allocation = async (variant: string) =>
    (
      await admin.query<{ comment: string; status: string }>(
        'SELECT lc.platform_comment_id AS comment, oi.status FROM order_items oi JOIN live_comments lc ON lc.order_item_id = oi.id WHERE oi.variant_id = $1 ORDER BY lc.order_key',
        [variant],
      )
    ).rows;
  const stockOf = async (variant: string) => {
    const q = await admin.query<{ sellable: number; reserved: string }>(
      "SELECT v.sellable_qty AS sellable, coalesce((SELECT sum(quantity) FROM stock_reservations r WHERE r.variant_id = v.id AND r.status = 'RESERVED'), 0)::text AS reserved FROM product_variants v WHERE v.id = $1",
      [variant],
    );
    return q.rows[0]!;
  };

  it('CON-01 a comment that ARRIVED late but was WRITTEN first wins the stock back at consolidation; the automatic run happens once', async () => {
    const { live, variant } = await setup(1);
    const t0 = Date.now() - 120_000;
    await comment(live, 'late-writer', `late-${live}`, t0 + 30_000); // arrives first → takes the only unit
    await comment(live, 'early-writer', `early-${live}`, t0); // arrives second → waitlisted (the Phase 6 limitation)
    expect(await allocation(variant)).toEqual([
      { comment: `early-${live}`, status: 'WAITLISTED' },
      { comment: `late-${live}`, status: 'ACTIVE' },
    ]);
    await end(live);
    const run = await consolidate(live);
    expect(run).toMatchObject({ runNo: 1, trigger: 'LIVESTREAM_ENDED', status: 'COMPLETED' });
    expect(run.stats).toMatchObject({ reallocation: { promoted: 1, demoted: 1, shortfalls: 0, ordersChanged: 2 } });
    expect(await allocation(variant)).toEqual([
      { comment: `early-${live}`, status: 'ACTIVE' },
      { comment: `late-${live}`, status: 'WAITLISTED' },
    ]);
    expect(await stockOf(variant)).toEqual({ sellable: 0, reserved: '1' });
    // The address check is logged for the version that the reallocation made.
    const logged = await admin.query('SELECT l.order_version = o.version AS current FROM address_validation_logs l JOIN orders o ON o.id = l.order_id WHERE l.run_id = $1', [run.id]);
    expect(logged.rows).toEqual([{ current: true }, { current: true }]);
    const again = await consolidate(live);
    expect(again.id).toBe(run.id); // idempotent
    expect((await h.http().get(`/livestreams/${live}/consolidation-runs`).set(bearer(owner))).body.items).toHaveLength(1);
    const events = await admin.query("SELECT topic FROM outbox_events WHERE tenant_id = $1 AND payload->>'livestreamId' = $2 AND topic = 'consolidation.completed'", [world.a.id, live]);
    expect(events.rowCount).toBe(1);
    const audit = await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'order.stock_reallocated'", [world.a.id]);
    expect(audit.rowCount).toBeGreaterThanOrEqual(2);
  });

  it('CON-02 a CONFIRMED order keeps the stock it holds; only DRAFT orders are reallocated', async () => {
    const { live, variant } = await setup(1);
    const t0 = Date.now() - 120_000;
    await comment(live, 'confirmed-late', `cl-${live}`, t0 + 30_000);
    await comment(live, 'draft-early', `de-${live}`, t0);
    const orderId = (await admin.query<{ id: string }>("SELECT o.id FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN live_comments lc ON lc.order_item_id = oi.id WHERE lc.platform_comment_id = $1", [`cl-${live}`])).rows[0]!.id;
    const order = (await h.http().get(`/orders/${orderId}`).set(bearer(owner))).body as { customerId: string; version: number };
    const address = (await h.http().post(`/customers/${order.customerId}/addresses`).set(bearer(owner)).send({ recipientName: 'A', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '1 Phố Huế' })).body as { id: string };
    const patched = (await h.http().patch(`/orders/${orderId}`).set(bearer(owner)).set('If-Match', `"${order.version}"`).send({ addressId: address.id })).body as { version: number };
    expect((await h.http().post(`/orders/${orderId}/confirm`).set(bearer(confirmer)).set('If-Match', `"${patched.version}"`)).status).toBe(200);
    await end(live);
    const run = await consolidate(live);
    expect(run.stats).toMatchObject({ reallocation: { promoted: 0, demoted: 0 } });
    expect(await allocation(variant)).toEqual([
      { comment: `de-${live}`, status: 'WAITLISTED' },
      { comment: `cl-${live}`, status: 'ACTIVE' },
    ]);
  });

  it('CON-03 consolidation needs an ENDED livestream; staff can start further MANUAL runs', async () => {
    const { live } = await setup(2);
    const early = await h.http().post(`/livestreams/${live}/consolidate`).set(bearer(owner));
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('LIVESTREAM_NOT_ENDED');
    await end(live);
    await consolidate(live);
    const manual = await h.http().post(`/livestreams/${live}/consolidate`).set(bearer(owner));
    expect(manual.status, JSON.stringify(manual.body)).toBe(200);
    expect(manual.body).toMatchObject({ runNo: 2, trigger: 'MANUAL', status: 'COMPLETED', startedBy: world.a.owner.id });
    const runs = (await h.http().get(`/livestreams/${live}/consolidation-runs`).set(bearer(owner))).body.items as { runNo: number }[];
    expect(runs.map((r) => r.runNo)).toEqual([2, 1]);
  });

  it('CON-04 a comment received while LIVE but still pending is processed at consolidation, not rejected', async () => {
    const { live, variant } = await setup(2);
    await admin.query(
      "INSERT INTO live_comments (tenant_id, livestream_id, platform, platform_comment_id, author_platform_id, author_name, raw_text, ordering_source) VALUES ($1, $2, 'MANUAL', $3, 'late-proc', 'Late Proc', 'B7', 'ARRIVAL')",
      [world.a.id, live, `pend-${live}`],
    );
    await end(live);
    const run = await consolidate(live);
    expect(run.stats).toMatchObject({ comments: { ordered: 1 } });
    expect(await allocation(variant)).toEqual([{ comment: `pend-${live}`, status: 'ACTIVE' }]);
  });

  it('CON-05 every order of the livestream that is not cancelled gets a fresh payment summary and one logged address check', async () => {
    const { live } = await setup(3);
    for (const [i, buyer] of ['sum-1', 'sum-2', 'sum-3'].entries()) await comment(live, buyer, `${buyer}-${live}`, Date.now() - 60_000 + i * 1000);
    const orders = (await admin.query<{ id: string; customerId: string; version: number }>('SELECT id, customer_id AS "customerId", version FROM orders WHERE livestream_id = $1 ORDER BY created_at', [live])).rows;
    const [first, second, third] = orders as [(typeof orders)[0], (typeof orders)[0], (typeof orders)[0]];
    const address = (await h.http().post(`/customers/${first.customerId}/addresses`).set(bearer(owner)).send({ recipientName: 'A', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '1 Phố Huế' })).body as { id: string };
    expect((await h.http().patch(`/orders/${first.id}`).set(bearer(owner)).set('If-Match', `"${first.version}"`).send({ addressId: address.id })).status).toBe(200);
    expect((await h.http().post(`/orders/${third.id}/cancel`).set(bearer(owner)).set('If-Match', `"${third.version}"`).send({ reason: 'Khách đổi ý' })).status).toBe(200);
    await admin.query('DELETE FROM order_payment_summaries WHERE order_id = ANY($1)', [orders.map((o) => o.id)]);
    await end(live);
    const run = await consolidate(live);
    expect(run.stats).toMatchObject({ orders: 2, addresses: { VALID: 1, NEEDS_REVIEW: 0, INVALID: 1 } });
    const summaries = await admin.query<{ id: string; total: string }>('SELECT order_id AS id, merchandise_total::text AS total FROM order_payment_summaries WHERE order_id = ANY($1)', [orders.map((o) => o.id)]);
    expect(new Map(summaries.rows.map((r) => [r.id, r.total]))).toEqual(new Map([[first.id, '200000'], [second.id, '200000']]));
    const logs = await admin.query('SELECT order_id, order_version, result, reasons, dataset_version, carrier_code FROM address_validation_logs WHERE run_id = $1 ORDER BY result DESC', [run.id]);
    expect(logs.rows).toEqual([
      { order_id: first.id, order_version: first.version + 1, result: 'VALID', reasons: [], dataset_version: 'vnpd-v5.2.0', carrier_code: null },
      { order_id: second.id, order_version: second.version, result: 'INVALID', reasons: ['ADDRESS_MISSING'], dataset_version: 'vnpd-v5.2.0', carrier_code: null },
    ]);

    const nobody = (await setup(1)).live; // nobody ordered: consolidated as well
    await end(nobody);
    expect(await consolidate(nobody)).toMatchObject({ status: 'COMPLETED', stats: { orders: 0, addresses: { VALID: 0, NEEDS_REVIEW: 0, INVALID: 0 } } });
  });

  /** ADR-016 X-2: the livestream, then its orders by ascending id, before any order or stock is written. No audit lock: see also LOR-01. */
  describe('locks the orders first', { timeout: 60_000 }, () => {
    const { holding, waitsFor, auditLocks, isFree } = lockProbe(admin);

    /** One comment "chốt B7" of each buyer, written in this order. */
    const batch = (live: string, buyers: string[]) =>
      h
        .http()
        .post(`/livestreams/${live}/comments/import`)
        .set(bearer(owner))
        .set('Idempotency-Key', randomUUID())
        .send({ comments: buyers.map((b, i) => ({ platformCommentId: randomUUID(), authorPlatformId: b, authorName: b, text: 'chốt B7', platformCreatedAt: new Date(Date.now() - 60_000 + i * 1000).toISOString() })) })
        .then((r) => r);
    const orderOf = async (live: string, buyer: string) =>
      (
        await admin.query<{ id: string; version: number; customerId: string; itemId: string; buyer: string }>(
          `SELECT o.id, o.version, o.customer_id AS "customerId", oi.id AS "itemId", i.platform_user_id AS buyer FROM orders o
             JOIN customer_identities i ON i.customer_id = o.customer_id JOIN order_items oi ON oi.order_id = o.id WHERE o.livestream_id = $1 AND i.platform_user_id = $2`,
          [live, buyer],
        )
      ).rows[0]!;
    /** The orders of three buyers by ascending id. The oldest has the highest id, so no order by id comes about by chance. */
    const threeOrders = async (live: string) => {
      expect((await batch(live, ['Lan', 'Mai', 'Hoa'])).status).toBe(200);
      const [low, middle, high] = (await Promise.all(['Lan', 'Mai', 'Hoa'].map((b) => orderOf(live, b)))).sort((a, b) => (a.id < b.id ? -1 : 1)) as [Order, Order, Order];
      for (const [i, o] of [high, middle, low].entries()) await admin.query('UPDATE orders SET created_at = now() - make_interval(mins => $2) WHERE id = $1', [o.id, 3 - i]);
      await admin.query('ANALYZE orders');
      return { low, middle, high };
    };
    type Order = Awaited<ReturnType<typeof orderOf>>;
    /** An action of staff on an order, through the API. */
    const staff = (method: 'post' | 'patch', url: string, version: number, body: object, token = owner) => h.http()[method](url).set(bearer(token)).set('If-Match', `"${version}"`).send(body).then((r) => r);
    const addLine = (o: Order, variantId: string) => staff('post', `/orders/${o.id}/items`, o.version, { variantId, quantity: 1 });
    const statuses = (p: Promise<{ status: number }>[]) => Promise.all(p.map(async (r) => (await r).status));

    it.each([
      { what: 'confirms the order that has the unit', buyer: 'late', act: (o: Order) => staff('post', `/orders/${o.id}/confirm`, o.version, {}, confirmer), lines: ['WAITLISTED', 'ACTIVE'] },
      { what: 'cancels the order that waits for the unit', buyer: 'early', act: (o: Order) => staff('post', `/orders/${o.id}/cancel`, o.version, { reason: 'Khách đổi ý' }), lines: ['WAITLISTED', 'ACTIVE'] },
      { what: 'removes the line that waits for the unit', buyer: 'early', act: (o: Order) => staff('post', `/order-items/${o.itemId}/remove`, o.version, {}), lines: ['REMOVED', 'ACTIVE'] },
    ])('CON-06 staff $what while consolidation waits for that order: consolidation goes by the order as it is then', async ({ buyer, act, lines }) => {
      const { live, variant } = await setup(1);
      const t0 = Date.now() - 120_000;
      await comment(live, 'late', `late-${live}`, t0 + 30_000); // arrives first and takes the only unit
      await comment(live, 'early', `early-${live}`, t0); // written first: consolidation would give it the unit
      const { id, version, customerId } = await orderOf(live, buyer);
      const address = (await h.http().post(`/customers/${customerId}/addresses`).set(bearer(owner)).send({ recipientName: 'A', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '1 Phố Huế' })).body as { id: string };
      expect((await staff('patch', `/orders/${id}`, version, { addressId: address.id })).status).toBe(200);
      await end(live);
      const order = await orderOf(live, buyer);
      let acting!: ReturnType<typeof act>;
      let consolidating!: ReturnType<typeof consolidate>;
      await holding('SELECT 1 FROM order_payment_summaries WHERE order_id', id, async (holder) => {
        acting = act(order);
        const actor = await waitsFor(holder); // it has changed the order and has not committed
        consolidating = consolidate(live);
        await waitsFor(actor);
      });
      expect((await acting).status).toBe(200);
      expect((await consolidating).stats).toMatchObject({ reallocation: { promoted: 0, demoted: 0, shortfalls: 0 } });
      expect((await allocation(variant)).map((a) => a.status)).toEqual(lines);
      expect(await stockOf(variant)).toEqual({ sellable: 0, reserved: '1' });
    });

    it('CON-07 consolidation locks every order of the livestream by ascending id, also when there is nothing to reallocate', async () => {
      const { live } = await setup(5);
      const { low, middle, high } = await threeOrders(live);
      await end(live);
      let consolidating!: ReturnType<typeof consolidate>;
      await holding('SELECT 1 FROM orders WHERE id', middle.id, async (holder) => {
        consolidating = consolidate(live);
        expect(await auditLocks(await waitsFor(holder))).toBe(0);
        expect({ low: await isFree('orders', low.id), high: await isFree('orders', high.id) }).toEqual({ low: false, high: true });
      });
      expect(await consolidating).toMatchObject({ status: 'COMPLETED', stats: { orders: 3 } });
    });

    it('CON-08 comment processing locks the orders its buyers already have by ascending id, before it takes stock', async () => {
      const { live, variant } = await setup(9);
      const { low, middle, high } = await threeOrders(live);
      let importing!: ReturnType<typeof batch>;
      await holding('SELECT 1 FROM orders WHERE id', middle.id, async (holder) => {
        importing = batch(live, [`new-${live}`, high.buyer, middle.buyer, low.buyer]);
        expect(await auditLocks(await waitsFor(holder))).toBe(0);
        expect({ low: await isFree('orders', low.id), high: await isFree('orders', high.id), stock: await isFree('product_variants', variant) }).toEqual({ low: false, high: true, stock: true });
      });
      expect((await importing).body).toMatchObject({ ordered: 4 });
      expect(await stockOf(variant)).toEqual({ sellable: 2, reserved: '7' });
      // The orders of buyers who wrote nothing stay free.
      await holding('SELECT 1 FROM orders WHERE id', middle.id, async (holder) => {
        importing = batch(live, [middle.buyer]);
        await waitsFor(holder);
        expect({ low: await isFree('orders', low.id), high: await isFree('orders', high.id) }).toEqual({ low: true, high: true });
      });
      expect((await importing).body).toMatchObject({ ordered: 1 });
    });

    it('CON-09 comments of a new buyer and of a buyer whose order is being edited: both finish (CONS-1a)', async () => {
      const { live } = await setup(9);
      await batch(live, ['Lan']);
      const order = await orderOf(live, 'Lan');
      let editing!: ReturnType<typeof staff>;
      let importing!: ReturnType<typeof batch>;
      await holding('SELECT 1 FROM order_payment_summaries WHERE order_id', order.id, async (holder) => {
        editing = staff('patch', `/orders/${order.id}`, order.version, { notes: 'Gọi trước' });
        const editor = await waitsFor(holder); // it holds the order; its audit record comes next
        importing = batch(live, [`new-${live}`, 'Lan']);
        await waitsFor(editor);
      });
      expect(await statuses([editing, importing])).toEqual([200, 200]);
    });

    it('CON-09 comments that take a product and then wait for an order, while staff adds that product to the order: both finish (CONS-1c)', async () => {
      const { live, variant } = await setup(9);
      await batch(live, ['Lan']);
      const order = await orderOf(live, 'Lan');
      let adding!: ReturnType<typeof addLine>;
      let importing!: ReturnType<typeof batch>;
      await holding('SELECT 1 FROM product_variants WHERE id', variant, async (holder) => {
        importing = batch(live, [`new-${live}`, 'Lan']);
        const importer = await waitsFor(holder);
        adding = addLine(order, variant);
        await waitsFor(importer);
      });
      // The comment came first and changed the order, so staff has to look at it again.
      expect(await statuses([importing, adding])).toEqual([200, 412]);
    });

    it('CON-09 consolidation and an edit that holds an order and has yet to write its summary: both finish (CONS-1d)', async () => {
      const { live } = await setup(9);
      const other = (await setup(9)).variant;
      await batch(live, ['Lan']);
      await end(live);
      let adding!: ReturnType<typeof addLine>;
      let consolidating!: ReturnType<typeof consolidate>;
      const order = await orderOf(live, 'Lan');
      await holding('SELECT 1 FROM product_variants WHERE id', other, async (holder) => {
        adding = addLine(order, other);
        const editor = await waitsFor(holder); // it holds the order; its summary comes next
        consolidating = consolidate(live);
        await waitsFor(editor);
      });
      expect([await statuses([adding]), (await consolidating).status]).toEqual([[201], 'COMPLETED']);
    });

    it('CON-09 the new summaries after a policy change and a consolidation of the same orders: both finish', async () => {
      const { live } = await setup(9);
      const { middle } = await threeOrders(live);
      await end(live);
      let refreshing!: Promise<number>;
      let consolidating!: ReturnType<typeof consolidate>;
      await holding('SELECT 1 FROM order_payment_summaries WHERE order_id', middle.id, async (holder) => {
        refreshing = h.app.get(RefreshOrderSummaries).execute(world.a.id);
        const refresher = await waitsFor(holder);
        consolidating = consolidate(live);
        await waitsFor(refresher);
      });
      const [refreshed, run] = await Promise.all([refreshing, consolidating]);
      expect([refreshed >= 3, run.status]).toEqual([true, 'COMPLETED']);
    });

    it('CON-09 comments and a bank statement about the same orders, each in its own order: both finish (CNF-24)', async () => {
      const { live } = await setup(9);
      const { low, middle, high } = await threeOrders(live);
      const content = ['date,amount,description,reference', ...[high, low, middle].map((o, i) => `${new Date().toISOString()},${200_000 + i},CK LSC ${orderRef(o.id)},FT${i}-${live}`)].join('\n');
      const upload = () => h.http().post('/reconciliation/statements').set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ format: 'GENERIC_CSV', filename: 'sao-ke.csv', content }).then((r) => r);
      let uploading!: ReturnType<typeof upload>;
      let importing!: ReturnType<typeof batch>;
      await holding('SELECT 1 FROM orders WHERE id', middle.id, async (holder) => {
        uploading = upload();
        const uploader = await waitsFor(holder); // it holds the lowest order; the highest comes last
        importing = batch(live, [high.buyer, low.buyer]);
        await waitsFor(uploader);
      });
      expect(await statuses([uploading, importing])).toEqual([201, 200]);
    });

    it('CON-10 a consolidation that moves no stock takes the same number of statements for one order and for many', async () => {
      const count = async (buyers: string[]) => {
        const { live } = await setup(50);
        expect((await batch(live, buyers)).status).toBe(200);
        await end(live);
        const query = vi.spyOn(pg.Client.prototype, 'query');
        try {
          return { stats: (await consolidate(live)).stats, statements: query.mock.calls.length };
        } finally {
          query.mockRestore();
        }
      };
      const one = await count(['Lan']);
      const many = await count(Array.from({ length: 12 }, (_, i) => `buyer-${i}`));
      expect([one.stats, many.stats]).toMatchObject([{ orders: 1 }, { orders: 12 }]);
      expect(one.statements).toBeGreaterThan(0);
      expect(many.statements).toBe(one.statements);
    });
  });
});
