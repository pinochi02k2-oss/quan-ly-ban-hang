import { NextRequest } from 'next/server';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ListedOrder } from '../../../lib/order-edit';
import type { SellableGoods } from '../../../lib/review-queue';
import { formOf, ids, onStage, press, sendAll } from '../../../testing/markup';
import { GET as findGoods } from '../../bff/order-goods/route';
import { POST as findOrders } from '../../bff/order-search/route';
import { ReviewTable, type ReviewItem } from '../batches/[id]/review-table';
import { AddLine } from './add-line';
import { BuyerSearch } from './buyer-search';
import OrdersPage from './page';

/** What the API answers to these pages and routes, by the path without the query, and what it was asked. */
const { answers, asked, sent, refresh } = vi.hoisted(() => ({ answers: new Map<string, { status: number; body: unknown }>(), asked: [] as string[], sent: [] as unknown[], refresh: vi.fn() }));
vi.mock('react', async (original) => (await import('../../../testing/stage')).withStage(await original()));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../../../lib/session', () => ({
  api: (path: string) => {
    asked.push(path);
    return Promise.resolve(answers.get(path.split('?')[0]!) ?? { status: 404, body: {} });
  },
}));
vi.mock('../change-requests/use-write', async (original) => ({
  ...(await original<object>()),
  useWrite: (name: string, id: string) => ({ busy: false, note: null, send: (body: object, { version }: { version?: number }) => Promise.resolve(sent.push([name, id, body, version])) }),
}));

const AT = '2026-12-31T03:00:00.000Z';
const ID = '11111111-1111-4111-8111-111111111111';
const financial = { merchandiseTotal: '200000', netVerifiedPaid: '0', outstandingMerchandise: '200000', finalCod: '200000', paymentStatus: 'UNPAID', blocksSubmission: false };
const listed = (id: string, more: Partial<ListedOrder> = {}): ListedOrder => ({
  id,
  status: 'DRAFT',
  warnings: [],
  createdAt: AT,
  financial,
  buyer: { name: `Khách <b>${id}</b>`, platforms: ['TIKTOK', 'FACEBOOK_PAGE'] },
  livestream: { id: 'live', title: 'Live tối nay' },
  lines: [{ productName: 'Áo', sku: 'AO-M', liveCodes: ['A1'], quantity: 2, status: 'ACTIVE' }],
  ...more,
});
const say = (path: string, body: unknown, status = 200) => answers.set(`/api/v1/${path}`, { status, body });
const start = (permissions: string[], items: ListedOrder[], nextCursor: string | null = null) => {
  answers.clear();
  asked.length = 0;
  say('me', { userId: 'me', permissions });
  say('order-worklist', { items, nextCursor });
  // What the other list says: no buyer, no livestream, no goods.
  say('orders', { items: items.map((o) => ({ id: o.id, status: o.status, warnings: o.warnings, createdAt: o.createdAt, financial: o.financial, itemCount: o.lines.length })), nextCursor });
};
const page = async (query: Record<string, string> = {}) => renderToStaticMarkup(await OrdersPage({ searchParams: Promise.resolve(query) }));
const lists = () => asked.filter((path) => !path.endsWith('/me'));
const STAFF = ['orders.read', 'orders.manage', 'customers.manage'];

