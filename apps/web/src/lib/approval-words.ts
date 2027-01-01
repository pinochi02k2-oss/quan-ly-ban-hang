import { CONTACT_DATA_ERROR_TEXT } from './contact-data';
import { label } from './format';
import { WHO_ENTERS_ADDRESSES } from './order-edit';

/** The words of the table of an export version. Which order can be approved, and why not, is the API's answer in codes. */
const EXCEPTION_LABEL: Readonly<Record<string, string>> = {
  ALREADY_SUBMITTED: 'Đã gửi hãng rồi',
  ADDRESS_INVALID: 'Thiếu địa chỉ, hoặc địa chỉ không giao được',
  ADDRESS_NEEDS_REVIEW: 'Nên xem lại địa chỉ',
  PAYMENT_REVIEW_REQUIRED: 'Cần xem lại thanh toán',
  REFUND_PENDING: 'Đang chờ hoàn tiền',
  DEPOSIT_REQUIRED_MISSING: 'Chưa có tiền cọc',
  STOCK_CONFLICT: 'Có món đang chờ hàng',
  NO_ITEMS: 'Không có món nào để gửi',
  DUPLICATE_ORDER_SUSPECTED: 'Có thể là đơn trùng',
  BLOCKS_SUBMISSION: 'Bị chặn gửi vì thanh toán',
  ZERO_VALUE_ORDER: 'Đơn 0 đồng',
};
export const exceptionsText = (codes: readonly string[]): string => codes.map((c) => label(EXCEPTION_LABEL, c)).join(' · ');

/** Why an order was not approved: what a person has written, or codes. */
export function reasonText(reason: string): string {
  if (reason === 'NOT_SELECTED') return 'Không được chọn';
  const codes = /^NOT_ELIGIBLE: (.+)$/.exec(reason)?.[1];
  return codes ? exceptionsText(codes.split(', ')) : reason;
}

export function withoutAddressText(items: readonly { exceptionCodes: readonly string[] }[], canDecide: boolean): string | null {
  const count = items.filter((i) => i.exceptionCodes.includes('ADDRESS_INVALID')).length;
  if (count === 0) return null;
  return [`Còn ${count} đơn thiếu địa chỉ, hoặc có địa chỉ không giao được: bấm vào mã đơn để mở.`, ...(canDecide ? ['Duyệt bây giờ thì các đơn này chưa được gửi.'] : []), WHO_ENTERS_ADDRESSES].join(' ');
}

const ERROR_TEXT: Readonly<Record<string, string>> = {
  STALE_VERSION: 'Có đơn đã thay đổi sau khi phiên bản này được tạo, nên phải duyệt phiên bản mới. Hệ thống đang tạo: nếu trang vẫn hiện phiên bản cũ thì đợi ít giây rồi tải lại.',
  VERSION_NOT_CURRENT: 'Phiên bản vừa rồi không còn chờ duyệt. Trang đã hiện phiên bản mới nhất: xem lại rồi hãy duyệt.',
  SOD_VIOLATION: 'Bạn đã tạo phiên bản này nên không thể tự duyệt (tách biệt nhiệm vụ).',
  ITEM_NOT_ELIGIBLE: 'Có đơn không đủ điều kiện duyệt.',
  FILES_MISSING: 'File A/B của phiên bản chưa sẵn sàng.',
  NOTHING_TO_APPROVE: 'Không có đơn nào để duyệt.',
  FORBIDDEN: 'Bạn không có quyền duyệt.',
  NETWORK: 'Không nhận được phản hồi. Tải lại trang để xem đã ghi quyết định chưa, rồi mới bấm lần nữa.',
  ...CONTACT_DATA_ERROR_TEXT,
};
export const approvalErrorText = (code: string | undefined, status: number): string => ERROR_TEXT[code ?? ''] ?? `Không duyệt được (${code ?? status}).`;
/** The page shows a version that nobody can decide about any more. */
export const isOldVersion = (code: string | undefined): boolean => code === 'STALE_VERSION' || code === 'VERSION_NOT_CURRENT';

