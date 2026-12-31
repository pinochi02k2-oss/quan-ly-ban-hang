/** Display labels for orders and order holds (11.B). Presentation only: every rule lives in the API. */
export const ORDER_STATUS_LABEL: Readonly<Record<string, string>> = {
  DRAFT: 'Nháp',
  CONFIRMED: 'Đã xác nhận',
  CANCELLED: 'Đã huỷ',
};

/** What an order lacks. */
export const ORDER_WARNING_LABEL: Readonly<Record<string, string>> = { STOCK_SHORTAGE: 'Thiếu tồn kho', ADDRESS_MISSING: 'Thiếu địa chỉ', NO_ITEMS: 'Đơn không có dòng hàng' };

/** A line that counts for the order needs no word. */
export const LINE_STATUS_LABEL: Readonly<Record<string, string>> = { WAITLISTED: 'Chờ hàng', REMOVED: 'Đã bỏ khỏi đơn' };

export const HOLD_STATE_LABEL: Readonly<Record<string, string>> = {
  OPEN: 'Đang giữ đơn',
  RESOLVED: 'Đã giải quyết',
};

export const HOLD_EVENT_LABEL: Readonly<Record<string, string>> = {
  OPENED: 'Mở hold',
  REOPENED: 'Mở lại hold',
  EVIDENCE_ADDED: 'Bổ sung bằng chứng',
  RESOLVED: 'Giải quyết hold',
};

/** One line for the state of a hold, for example "Đang giữ đơn · ca 2". */
export function holdSummary(state: string, caseNo: number): string {
  return `${HOLD_STATE_LABEL[state] ?? state} · ca ${caseNo}`;
}

/** A short, readable form of an id for a table; the full id stays in the link and the title. */
export const shortId = (id: string): string => id.slice(0, 8);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Both ids must be UUIDs; the BFF route checks them again. */
export const isUuid = (s: string | null | undefined): s is string => typeof s === 'string' && UUID.test(s);

/** The BFF link that downloads the evidence file of one hold event (the API checks the permission and audits each read). */
export function holdEvidenceHref(orderId: string, eventId: string): string {
  return `/bff/hold-evidence?${new URLSearchParams({ order: orderId, event: eventId }).toString()}`;
}