describe('ORD-W6 the list of the orders', () => {
  it('for whoever may see buyers: their names and goods, what is missing, and the way to the page that edits an order', async () => {
    start(STAFF, [listed('one', { warnings: ['ADDRESS_MISSING', 'STOCK_SHORTAGE'] }), listed('two'), listed('gone', { status: 'CANCELLED', warnings: ['ADDRESS_MISSING'], livestream: null })]);
    const html = await page();
    expect(lists()).toEqual(['/api/v1/order-worklist?']);
    const row = (id: string) => new RegExp(`<tr data-testid="order-${id}".*?</tr>`).exec(html)![0];
    expect(row('one')).toMatch(/href="\/app\/orders\/one">Khách &lt;b&gt;one&lt;\/b&gt;<.*TikTok, Facebook.*<code>ONE<.*href="\/app\/order-edit\?id=one">Nhập địa chỉ →.*A1 · Áo \(AO-M\) × 2.*200\.000.*Thiếu địa chỉ · Có món chờ hàng.*Live tối nay/);
    expect(row('one'), 'who hears the page hears which order').toMatch(/aria-label="Khách &lt;b&gt;one&lt;\/b&gt;, đơn ONE".*aria-label="Nhập địa chỉ, đơn ONE của Khách &lt;b&gt;one&lt;\/b&gt;"/);
    expect(row('two')).toMatch(/aria-label="Sửa đơn, đơn TWO của Khách &lt;b&gt;two&lt;\/b&gt;" href="\/app\/order-edit\?id=two">Sửa đơn →.*<td>—<\/td>/);
    expect(row('gone')).toMatch(/Đã huỷ.*<td>—<\/td>.*Không thuộc phiên live nào/);
    expect(row('gone')).not.toContain('order-edit');
  });

  it('those without an address: a list of its own, which goes on over the pages', async () => {
    start(STAFF, [listed('one')], 'next-one');
    const html = await page({ missing: 'ADDRESS', cursor: 'this-one' });
    expect(lists()).toEqual(['/api/v1/order-worklist?missing=ADDRESS&cursor=this-one']);
    expect(html).toMatch(/href="\/app\/orders">Tất cả<.*aria-current="page"[^>]*>Thiếu địa chỉ</);
    expect(html).toMatch(/href="\/app\/orders\?missing=ADDRESS">« Trang đầu<.*href="\/app\/orders\?missing=ADDRESS&amp;cursor=next-one">Trang sau »</);
    start(STAFF, []);
    expect(await page({ missing: 'ADDRESS' })).toContain('Không có đơn nào thiếu địa chỉ.');
    expect(await page()).toContain('Chưa có đơn hàng.');
    expect(await page({ missing: 'ADDRESS', cursor: 'this-one' }), 'a later page is not the whole list').toContain('Trang này không còn đơn nào.');
    await page({ missing: 'GOODS', cursor: "';--" });
    expect(lists().at(-1), 'nothing that the API would refuse').toBe('/api/v1/order-worklist?');
  });

  it('for whoever may not see them: no name, no search, no list of its own for them, and the API is not asked', async () => {
    start(['orders.read', 'orders.manage'], [listed('one', { warnings: ['ADDRESS_MISSING'] })], 'next-one');
    const html = await page({ missing: 'ADDRESS' });
    expect(lists()).toEqual(['/api/v1/orders?']);
    expect(ids(html)).toEqual(['orders-table', 'order-pages']);
    expect(html).toMatch(/href="\/app\/orders\/one"[^>]*><code>ONE<.*Thiếu địa chỉ.*href="\/app\/orders\?cursor=next-one"/);
    expect(html).not.toMatch(/Khách|Áo|Live tối nay/);
  });

  it('whoever may read the buyers but not change orders sees no way to change one; no permission and no answer', async () => {
    start(['orders.read', 'customers.manage'], [listed('one')]);
    expect(await page()).not.toContain('order-edit');
    say('order-worklist', {}, 403);
    expect(ids(await page())).toEqual(['page-forbidden']);
    say('order-worklist', {}, 502);
    expect(await page()).toContain('mã 502');
  });
});

