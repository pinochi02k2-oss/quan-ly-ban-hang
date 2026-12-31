import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { OrderOptions, ShipTo } from '../../../lib/order-changes';
import { undoesText, type EditedOrder, type ListedOrder, type StoredAddress } from '../../../lib/order-edit';
import type { SellableGoods } from '../../../lib/review-queue';
import { formOf, ids, madeBy, press, sendAll } from '../../../testing/markup';
import { formatVnd } from '../../../lib/format';
import { AddressFields } from '../orders/address-fields';
import { OrderMoney } from '../orders/order-money';
import { AddressForm, AddressSection, AfterSaving } from './address-section';
import { ApprovedFirst } from './approved-first';
import { DeliveryForm } from './delivery-form';
import { GoodsSection } from './goods-section';
import OrderEditPage from './page';

/** What the API answers to the page, by the path with or without the query, what it was asked, what the forms sent, and what they say when that is done. */
const { answers, asked, sent, said, refusal } = vi.hoisted(() => ({
  answers: new Map<string, { status: number; body: unknown }>(),
  asked: [] as string[],
  sent: [] as unknown[],
  said: [] as string[],
  refusal: { code: '' },
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('../../../lib/session', () => ({
  api: (path: string) => {
    asked.push(path);
    return Promise.resolve(answers.get(path) ?? answers.get(path.split('?')[0]!) ?? { status: 404, body: {} });
  },
}));
vi.mock('../change-requests/use-write', async (original) => ({
  ...(await original<object>()),
  useWrite: (name: string, id: string) => ({
    busy: false,
    note: refusal.code ? { ok: false, text: `Lỗi ${refusal.code}`, code: refusal.code } : null,
    send: (body: object, { version, name: other, done }: { version?: number; name?: string; done: string }) => Promise.resolve(sent.push([other ?? name, id, body, version]) && said.push(done)),
  }),
}));

const ID = '11111111-1111-4111-8111-111111111111';
const AT = '2026-12-31T03:00:00.000Z';
const HOME: ShipTo = { addressId: 'home', recipientName: 'Lan', phone: '0912345678', provinceCode: '01', districtCode: null, wardCode: '00004', line: '5 Hàng Bài' };
const stored = (id: string, more: Partial<StoredAddress> = {}): StoredAddress => ({ ...HOME, ...(id === 'home' ? {} : { line: `Đường ${id}` }), id, version: 4, isDefault: false, text: `Địa chỉ ${id}`, ...more });
const LINE: EditedOrder['items'][number] = { id: 'line-1', variantId: 'v1', sku: 'AO-M', productName: 'Áo', quantity: 2, unitPrice: '100000', lineDiscount: '0', status: 'ACTIVE' };
const order = (more: Partial<EditedOrder> = {}): EditedOrder => ({
  id: ID,
  status: 'DRAFT',
  version: 3,
  customerId: 'the-buyer',
  createdAt: AT,
  warnings: [],
  shipTo: HOME,
  notes: 'Gọi trước',
  shippingFee: '30000',
  orderDiscount: '0',
  items: [LINE, { ...LINE, id: 'line-2', variantId: 'v2', sku: 'MU', productName: 'Mũ', quantity: 1 }],
  financial: { merchandiseTotal: '300000', netVerifiedPaid: '0', outstandingMerchandise: '300000', finalCod: '300000', paymentStatus: 'UNPAID', blocksSubmission: false },
  addressCheck: { result: 'VALID', reasons: [] },
  ...more,
});
const WITHOUT: Partial<EditedOrder> = { shipTo: null, warnings: ['ADDRESS_MISSING'], addressCheck: { result: 'INVALID', reasons: ['ADDRESS_MISSING'] } };
const goods = (variantId: string, more: Partial<SellableGoods> = {}): SellableGoods => ({ variantId, liveCodes: [variantId.toUpperCase()], productName: `Hàng ${variantId}`, sku: variantId, attributes: {}, price: '100000', stock: 5, ...more });
const html = <P extends object>(component: (props: P) => ReactNode, props: P) => renderToStaticMarkup(createElement(component, props));
/** What was sent while something was done. */
function sending(does: () => void): unknown[] {
  sent.length = 0;
  does();
  return [...sent];
}

describe('ORD-W4 the address of an order', () => {
  const section = (more: Partial<Parameters<typeof AddressSection>[0]> = {}): Parameters<typeof AddressSection>[0] => ({
    order: order(),
    now: 'Lan · 0912345678 · 5 Hàng Bài',
    buyer: 'Lan',
    stored: [stored('home')],
    otherOrders: false,
    provinces: [{ code: '01', fullName: 'Thành phố Hà Nội' }],
    nextId: null,
    next: 'BY_ITSELF',
    ...more,
  });

  it('neither the order nor the buyer has one: the form is open, and nothing closes it', () => {
    const shown = html(AddressSection, section({ order: order(WITHOUT), stored: [] }));
    expect(ids(shown)).toEqual(['address', 'address-check', 'address-form']);
    expect(shown).toContain('Đơn chưa có địa chỉ nên chưa gửi được.');
    expect(formOf(shown, 'address-form')).toMatch(/aria-label="Địa chỉ mới của Lan".*Còn thiếu: người nhận.*<button type="submit" disabled="">Lưu địa chỉ</);
    expect(shown).not.toMatch(/>Thôi<|cho cả các đơn sau|tiếp theo/);
  });

  it('who does not know it yet goes on to the next order without one', () => {
    const link = '<a href="/app/order-edit?id=the-next">Chưa hỏi được khách này';
    expect(html(AddressSection, section({ order: order(WITHOUT), nextId: 'the-next' }))).toContain(link);
    expect(html(AddressSection, section({ nextId: 'the-next' })), 'this one has an address').not.toContain(link);
  });

  it('the buyer has some: each goes onto the order with one press, and another one can be typed', () => {
    const props = section({ order: order(WITHOUT), stored: [stored('home', { isDefault: true }), stored('work')] });
    const shown = html(AddressSection, props);
    expect(shown).toMatch(/Địa chỉ khách đã có:.*Địa chỉ home.*Địa chỉ work.*Nhập địa chỉ khác/);
    expect(ids(shown)).not.toContain('address-form');
    expect(shown, 'which one, for who hears the page').toContain('aria-label="Giao tới Địa chỉ work"');
    expect(sending(() => press(AddressSection, { ...props, stored: [stored('work')] }, 'Giao tới đây'))).toEqual([['edit-order', ID, { addressId: 'work' }, 3]]);
  });

  it('the order has one: it goes elsewhere, or that one is corrected; the others are shown only when somebody asks for them', () => {
    const shown = html(AddressSection, section({ stored: [stored('home'), stored('work')] }));
    expect(ids(shown)).toEqual(['address', 'address-now']);
    expect(shown).toMatch(/Giao đơn này tới nơi khác.*Địa chỉ này bị sai, sửa lại/);
    expect(shown).not.toContain('Địa chỉ work');
    expect(html(AddressSection, section({ stored: [stored('work')] })), 'the buyer has it no more, so there is nothing to correct').not.toContain('sửa lại');
  });

  it('it was corrected since the order got it: one press takes the corrected one', () => {
    const props = section({ stored: [stored('home', { line: '7 Hàng Bài', text: 'Lan · 7 Hàng Bài' })] });
    expect(html(AddressSection, props)).toContain('đã được sửa thành: Lan · 7 Hàng Bài.');
    expect(sending(() => press(AddressSection, props, 'Giao đơn này theo địa chỉ đã sửa'))).toEqual([['edit-order', ID, { addressId: 'home' }, 3]]);
  });

  it('what the check says: only what keeps the order back looks like an error', () => {
    const check = (result: 'NEEDS_REVIEW' | 'INVALID', reason: string) => html(AddressSection, section({ order: order({ addressCheck: { result, reasons: [reason] } }) }));
    expect(check('INVALID', 'WARD_UNKNOWN')).toMatch(/<p class="error" data-testid="address-check">Không duyệt được/);
    expect(check('NEEDS_REVIEW', 'ADDRESS_LINE_TOO_SHORT')).toMatch(/<p data-testid="address-check">Đơn vẫn duyệt được/);
  });

  describe('the form', () => {
    const saved: unknown[] = [];
    const form = (more: Partial<Parameters<typeof AddressForm>[0]> = {}): Parameters<typeof AddressForm>[0] => ({
      order: order(),
      buyer: 'Lan',
      corrects: undefined,
      offersDefault: true,
      provinces: [],
      busy: false,
      wrongPhone: false,
      onSave: (body) => saved.push(body),
      onClose: () => undefined,
      ...more,
    });
    const saving = (props: Parameters<typeof AddressForm>[0]) => {
      saved.length = 0;
      sendAll(AddressForm, props);
      return [...saved];
    };

    it('what it saves goes out as an address for this order, in the version that the page shows', () => {
      const shown = section({ order: order(WITHOUT), stored: [], otherOrders: true });
      const [made] = madeBy(AddressSection, shown).filter((e) => e.type === AddressForm) as unknown as { props: Parameters<typeof AddressForm>[0] }[];
      said.length = 0;
      expect(sending(() => made!.props.onSave({ line: '7 Hàng Bài' }))).toEqual([['order-address', ID, { line: '7 Hàng Bài' }, 3]]);
      expect(said).toEqual(['Đã lưu địa chỉ.']);
    });

    it('a correction begins with the stored address, says for whom it counts, and names the version that the page shows', () => {
      const props = form({ corrects: stored('home', { line: '7 Hàng Bài' }) });
      const shown = html(AddressForm, props);
      expect(shown).toMatch(/aria-label="Sửa địa chỉ này".*value="Lan".*value="0912345678".*value="7 Hàng Bài"/);
      expect(shown).toMatch(/Sửa cho đơn này và cho các đơn sau của khách\. Đơn khác đã có địa chỉ này thì vẫn giữ như cũ\..*Lưu địa chỉ đã sửa/);
      expect(saving(props)).toEqual([{ recipientName: 'Lan', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '7 Hàng Bài', isDefault: false, corrects: { addressId: 'home', version: 4 } }]);
    });

    it('saves nothing while something is missing, or when the order goes there already', () => {
      expect(saving(form())).toEqual([]);
      const same = form({ corrects: stored('home') });
      expect(html(AddressForm, same)).toMatch(/Đơn đang giao tới đúng địa chỉ này\..*disabled=""/);
      expect(saving(same)).toEqual([]);
    });

    it('the button says what it does; the tick for the later orders is there only where it changes something', () => {
      const tick = 'Dùng địa chỉ này cho cả các đơn sau của khách';
      expect(html(AddressForm, form())).toMatch(new RegExp(`${tick}.*Thay địa chỉ của đơn`));
      expect(html(AddressForm, form({ order: order(WITHOUT) }))).toContain('>Lưu địa chỉ<');
      expect(html(AddressForm, form({ offersDefault: false })), 'the first address of a buyer becomes that by itself').not.toContain(tick);
      expect(html(AddressForm, form({ corrects: stored('home', { isDefault: true }) }))).not.toContain(tick);
    });

    it('a wrong phone number is said at its field', () => {
      const props = section({ order: order(WITHOUT), stored: [] });
      refusal.code = 'INVALID_PHONE';
      expect(html(AddressSection, props)).toMatch(/<input id="address-phone"[^>]*aria-invalid="true" aria-describedby="address-note".*<p id="address-note" role="alert"/);
      refusal.code = 'VERSION_CONFLICT';
      expect(html(AddressSection, props)).toMatch(/<input id="address-phone"[^>]*aria-invalid="false".*<p id="address-note" role="alert"/);
      refusal.code = '';
    });

    it('a ward or a province that is in no list any more is shown as what it is, and the wards are there only for a province', () => {
      const fields = (provinceCode: string, wardCode: string) => html(AddressFields, { id: 'a', value: { recipientName: '', phone: '', provinceCode, wardCode, line: '' }, onChange: () => undefined, provinces: [{ code: '01', fullName: 'Thành phố Hà Nội' }] });
      expect(fields('01', ''), 'on their way is not lost').not.toContain('Chưa tải được danh sách');
      expect(fields('01', '')).toMatch(/<select id="a-provinceCode">.*<option value="01" selected="">Thành phố Hà Nội<.*Đang tải danh sách…<\/p><select id="a-wardCode" disabled="">/);
      expect(fields('99', '')).toContain('<option value="99" selected="">Mã 99, không có trong danh mục hiện nay</option>');
      expect(fields('01', '00004'), 'the wards are on their way').toContain('<option value="00004" selected="">Đang tải…</option>');
      expect(fields('', '')).toMatch(/<input id="a-wardCode-find"[^>]*disabled=""/);
    });
  });

  it('after it was saved: on to the next order without one; after the last one, how this order goes on', () => {
    const after = (more: object) => html(AfterSaving, { order: order(), nextId: null, next: 'BY_ITSELF' as const, ...more });
    expect(after({ nextId: 'the-next' })).toContain('<a href="/app/order-edit?id=the-next">Đơn thiếu địa chỉ tiếp theo →</a>');
    expect(after({ nextId: undefined }), 'nobody knows whether there is one').toContain('<a href="/app/orders?missing=ADDRESS">Danh sách đơn thiếu địa chỉ →</a>');
    expect(after({})).toMatch(/Không còn đơn nào thiếu địa chỉ\. Mỗi khi đơn thay đổi, hệ thống tự tạo phiên bản mới/);
    expect(after({ next: 'ON_REQUEST' })).toMatch(/phải có người tạo phiên bản mới.*href="\/app\/review-queue"/);
    expect(after({ order: order({ warnings: ['STOCK_SHORTAGE'] }) }), 'it lacks something else').toBe('<p data-testid="address-saved">Không còn đơn nào thiếu địa chỉ. </p>');
  });
});

describe('ORD-W4 after an address was saved', () => {
  it('Enter goes on: the link has the keyboard, unless there is something about the address to look at', () => {
    const focused = (more: Partial<EditedOrder> = {}) => {
      const link = madeBy(AfterSaving, { order: order(more), nextId: 'the-next', next: 'BY_ITSELF' as const }).find((e) => 'href' in e.props)!;
      let there = false;
      (link.props as { ref?: (element: object) => void }).ref?.({ focus: () => (there = true) });
      return there;
    };
    expect(focused()).toBe(true);
    expect(focused({ addressCheck: { result: 'NEEDS_REVIEW', reasons: ['ADDRESS_LINE_TOO_SHORT'] } })).toBe(false);
  });
});

describe('ORD-W4 the goods, the money and the note of an order', () => {
  it('each line that the order still has, with its live codes; it goes with the version of the order', () => {
    const props = { order: order({ items: [...order().items, { ...LINE, id: 'gone', sku: 'GONE', status: 'REMOVED' }] }), goods: [goods('v1', { liveCodes: ['A1', 'B8'], attributes: { color: 'đen', size: 'M' } })] };
    const shown = html(GoodsSection, props);
    expect(ids(shown)).toEqual(['goods', 'line-AO-M', 'line-MU', 'add-line']);
    expect(formOf(shown, 'line-AO-M')).toMatch(/aria-label="Áo \(AO-M\) × 2".*Mã live A1, B8 · đen, M · Đơn giá 100\.000.*value="2".*value="0".*disabled="">Lưu dòng này/);
    expect(formOf(shown, 'line-MU'), 'not of this livestream').not.toContain('Mã live');
    expect(shown).not.toMatch(/Thử lấy hàng lại|dòng cuối/);
    expect(formOf(shown, 'add-line')).toContain('A1, B8 · Hàng v1');
  });

  it('a line that waits: only a draft gets its goods later by itself, and anybody can try again at once', () => {
    const waits = (status: string) => ({ order: order({ status, items: [{ ...LINE, status: 'WAITLISTED' }, order().items[1]!] }), goods: [] });
    expect(html(GoodsSection, waits('DRAFT'))).toMatch(/đang chờ.*bình luận trước được trước.*Thử lấy hàng lại/);
    expect(html(GoodsSection, waits('CONFIRMED'))).not.toContain('bình luận trước');
    expect(html(GoodsSection, waits('CONFIRMED'))).toContain('Thử lấy hàng lại');
  });

  it('the last line stays: an order without goods is cancelled on its own page', () => {
    const shown = html(GoodsSection, { order: order({ items: [LINE, { ...LINE, id: 'gone', status: 'REMOVED' }] }), goods: [] });
    expect(shown).toMatch(new RegExp(`Đây là dòng cuối.*href="/app/orders/${ID}"`));
    expect(shown).not.toContain('Bỏ dòng này');
    expect(html(GoodsSection, { order: order({ items: [] }), goods: [] })).toContain('Đơn chưa có món nào.');
  });

  it('each amount stands with its own name, and an order that its payment keeps back says so', () => {
    const financial = { ...order().financial, merchandiseTotal: '300000', netVerifiedPaid: '100000', outstandingMerchandise: '185000', finalCod: '215000' };
    const shown = html(OrderMoney, { order: order({ financial, orderDiscount: '15000', shippingFee: '30000' }) });
    expect([...shown.matchAll(/<div><dt>(.*?)<\/dt><dd>(.*?)<\/dd><\/div>/g)].map(([, name, amount]) => [name, amount])).toEqual([
      ['Tiền hàng', formatVnd('300000')],
      ['Giảm cả đơn', formatVnd('15000')],
      ['Phí giao', formatVnd('30000')],
      ['Đã thanh toán (đã xác minh)', formatVnd('100000')],
      ['Còn thiếu tiền hàng', formatVnd('185000')],
      ['Tiền thu khi giao (COD)', formatVnd('215000')],
    ]);
    expect(shown).not.toContain('bị chặn');
    expect(html(OrderMoney, { order: order({ financial: { ...financial, blocksSubmission: true } }) })).toContain('bị chặn gửi hãng vận chuyển vì thanh toán');
  });

  it('fee, discount and note say what the order says; nothing goes out as long as nothing differs', () => {
    const shown = html(DeliveryForm, { order: order() });
    expect(shown).toMatch(/value="30000".*value="0".*>Gọi trước<\/textarea>.*disabled="">Lưu phí/);
    expect(sending(() => sendAll(DeliveryForm, { order: order() }))).toEqual([]);
  });

  it('approved orders come first: the forms open when somebody goes on all the same', () => {
    const guard = (approved: number, linkToVersions = true, next: OrderOptions['versions']['next'] = 'BY_ITSELF') => html(ApprovedFirst, { undoes: undoesText({ next, approved }), linkToVersions, children: 'the forms' });
    expect(guard(0)).toBe('the forms');
    expect(guard(3)).toMatch(/có 3 đơn đã duyệt mà chưa gửi hãng.*tất cả phải duyệt lại.*href="\/app\/batches".*Vẫn sửa/);
    expect(guard(3)).not.toContain('the forms');
    expect(guard(3, false)).not.toContain('/app/batches');
    expect(guard(0, true, 'BEING_SENT')).toMatch(/đang chờ tới lượt.*không đi trong đợt này nữa.*Vẫn sửa/);
  });
});

describe('ORD-W5 the page with what the API answers', () => {
  const options = (more: Partial<OrderOptions> = {}): OrderOptions => ({ locked: false, onHold: false, parcel: null, openRequestId: null, versions: { next: 'BY_ITSELF', approved: 0 }, change: { obstacle: null, parts: [] }, cancel: { direct: true, obstacle: null }, ...more });
  const listed = (id: string, more: Partial<ListedOrder> = {}): ListedOrder => ({
    id,
    status: 'DRAFT',
    warnings: [],
    createdAt: AT,
    financial: order().financial,
    buyer: { name: 'Lan', platforms: ['TIKTOK'] },
    livestream: { id: 'live', title: 'Live <i>tối</i>' },
    lines: [{ productName: `Hàng ${id}`, sku: id, liveCodes: [], quantity: 1, status: 'ACTIVE' }],
    ...more,
  });
  const say = (path: string, body: unknown, status = 200) => answers.set(`/api/v1/${path}`, { status, body });
  const STAFF = ['orders.read', 'orders.manage', 'customers.manage', 'batches.read'];
  function start(o: EditedOrder = order(), permissions = STAFF, opts = options()) {
    answers.clear();
    asked.length = 0;
    say('me', { userId: 'me', permissions });
    say(`orders/${ID}`, o);
    say(`orders/${ID}/change-options`, opts);
    say(`orders/${ID}/goods`, { items: [goods('v1')], more: false });
    say('customers/the-buyer', { displayName: 'Lan <b>Phạm</b>', addresses: [{ ...HOME, id: 'home', version: 4, isDefault: true, status: 'active' }, { ...HOME, id: 'old', line: 'nhà cũ', version: 1, isDefault: false, status: 'archived' }] });
    say('order-worklist?customerId=the-buyer', { items: [listed(ID), listed('other', { warnings: ['ADDRESS_MISSING'], livestream: { id: 'last', title: 'Live hôm qua' } }), listed('empty', { lines: [] }), listed('cancelled', { status: 'CANCELLED', livestream: { id: 'older', title: 'Live tuần trước' } })] });
    say('order-worklist', { items: [] });
    say('admin-units/provinces', { items: [{ code: '01', fullName: 'Thành phố Hà Nội' }] });
    say('admin-units/provinces/01/wards', { items: [{ code: '00004', fullName: 'Phường Ba Đình' }] });
  }
  const page = async (params: Record<string, string | string[] | undefined> = { id: ID }) => renderToStaticMarkup(await OrderEditPage({ searchParams: Promise.resolve(params) }));
  const askedAboutBuyers = () => asked.filter((path) => /customers|order-worklist/.test(path));

  it('whose order it is, whether it can be sent and how it goes on, the forms, and the other orders of this buyer', async () => {
    start();
    const shown = await page();
    expect(shown, 'names are text, never markup').toMatch(/<h1>Sửa đơn <code>1111111111<\/code> của Lan &lt;b&gt;Phạm&lt;\/b&gt;<\/h1><p><span class="badge">Nháp<\/span> Live &lt;i&gt;tối&lt;\/i&gt; · Tạo lúc/);
    expect(shown).toMatch(/data-testid="edit-cod">300\.000.*Đơn đã đủ để gửi\. Mỗi khi đơn thay đổi/);
    expect(ids(shown)).toEqual(['edit-cod', 'edit-state', 'address', 'address-now', 'goods', 'line-AO-M', 'line-MU', 'add-line', 'delivery', 'order-money', 'other-orders']);
    expect(shown).toContain('Lan · 0912345678 · 5 Hàng Bài, Phường Ba Đình, Thành phố Hà Nội');
    const others = shown.slice(shown.indexOf('data-testid="other-orders"'));
    expect(others).toMatch(/href="\/app\/order-edit\?id=other">Hàng other \(other\) × 1<.*chưa có địa chỉ/);
    expect(others).toContain('href="/app/order-edit?id=empty">Đơn chưa có món nào</a>');
    expect(others).not.toMatch(/cancelled|1111/);
    expect(shown).not.toContain('loại hàng đầu');
    say(`orders/${ID}/goods`, { items: [goods('v1')], more: true });
    expect(await page(), 'the livestream has more goods than the form').toContain('Đây là 1 loại hàng đầu của phiên live.');
  });

  it('an order that lacks something says so instead', async () => {
    start(order(WITHOUT));
    const shown = await page();
    expect(shown).toContain('<span class="error">Chưa gửi được: Thiếu địa chỉ.</span>');
    expect(shown).not.toContain('Đơn đã đủ để gửi');
    expect(shown, 'an address that the buyer has put away is not offered').not.toContain('nhà cũ');
  });

  it('an order that belongs to no livestream is never said to be ready', async () => {
    start(order(), STAFF, options({ versions: { next: 'NEVER', approved: 0 } }));
    const shown = await page();
    expect(shown).toContain('<p data-testid="edit-state">Đơn này không thuộc phiên live nào');
    expect(shown).not.toContain('Đơn đã đủ để gửi');
  });

  it('approved orders of the livestream that were not sent yet, or this one while it waits for its turn: the forms are closed', async () => {
    for (const versions of [{ next: 'BY_ITSELF', approved: 3 }, { next: 'BEING_SENT', approved: 0 }] as const) {
      start(order(), STAFF, options({ versions }));
      expect(ids(await page())).toEqual(['edit-cod', 'edit-state', 'approved-first', 'order-money', 'other-orders']);
    }
    expect(await page()).toContain('href="/app/batches"');
    start(order(), STAFF.filter((p) => p !== 'batches.read'), options({ versions: { next: 'BY_ITSELF', approved: 3 } }));
    expect(await page(), 'whoever may not see the versions').not.toContain('/app/batches');
  });

  it('whoever may not see buyers gets no name and no address, and the API is not asked for any', async () => {
    start(order(), ['orders.read', 'orders.manage']);
    const shown = await page();
    expect(askedAboutBuyers()).toEqual([]);
    expect(shown).toContain('<h1>Sửa đơn <code>1111111111</code></h1>');
    expect(shown).toMatch(/Đơn đã có địa chỉ giao\..*nhập được địa chỉ/);
    expect(shown).not.toMatch(/Lan|Hàng Bài|0912345678|Đơn thiếu địa chỉ/);
    const given = JSON.stringify(await OrderEditPage({ searchParams: Promise.resolve({ id: ID }) }), (key, value: unknown) => (key === 'type' ? undefined : value));
    expect(given, 'what the forms get stands in the page as well').toContain('AO-M');
    expect(given).not.toMatch(/Lan|Hàng Bài|0912345678/);
    expect(ids(shown)).toEqual(['edit-cod', 'edit-state', 'address', 'goods', 'line-AO-M', 'line-MU', 'add-line', 'delivery', 'order-money']);
  });

  it('an order that cannot be edited: why, the way to its page, no form, and nobody looks at the buyer', async () => {
    const refused = async (o: EditedOrder, opts: OrderOptions) => {
      start(o, STAFF, opts);
      const shown = await page();
      expect(ids(shown)).toEqual(['edit-refused']);
      expect(askedAboutBuyers()).toEqual([]);
      return shown;
    };
    const cancelled = await refused(order({ status: 'CANCELLED' }), options());
    expect(cancelled).toContain('Đơn này đã huỷ.');
    expect(cancelled).not.toContain('Mở trang của đơn');
    const parcel = { state: 'CREATED', carrierCode: 'GHN', waybill: 'W1', codSent: '300000', tracked: true };
    expect(await refused(order(), options({ locked: true, parcel, cancel: { direct: false, obstacle: null } }))).toMatch(new RegExp(`Hãng đang giữ đơn này.*href="/app/orders/${ID}">Mở trang của đơn`));
    expect(await refused(order(), options({ locked: true, onHold: true }))).toContain('Phải giải quyết hold trước');
  });

  it('no such order, no permission, an answer that did not come', async () => {
    start();
    for (const id of [undefined, 'not-an-id', [ID, ID]]) expect(await page({ id }), String(id)).toContain('order-not-found');
    expect(asked).toEqual([]);
    start(order(), ['orders.read', 'customers.manage']);
    expect(ids(await page())).toEqual(['page-forbidden']);
    start();
    say(`orders/${ID}`, {}, 403);
    expect(ids(await page())).toEqual(['page-forbidden']);
    say(`orders/${ID}`, {}, 404);
    expect(ids(await page())).toEqual(['order-not-found']);
    start();
    say(`orders/${ID}/change-options`, {}, 500);
    expect(await page()).toContain('Không tải được dữ liệu.');
    start();
    say('customers/the-buyer', {}, 502);
    const without = await page();
    expect(without).toMatch(/Đơn đã có địa chỉ giao\..*<p class="error">Chưa tải được thông tin của khách/);
    expect(ids(without), 'the rest can be edited all the same').toContain('goods');
  });

  it('the next order without an address is the one after this; after the last one the first again, but never this one', async () => {
    /** How often the page asked, and what the form then knows. */
    const next = async (after: string[], first: string[], status = 200) => {
      start(order({ ...WITHOUT }));
      say('order-worklist?missing=ADDRESS&after=' + ID + '&limit=1', { items: after.map((id) => listed(id)) }, status);
      say('order-worklist?missing=ADDRESS&limit=2', { items: first.map((id) => listed(id)) }, status);
      const made = await OrderEditPage({ searchParams: Promise.resolve({ id: ID }) });
      const [form] = madeBy(() => made, {}).filter((e) => e.type === AddressSection) as unknown as { props: Parameters<typeof AddressSection>[0] }[];
      return [asked.filter((path) => path.includes('missing')).length, form!.props.nextId];
    };
    expect(await next(['the-next'], []), 'one question is enough').toEqual([1, 'the-next']);
    expect(await next([], [ID, 'the-first'])).toEqual([2, 'the-first']);
    expect(await next([], [ID])).toEqual([2, null]);
    expect(await next([], [], 502), 'nobody knows').toEqual([2, undefined]);
  });

  it('the way to that order stands beside the empty form; without the list the address can be typed all the same', async () => {
    const nobody = { ...WITHOUT, customerId: 'nobody' };
    start(order(nobody));
    say('customers/nobody', { displayName: 'Lan', addresses: [] });
    say('order-worklist', { items: [listed('the-next')] });
    expect(await page()).toContain('<a href="/app/order-edit?id=the-next">Chưa hỏi được khách này');
    say('order-worklist', {}, 502);
    const shown = await page();
    expect(shown).not.toContain('Chưa hỏi được khách này');
    expect(ids(shown)).toContain('address-form');
  });
});
