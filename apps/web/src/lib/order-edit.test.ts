import { describe, expect, it } from 'vitest';
import { NO_ADDRESS } from './address-form';
import { writeCall } from './change-form';
import type { ShipTo } from './order-changes';
import {
  addErrorText,
  addressBody,
  checkText,
  deliveryOf,
  deliveryPatch,
  EDIT_PROBLEM_TEXT,
  editErrorText,
  editHref,
  foundGoodsText,
  linePatch,
  listedLineText,
  mayBeAdded,
  missingText,
  NEXT_TEXT,
  searchErrorText,
  type EditedOrder,
  type StoredAddress,
} from './order-edit';
import type { SellableGoods } from './review-queue';

const HOME: ShipTo = { addressId: 'a', recipientName: 'Lan', phone: '0912345678', provinceCode: '01', districtCode: null, wardCode: '00004', line: '5 Hàng Bài' };
const order = (more: Partial<EditedOrder> = {}): EditedOrder => ({
  id: 'o',
  status: 'DRAFT',
  version: 3,
  customerId: 'c',
  createdAt: '2026-12-31T03:00:00.000Z',
  warnings: [],
  shipTo: HOME,
  notes: 'Gọi trước',
  shippingFee: '30000',
  orderDiscount: '0',
  items: [],
  financial: { merchandiseTotal: '200000', netVerifiedPaid: '0', outstandingMerchandise: '200000', finalCod: '200000', paymentStatus: 'UNPAID', blocksSubmission: false },
  addressCheck: { result: 'VALID', reasons: [] },
  ...more,
});

describe('ORD-W2 what the forms of the edit page send', () => {
  it('a line: only what differs, and nothing for a number that is none', () => {
    const line = { quantity: 2, lineDiscount: '0' };
    const typed = (quantity: string, lineDiscount = '0') => linePatch(line, { quantity, lineDiscount });
    expect(typed('2')).toEqual({ problem: 'NOTHING' });
    expect(typed(' 3 ')).toEqual({ body: { quantity: 3 } });
    expect(typed('2', '20.000')).toEqual({ body: { lineDiscount: '20000' } });
    expect(typed('1', '5000 ₫')).toEqual({ body: { quantity: 1, lineDiscount: '5000' } });
    for (const quantity of ['', '0', '-1', '1.5', '2 cái', '10000']) expect(typed(quantity), quantity).toEqual({ problem: 'QUANTITY' });
    for (const discount of ['', '-1', '30.5', 'abc']) expect(typed('3', discount), discount).toEqual({ problem: 'AMOUNT' });
  });

  it('fee, discount and note: a change that says what the order says already would end approvals for nothing', () => {
    const typed = (more: object) => deliveryPatch(order(), { ...deliveryOf(order()), ...more });
    expect(typed({})).toEqual({ problem: 'NOTHING' });
    expect(typed({ notes: ' Gọi trước ', shippingFee: '30.000', orderDiscount: '00' })).toEqual({ problem: 'NOTHING' });
    expect(typed({ notes: 'Giao tối' })).toEqual({ body: { notes: 'Giao tối' } });
    expect(typed({ notes: '  ' }), 'an empty box takes the note away').toEqual({ body: { notes: null } });
    expect(typed({ shippingFee: '0', orderDiscount: '15.000' })).toEqual({ body: { shippingFee: '0', orderDiscount: '15000' } });
    expect(typed({ notes: 'Giao tối', shippingFee: '30.5' })).toEqual({ problem: 'AMOUNT' });
    const blanks = order({ notes: ' Gọi trước ' });
    expect(deliveryPatch(blanks, deliveryOf(blanks)), 'a note that was stored with blanks').toEqual({ problem: 'NOTHING' });
    expect(deliveryPatch(order({ notes: null }), { ...deliveryOf(order({ notes: null })) })).toEqual({ problem: 'NOTHING' });
    expect([EDIT_PROBLEM_TEXT.NOTHING, EDIT_PROBLEM_TEXT.AMOUNT, EDIT_PROBLEM_TEXT.QUANTITY]).toEqual(['', expect.stringContaining('30000'), expect.stringContaining('từ 1')]);
  });

  it('goes to the order, and only with the version that the page shows', () => {
    const sent = { id: '11111111-1111-4111-8111-111111111111', key: 'k', version: 7, body: { notes: null } };
    const call = { id: sent.id, body: sent.body, headers: { 'If-Match': '"7"' } };
    expect(writeCall('edit-order', sent)).toEqual({ ...call, path: '/api/v1/orders/{id}', method: 'PATCH' });
    expect(writeCall('order-address', sent)).toEqual({ ...call, path: '/api/v1/orders/{id}/address', method: 'POST' });
    for (const name of ['edit-order', 'order-address']) expect(writeCall(name, { ...sent, version: undefined }), name).toBeNull();
  });

  it('an address: a correction names the stored one in the version that the person saw', () => {
    const stored: StoredAddress = { ...HOME, id: 'a', version: 4, isDefault: true, text: 'Lan · 0912345678 · 5 Hàng Bài' };
    expect(addressBody({ ...NO_ADDRESS, line: '7 Hàng Bài' }, true, undefined)).toEqual({ ...NO_ADDRESS, line: '7 Hàng Bài', isDefault: true, corrects: null });
    expect(addressBody(NO_ADDRESS, false, stored)).toEqual({ ...NO_ADDRESS, isDefault: false, corrects: { addressId: 'a', version: 4 } });
  });
});

