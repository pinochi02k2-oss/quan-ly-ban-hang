import { describe, expect, it } from 'vitest';
import { blockingRequest, changeLines, contentOf, heldContent, partLines } from './change-view';
import {
  CHANGE_ERROR_TEXT,
  changeErrorText,
  changeEvidenceHref,
  codSentLabel,
  FAILURE_LABEL,
  heldLabel,
  lockText,
  PARCEL_STATE_LABEL,
  PART_LABEL,
  PARTS,
  statusLabel,
  WAITS_FOR_LABEL,
  whatHappens,
  who,
  type OrderContent,
  type OrderOptions,
  type RequestDetail,
  type ShipTo,
} from './order-changes';
import { REQUEST_LIST_LABEL, requestListQuery } from './reconciliation-lists';

const HOME: ShipTo = { addressId: 'a', recipientName: 'Lan', phone: '+84912345678', provinceCode: '01', districtCode: null, wardCode: '00004', line: '5 Hàng Bài' };
const SHIRT = { itemId: 'i1', sku: 'AO', name: 'Áo', unitPrice: '500000' };
const HAT = { itemId: 'i2', sku: 'MU', name: 'Mũ', unitPrice: '100000' };
const BEFORE: NonNullable<RequestDetail['before']> = {
  address: HOME,
  notes: null,
  goods: [{ ...SHIRT, quantity: 3 }, { ...HAT, quantity: 1 }],
  money: { shippingFee: '30000', orderDiscount: '0', lineDiscounts: [{ itemId: 'i1', lineDiscount: '20000' }, { itemId: 'i2', lineDiscount: '0' }] },
  unknown: [],
};
const STREET = '5 Hàng Bài, Phường Hoàn Kiếm, Thành phố Hà Nội';

