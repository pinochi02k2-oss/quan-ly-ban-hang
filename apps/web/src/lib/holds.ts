import { label } from './format';

/** Display labels for orders and order holds (11.B). Presentation only: every rule lives in the API. */
export const ORDER_STATUS_LABEL: Readonly<Record<string, string>> = {
  DRAFT: 'Nháp',
  CONFIRMED: 'Đã xác nhận',
  CANCELLED: 'Đã huỷ',
};

const ORDER_WARNING_LABEL: Readonly<Record<string, string>> = { STOCK_SHORTAGE: 'Có món chờ hàng', ADDRESS_MISSING: 'Thiếu địa chỉ', NO_ITEMS: 'Chưa có món nào' };
/** What an order lacks. An order whose goods all wait for stock has goods, though none that count for it yet. */
export const warningTexts = (warnings: readonly string[]): string[] => warnings.filter((w) => w !== 'NO_ITEMS' || !warnings.includes('STOCK_SHORTAGE')).map((w) => label(ORDER_WARNING_LABEL, w));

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
/** The code of an order as it stands in the files, on the parcel and in the text of a bank transfer (`orderRef` in the API). */
export const orderCode = (id: string): string => id.replaceAll('-', '').slice(0, 10).toUpperCase();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Both ids must be UUIDs; the BFF route checks them again. */
export const isUuid = (s: string | null | undefined): s is string => typeof s === 'string' && UUID.test(s);

/** The BFF link that downloads the evidence file of one hold event (the API checks the permission and audits each read). */
export function holdEvidenceHref(orderId: string, eventId: string): string {
  return `/bff/hold-evidence?${new URLSearchParams({ order: orderId, event: eventId }).toString()}`;
}
