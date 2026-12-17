/** The "report a late waybill" form (ADR-016 amendment of 2026-12-12, H-1). Input checks and messages only: the API decides everything. */
export const LATE_REPORT_LIMITS = { carrier: 30, waybill: 60, reason: 500 } as const;

export type LateReportInput = { carrierCode: string; waybill: string; reason: string };

/** The API trims all three and needs each between 1 and its limit. */
export function lateReportError(i: LateReportInput): 'VALIDATION_FAILED' | null {
  const ok = (s: string, max: number) => s.trim().length >= 1 && s.trim().length <= max;
  return ok(i.carrierCode, LATE_REPORT_LIMITS.carrier) && ok(i.waybill, LATE_REPORT_LIMITS.waybill) && ok(i.reason, LATE_REPORT_LIMITS.reason) ? null : 'VALIDATION_FAILED';
}

export interface LateReportResult {
  holdId: string;
  caseNo: number;
  event: string;
  inFlight: { resultId: string; status: string; waybill: string | null; carrierCode: string }[];
}

export const LATE_REPORT_EVENT_TEXT: Readonly<Record<string, string>> = {
  OPENED: 'Đã mở hold cho đơn này.',
  REOPENED: 'Đã mở lại hold cho đơn này.',
  EVIDENCE_ADDED: 'Đã bổ sung thông tin vào hold đang mở.',
};

/** What the person reads after a report: what happened, and how many live carrier rows (a duplicate risk) the API found. */
export function lateReportSummary(r: LateReportResult): string {
  const base = LATE_REPORT_EVENT_TEXT[r.event] ?? 'Đã ghi báo cáo.';
  const risk = r.inFlight.length > 0 ? ` Có ${r.inFlight.length} dòng gửi hãng chưa chốt của đơn này, cần người giải quyết kiểm tra trùng vận đơn.` : '';
  return `${base.replace(/\.$/, '')} (ca ${r.caseNo}).${risk} Người báo hold, và người bổ sung thông tin vào hold này, không được tự giải quyết hold.`;
}

export const LATE_REPORT_ERROR_TEXT: Readonly<Record<string, string>> = {
  FORBIDDEN: 'Bạn không có quyền báo vận đơn muộn.',
  NOT_FOUND: 'Không tìm thấy đơn.',
  VALIDATION_FAILED: 'Cần nhập hãng (tối đa 30 ký tự), vận đơn (tối đa 60) và lý do (tối đa 500).',
  IDEMPOTENCY_CONFLICT: 'Yêu cầu trước có thể đã được ghi. Tải lại trang để xem hold của đơn.',
  IDEMPOTENCY_IN_PROGRESS: 'Yêu cầu trước vẫn đang xử lý. Đợi ít giây rồi tải lại trang.',
  NETWORK: 'Không nhận được phản hồi. Tải lại trang để xem hold của đơn trước khi thử lại.',
  RATE_LIMITED: 'Yêu cầu quá nhiều lần, thử lại sau ít phút.',
};

export const lateReportErrorText = (code: string | undefined, status: number): string =>
  LATE_REPORT_ERROR_TEXT[code ?? ''] ?? (status === 429 ? LATE_REPORT_ERROR_TEXT.RATE_LIMITED! : `Không thực hiện được (${code ?? status}).`);
