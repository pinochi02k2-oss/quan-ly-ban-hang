import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answer } from './support/changes';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { liveOrdersOf } from './support/live-orders';
import { openShop } from './support/shop';
import { addShopMember } from './support/world';

interface Row {
  id: string;
  status: string;
  warnings: string[];
  financial: { finalCod: string };
  buyer: { name: string; platforms: string[] };
  livestream: { id: string; title: string } | null;
  lines: { productName: string; sku: string; liveCodes: string[]; quantity: number; status: string }[];
}
interface Page {
  code?: string;
  items: Row[];
  nextCursor: string | null;
}

/** The orders that the web lists (docs/phase-12/STEP_ORDER_EDIT_PLAN.md §3.1). */
describe('lists of orders', { timeout: 120_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: Awaited<ReturnType<typeof openShop>>;
  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openShop(h, admin, 'lists');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });
  const { product, livestream, buy, does, buyerOf } = liveOrdersOf(() => ({ h, admin, x }));

  const get = async (path: string, token = x.staff) => {
    const r = await h.http().get(path).set(bearer(token));
    return { status: r.status, body: r.body as Page };
  };
  const list = async (path: string, query: Record<string, string | number> = {}): Promise<Page> => {
    const r = await get(`${path}?${new URLSearchParams(Object.entries(query).map(([k, v]): [string, string] => [k, String(v)])).toString()}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  /** The ids on each page, from the first to the last one. */
  const pages = async (path: string, query: Record<string, string | number>): Promise<string[][]> => {
    const found: string[][] = [];
    for (let cursor: string | null | undefined; cursor !== null; ) {
      const page: Page = await list(path, cursor ? { ...query, cursor } : query);
      found.push(page.items.map((o) => o.id));
      expect(found.length, 'the pages come to an end').toBeLessThan(20);
      cursor = page.nextCursor;
    }
    return found;
  };
  /** As the lists have to give them. */
  const newestFirst = async (where = 'true', shop = x.a.id) => (await admin.query<{ id: string }>(`SELECT id FROM orders WHERE tenant_id = $1 AND ${where} ORDER BY created_at DESC, id DESC`, [shop])).rows.map((r) => r.id);
  const newestFirstOf = async (ids: string[]) => (await newestFirst()).filter((id) => ids.includes(id));
  const customer = (body: object) => x.created('/customers', body, x.staff);
  const orderFor = async (customerId: string, more: object = {}) => (await x.created('/orders', { customerId, items: [], ...more }, x.staff)).id;
  const address = (customerId: string, more: object = {}) =>
    x.created(`/customers/${customerId}/addresses`, { recipientName: 'Người nhận', phone: '0987000111', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài', ...more }, x.staff);

  describe('page by page', () => {
    let made: string[];
    beforeAll(async () => {
      const live = await livestream({ A1: (await product('Áo')).id });
      const together = await buy(live, ['Lan', 'A1'], ['Mai', 'A1'], ['Hoa', 'A1'], ['Vy', 'A1']);
      const times = await admin.query('SELECT DISTINCT created_at FROM orders WHERE id = ANY($1)', [together]);
      expect(times.rowCount, 'one import makes them at the same moment').toBe(1);
      const later = await buy(live, ['Tú', 'A1']);
      await x.act(later[0]!, 'post', `/orders/${later[0]!}/cancel`, { reason: 'Khách đổi ý' });
      made = await newestFirst();
      expect(made).toHaveLength(5);
    });

    it.each(['/orders', '/order-worklist'])('ORD-08 / ORD-09 no order is missing and none comes twice, also when several were made at the same moment (%s)', async (path) => {
      for (const limit of [1, 2, 3, 4, 5, 6]) {
        const found = await pages(path, { limit });
        expect(found.flat(), `${limit} on a page`).toEqual(made);
        expect(found, 'no empty page at the end').toHaveLength(Math.ceil(5 / limit));
      }
    });

    it('ORD-08 the filters go on over the pages, and a cursor that is none is refused', async () => {
      expect(await pages('/orders', { limit: 1, status: 'CANCELLED' })).toEqual([[made[0]]]);
      expect((await pages('/orders', { limit: 3, status: 'DRAFT' })).flat()).toEqual(made.slice(1));
      expect((await pages('/orders', { limit: 1, customerId: await buyerOf(made[2]!) })).flat()).toEqual([made[2]]);
      for (const cursor of ['x', Buffer.from('2026-02-30T00:00:00.000000Z|x').toString('base64url')]) {
        for (const path of ['/orders', '/order-worklist']) expect(answer(await get(`${path}?cursor=${cursor}`))).toBe('400 VALIDATION_FAILED');
      }
    });

    it('ORD-08 the list that finance reviewers and auditors read, too, says nothing about the buyers', async () => {
      const { items } = await list('/orders');
      expect(items).toHaveLength(5);
      expect(JSON.stringify(items)).not.toMatch(/Lan|Mai|Hoa|Vy|Tú|buyer/);
    });
  });

  it('ORD-09 the orders without an address: those of a livestream that can still be sent, and nothing else', async () => {
    const [shirt, hat] = [await product('Áo khoác'), await product('Mũ', { sellableQty: 0 })];
    const live = await livestream({ K1: shirt.id, K2: shirt.id, M1: hat.id }, 'Tối thứ bảy');
    const [open, waiting, cancelled, emptied, withAddress] = (await buy(live, ['An', 'K1'], ['Bé', 'M1'], ['Cúc', 'K1'], ['Dung', 'K1'], ['Én', 'K1'])) as [string, string, string, string, string];
    await x.act(cancelled, 'post', `/orders/${cancelled}/cancel`, { reason: 'Khách đổi ý' });
    const lineOf = async (orderId: string) => (await admin.query<{ id: string }>('SELECT id FROM order_items WHERE order_id = $1', [orderId])).rows[0]!.id;
    await x.act(emptied, 'post', `/order-items/${await lineOf(emptied)}/remove`);
    await x.act(withAddress, 'patch', `/orders/${withAddress}`, { addressId: (await address(await buyerOf(withAddress))).id });
    const byHand = await orderFor((await customer({ displayName: 'Giang' })).id, { items: [{ variantId: shirt.variants[0]!.id, quantity: 1 }] });

    const missing = await list('/order-worklist', { missing: 'ADDRESS' });
    const found = missing.items.map((o) => o.id);
    expect([open, waiting, cancelled, emptied, withAddress, byHand].map((id) => found.includes(id))).toEqual([true, true, false, false, false, false]);
    expect(found).toEqual((await newestFirst()).filter((id) => found.includes(id)));
    const all = (await list('/order-worklist')).items.map((o) => o.id);
    expect([open, waiting, cancelled, emptied, withAddress, byHand].every((id) => all.includes(id)), 'without the filter all of them are there').toBe(true);

    // What a row says.
    const row = missing.items.find((o) => o.id === open)!;
    expect(row).toMatchObject({ status: 'DRAFT', buyer: { name: 'An', platforms: ['MANUAL'] }, livestream: { id: live, title: 'Tối thứ bảy' }, financial: { finalCod: '200000' }, warnings: ['ADDRESS_MISSING'] });
    expect(row.lines).toEqual([{ productName: 'Áo khoác', sku: shirt.variants[0]!.sku, liveCodes: ['K1', 'K2'], quantity: 1, status: 'ACTIVE' }]);
    expect(missing.items.find((o) => o.id === waiting)!.lines).toMatchObject([{ productName: 'Mũ', liveCodes: ['M1'], status: 'WAITLISTED' }]);
    const others = await list('/order-worklist');
    expect(others.items.find((o) => o.id === emptied)!.lines, 'a line that was taken out is not there').toEqual([]);
    expect(others.items.find((o) => o.id === byHand)).toMatchObject({ livestream: null, buyer: { name: 'Giang', platforms: [] }, lines: [{ liveCodes: [] }] });
    expect(JSON.stringify(others.items), 'no phone number and no address').not.toMatch(/0987000111|Hàng Bài|Người nhận|shipTo|phone/);
  });

  it('ORD-09 what comes after an order, also after one that has left the list meanwhile', async () => {
    const live = await livestream({ N1: (await product('Nón')).id });
    const three = (await newestFirstOf(await buy(live, ['Một', 'N1'], ['Hai', 'N1'], ['Ba', 'N1']))) as [string, string, string];
    const next = async (after: string) => (await list('/order-worklist', { missing: 'ADDRESS', after, limit: 1 })).items.map((o) => o.id);
    expect([await next(three[0]), await next(three[1])]).toEqual([[three[1]], [three[2]]]);
    await x.act(three[1], 'post', `/orders/${three[1]}/address`, { recipientName: 'Hai', phone: '0987000222', provinceCode: '01', wardCode: '00004', line: '7 Hàng Bài' }, x.staff);
    expect([await next(three[0]), await next(three[1])]).toEqual([[three[2]], [three[2]]]);
    for (const id of [randomUUID(), x.others.order[0]!]) expect(answer(await get(`/order-worklist?after=${id}`))).toBe('400 UNKNOWN_ORDER');
    expect(answer(await get(`/order-worklist?after=${three[0]}&cursor=${(await list('/order-worklist', { limit: 1 })).nextCursor!}`))).toBe('400 VALIDATION_FAILED');
  });

  describe('ORD-09 by the name of the buyer', () => {
    const names = {
      nhung: 'Đặng Thị Hồng Nhung',
      lan: '𝑳𝒂𝒏 𝑨𝒏𝒉 𝓢𝓱𝓸𝓹',
      teo: 'Shop Mẹ Bim',
      odd: 'Quà 100%_đẹp\\xinh',
      last: 'NGUYỄN MẠNH TƯỜNG',
    };
    const ids = {} as Record<keyof typeof names, string>;
    beforeAll(async () => {
      for (const [k, displayName] of Object.entries(names)) ids[k as keyof typeof names] = await orderFor((await customer({ displayName })).id);
      await address(await buyerOf(ids.teo), { recipientName: 'Phùng Văn Tèo' });
    });
    const found = async (buyer: string) => {
      const hits = (await list('/order-worklist', { buyer })).items.map((o) => o.id);
      return Object.entries(ids).filter(([, id]) => hits.includes(id)).map(([k]) => k);
    };

    it.each<[typed: string, who: (keyof typeof names)[]]>([
      ['Đặng Thị Hồng Nhung', ['nhung']],
      ['dang', ['nhung']],
      ['DANG HONG', ['nhung']],
      ['nhung đặng', ['nhung']],
      ['hồng  nhung', ['nhung']],
      ['ồng', ['nhung', 'last']], // a part of Hồng, and of Tường
      ['chị Nhung', ['nhung']],
      ['c. nhung', ['nhung']],
      ['C.Nhung', ['nhung']],
      ['a Tường', ['last']],
      ['tuong nguyen', ['last']],
      ['lan anh', ['lan']],
      ['anh lan', ['lan']],
      ['shop', ['lan', 'teo']],
      ['teo', ['teo']],
      ['van phung', ['teo']],
      ['100%', ['odd']],
      ['%_', ['odd']],
      ['dep\\xinh', ['odd']],
      ['bim teo', []], // each word is there, but not in the same name
      ['nhungg', []],
      ['h_ng', []],
      ['h%ng', []],
      ['nhung 0', []],
      ['Nhung,Đặng', ['nhung']],
      [',', []],
    ])('"%s" finds %j', async (typed, who) => expect(await found(typed)).toEqual(who));

    it('a text with a zero byte is refused, not an error of ours', async () => {
      expect(answer(await get('/order-worklist?buyer=nhung%00'))).toBe('400 VALIDATION_FAILED');
    });

    it('how people address a buyer, in front of the name', async () => {
      for (const title of ['anh', 'bà', 'ba', 'bác', 'bac', 'bạn', 'ban', 'chị', 'chi', 'chú', 'chu', 'cô', 'co', 'em', 'ông', 'ong', 'CHỊ', 'chị'.normalize('NFD'), 'C.'])
        expect([title, await found(`${title} phùng tèo`)]).toEqual([title, ['teo']]);
    });

    it('a title alone is a name', async () => {
      expect(await found('anh')).toEqual(['lan', 'last']);
      expect(await found('chị')).toEqual([]);
    });
  });

  describe('ORD-09 by a phone number', () => {
    const phoneNumbers = async (buyer: string) => (await list('/order-worklist', { buyer })).items.map((o) => o.id);

    it('that of the customer, that of one of their addresses, and one that only stands in an order; in any spelling', async () => {
      const own = await customer({ displayName: 'Hạnh', phone: '0911000001' });
      const [first, second] = [await orderFor(own.id), await orderFor(own.id)];
      expect((await phoneNumbers('0911000001')).sort()).toEqual([first, second].sort());
      expect((await phoneNumbers('+84 911.000.001')).sort()).toEqual([first, second].sort());

      const other = await customer({ displayName: 'Ích' });
      const home = await x.created<{ id: string; version: number }>(`/customers/${other.id}/addresses`, { recipientName: 'Ích', phone: '0911000002', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' }, x.staff);
      const [frozen, without] = [await orderFor(other.id), await orderFor(other.id, { addressId: null })];
      expect((await phoneNumbers('0911 000 002')).sort()).toEqual([frozen, without].sort());
      const r = await h.http().patch(`/addresses/${home.id}`).set(bearer(x.staff)).set('If-Match', `"${home.version}"`).send({ phone: '0911000003' });
      expect(r.status).toBe(200);
      expect(await phoneNumbers('0911000002'), 'only the order that keeps the old number').toEqual([frozen]);
      expect((await phoneNumbers('0911000003')).sort()).toEqual([frozen, without].sort());
      expect(await phoneNumbers('0911000009')).toEqual([]);
    });

    it.each(['0911', '091100000', '113', '+', '09110000011'])('"%s" is no whole phone number, and the search says so', async (buyer) => {
      expect(answer(await get(`/order-worklist?buyer=${encodeURIComponent(buyer)}`))).toBe('400 INVALID_PHONE');
    });
  });

  it('ORD-09 the filters hold together, and one buyer has only their own orders', async () => {
    const live = await livestream({ P1: (await product('Phấn')).id });
    const [mine, theirs] = (await buy(live, ['Khánh Vân', 'P1'], ['Khánh Vân', 'P1'])) as [string, string];
    const me = await buyerOf(mine);
    const second = await orderFor(me);
    const ids = async (query: Record<string, string>) => (await list('/order-worklist', query)).items.map((o) => o.id).sort();
    expect(await ids({ buyer: 'khanh van' })).toEqual([mine, theirs, second].sort());
    expect(await ids({ buyer: 'khanh van', customerId: me })).toEqual([mine, second].sort());
    expect(await ids({ buyer: 'khanh van', customerId: me, missing: 'ADDRESS' })).toEqual([mine]);
    expect(await ids({ buyer: 'nhung', customerId: me })).toEqual([]);
    expect(await ids({ customerId: x.others.customer[0]! })).toEqual([]);
    // They hold on every page, too.
    const [vanA, vanB, vanC] = await newestFirstOf([mine, theirs, second]);
    expect(await pages('/order-worklist', { limit: 1, buyer: 'khanh van' })).toEqual([[vanA], [vanB], [vanC]]);
    expect(await pages('/order-worklist', { limit: 1, customerId: me })).toEqual((await newestFirstOf([mine, second])).map((id) => [id]));
    expect((await pages('/order-worklist', { limit: 1, buyer: 'khanh van', missing: 'ADDRESS' })).flat()).toEqual(await newestFirstOf([mine, theirs]));
  });

  it('ORD-09 a buyer whose data were erased is not found any more', async () => {
    const c = await customer({ displayName: 'Lường Thị Nhài', phone: '0911000077' });
    await address(c.id, { recipientName: 'Lường Thị Nhài', phone: '0911000078' });
    const id = await orderFor(c.id);
    const searches = ['luong nhai', '0911000077', '0911000078'];
    for (const buyer of searches) expect((await list('/order-worklist', { buyer })).items.map((o) => o.id), buyer).toEqual([id]);
    await x.act(id, 'post', `/orders/${id}/cancel`, { reason: 'Khách đổi ý' });
    expect(await does(`/customers/${c.id}/dsr/erase`, { confirm: true })).toMatchObject({ status: 'COMPLETED' });
    for (const buyer of searches) expect((await list('/order-worklist', { buyer })).items, buyer).toEqual([]);
    const row = (await list('/order-worklist', { customerId: c.id })).items;
    expect(row).toMatchObject([{ id }]);
    expect(JSON.stringify(row)).not.toMatch(/Nhài/);
  });

  it('ORD-09 the list with the names: only for those who may read orders and see buyers, and only of their shop', async () => {
    const member = async (role: string) => (await login(h, await addShopMember(admin, x.a.id, 'member', [role]), x.a.slug)).accessToken;
    const buyersOnly = `buyers_${randomUUID().slice(0, 8)}`;
    await admin.query("WITH r AS (INSERT INTO roles (tenant_id, code, name) VALUES ($1, $2, 'Chỉ khách hàng') RETURNING id) INSERT INTO role_permissions (tenant_id, role_id, permission_code) SELECT $1, id, 'customers.manage' FROM r", [x.a.id, buyersOnly]);
    for (const [role, orders, worklist] of [
      ['shop_manager', '200', '403 FORBIDDEN'],
      ['finance_reviewer', '200', '403 FORBIDDEN'],
      ['auditor', '200', '403 FORBIDDEN'],
      [buyersOnly, '403 FORBIDDEN', '403 FORBIDDEN'],
      ['customer_service', '200', '200'],
    ] as const) {
      const token = await member(role);
      expect([role, answer(await get('/orders', token)), answer(await get('/order-worklist', token))]).toEqual([role, orders, worklist]);
    }
    const mine = new Set(await newestFirst());
    expect((await list('/order-worklist', { limit: 200 })).items.every((o) => mine.has(o.id))).toBe(true);
    expect((await list('/order-worklist', { buyer: 'secret customer' })).items, 'a buyer of the other shop').toEqual([]);
  });
});
