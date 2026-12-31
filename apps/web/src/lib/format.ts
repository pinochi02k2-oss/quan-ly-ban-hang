/**
 * Display formatting only. Money arrives as a decimal string from the API and is shown as text:
 * it is never parsed into a JavaScript number, so nothing is rounded or computed in the browser.
 */
export function formatVnd(decimal: string): string {
  if (!/^-?\d+$/.test(decimal)) return decimal;
  const neg = decimal.startsWith('-');
  const digits = neg ? decimal.slice(1) : decimal;
  return `${neg ? '-' : ''}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')} ₫`;
}

export const VERSION_STATUS_LABEL: Readonly<Record<string, string>> = {
  GENERATED: 'Đã tạo',
  PENDING_APPROVAL: 'Chờ duyệt',
  APPROVED: 'Đã duyệt',
  PARTIALLY_APPROVED: 'Duyệt một phần',
  REJECTED: 'Bị từ chối',
  SUBMITTING: 'Đang gửi',
  SUBMITTED: 'Đã gửi',
  PARTIALLY_SUBMITTED: 'Gửi một phần',
  STALE: 'Lỗi thời',
  SUPERSEDED: 'Đã thay thế',
};

export const PAYMENT_STATUS_LABEL: Readonly<Record<string, string>> = {
  UNPAID: 'Chưa thanh toán',
  DEPOSIT_PENDING: 'Chờ cọc',
  PARTIALLY_PAID: 'Thanh toán một phần',
  DEPOSIT_PAID: 'Đã cọc',
  FULLY_PAID: 'Đã thanh toán đủ',
  PAYMENT_FAILED: 'Thanh toán thất bại',
  PAYMENT_REVIEW_REQUIRED: 'Cần xem xét thanh toán',
  REFUND_PENDING: 'Chờ hoàn tiền',
  PARTIALLY_REFUNDED: 'Đã hoàn một phần',
  REFUNDED: 'Đã hoàn tiền',
};

export const SHIPMENT_STATUS_LABEL: Readonly<Record<string, string>> = {
  CREATED: 'Đã tạo vận đơn',
  PICKUP_PENDING: 'Chờ lấy hàng',
  PICKED_UP: 'Đã lấy hàng',
  IN_TRANSIT: 'Đang vận chuyển',
  AT_DELIVERY_HUB: 'Tại kho giao',
  OUT_FOR_DELIVERY: 'Đang giao',
  DELIVERED: 'Đã giao',
  DELIVERY_FAILED: 'Giao thất bại',
  RETURNING: 'Đang hoàn',
  RETURNED: 'Đã hoàn',
  CANCELLED: 'Đã huỷ',
};

export const label = (map: Readonly<Record<string, string>>, code: string | null | undefined): string => (code ? (map[code] ?? code) : '—');

export const vnTime = (iso: string): string => new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

/** Fills `{name}` placeholders of an API path template (the template stays type-checked against the OpenAPI paths). */
export function fillPath<P extends string>(template: P, params: Record<string, string>): P {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = params[k];
    if (v === undefined || !/^[0-9A-Za-z_-]+$/.test(v)) throw new Error(`bad path parameter ${k}`);
    return v;
  }) as P;
}
