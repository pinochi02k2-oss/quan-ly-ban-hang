/**
 * Inputs and messages of the hold resolution form (ADR-016 H-3, H-6). Display and input checks only: the API checks the role, the separation of
 * duties, the TOTP step-up and the evidence again, and its code is what the form shows.
 */
export const HOLD_DECISION_LABEL: Readonly<Record<string, string>> = {
  EXTRA_WAYBILL_CANCELLED: 'Vận đơn thừa đã được hủy',
  NO_DUPLICATE: 'Không có đơn trùng',
};
export const HOLD_DECISIONS: readonly string[] = Object.keys(HOLD_DECISION_LABEL);

export const EVIDENCE_TYPES = ['image/png', 'image/jpeg', 'application/pdf'] as const;
/** The API accepts 2 MB of evidence (as base64, at most 2.8 million characters). */
export const EVIDENCE_MAX_BYTES = 2 * 1024 * 1024;

export type EvidenceCheck = { ok: true } | { ok: false; code: 'EVIDENCE_TYPE' | 'EVIDENCE_SIZE' | 'EVIDENCE_EMPTY' };

export function checkEvidence(file: { type: string; size: number }): EvidenceCheck {
  if (!(EVIDENCE_TYPES as readonly string[]).includes(file.type)) return { ok: false, code: 'EVIDENCE_TYPE' };
  if (file.size <= 0) return { ok: false, code: 'EVIDENCE_EMPTY' };
  if (file.size > EVIDENCE_MAX_BYTES) return { ok: false, code: 'EVIDENCE_SIZE' };
  return { ok: true };
}

export const isTotpCode = (s: string): boolean => /^\d{6}$/.test(s);

export const HOLD_RESOLUTION_ERROR_TEXT: Readonly<Record<string, string>> = {
  EVIDENCE_TYPE: 'Bằng chứng phải là ảnh PNG, JPEG hoặc tệp PDF.',
  EVIDENCE_EMPTY: 'Tệp bằng chứng rỗng.',
  EVIDENCE_SIZE: 'Bằng chứng tối đa 2 MB.',
  EVIDENCE_TYPE_MISMATCH: 'Nội dung tệp không đúng loại đã chọn.',
  STEP_UP_REQUIRED: 'Mã xác thực 6 số không đúng hoặc đã hết hạn. Nhập mã mới của ứng dụng xác thực.',
  RESOLVER_ROLE_MISSING: 'Bạn chưa giữ vai trò giải quyết hold đơn.',
  RESOLVER_NOT_ELIGIBLE: 'Bạn không đủ điều kiện giải quyết hold này.',
  SEPARATION_OF_DUTIES: 'Người đã tạo, yêu cầu, gửi vận đơn của đơn này hoặc báo hold không được tự giải quyết.',
  OPERATOR_NOT_ALLOWED: 'Nhân viên Trung tâm vận hành không được giải quyết hold.',
  ROLE_CONFLICT: 'Vai trò của bạn đang xung đột với việc giải quyết này.',
  NO_ELIGIBLE_RESOLVER: 'Shop chưa có người nào đủ điều kiện giải quyết hold này.',
  HOLD_NOT_OPEN: 'Hold này không còn mở.',
  FORBIDDEN: 'Bạn không có quyền giải quyết hold.',
  NOT_FOUND: 'Không tìm thấy đơn.',
  VALIDATION_FAILED: 'Thiếu thông tin: cần quyết định, lý do, mã 6 số và tệp bằng chứng.',
  MFA_NOT_ENROLLED: 'Tài khoản của bạn chưa bật xác thực 2 lớp (TOTP).',
  STEP_UP_QUOTA_EXCEEDED: 'Yêu cầu mã xác thực quá nhiều lần, thử lại sau ít phút.',
  IDEMPOTENCY_CONFLICT: 'Yêu cầu trước có thể đã được xử lý. Tải lại trang để xem hold đã được giải quyết chưa.',
  IDEMPOTENCY_IN_PROGRESS: 'Yêu cầu trước vẫn đang xử lý. Đợi ít giây rồi tải lại trang.',
  NETWORK: 'Không nhận được phản hồi. Tải lại trang để xem hold đã được giải quyết chưa trước khi thử lại.',
  RATE_LIMITED: 'Yêu cầu mã xác thực quá nhiều lần, thử lại sau ít phút.',
};

export const holdResolutionErrorText = (code: string | undefined, status: number): string =>
  HOLD_RESOLUTION_ERROR_TEXT[code ?? ''] ?? (status === 429 ? HOLD_RESOLUTION_ERROR_TEXT.RATE_LIMITED! : `Không thực hiện được (${code ?? status}).`);