describe('ORD-W6 the search for a buyer, while somebody works with it', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** The search with its answers, one after the other, and with the entry of the browser's history that it stands in. */
  function searching(found: (() => Promise<Response>)[], state: object | null = { __NA: true }) {
    const bodies: unknown[] = [];
    const history = { state, replaceState: (to: object) => (history.state = to) };
    vi.stubGlobal('window', { history });
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => (bodies.push(JSON.parse(init.body as string)), found.shift()!()));
    const s = onStage(BuyerSearch, { mayEdit: true, children: 'the list' });
    return { s, bodies, history, settled: async () => (await new Promise((done) => setTimeout(done, 20)), s.look()) };
  }
  const some = (ids: string[], nextCursor: string | null = null) => () => Promise.resolve(Response.json({ items: ids.map((id) => listed(id)), nextCursor }));
  const refused = () => Promise.resolve(Response.json({ code: 'INVALID_PHONE' }, { status: 400 }));

  it('what it finds takes the place of the list, page after page, until somebody closes it', async () => {
    const { s, bodies, history, settled } = searching([some(['one', 'two'], 'next-one'), some(['three'])]);
    expect(s.look()).toMatch(/disabled="">Tìm đơn<.*the list$/);
    await s.submit();
    expect(bodies, 'nothing typed').toEqual([]);
    await s.type('buyer', ' Lan ');
    await s.submit();
    const first = await settled();
    expect(first).toMatch(/2 đơn của “Lan”, và còn nữa, mới nhất trước\./);
    expect(first).toMatch(/data-testid="order-one".*data-testid="order-two".*Xem thêm/);
    expect(first).not.toContain('the list');
    await s.type('buyer', 'Hoa');
    await s.press('Xem thêm');
    const all = await settled();
    expect(bodies, 'more of what is shown, not of what is typed').toEqual([{ buyer: 'Lan' }, { buyer: 'Lan', cursor: 'next-one' }]);
    expect(all).toMatch(/3 đơn của “Lan”, mới nhất trước\..*order-one.*order-two.*order-three/);
    expect(all).not.toContain('Xem thêm');
    expect(history.state, 'beside what the framework keeps there').toEqual({ __NA: true, buyer: 'Lan' });
    expect(await s.press('Bỏ tìm, xem lại danh sách')).toMatch(/value="".*the list$/);
    expect(history.state).toEqual({ __NA: true });
  });

  it('somebody who comes back from an order finds the same again', async () => {
    const { s, bodies, settled } = searching([some(['one'])], { __NA: true, buyer: 'Lan' });
    s.look();
    expect(await settled()).toMatch(/value="Lan".*1 đơn của “Lan”/);
    expect(bodies).toEqual([{ buyer: 'Lan' }]);
  });

  it('nobody, a refusal and a lost answer are said; what was found before stays', async () => {
    const { s, history, settled } = searching([some([]), refused, () => Promise.reject(new TypeError('lost')), some(['one'])]);
    await s.type('buyer', 'Lan');
    await s.submit();
    expect(await settled()).toMatch(/Không thấy đơn nào của “Lan”\./);
    await s.type('buyer', '0912');
    await s.submit();
    expect(await settled()).toMatch(/role="alert"[^>]*>Số điện thoại phải đủ 10 số.*của “Lan”/);
    await s.submit();
    expect(await settled()).toMatch(/role="alert"[^>]*>Không nhận được phản hồi\. Thử lại\..*của “Lan”/);
    expect(history.state).toEqual({ __NA: true, buyer: 'Lan' });
    await s.submit();
    expect(await settled(), 'the last error is over').toMatch(/^(?!.*role="alert").*1 đơn của “0912”/);
  });

  it('one search at a time', async () => {
    let answered: (r: Response) => void = () => undefined;
    const { s, bodies, settled } = searching([() => new Promise((resolve) => (answered = resolve))]);
    await s.type('buyer', 'Lan');
    expect(await s.submit()).toMatch(/disabled="">Tìm đơn</);
    await s.submit();
    expect(bodies).toHaveLength(1);
    answered(Response.json({ items: [], nextCursor: null }));
    expect(await settled()).not.toMatch(/disabled="">Tìm đơn</);
  });
});

