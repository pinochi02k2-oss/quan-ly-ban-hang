/**
 * The exceptions about the money of orders at a carrier (Phase 13, step 13.F). Presentation only: the API computes every COD, decides what
 * opens one and checks who may close it; this file has the words and the query.
 */
import { CONTACT_DATA_ERROR_TEXT } from './contact-data';
import { formatVnd } from './format';
import { isCursor } from './reconciliation-lists';

export interface CodException {
  id: string;
  place: 'CARRIER_ROW' | 'PARCEL';
  kind: string;
  status: 'OPEN' | 'RESOLVED';
  orderId: string;
  carrierCode: string;
  waybill: string | null;
  openedAt: string;
  liveCod: string | null;
  codSent: string;
  codAccepted: string | null;
  detail: Record<string, unknown>;
  closing: { reason: string; closedAt: string; liveCod: string | null; codSent: string | null; codAccepted: string | null; hasEvidence: boolean } | null;
}

export const COD_EXCEPTION_LABEL: Readonly<Record<string, string>> = {
  POST_SUBMISSION_FINANCIAL_CHANGE: 'Tiền thay đổi sau khi đã gửi hãng',
  CARRIER_COD_MISMATCH: 'COD của hãng khác COD đã duyệt',
  COD_REMITTANCE_DIFFERENCE: 'Tiền hãng trả khác COD của đơn',
};
export const isMoneyException = (kind: string): boolean => Object.hasOwn(COD_EXCEPTION_LABEL, kind);

export const COD_LIST_LABEL: Readonly<Record<string, string>> = { OPEN: 'Cần xử lý', RESOLVED: 'Đã đóng' };

/** The query for the exceptions: which list (`OPEN` by default) and the cursor. */
export function codListQuery(p: Record<string, string | string[] | undefined>): URLSearchParams {
  const q = new URLSearchParams({ status: typeof p.status === 'string' && Object.hasOwn(COD_LIST_LABEL, p.status) ? p.status : 'OPEN' });
  if (isCursor(p.cursor)) q.set('cursor', p.cursor);
  return q;
}

/** A COD, or that nobody knows it. */
export const codText = (amount: string | null, none: string): string => (amount === null ? none : formatVnd(amount));

/** What a remittance said, from the amounts that the API stored with the exception. */
export function remittanceText(detail: Record<string, unknown>): string | null {
  const { expectedCod, collected } = detail;
  return typeof expectedCod === 'string' && typeof collected === 'string' ? `Hãng thu ${formatVnd(collected)}, phải thu ${formatVnd(expectedCod)}` : null;
}

const ERROR_TEXT: Readonly<Record<string, string>> = {
  ...CONTACT_DATA_ERROR_TEXT,
  VALIDATION_FAILED: 'Cần cả lý do và tệp bằng chứng.',
  EVIDENCE_TYPE: 'Bằng chứng phải là ảnh PNG, JPEG hoặc tệp PDF.',
  EVIDENCE_EMPTY: 'Tệp bằng chứng rỗng.',
  EVIDENCE_SIZE: 'Tệp bằng chứng rỗng hoặc lớn hơn 2 MB.',
  EVIDENCE_TYPE_MISMATCH: 'Nội dung tệp không đúng loại. Dùng ảnh PNG, JPEG hoặc tệp PDF.',
  EXCEPTION_ALREADY_RESOLVED: 'Việc này đã được đóng rồi. Tải lại trang để xem.',
  FORBIDDEN: 'Bạn không có quyền đóng việc này.',
  NOT_FOUND: 'Không tìm thấy việc này.',
  IDEMPOTENCY_CONFLICT: 'Yêu cầu trước có thể đã được ghi. Tải lại trang để xem.',
  NETWORK: 'Không nhận được phản hồi. Bấm gửi lại: nếu lần trước đã ghi thì sẽ không ghi hai lần.',
};
export const codClosingErrorText = (code: string | undefined, status: number): string => ERROR_TEXT[code ?? ''] ?? (status === 429 ? 'Bạn thao tác quá nhanh. Đợi một chút rồi thử lại.' : `Không thực hiện được (${code ?? status}).`);

/** After 409 COD_CHANGED. `liveCod` is what the API computed in that moment. */
export const codChangedText = (liveCod: string | null): string =>
  liveCod === null
    ? 'COD của đơn vừa đổi và lúc này không tính được. Hãy xem lại đơn trước khi đóng.'
    : `COD của đơn vừa đổi, giờ là ${formatVnd(liveCod)}. Hãy kiểm tra số này trên cổng của hãng rồi gửi lại. Lý do bạn viết vẫn còn.`;
