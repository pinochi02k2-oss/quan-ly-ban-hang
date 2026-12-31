import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answer } from './support/changes';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { liveOrdersOf } from './support/live-orders';
import { openShop } from './support/shop';
import { addShopMember } from './support/world';

interface Goods {
  variantId: string;
  liveCodes: string[];
  productName: string;
  sku: string;
  attributes: Record<string, string>;
  price: string;
  stock: number;
}
interface Found {
  code?: string;
  items: Goods[];
  more: boolean;
}

/** What somebody can add to an order (docs/phase-12/STEP_ORDER_EDIT_PLAN.md §3.1, `GET /orders/:id/goods`). */
describe('ORD-13 the goods for an order', { timeout: 120_000 }, () => {
  const admin: pg.Pool = adminPool();
  let h: Harness;
  let x: Awaited<ReturnType<typeof openShop>>;
  /** An order of a livestream, and one that was made by hand. */
  let inLive: string;
  let byHand: string;
  let live: string;
  const { product, livestream, buy, does, buyerOf } = liveOrdersOf(() => ({ h, admin, x }));
  const find = async (orderId: string, q?: string, token = x.staff) => {
    const r = await h.http().get(`/orders/${orderId}/goods${q === undefined ? '' : `?q=${encodeURIComponent(q)}`}`).set(bearer(token));
    return { status: r.status, body: r.body as Found };
  };
  /** The SKUs that are found, in their order. */
  const skus = async (q?: string, orderId = inLive) => {
    const r = await find(orderId, q);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.more).toBe(false);
    return r.body.items.map((g) => g.sku);
  };

  beforeAll(async () => {
    h = await createHarness();
    x = await openShop(h, admin, 'goods');
    const tee = await product('Áo thun cổ tròn', { sku: 'AT-DEN-M', price: '150000', sellableQty: 7, attributes: { màu: 'Đen', size: 'M' } }, { sku: 'AT-DEN-L', price: '155000', sellableQty: 0, attributes: { màu: 'Đen', size: 'L' } });
    const dress = await product('Váy hoa mới', { sku: 'VH-1' });
    const trousers = await product('Quần đùi', { sku: 'QD-1', attributes: { màu: 'Xanh đen' } });
    await product('Quần dài', { sku: 'QD-A1', attributes: { size: 'M' } });
    await product('Nón lá 100%_tre', { sku: 'NL-1' });
    await product('Tre đan', { sku: 'TD-1' });
    const gone = await product('Áo len cũ', { sku: 'AL-1' }, { sku: 'AL-2' });
    const half = await product('Áo mưa', { sku: 'AM-1' }, { sku: 'AM-2' });
    live = await livestream({ B2: trousers.id, A1: tee.id, A12: dress.id, A3: tee.id, C1: gone.id, C2: half.id });
    await livestream({ Z9: (await product('Khăn', { sku: 'KH-1' })).id });
    [inLive] = (await buy(live, ['Lan', 'B2'])) as [string];
    byHand = (await x.created('/orders', { customerId: await buyerOf(inLive), items: [] }, x.staff)).id;
    // Sold until a moment ago: a product, and one variant of another one.
    await admin.query("UPDATE products SET status = 'archived' WHERE id = $1", [gone.id]);
    await admin.query("UPDATE product_variants SET status = 'archived' WHERE id = $1", [half.variants[1]!.id]);
  });
  afterAll(async () => {
    await h?.close();
    await admin.end();
  });

  it('without a search: what the livestream shows and what can still be sold, by live code, each once with all its codes', async () => {
    const { status, body } = await find(inLive);
    expect(status).toBe(200);
    expect(body.items.map((g) => [g.liveCodes.join(' '), g.sku])).toEqual([['A1 A3', 'AT-DEN-L'], ['A1 A3', 'AT-DEN-M'], ['A12', 'VH-1'], ['B2', 'QD-1'], ['C2', 'AM-1']]);
    expect(body.items[1]).toEqual({ variantId: expect.any(String) as string, liveCodes: ['A1', 'A3'], productName: 'Áo thun cổ tròn', sku: 'AT-DEN-M', attributes: { màu: 'Đen', size: 'M' }, price: '150000', stock: 7 });
    expect(body.items[0], 'also what is sold out: the page says so').toMatchObject({ price: '155000', stock: 0 });
    expect(body.items[3]!.stock, 'without what the order has taken').toBe(49);
  });

  it.each<[typed: string, found: string[], why: string]>([
    ['A1', ['AT-DEN-L', 'AT-DEN-M', 'VH-1', 'QD-A1'], 'first the code itself, then A12, then a SKU outside the livestream that has it in it'],
    ['a12', ['VH-1'], 'small letters'],
    ['ao thun', ['AT-DEN-L', 'AT-DEN-M'], 'without accents'],
    ['tron THUN', ['AT-DEN-L', 'AT-DEN-M'], 'in any order'],
    ['thun den m', ['AT-DEN-M', 'AT-DEN-L'], 'the size M as a word before the m in "màu"'],
    ['mới', ['VH-1'], 'with accents'],
    ['M', ['AT-DEN-M', 'QD-A1', 'AT-DEN-L', 'VH-1', 'QD-1', 'AM-1'], 'size M first, also outside the livestream; then what only has an m in it'],
    ['quan', ['QD-1', 'QD-A1'], 'those of the livestream first, then the others'],
    ['đen quần', ['QD-1'], 'by colour'],
    ['kh-1', ['KH-1'], 'what another livestream shows is found by its SKU'],
    ['z9', [], 'but not by the code that it has there'],
    ['100%', ['NL-1'], 'a sign that means something in SQL'],
    ['%_t', ['NL-1'], 'two of them'],
    ['q_an', [], 'one that would stand for any letter'],
    ['q%an', [], 'one that would stand for any text'],
    ['tre', ['TD-1', 'NL-1'], 'a word at the beginning is a word, too'],
    ['len', [], 'archived with its product'],
    ['am-2', [], 'archived alone'],
    ['ao quan', [], 'every word has to be there'],
  ])('"%s" finds %j: %s', async (typed, found) => expect(await skus(typed)).toEqual(found));

  it('an order without a livestream: nothing until somebody searches, and then no live codes', async () => {
    expect(await skus(undefined, byHand)).toEqual([]);
    const { body } = await find(byHand, 'ao thun');
    expect(body.items.map((g) => [g.sku, g.liveCodes])).toEqual([['AT-DEN-L', []], ['AT-DEN-M', []]]);
    expect(await skus('a12', byHand)).toEqual([]);
  });

  it('50 at most, and it says when there are more', async () => {
    const colours = await product('Vòng tay', ...Array.from({ length: 50 }, (_, i) => ({ sku: `VT-${String(i).padStart(2, '0')}` })));
    expect((await find(inLive, 'vong tay')).body).toMatchObject({ items: { length: 50 }, more: false });
    await does(`/products/${colours.id}/variants`, { sku: 'VT-99', price: '1000', sellableQty: 1 });
    const { items, more } = (await find(inLive, 'vong tay')).body;
    expect([items.length, items.at(-1)!.sku, more]).toEqual([50, 'VT-49', true]);
  });

  it('only for those who may change orders, only of this shop, and only with a search that has something in it', async () => {
    for (const id of [randomUUID(), x.others.order[0]!]) expect(answer(await find(id, 'ao'))).toBe('404 NOT_FOUND');
    expect(await skus('secret product')).toEqual([]); // the other shop has one
    for (const role of ['finance_reviewer', 'auditor', 'live_host_assistant']) {
      const { accessToken } = await login(h, await addShopMember(admin, x.a.id, 'member', [role]), x.a.slug);
      expect([role, answer(await find(inLive, 'ao', accessToken))]).toEqual([role, '403 FORBIDDEN']);
    }
    for (const q of ['', '  ', 'x'.repeat(101)]) expect(answer(await find(inLive, q))).toBe('400 VALIDATION_FAILED');
  });
});