describe('ORD-W6 the two searches', () => {
  const search = (body: unknown, origin = 'http://localhost:3001') =>
    findOrders(new NextRequest('http://localhost:3001/bff/order-search', { method: 'POST', headers: { origin, host: 'localhost:3001', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
  const goods = (query: Record<string, string>) => findGoods(new NextRequest(`http://localhost:3001/bff/order-goods?${new URLSearchParams(query).toString()}`));

  it('orders by their buyer: a name goes on as it was typed, with the place to go on from', async () => {
    start(STAFF, [listed('one')], 'next-one');
    const found = await search({ buyer: ' Đặng & Hồng ', cursor: 'abc_-9' });
    expect([found.status, ((await found.json()) as { nextCursor: string }).nextCursor]).toEqual([200, 'next-one']);
    expect(asked).toEqual([`/api/v1/order-worklist?${new URLSearchParams({ buyer: 'Đặng & Hồng', cursor: 'abc_-9' }).toString()}`]);
    say('order-worklist', { code: 'INVALID_PHONE' }, 400);
    const refused = await search({ buyer: '0912', cursor: 'no cursor' });
    expect([refused.status, await refused.json()]).toEqual([400, { code: 'INVALID_PHONE' }]);
    expect(asked.at(-1)).toBe('/api/v1/order-worklist?buyer=0912');
  });

  it('nothing goes on from another site, or without a text that can be one', async () => {
    start(STAFF, []);
    expect((await search({ buyer: 'Lan' }, 'http://elsewhere.test')).status).toBe(403);
    for (const buyer of [undefined, 7, '', '   ', 'x'.repeat(101)]) expect((await search({ buyer })).status, String(buyer)).toBe(400);
    expect((await search(null)).status).toBe(400);
    for (const query of [{ order: ID }, { order: ID, q: '  ' }, { order: ID, q: 'x'.repeat(101) }, { order: '../me', q: 'áo' }, { q: 'áo' }]) expect((await goods(query as Record<string, string>)).status, JSON.stringify(query)).toBe(400);
    expect(asked).toEqual([]);
  });

  it('goods for an order: every word goes on', async () => {
    start(STAFF, []);
    say(`orders/${ID}/goods`, { items: [], more: false });
    const found = await goods({ order: ID, q: ' áo & quần ' });
    expect([found.status, await found.json()]).toEqual([200, { items: [], more: false }]);
    expect(asked).toEqual([`/api/v1/orders/${ID}/goods?${new URLSearchParams({ q: 'áo & quần' }).toString()}`]);
    say(`orders/${ID}/goods`, { code: 'NOT_FOUND' }, 404);
    expect((await goods({ order: ID, q: 'áo' })).status).toBe(404);
  });

  it('the form that adds goods begins with those of the livestream, and sends nothing as long as nothing is chosen', () => {
    const shirt: SellableGoods = { variantId: 'v1', liveCodes: ['A1'], productName: 'Áo', sku: 'AO', attributes: {}, price: '100000', stock: 5 };
    const props = { order: { id: ID, status: 'DRAFT', version: 3 }, goods: [shirt], name: 'Thêm hàng', testId: 'add-line' };
    const html = renderToStaticMarkup(createElement(AddLine, props));
    expect(formOf(html, 'add-line')).toMatch(/Hàng của phiên live.*A1 · Áo.*disabled="">Thêm vào đơn/);
    expect(html).toContain('role="search"');
    sent.length = 0;
    sendAll(AddLine, props);
    expect(sent).toEqual([]);
  });
});

describe('ORD-W3 the table of an export version', () => {
  const item = (id: string, more: Partial<ReviewItem> = {}): ReviewItem => ({
    id,
    orderId: `order-${id}`,
    orderRef: `LSC-${id}`,
    merchandiseTotal: '200000',
    netVerifiedPaid: '0',
    finalCod: '200000',
    paymentStatus: 'UNPAID',
    addressResult: 'VALID',
    exceptionCodes: [],
    ineligibleReasons: [],
    row: { customerName: 'Lan', phone: '0912345678', provinceName: 'Hà Nội', wardName: 'Ba Đình', addressLine: '5 Hàng Bài', products: ['Áo'], variants: ['M'], quantities: [2], deliveryNotes: '' },
    outcome: null,
    outcomeReason: null,
    shipping: null,
    ...more,
  });
  const table = (items: ReviewItem[], canDecide = true) => renderToStaticMarkup(createElement(ReviewTable, { versionId: 'v1', contentHash: 'h', items, canDecide }));
  const without = { addressResult: 'INVALID', exceptionCodes: ['ADDRESS_INVALID'], ineligibleReasons: ['ADDRESS_INVALID'] } as const;

  it('says how many orders lack an address and leads to them; those that can be approved are ticked', () => {
    const html = table([item('one'), item('two', { ...without, exceptionCodes: [...without.exceptionCodes], ineligibleReasons: [...without.ineligibleReasons] })]);
    expect(html).toMatch(/data-testid="without-address">Còn 1 đơn thiếu địa chỉ.*Duyệt bây giờ thì các đơn này chưa được gửi\./);
    expect(html).toContain('href="/app/orders/order-two">LSC-two</a>');
    expect(html).toMatch(/aria-label="Chọn LSC-one" checked=""/);
    expect(html).toMatch(/disabled="" aria-label="Chọn LSC-two"|aria-label="Chọn LSC-two" disabled=""/);
    expect(html).toContain('Duyệt 1 đơn đã chọn');
    expect(table([item('one')])).not.toContain('without-address');
  });

  it('says in words why an order was not approved', () => {
    const html = table([item('one', { outcome: 'APPROVED' }), item('two', { outcome: 'REJECTED', outcomeReason: 'NOT_ELIGIBLE: ADDRESS_INVALID' }), item('three', { outcome: 'REJECTED', outcomeReason: 'Sai <giá>' })], false);
    expect([...html.matchAll(/data-testid="outcome">(.*?)<\/td>/g)].map((m) => m[1])).toEqual(['Đã duyệt', 'Từ chối (Thiếu địa chỉ, hoặc địa chỉ không giao được)', 'Từ chối (Sai &lt;giá&gt;)']);
    expect(html).not.toContain('type="checkbox"');
  });

  it('an order that somebody left out stays out when the page loads the next version, whose rows have other ids', async () => {
    const calls: { versionId: string; decision: object }[] = [];
    let answer = () => Response.json({ code: 'STALE_VERSION' }, { status: 409 });
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => (calls.push(JSON.parse(init.body as string) as (typeof calls)[number]), Promise.resolve(answer())));
    refresh.mockClear();
    const s = onStage(ReviewTable, { versionId: 'v1', contentHash: 'h1', items: [item('one'), item('two')], canDecide: true });
    const ticked = (html: string) => [...html.matchAll(/aria-label="Chọn (LSC-\w+)" checked=""/g)].map((m) => m[1]);
    expect(ticked(s.look())).toEqual(['LSC-one', 'LSC-two']);
    const without = await s.tick(false, 'Chọn LSC-one');
    expect(without).toContain('Duyệt 1 đơn đã chọn');
    expect(ticked(without)).toEqual(['LSC-two']);
    await s.press('Duyệt 1 đơn đã chọn');
    expect(s.look()).toContain('phải duyệt phiên bản mới');
    expect(refresh, 'the page fetches the next version by itself').toHaveBeenCalledTimes(1);
    s.show({ versionId: 'v2', contentHash: 'h2', items: [item('one', { id: 'one-again' }), item('two', { id: 'two-again' }), item('three')] });
    answer = () => Response.json({ code: 'SOD_VIOLATION' }, { status: 403 });
    await s.press('Duyệt 2 đơn đã chọn');
    expect(calls.map((c) => [c.versionId, c.decision])).toEqual([
      ['v1', { contentHashSeen: 'h1', decision: 'APPROVE_SELECTED', approveItemIds: ['two'], rejectItems: [] }],
      ['v2', { contentHashSeen: 'h2', decision: 'APPROVE_SELECTED', approveItemIds: ['two-again', 'three'], rejectItems: [] }],
    ]);
    expect(s.look()).toContain('không thể tự duyệt');
    expect(refresh, 'no other version would help').toHaveBeenCalledTimes(1);
    expect(await s.tick(true, 'Chọn LSC-one')).toContain('Duyệt 3 đơn đã chọn');
    vi.unstubAllGlobals();
  });

  it('what the approver chose goes out by the rows of this version, and the error of a carrier is called one', () => {
    const items = [item('one'), item('two'), item('three', { ineligibleReasons: ['STOCK_CONFLICT'], exceptionCodes: ['STOCK_CONFLICT'] })];
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => (calls.push(JSON.parse(init.body as string)), Promise.reject(new TypeError('lost'))));
    press(ReviewTable, { versionId: 'v1', contentHash: 'h', items, canDecide: true }, 'Duyệt 2 đơn đã chọn');
    vi.unstubAllGlobals();
    expect(calls).toEqual([{ versionId: 'v1', idempotencyKey: expect.any(String) as string, decision: { contentHashSeen: 'h', decision: 'APPROVE_SELECTED', approveItemIds: ['one', 'two'], rejectItems: [] } }]);
    expect(table([item('one', { shipping: { status: 'FAILED_FINAL', waybill: null, errorCode: 'NO_SERVICE' } as ReviewItem['shipping'] })])).toContain('Mã lỗi: NO_SERVICE');
  });
});
