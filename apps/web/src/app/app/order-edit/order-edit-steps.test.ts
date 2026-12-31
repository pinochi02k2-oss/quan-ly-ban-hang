import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShipTo } from '../../../lib/order-changes';
import { undoesText, type EditedOrder, type FoundGoods, type StoredAddress } from '../../../lib/order-edit';
import type { SellableGoods } from '../../../lib/review-queue';
import { ids, madeBy, onStage } from '../../../testing/markup';
import { AddressFields } from '../orders/address-fields';
import { AddLine } from '../orders/add-line';
import { AddressForm, AddressSection } from './address-section';
import { ApprovedFirst } from './approved-first';
import { DeliveryForm } from './delivery-form';
import { GoodsSection } from './goods-section';

/** What the forms sent, what they say when that is done, whether the API refuses it, and what they say then. */
const { sent, said, api } = vi.hoisted(() => ({ sent: [] as unknown[], said: [] as string[], api: { refuses: false, note: null as { ok: boolean; text: string; code?: string } | null } }));
vi.mock('react', async (original) => (await import('../../../testing/stage')).withStage(await original()));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('../change-requests/use-write', async (original) => ({
  ...(await original<object>()),
  useWrite: (name: string, id: string) => ({
    busy: false,
    note: api.note,
    send: (body: object, { version, name: other, done }: { version?: number; name?: string; done: string }) => (sent.push([other ?? name, id, body, version]), said.push(done), Promise.resolve(api.refuses ? null : {})),
  }),
}));

