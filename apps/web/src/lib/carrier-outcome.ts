import { CONTACT_DATA_ERROR_TEXT } from './contact-data';
import { HOLD_RESOLUTION_ERROR_TEXT } from './hold-resolution';

/** The manual rows of a carrier result a person can work on (ADR-016 O-13). */
export const MANUAL_RESULT_STATUSES: readonly string[] = ['MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING'];
export const isManualResult = (status: string): boolean => MANUAL_RESULT_STATUSES.includes(status);

export const CARRIER_OUTCOME_LABEL: Readonly<Record<string, string>> = {
  FOUND: 'Hãng đã nhận đơn (có vận đơn)',
  CONFIRMED_ABSENT: 'Hãng không có đơn này',
};
export const CARRIER_OUTCOMES: readonly string[] = Object.keys(CARRIER_OUTCOME_LABEL);

/** Decimal string in đồng, as the API takes it: no sign, no leading zero, at most 19 digits. */
export const isCodAmount = (s: string): boolean => /^(0|[1-9]\d{0,18})$/.test(s);

export type OutcomeInput = { outcome: string; waybill: string; codAccepted: string };

/** FOUND needs the carrier's waybill and COD; CONFIRMED_ABSENT has neither. Returns an API-style code, or null when the input is fine. */
export function outcomeInputError(i: OutcomeInput): string | null {
  if (!CARRIER_OUTCOMES.includes(i.outcome)) return 'VALIDATION_FAILED';
  const waybill = i.waybill.trim();
  if (i.outcome === 'FOUND') return waybill.length > 0 && waybill.length <= 60 && isCodAmount(i.codAccepted) ? null : 'FOUND_NEEDS_WAYBILL_AND_COD';
  return waybill.length === 0 && i.codAccepted === '' ? null : 'ABSENT_HAS_NO_WAYBILL';
}

export const CARRIER_OUTCOME_ERROR_TEXT: Readonly<Record<string, string>> = {
  ...HOLD_RESOLUTION_ERROR_TEXT,
  ...CONTACT_DATA_ERROR_TEXT,
  RESOLVER_ROLE_MISSING: 'Bạn chưa giữ vai trò giải quyết kết quả của hãng.',
  RESOLVER_NOT_ELIGIBLE: 'Bạn không đủ điều kiện giải quyết dòng này.',
  SEPARATION_OF_DUTIES: 'Người đã tạo, yêu cầu đối soát hoặc gửi đơn này sang hãng không được tự giải quyết.',
  OPERATOR_NOT_ALLOWED: 'Nhân viên Trung tâm vận hành không được mở hay giải quyết đối soát.',
  ROLE_CONFLICT: 'Vai trò của bạn đang xung đột với việc giải quyết này.',
  NO_ELIGIBLE_RESOLVER: 'Shop chưa có người nào đủ điều kiện giải quyết dòng này.',
  VALIDATION_FAILED: 'Thiếu thông tin: cần kết quả, lý do, mã 6 số và tệp bằng chứng (hoặc lý do của yêu cầu).',
  NETWORK: 'Không nhận được phản hồi. Tải lại trang để xem kết quả đã được ghi chưa trước khi thử lại.',
  IDEMPOTENCY_CONFLICT: 'Yêu cầu trước có thể đã được xử lý. Tải lại trang để xem trạng thái dòng này.',
  RESULT_NOT_RESOLVABLE: 'Dòng kết quả này không còn ở trạng thái cần đối soát.',
  REQUEST_ALREADY_OPEN: 'Đã có một yêu cầu đối soát đang mở cho dòng này.',
  REQUEST_NOT_OPEN: 'Yêu cầu đối soát không còn mở.',
  ABSENCE_EVIDENCE_INSUFFICIENT: 'Chưa đủ căn cứ xác nhận hãng không có đơn (cần tra cứu hãng đã xác minh).',
  WAYBILL_IN_USE: 'Vận đơn này đã được dùng cho một đơn khác.',
  FOUND_NEEDS_WAYBILL_AND_COD: 'Khi hãng đã nhận đơn, cần nhập vận đơn và số COD hãng nhận (số nguyên đồng).',
  ABSENT_HAS_NO_WAYBILL: 'Khi hãng không có đơn thì không nhập vận đơn hay COD.',
};

export const carrierOutcomeErrorText = (code: string | undefined, status: number): string =>
  CARRIER_OUTCOME_ERROR_TEXT[code ?? ''] ?? (status === 429 ? CARRIER_OUTCOME_ERROR_TEXT.RATE_LIMITED! : `Không thực hiện được (${code ?? status}).`);
