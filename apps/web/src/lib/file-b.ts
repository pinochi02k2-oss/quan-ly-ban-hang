/** Inputs and messages of the File B screens (ADR-016 §3.4, R-13). Input checks only: the API decides who may and what is accepted. */
export const CARRIER_CODE = /^[A-Z0-9_]{2,20}$/;
export const CSV_MAX_CHARS = 2_000_000;
/** The API takes a 3 MB JSON body; Vietnamese text takes up to 3 bytes a character, so the file is also capped in bytes. */
export const CSV_MAX_BYTES = 2_500_000;

/**
 * Whether the import form is shown. Somebody who is assigned to this shop as an operator gets none, as the API refuses them (O-36), also as a
 * member of the shop (O-39). `operatorShops` is the answer of `/ops/shops`: the shops this person is assigned to.
 */
export const mayImportResults = (permissions: readonly string[], tenantId: string, operatorShops: readonly { tenantId: string }[]): boolean =>
  permissions.includes('shipments.dispatch') && !operatorShops.some((s) => s.tenantId === tenantId);

export type CsvCheck = { ok: true } | { ok: false; code: 'CSV_EMPTY' | 'CSV_TOO_LARGE' | 'CSV_NOT_TEXT' };

/** The result file is sent as text (CSV, UTF-8, header row first). */
export function checkCsv(text: string): CsvCheck {
  if (text.trim().length === 0) return { ok: false, code: 'CSV_EMPTY' };
  if (text.length > CSV_MAX_CHARS || new TextEncoder().encode(text).length > CSV_MAX_BYTES) return { ok: false, code: 'CSV_TOO_LARGE' };
  if (text.includes('\u0000')) return { ok: false, code: 'CSV_NOT_TEXT' };
  return { ok: true };
}

export const IMPORT_OUTCOME_LABEL: Readonly<Record<string, string>> = {
  MATCHED: 'Khớp đơn',
  UNKNOWN_ORDER_REF: 'Không tìm thấy mã đơn',
  NOT_APPROVED: 'Đơn chưa được duyệt',
  ALREADY_SUBMITTED: 'Đơn đã gửi hãng',
  DUPLICATE_IN_FILE: 'Trùng trong file',
  WAYBILL_IN_USE: 'Vận đơn đã dùng',
  INVALID_ROW: 'Dòng không hợp lệ',
};

export const FILE_B_ERROR_TEXT: Readonly<Record<string, string>> = {
  STEP_UP_REQUIRED: 'Mã xác thực 6 số không đúng hoặc đã hết hạn. Nhập mã mới của ứng dụng xác thực.',
  MFA_NOT_ENROLLED: 'Tài khoản của bạn chưa bật xác thực 2 lớp (TOTP).',
  STEP_UP_QUOTA_EXCEEDED: 'Yêu cầu mã xác thực quá nhiều lần, thử lại sau ít phút.',
  RATE_LIMITED: 'Yêu cầu quá nhiều lần, thử lại sau ít phút.',
  FORBIDDEN: 'Bạn không có quyền thực hiện việc này.',
  NOT_FOUND: 'Không tìm thấy phiên bản.',
  ORDER_HOLD_OPEN: 'Có đơn trong phiên bản này đang bị hold; cần giải quyết hold trước.',
  FILE_B_START_NOT_ENABLED: 'Chức năng nộp File B chưa được bật cho hệ thống này.',
  FILE_B_NOT_ELIGIBLE: 'Bạn chưa giữ vai trò nộp File B hoặc không đủ điều kiện.',
  SEPARATION_OF_DUTIES: 'Người đã duyệt hoặc tạo phiên bản này không được tự nộp File B.',
  OPERATOR_NOT_ALLOWED: 'Nhân viên Trung tâm vận hành không được thực hiện việc này.',
  IDENTITY_UNVERIFIED: 'Shop đang có ủy quyền của Trung tâm vận hành cho việc gửi đơn, nên việc này chưa thực hiện được từ tài khoản của shop.',
  ROLE_CONFLICT: 'Vai trò của bạn đang xung đột với việc nộp File B.',
  NO_ELIGIBLE_SUBMITTER: 'Shop chưa có người nào đủ điều kiện nộp File B.',
  VALIDATION_FAILED: 'Thiếu thông tin hoặc sai định dạng (hãng, tài khoản vận chuyển, mã 6 số hoặc file).',
  STALE_VERSION: 'Dữ liệu đã thay đổi sau khi phiên bản được tạo; cần duyệt lại phiên bản mới.',
  ORDER_ALREADY_SUBMITTED: 'Có đơn trong phiên bản này đã được gửi hãng.',
  VERSION_NOT_CURRENT: 'Phiên bản này không còn là phiên bản hiện hành.',
  NOT_APPROVED: 'Phiên bản chưa được duyệt.',
  APPROVAL_INVALIDATED: 'Quyết định duyệt đã bị vô hiệu; cần duyệt lại phiên bản mới.',
  VERSION_CHANNEL_API: 'Phiên bản này đã gửi bằng kênh API, không dùng File B được.',
  VERSION_CHANNEL_NOT_FILE_B: 'Phiên bản này chưa bắt đầu nộp File B.',
  VERSION_NOT_DISPATCHABLE: 'Phiên bản này không ở trạng thái có thể gửi.',
  VERSION_NOT_IMPORTABLE: 'Phiên bản này không ở trạng thái nhận file kết quả (cần đã duyệt hoặc đang gửi).',
  SHIPPING_ACCOUNT_UNAVAILABLE: 'Tài khoản vận chuyển không khả dụng.',
  SIMULATED_DATA_TO_REAL_CARRIER: 'Dữ liệu mô phỏng không được gửi sang hãng thật.',
  CARRIER_CODE_MISMATCH: 'File kết quả là của hãng khác với hãng đã bắt đầu nộp.',
  FILE_ALREADY_IMPORTED: 'File này đã được nhập trước đó.',
  MISSING_COLUMNS: 'File thiếu cột bắt buộc (mã đơn hàng, mã vận đơn).',
  EMPTY_FILE: 'File không có dòng dữ liệu.',
  CSV_EMPTY: 'File rỗng.',
  CSV_TOO_LARGE: 'File quá lớn (tối đa 2.000.000 ký tự và 2,5 MB).',
  CSV_NOT_TEXT: 'File không phải văn bản CSV.',
  NETWORK: 'Không nhận được phản hồi. Tải lại trang để xem việc này đã được ghi chưa trước khi thử lại.',
  IDEMPOTENCY_CONFLICT: 'Yêu cầu trước có thể đã được xử lý. Tải lại trang để xem trạng thái.',
};

export const fileBErrorText = (code: string | undefined, status: number): string =>
  FILE_B_ERROR_TEXT[code ?? ''] ?? (status === 429 ? FILE_B_ERROR_TEXT.RATE_LIMITED! : `Không thực hiện được (${code ?? status}).`);

/** A cell that is not an order reference may be anything (a wrong column); only a plausible reference is shown. */
export const safeOrderRef = (s: string): string => (/^[A-Za-z0-9_-]{4,40}$/.test(s) ? s : '(giá trị không hợp lệ)');
