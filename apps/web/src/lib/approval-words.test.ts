import { describe, expect, it } from 'vitest';
import { approvalErrorText, exceptionsText, isOldVersion, reasonText, withoutAddressText } from './approval-words';

describe('ORD-W3 the table of an export version says in words what the API says in codes', () => {
  it('every code that an order can have there', () => {
    const CODES = ['ALREADY_SUBMITTED', 'ADDRESS_INVALID', 'ADDRESS_NEEDS_REVIEW', 'PAYMENT_REVIEW_REQUIRED', 'REFUND_PENDING', 'DEPOSIT_REQUIRED_MISSING', 'STOCK_CONFLICT', 'NO_ITEMS', 'ZERO_VALUE_ORDER', 'DUPLICATE_ORDER_SUSPECTED', 'BLOCKS_SUBMISSION'];
    for (const code of CODES) expect(exceptionsText([code]), code).not.toContain(code);
    expect(exceptionsText(['ADDRESS_INVALID', 'NEW_ONE'])).toBe('Thiếu địa chỉ, hoặc địa chỉ không giao được · NEW_ONE');
    expect(exceptionsText([])).toBe('');
  });

  it('why an order was not approved: codes in words, and the words of a person as they are', () => {
    expect(reasonText('NOT_ELIGIBLE: ADDRESS_INVALID, STOCK_CONFLICT')).toBe('Thiếu địa chỉ, hoặc địa chỉ không giao được · Có món đang chờ hàng');
    expect(reasonText('NOT_SELECTED')).toBe('Không được chọn');
    expect(reasonText('Sai giá, làm lại')).toBe('Sai giá, làm lại');
  });

  it('how many orders wait for an address', () => {
    const items = [['ADDRESS_INVALID', 'STOCK_CONFLICT'], ['STOCK_CONFLICT'], ['ADDRESS_INVALID'], ['ADDRESS_NEEDS_REVIEW'], []].map((exceptionCodes) => ({ exceptionCodes }));
    expect(withoutAddressText(items, true)).toMatch(/^Còn 2 đơn thiếu địa chỉ.*Duyệt bây giờ thì các đơn này chưa được gửi\..*nhập được địa chỉ\.$/);
    expect(withoutAddressText(items, false), 'whoever cannot approve').not.toContain('Duyệt bây giờ');
    expect(withoutAddressText(items.slice(3), true)).toBeNull();
  });

  it('what a refusal says, which ones mean that the page shows an old version, and what a lost answer leaves open', () => {
    expect(['STALE_VERSION', 'VERSION_NOT_CURRENT', 'SOD_VIOLATION', undefined].map(isOldVersion)).toEqual([true, true, false, false]);
    expect([approvalErrorText('SOD_VIOLATION', 403), approvalErrorText('SOMETHING_NEW', 409), approvalErrorText(undefined, 502)]).toEqual([expect.stringContaining('tách biệt nhiệm vụ'), 'Không duyệt được (SOMETHING_NEW).', 'Không duyệt được (502).']);
    for (const code of ['STALE_VERSION', 'VERSION_NOT_CURRENT', 'ITEM_NOT_ELIGIBLE', 'FILES_MISSING', 'NOTHING_TO_APPROVE', 'FORBIDDEN', 'CONTACT_DATA_IN_NOTE']) expect(approvalErrorText(code, 409), code).not.toContain('(');
    expect(approvalErrorText('NETWORK', 0)).toMatch(/Tải lại trang để xem đã ghi quyết định chưa/);
  });
});