describe('the words and lines of the pages about changing and cancelling an order (11.E, step E4)', () => {
  it('CHG-W9 every refusal that these pages can meet has a text, and an unknown one shows its code', () => {
    const codes = [
      ...['ORDER_CANCELLED', 'VERSION_CONFLICT', 'CUSTOMER_ERASED', 'ORDER_NOT_LOCKED', 'ORDER_LOCKED_AFTER_SUBMISSION', 'ORDER_HOLD_OPEN', 'CARRIER_OUTCOME_UNKNOWN', 'CHANGE_REQUEST_OPEN', 'SHIPMENT_NOT_READY', 'CANCEL_NOT_POSSIBLE_AFTER_PICKUP', 'ORDER_HAS_PAYMENTS'],
      ...['ADDRESS_NOT_USABLE', 'CHANGE_NOT_POSSIBLE', 'CHANGE_OUTCOME_MISSING', 'PICKUP_STATEMENT_NEEDED', 'ITEM_NOT_ACTIVE', 'UNKNOWN_ITEM', 'CHANGE_CANNOT_ADD_GOODS', 'CHANGE_REMOVES_LAST_PRODUCT', 'LINE_DISCOUNT_TOO_LARGE', 'FINANCIAL_INPUT_INVALID', 'CHANGE_WITHOUT_EFFECT', 'UNDO_NOT_NEEDED', 'PART_CHANGED_AND_UNDONE', 'INSUFFICIENT_STOCK'],
      ...['CHANGE_REQUEST_NOT_OPEN', 'CHANGE_REQUEST_OUTDATED', 'NOTE_REQUIRED', 'APPROVER_ROLE_MISSING', 'APPROVER_NOT_ELIGIBLE', 'SEPARATION_OF_DUTIES', 'OPERATOR_NOT_ALLOWED'],
      ...['CHANGE_NOT_APPLIED', 'CANCELLATION_NOT_APPROVED', 'NOT_A_CHANGE', 'NOT_A_CANCELLATION', 'PART_NOT_CHANGED', 'CHANGED_AGAIN', 'NOTHING_ON_PORTAL', 'COD_ON_PORTAL_MISSING', 'COD_ON_PORTAL_DIFFERS', 'PARCEL_IS_TRACKED', 'PARCEL_NOT_ENDED', 'NO_MONEY_HELD', 'EVIDENCE_SIZE', 'EVIDENCE_TYPE_MISMATCH'],
      ...['CONTACT_DATA_IN_NOTE', 'INVALID_PHONE', 'UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION_FAILED', 'IDEMPOTENCY_CONFLICT', 'IDEMPOTENCY_IN_PROGRESS'],
    ];
    expect(codes.filter((c) => !CHANGE_ERROR_TEXT[c])).toEqual([]);
    expect(changeErrorText('SOMETHING_NEW', 409)).toBe('Không thực hiện được (SOMETHING_NEW).');
    expect(changeErrorText(undefined, 502)).toBe('Không thực hiện được (502).');
    expect(changeErrorText(undefined, 429)).toBe(CHANGE_ERROR_TEXT.RATE_LIMITED);
  });

  it('CHG-W10 every state, step, part and failure that the API names has a word; "applied" means another thing for a change than for a cancellation', () => {
    const states = ['UNKNOWN', 'SENDING_FAILED', 'NO_SHIPMENT', 'CREATED', 'PICKUP_PENDING', 'PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED', 'CANCELLED'];
    expect(Object.keys(PARCEL_STATE_LABEL).sort()).toEqual([...states].sort());
    expect(Object.keys(WAITS_FOR_LABEL)).toEqual(['DECISION', 'PORTAL', 'CARRIER', 'HOLD', 'REFUND']);
    expect(Object.keys(PART_LABEL)).toEqual(PARTS);
    expect(Object.keys(FAILURE_LABEL)).toEqual(['REFUSED', 'NOT_SUPPORTED', 'NOT_CARRIED_OUT', 'AFTER_PICKUP', 'MONEY_KEPT']);
    expect(['REQUESTED', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'APPLIED', 'FAILED'].map((s) => statusLabel('CANCEL_AFTER_SUBMISSION', s))).toEqual(['Chờ duyệt', 'Đã duyệt, đang làm', 'Không được duyệt', 'Đã rút lại', 'Đơn đã huỷ', 'Không huỷ được']);
    expect([statusLabel('CHANGE', 'APPLIED'), statusLabel('CHANGE', 'NEW')]).toEqual(['Đã đổi trong đơn', 'NEW']);
  });

  it('CHG-W11 what the parcel holds and what the order says are shown part by part in the same words', () => {
    const order: OrderContent = {
      version: 1,
      customerId: 'c',
      shipTo: HOME,
      notes: null,
      shippingFee: '30000',
      orderDiscount: '0',
      items: [
        { id: 'i1', sku: 'AO', productName: 'Áo', quantity: 3, unitPrice: '500000', lineDiscount: '20000', status: 'ACTIVE' },
        { id: 'i2', sku: 'MU', productName: 'Mũ', quantity: 1, unitPrice: '100000', lineDiscount: '0', status: 'ACTIVE' },
        { id: 'i3', sku: 'DEP', productName: 'Dép', quantity: 9, unitPrice: '1', lineDiscount: '1', status: 'REMOVED' },
      ],
    };
    const shown = { ADDRESS: ['Lan', '+84912345678', STREET], NOTES: ['Không có ghi chú'], GOODS: ['Áo (AO) × 3', 'Mũ (MU) × 1'], MONEY: ['Phí giao: 30.000 ₫', 'Giảm cả đơn: 0 ₫', 'Giảm Áo: 20.000 ₫'] };
    for (const content of [heldContent(BEFORE, false), contentOf(order)]) expect(Object.fromEntries(PARTS.map((p) => [p, partLines(p, content, STREET)]))).toEqual(shown);
    // A discount that one side does not have is shown on both.
    const [held, without] = [heldContent(BEFORE, false), contentOf({ ...order, items: order.items.map((i) => ({ ...i, lineDiscount: '0' })) })];
    expect([partLines('MONEY', held, '', without).at(-1), partLines('MONEY', without, '', held).at(-1)]).toEqual(['Giảm Áo: 20.000 ₫', 'Giảm Áo: 0 ₫']);
    expect(partLines('MONEY', without, '')).toHaveLength(2);
    expect(partLines('ADDRESS', heldContent({ ...BEFORE, address: null }, false), '')).toEqual(['Chưa có địa chỉ']);
    // The buyer was erased: "no address" and "no notes" would be wrong.
    const erased = heldContent({ ...BEFORE, address: null }, true);
    expect(PARTS.map((p) => partLines(p, erased, ''))).toEqual([['Đã xoá'], ['Đã xoá'], shown.GOODS, shown.MONEY]);
  });

  it('CHG-W12 what a request asks for is shown as steps', () => {
    const change: RequestDetail['change'] = {
      address: { ...HOME, recipientName: 'Mai' },
      notes: null,
      goods: [{ ...SHIRT, from: 3, to: 2 }, { ...HAT, from: 1, to: 0 }],
      money: { shippingFee: { from: '30000', to: '0' }, orderDiscount: { from: '0', to: '5000' }, lineDiscounts: [{ itemId: 'i1', from: '20000', to: '0' }, { itemId: 'i9', from: '1', to: '2' }] },
    };
    const of = (c: RequestDetail['change'], erased = false) => PARTS.map((p) => changeLines(p, { change: c, before: BEFORE, erased }, STREET));
    expect(of(change)).toEqual([['Mai', '+84912345678', STREET], ['Bỏ ghi chú'], ['Áo (AO): 3 → 2', 'Mũ (MU): 1 → bỏ khỏi đơn'], ['Phí giao: 30.000 ₫ → 0 ₫', 'Giảm cả đơn: 0 ₫ → 5.000 ₫', 'Giảm Áo: 20.000 ₫ → 0 ₫', 'Giảm một dòng hàng: 1 ₫ → 2 ₫']]);
    expect(of({ notes: 'Giao buổi tối' })).toEqual([[], ['Giao buổi tối'], [], []]);
    expect(of(null)).toEqual([[], [], [], []]);
    // The buyer was erased: the API leaves the two out, which does not mean that the notes were to be removed.
    const { goods } = change;
    expect(of({ goods }, true)).toEqual([['Đã xoá'], ['Đã xoá'], ['Áo (AO): 3 → 2', 'Mũ (MU): 1 → bỏ khỏi đơn'], []]);
  });

  it('CHG-W17 after a sending that failed for certain no text says that a carrier has something, or that there is work on its portal', () => {
    const options = (state: string, more: Partial<OrderOptions> = {}): OrderOptions => ({
      locked: true,
      onHold: false,
      parcel: { state, carrierCode: 'GHN', waybill: null, codSent: '1', tracked: true },
      openRequestId: null,
      versions: { next: 'ON_REQUEST', approved: 0 },
      change: { obstacle: null, parts: [] },
      cancel: { direct: false, obstacle: null },
      ...more,
    });
    const texts = (state: string) => [
      lockText(options(state)),
      codSentLabel(state),
      heldLabel(state),
      whatHappens('DECIDE_CHANGE', state),
      whatHappens('ASK_CANCELLATION', state),
      whatHappens('DECIDE_CANCELLATION', state),
    ];
    const atCarrier = (state: string) => texts(state).map((t) => /Hãng đang giữ|đã gửi hãng|có người (sửa|huỷ)/.test(t));
    expect(atCarrier('CREATED')).toEqual([true, true, true, true, true, true]);
    expect(atCarrier('SENDING_FAILED')).toEqual([false, false, false, false, false, false]);
    // A parcel that has come back or was cancelled was there, and there is nothing left to cancel.
    for (const ended of ['CANCELLED', 'RETURNED']) expect(atCarrier(ended).slice(4), ended).toEqual([false, false]);
    expect(texts('SENDING_FAILED').slice(4)).toEqual([`Chưa có gì thay đổi cho tới khi một người khác duyệt. ${texts('SENDING_FAILED')[5]}`, whatHappens('DECIDE_CANCELLATION', 'RETURNED')]);
    expect(whatHappens('CANCEL_NOW', undefined)).toBe('Đơn sẽ huỷ ngay, và hàng của đơn trở về kho.');
    expect(lockText(options('RETURNED', { cancel: { direct: true, obstacle: null } }))).toMatch(/^Hãng đã báo/);
    expect(lockText(options('CREATED', { locked: false, parcel: null, cancel: { direct: true, obstacle: null } }))).toMatch(/^Không có hãng nào/);
  });

  it('CHG-W13 the lists of requests: one of three, the first by default; anything else in the address is dropped', () => {
    const query = (p: Parameters<typeof requestListQuery>[0]) => requestListQuery(p).toString();
    expect(Object.keys(REQUEST_LIST_LABEL).map((list) => query({ list }))).toEqual(['list=to_decide', 'list=on_portal', 'list=to_finish']);
    for (const p of [{}, { list: 'all' }, { list: 'toString' }, { list: ['on_portal', 'x'] }, { cursor: 'a b', limit: '9' }]) expect(query(p)).toBe('list=to_decide');
    expect(query({ list: 'on_portal', cursor: 'abc-_1' })).toBe('list=on_portal&cursor=abc-_1');
  });

  it('CHG-W14 the reader is told from the others, a refusal leads to the request that stands in the way, and a file has its link', () => {
    const names = new Map([['u1', 'Lan'], ['u2', 'Mai']]);
    expect(['u1', 'u2', 'u3', null].map((u) => who(u, 'u1', names))).toEqual(['bạn', 'Mai', 'người khác', 'người khác']);
    expect([blockingRequest({ code: 'X', details: { changeRequestId: 'r1' } }), blockingRequest({ code: 'X', details: {} }), blockingRequest(null)]).toEqual(['r1', null, null]);
    expect(changeEvidenceHref('r1', 'o1')).toBe('/bff/change-evidence?request=r1&outcome=o1');
  });
});