describe('ORD-W2 the words of the edit page and of the lists', () => {
  it('what the check says about the address: every reason of the API has words, and only some keep the order back', () => {
    const REASONS = ['PROVINCE_UNKNOWN', 'WARD_UNKNOWN', 'WARD_NOT_IN_PROVINCE', 'DATASET_UNAVAILABLE', 'LEGACY_DISTRICT_CODE', 'ADDRESS_LINE_TOO_SHORT', 'CARRIER_MAPPING_MISSING'];
    for (const reason of REASONS) expect(checkText(order({ addressCheck: { result: 'NEEDS_REVIEW', reasons: [reason] } }))!.text, reason).not.toContain(reason);
    expect(checkText(order())).toBeNull();
    expect(checkText(order({ shipTo: null, addressCheck: { result: 'INVALID', reasons: ['ADDRESS_MISSING'] } }))).toEqual({ blocks: true, text: 'Đơn chưa có địa chỉ nên chưa gửi được.' });
    expect(checkText(order({ addressCheck: { result: 'INVALID', reasons: ['WARD_NOT_IN_PROVINCE'] } }))).toMatchObject({ blocks: true, text: expect.stringContaining('Không duyệt được') as string });
    expect(checkText(order({ addressCheck: { result: 'NEEDS_REVIEW', reasons: ['ADDRESS_LINE_TOO_SHORT', 'NEW_ONE'] } }))).toMatchObject({ blocks: false, text: expect.stringContaining('quá ngắn; NEW_ONE.') as string });
  });

  it('what an order still lacks; a remark about the address is nothing that it lacks', () => {
    expect(missingText(order())).toBeNull();
    expect(missingText(order({ addressCheck: { result: 'NEEDS_REVIEW', reasons: ['ADDRESS_LINE_TOO_SHORT'] } }))).toBeNull();
    expect(missingText(order({ addressCheck: { result: 'INVALID', reasons: ['WARD_UNKNOWN'] } }))).toBe('Địa chỉ không giao được');
    const none = order({ shipTo: null, warnings: ['STOCK_SHORTAGE', 'ADDRESS_MISSING'], addressCheck: { result: 'INVALID', reasons: ['ADDRESS_MISSING'] } });
    expect(missingText(none), 'said once').toBe('Có món chờ hàng · Thiếu địa chỉ');
    expect(missingText(order({ financial: { ...order().financial, blocksSubmission: true } }))).toBe('Đang bị chặn gửi hãng vì thanh toán');
  });

  it('how an order that lacks nothing goes on, a line in the lists, and what a search for goods has found', () => {
    expect(Object.keys(NEXT_TEXT)).toEqual(['AT_THE_END', 'BY_ITSELF', 'ON_REQUEST', 'BEING_SENT', 'NEVER']);
    const line = { productName: 'Áo', sku: 'AO-M', quantity: 2, status: 'WAITLISTED', liveCodes: ['A1', 'B8'] };
    expect(listedLineText(line)).toBe('A1, B8 · Áo (AO-M) × 2 · Chờ hàng');
    expect(listedLineText({ ...line, liveCodes: [], status: 'ACTIVE' })).toBe('Áo (AO-M) × 2');
    const goods = (count: number) => Array.from({ length: count }, () => ({}) as SellableGoods);
    expect([null, { items: goods(0), more: false }, { items: goods(3), more: false }, { items: goods(50), more: true }].map(foundGoodsText)).toEqual([
      'Không tìm được lúc này. Thử lại.',
      'Không thấy hàng nào đang bán.',
      'Thấy 3 loại hàng.',
      'Có hơn 50 loại hàng. Gõ thêm chữ để thu hẹp.',
    ]);
    expect(editHref('x')).toBe('/app/order-edit?id=x');
  });

  it('every refusal of these writes has words. The page has loaded anew by then, so none of the usual ones asks for that, and none speaks of what only another form has', () => {
    const usual = ['VERSION_CONFLICT', 'ADDRESS_CHANGED', 'ADDRESS_NOT_USABLE', 'ORDER_LOCKED_AFTER_SUBMISSION', 'ORDER_CANCELLED', 'CUSTOMER_ERASED', 'ITEM_REMOVED', 'VARIANT_NOT_SELLABLE', 'INSUFFICIENT_STOCK', 'LINE_DISCOUNT_TOO_LARGE', 'FINANCIAL_INPUT_INVALID', 'INVALID_PHONE', 'VALIDATION_FAILED', 'FORBIDDEN', 'UNAUTHENTICATED', 'NETWORK'];
    for (const code of usual) {
      expect(editErrorText(code, 409), code).not.toMatch(/\(|Tải lại trang|trả lại|không bớt được/);
    }
    expect(editErrorText('NETWORK', 0), 'nothing was loaded anew, and pressing again is safe').toMatch(/chưa rõ đã lưu chưa.*vẫn còn.*bấm lần nữa/);
    expect(editErrorText('NOT_FOUND', 404)).toBe('Không tìm thấy. Tải lại trang.');
    expect([editErrorText('SOMETHING_NEW', 409), editErrorText(undefined, 502)]).toEqual(['Không thực hiện được (SOMETHING_NEW).', 'Không thực hiện được (502).']);
    expect([undefined, 'VERSION_CONFLICT', 'INTERNAL_ERROR', 'NETWORK', 'INSUFFICIENT_STOCK'].map(mayBeAdded)).toEqual([true, true, true, false, false]);
    expect(addErrorText('VERSION_CONFLICT', 412), 'pressing once more could add the goods twice').toMatch(/đã vào đơn.*chưa có thì chọn lại/);
    expect(addErrorText('NETWORK', 0)).toBe(editErrorText('NETWORK', 0));
    expect(searchErrorText('INVALID_PHONE', 400), 'the box takes a name, too').toContain('Hoặc gõ tên khách');
    expect(searchErrorText('NETWORK', 0), 'a search writes nothing').toBe('Không nhận được phản hồi. Thử lại.');
    expect(searchErrorText('FORBIDDEN', 403)).toBe('Bạn không có quyền làm việc này.');
  });
});