const ID = '11111111-1111-4111-8111-111111111111';
const HOME: ShipTo = { addressId: 'home', recipientName: 'Lan', phone: '0912345678', provinceCode: '01', districtCode: null, wardCode: '00004', line: '5 Hàng Bài' };
const stored = (id: string, more: Partial<StoredAddress> = {}): StoredAddress => ({ ...HOME, ...(id === 'home' ? {} : { line: `Đường ${id}` }), id, version: 4, isDefault: false, text: `Địa chỉ ${id}`, ...more });
const LINE: EditedOrder['items'][number] = { id: 'line-1', variantId: 'v1', sku: 'AO-M', productName: 'Áo', quantity: 2, unitPrice: '100000', lineDiscount: '0', status: 'ACTIVE' };
const order = (more: Partial<EditedOrder> = {}): EditedOrder => ({
  id: ID,
  status: 'DRAFT',
  version: 3,
  customerId: 'the-buyer',
  createdAt: '2026-12-31T03:00:00.000Z',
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
beforeEach(() => {
  sent.length = 0;
  said.length = 0;
  api.refuses = false;
  api.note = null;
});

describe('ORD-W8 the address, while somebody works on it', () => {
  type Section = Parameters<typeof AddressSection>[0];
  const section = (more: Partial<Section> = {}) =>
    onStage(AddressSection, { order: order(), now: 'Lan · 5 Hàng Bài', buyer: 'Lan', stored: [stored('home'), stored('work')], otherOrders: false, provinces: [], nextId: null, next: 'BY_ITSELF', ...more });
  const formOn = (s: ReturnType<typeof section>) => s.parts().find((e) => e.type === AddressForm) as unknown as { key: string; props: Parameters<typeof AddressForm>[0] } | undefined;
  const save = (s: ReturnType<typeof section>) => (formOn(s)!.props.onSave({ line: '7 Hàng Bài' }), new Promise((done) => setTimeout(done)));

  it('a correction: the form opens with the stored address; when it is saved the form is gone, and the page says how it goes on as soon as it shows the new order', async () => {
    const s = section({ otherOrders: true });
    expect(formOn(s)).toBeUndefined();
    await s.press('Địa chỉ này bị sai, sửa lại');
    expect(formOn(s)!.props.corrects).toMatchObject({ id: 'home', version: 4 });
    expect(s.look(), 'other addresses are of no interest here').not.toContain('Địa chỉ work');
    await save(s);
    expect(sent).toEqual([['order-address', ID, { line: '7 Hàng Bài' }, 3]]);
    expect(said, 'the other orders of this buyer keep the wrong one').toEqual([expect.stringContaining('Đơn khác của khách đã có địa chỉ cũ thì vẫn giữ như cũ')]);
    expect(formOn(s)).toBeUndefined();
    expect(ids(s.look())).not.toContain('address-saved');
    expect(ids(s.show({ order: order({ version: 4 }) }))).toContain('address-saved');

    const only = section();
    await only.press('Địa chỉ này bị sai, sửa lại');
    await save(only);
    expect(said[1], 'the buyer has no other order').toBe('Đã lưu địa chỉ.');
  });

  it('refused: the form stays open, and nothing is said to be saved', async () => {
    api.refuses = true;
    const s = section();
    await s.press('Địa chỉ này bị sai, sửa lại');
    await save(s);
    s.show({ order: order({ version: 4 }) });
    expect(formOn(s)).toBeDefined();
    expect(ids(s.look())).not.toContain('address-saved');
  });

  it('elsewhere: one press for an address that the buyer has, or a form for a new one, which closes again', async () => {
    const s = section();
    expect(await s.press('Giao đơn này tới nơi khác')).toMatch(/Địa chỉ khác của khách:.*Địa chỉ work/);
    expect(s.look(), 'the order goes there already').not.toContain('Địa chỉ home');
    expect(formOn(s)!.props.corrects).toBeUndefined();
    await s.press('Giao tới đây');
    expect(sent).toEqual([['edit-order', ID, { addressId: 'work' }, 3]]);
    expect(said).toEqual(['Đã lưu địa chỉ.']);
    await s.press('Giao đơn này tới nơi khác');
    formOn(s)!.props.onClose!();
    expect(formOn(s)).toBeUndefined();
  });

  it('neither the address of the order, as it is with the buyer now, nor one that is written just like it: the same once more would end approvals for nothing', async () => {
    const s = section({ stored: [stored('home', { line: '7 Hàng Bài' }), stored('work'), stored('home', { id: 'twin', text: 'Địa chỉ twin' })] });
    const shown = await s.press('Giao đơn này tới nơi khác');
    expect([...shown.matchAll(/aria-label="Giao tới (.*?)"/g)].map((m) => m[1])).toEqual(['Địa chỉ work']);
  });

  it('meanwhile somebody else corrects the same address: the form begins anew with theirs; or they send the order elsewhere: there is nothing to correct any more', async () => {
    const s = section();
    await s.press('Địa chỉ này bị sai, sửa lại');
    const before = formOn(s)!.key;
    s.show({ order: order({ version: 4 }) });
    expect(formOn(s)!.key, 'only the order has changed').toBe(before);
    s.show({ stored: [stored('home', { version: 5 }), stored('work')] });
    expect(formOn(s)!.key).not.toBe(before);
    s.show({ order: order({ version: 5, shipTo: { ...HOME, addressId: 'work' } }) });
    expect(formOn(s)).toBeUndefined();
  });

  it('the same address once more is nothing to save, unless it becomes that of the later orders', async () => {
    const saved: unknown[] = [];
    const form = onStage(AddressForm, { order: order(), buyer: 'Lan', corrects: undefined, offersDefault: true, provinces: [], busy: false, wrongPhone: false, onSave: (body) => saved.push(body), onClose: undefined });
    const typing = (change: object) => (form.parts().find((e) => e.type === AddressFields)!.props as unknown as { onChange: (change: object) => void }).onChange(change);
    typing({ recipientName: 'Lan', phone: '+84 912 345 678', provinceCode: '01', wardCode: '00004' });
    expect(form.look()).toContain('Còn thiếu: số nhà, tên đường.');
    typing({ line: '5 Hàng Bài' });
    expect(form.look()).toContain('Đơn đang giao tới đúng địa chỉ này.');
    await form.submit();
    expect(saved).toEqual([]);
    expect(await form.tick(true)).not.toContain('Đơn đang giao tới đúng địa chỉ này.');
    await form.submit();
    expect(saved).toEqual([{ recipientName: 'Lan', phone: '+84 912 345 678', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài', isDefault: true, corrects: null }]);
  });
});

describe('ORD-W8 the fields of an address, while somebody types', () => {
  const provinces = [{ code: '01', fullName: 'Thành phố Hà Nội' }, { code: '79', fullName: 'Thành phố Hồ Chí Minh' }];
  const value = { recipientName: '', phone: '', provinceCode: '01', wardCode: '', line: '' };
  /** The fields with the answers of the lists of wards, in the order in which they are asked for. */
  function fields(answers: (() => Promise<Response>)[], more: Partial<typeof value> = {}) {
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string) => (asked.push(url), answers.shift()!()));
    const changes: unknown[] = [];
    const s = onStage(AddressFields, { id: 'a', value: { ...value, ...more }, provinces, onChange: (change) => changes.push(change) });
    const place = (n: number) => {
      const e = s.parts().filter((part) => 'places' in part.props)[n]!;
      return e.props as unknown as { places: typeof provinces | null; onChange: (code: string) => void };
    };
    return { s, asked, changes, place };
  }
  const list = (...names: string[]) => () => Promise.resolve(Response.json({ items: names.map((fullName) => ({ code: fullName, fullName })) }));
  const later = () => new Promise((done) => setTimeout(done, 20));

  it('the wards of the province come from the server; another province takes the ward away', async () => {
    const { s, asked, changes, place } = fields([list('Phường Ba Đình'), list('Phường Sài Gòn')]);
    s.look();
    expect(place(1).places, 'on their way').toBeNull();
    await later();
    expect(place(1).places).toHaveLength(1);
    place(0).onChange('79');
    expect(changes).toEqual([{ provinceCode: '79', wardCode: '' }]);
    s.show({ value: { ...value, provinceCode: '79' } });
    expect(place(1).places, 'never those of the other province').toBeNull();
    await later();
    expect(place(1).places![0]!.fullName).toBe('Phường Sài Gòn');
    expect(asked).toEqual(['/bff/wards?province=01', '/bff/wards?province=79']);
  });

  it('an answer for a province that was left meanwhile does not count', async () => {
    let answered: (r: Response) => void = () => undefined;
    const { s, place } = fields([() => new Promise((resolve) => (answered = resolve)), list('Phường Sài Gòn')]);
    s.look();
    s.show({ value: { ...value, provinceCode: '79' } });
    await later();
    answered(Response.json({ items: [] }));
    await later();
    expect(place(1).places).toHaveLength(1);
  });

  it('a list that did not come can be asked for again', async () => {
    const { s, asked, place } = fields([() => Promise.reject(new TypeError('lost')), list('Phường Ba Đình')]);
    s.look();
    await later();
    expect(s.look()).toContain('Chưa tải được danh sách phường, xã.');
    await s.press('Tải lại danh sách');
    await later();
    expect(s.look()).not.toContain('Chưa tải được');
    expect([place(1).places!.length, asked.length]).toEqual([1, 2]);
  });

  it('the box above a list chooses what it leaves, and takes the choice back; whoever chooses in the list empties the box', async () => {
    const { s } = fields([list('Phường Ba Đình')]);
    const [first] = s.parts().filter((e) => 'places' in e.props);
    const chosen: string[] = [];
    const box = onStage(first!.type as (props: { value: string }) => null, { ...first!.props, value: '01', onChange: (code: string) => (chosen.push(code), box.show({ value: code })) });
    box.look();
    expect(chosen, 'an empty box chooses nothing').toEqual([]);
    expect(await box.type('a-provinceCode-find', 'hcm')).toMatch(/Đã chọn Thành phố Hồ Chí Minh\..*<option value="79" selected="">/);
    expect(await box.type('a-provinceCode-find', 'thanh'), 'two are left').toMatch(/<option value="" selected="">Chọn</);
    expect(chosen).toEqual(['79', '']);
    expect(await box.type('a-provinceCode', '01')).toMatch(/<input id="a-provinceCode-find"[^>]* value="".*<option value="01" selected="">/);
    expect(chosen).toEqual(['79', '', '01']);
  });
});

describe('ORD-W8 the other forms, while somebody works on them', () => {
  it('the warning about approved orders: the forms open when somebody goes on, and never close again', async () => {
    const some = undoesText({ next: 'BY_ITSELF', approved: 1 });
    const s = onStage(ApprovedFirst, { undoes: some, linkToVersions: false, children: 'the forms' });
    expect(s.look()).not.toContain('the forms');
    expect(await s.press('Vẫn sửa')).toMatch(/có 1 đơn đã duyệt.*the forms$/);
    expect(s.look()).not.toContain('Vẫn sửa');
    expect(s.show({ undoes: null }), 'after the first change there is nothing left to undo').toBe('the forms');
    expect(s.show({ undoes: some }), 'approved again while they are open').toMatch(/đã duyệt.*the forms$/);
  });

  it('fee, discount and note: what is typed goes out; what somebody else has changed meanwhile is shown instead of the typed one, and only there', async () => {
    const s = onStage(DeliveryForm, { order: order() });
    await s.type('delivery-shippingFee', '25.0');
    expect(await s.type('delivery-notes', 'Giao tối')).toMatch(/Số tiền phải là số đồng tròn.*disabled="">Lưu phí/);
    await s.submit();
    expect(sent).toEqual([]);
    await s.type('delivery-shippingFee', '25.000');
    await s.submit();
    expect(sent).toEqual([['edit-order', ID, { notes: 'Giao tối', shippingFee: '25000' }, 3]]);
    expect(s.show({ order: order({ version: 4, shippingFee: '40000' }) })).toMatch(/value="40000".*>Giao tối<\/textarea>/);
    expect(s.show({ order: order({ version: 5, shippingFee: '30000' }) }), 'what was typed does not come back').toMatch(/value="30000"/);
  });

  /** One line of the goods as a component of its own. */
  function line(o: EditedOrder, id: string) {
    const [made] = madeBy(GoodsSection, { order: o, goods: [] }).filter((e) => (e.props as { line?: { id: string } }).line?.id === id);
    let removed = 0;
    return { s: onStage(made!.type as (props: object) => null, { ...made!.props, onRemoved: () => (removed += 1) }), removed: () => removed };
  }

  it('a line: another quantity, one more try for the stock, and its removal, each in the version that the page shows', async () => {
    const { s, removed } = line(order({ items: [{ ...LINE, status: 'WAITLISTED' }, order().items[1]!] }), 'line-1');
    expect(await s.type('quantity-line-1', '0')).toMatch(/Số lượng phải là số nguyên từ 1\..*disabled="">Lưu dòng này/);
    await s.submit();
    await s.type('quantity-line-1', '3');
    await s.submit();
    await s.press('Thử lấy hàng lại');
    const ask = () => s.parts().find((e) => e.props.onYes)!.props.onYes!();
    api.refuses = true;
    ask();
    await s.press('Thử lấy hàng lại');
    expect(removed(), 'refused').toBe(0);
    api.refuses = false;
    ask();
    await s.press('Thử lấy hàng lại');
    expect(removed()).toBe(1);
    const again = ['set-line', 'line-1', { quantity: 2 }, 3];
    const gone = ['remove-line', 'line-1', {}, 3];
    expect(sent).toEqual([['set-line', 'line-1', { quantity: 3 }, 3], again, gone, again, gone, again]);
  });

  it('after a line was removed the page says so, though its form is gone', () => {
    const s = onStage(GoodsSection, { order: order(), goods: [] });
    const [, hat] = s.parts().filter((e) => 'onRemoved' in e.props) as unknown as { props: { onRemoved: () => void } }[];
    hat!.props.onRemoved();
    expect(s.show({ order: order({ items: [LINE] }) })).toContain('Đã bỏ Mũ (MU) khỏi đơn.');
  });
});

describe('ORD-W8 more goods for an order', () => {
  const goods = (variantId: string, more: Partial<SellableGoods> = {}): SellableGoods => ({ variantId, liveCodes: [variantId.toUpperCase()], productName: `Hàng ${variantId}`, sku: variantId, attributes: {}, price: '100000', stock: 5, ...more });
  /** The form with what the searches find, one after the other. */
  function add(answers: (FoundGoods | 'lost' | Promise<Response>)[], status = 'DRAFT') {
    const asked: string[] = [];
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      const answer = answers.shift()!;
      return answer === 'lost' ? Promise.reject(new TypeError('lost')) : answer instanceof Promise ? answer : Promise.resolve(Response.json(answer));
    });
    const s = onStage<Parameters<typeof AddLine>[0]>(AddLine, { order: { id: ID, status, version: 3 }, goods: [goods('v1'), goods('v2')], name: 'Thêm hàng', testId: 'add-line' });
    const search = async (q: string) => {
      (s.parts().find((e) => 'onSearch' in e.props)!.props as unknown as { onSearch: (q: string) => void }).onSearch(q);
      await new Promise((done) => setTimeout(done, 20));
      return s.look();
    };
    return { s, asked, search, said: () => (s.parts().find((e) => 'onSearch' in e.props)!.props as unknown as { said: string }).said };
  }

  it('what is chosen goes out; then the form is empty again, but not after a refusal', async () => {
    const { s, asked } = add([]);
    await s.submit();
    await s.type(`add-${ID}`, 'v2');
    await s.type(`add-quantity-${ID}`, '3');
    api.refuses = true;
    expect(await s.submit()).toMatch(/<option value="v2" selected="">.* value="3"/);
    api.refuses = false;
    expect(await s.submit()).toMatch(/<option value="" selected="">Chọn hàng<.* value="1"/);
    expect(sent).toEqual(Array.from({ length: 2 }, () => ['add-line', ID, { variantId: 'v2', quantity: 3 }, 3]));
    expect(asked, 'nobody has searched, so there is nothing to look up again').toEqual([]);
  });

  it('when the goods may be in the order already, the choice is gone: whoever presses once more must not add them again', async () => {
    for (const [code, stays] of [['VERSION_CONFLICT', false], ['INTERNAL_ERROR', false], [undefined, false], ['NETWORK', true], ['INSUFFICIENT_STOCK', true]] as const) {
      Object.assign(api, { refuses: true, note: null });
      const { s } = add([]);
      await s.type(`add-${ID}`, 'v2');
      await s.submit();
      api.note = { ok: false, text: 'refused', code };
      expect(s.look().includes('<option value="v2" selected="">'), code).toBe(stays);
      expect(await s.type(`add-${ID}`, 'v1'), 'what somebody chooses after that stays').toContain('<option value="v1" selected="">');
    }
    Object.assign(api, { refuses: false, note: { ok: true, text: 'done' } });
    const { s } = add([]);
    expect(await s.type(`add-${ID}`, 'v2'), 'the note of the last line stays there while somebody chooses the next one').toContain('<option value="v2" selected="">');
  });

  it('says that the livestream has more goods, as long as nobody has searched', async () => {
    const { s, search } = add([{ items: [goods('w1')], more: false }]);
    expect(s.look()).not.toContain('loại hàng đầu');
    expect(s.show({ more: true })).toContain('Đây là 2 loại hàng đầu của phiên live. Loại khác thì tìm ở ô trên.');
    expect(await search('mũ')).not.toContain('loại hàng đầu');
    const [form] = madeBy(GoodsSection, { order: order(), goods: [goods('v1')], more: true }).filter((e) => e.type === AddLine) as unknown as { props: { more?: boolean } }[];
    expect(form!.props.more).toBe(true);
  });

  it('blanks around the words are none', async () => {
    const { s } = add([]);
    const box = s.parts().find((e) => 'onSearch' in e.props)!;
    const words: string[] = [];
    const form = onStage(box.type as (props: object) => null, { ...box.props, onSearch: (q: string) => words.push(q) });
    await form.type(`find-${ID}`, '  mũ len ');
    await form.submit();
    expect(words).toEqual(['mũ len']);
  });

  it('a search takes the place of the goods of the livestream; the only one that it finds is chosen; an empty box gives those of the livestream back', async () => {
    const { s, asked, search, said: told } = add([{ items: [goods('w1')], more: false }, { items: [goods('w1'), goods('w2')], more: false }]);
    const one = await search('mũ len');
    expect(asked).toEqual([`/bff/order-goods?${new URLSearchParams({ order: ID, q: 'mũ len' }).toString()}`]);
    expect(one).toMatch(/Hàng tìm thấy.*<option value="w1" selected="">/);
    expect(one).not.toContain('Hàng v1');
    expect(told()).toBe('Thấy 1 loại hàng.');
    expect(await search('mũ'), 'two: nobody has chosen').toMatch(/<option value="" selected="">Chọn hàng<.*Hàng w1.*Hàng w2/);
    expect(await search('')).toMatch(/Hàng của phiên live.*Hàng v1/);
    expect([told(), asked.length]).toEqual(['', 2]);
    expect(s.look()).not.toContain('Hàng w1');
  });

  it('a search that found out nothing leaves everything as it is, and says so; the answer of an earlier one does not count', async () => {
    let answered: (r: Response) => void = () => undefined;
    const slow = new Promise<Response>((resolve) => (answered = resolve));
    for (const [what, answer] of [['lost', 'lost'], ['an error', Promise.resolve(Response.json({ code: 'INTERNAL_ERROR' }, { status: 500 }))]] as const) {
      const { s, search, said: told } = add([answer]);
      await s.type(`add-${ID}`, 'v2');
      expect(await search('mũ'), what).toMatch(/Hàng của phiên live.*<option value="v2" selected="">/);
      expect(told(), what).toBe('Không tìm được lúc này. Thử lại.');
    }
    const { s, search } = add([slow, { items: [goods('w2')], more: false }]);
    await search('áo');
    await search('mũ len');
    answered(Response.json({ items: [goods('w9')], more: false }));
    await new Promise((done) => setTimeout(done, 20));
    expect(s.look()).toMatch(/<option value="w2" selected="">/);
    expect(s.look()).not.toContain('w9');
  });

  it('after an attempt the same search runs once more, because the stock is another one', async () => {
    const { s, asked, search } = add([{ items: [goods('w1', { stock: 1 })], more: false }, { items: [goods('w1', { stock: 0 })], more: false }]);
    await search('mũ');
    await s.submit();
    await new Promise((done) => setTimeout(done, 20));
    expect(s.look()).toContain('hết hàng');
    expect([asked.length, asked[1]]).toEqual([2, asked[0]]);
  });

  it('more than the stock: in a draft the line waits, a confirmed order does not take it', async () => {
    for (const [status, sends] of [['DRAFT', 1], ['CONFIRMED', 0]] as const) {
      sent.length = 0;
      const { s } = add([], status);
      await s.type(`add-${ID}`, 'v1');
      expect(await s.type(`add-quantity-${ID}`, '6'), status).toContain(sends ? 'Dòng này sẽ chờ hàng' : 'không đủ cho số lượng này');
      await s.submit();
      expect(sent, status).toHaveLength(sends);
    }
  });
});
