/** Display labels for orders and order holds (11.B). Presentation only: every rule lives in the API. */
export const ORDER_STATUS_LABEL: Readonly<Record<string, string>> = {
  DRAFT: 'Nháp',
  CONFIRMED: 'Đã xác nhận',
  CANCELLED: 'Đã huỷ',
};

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
