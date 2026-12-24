import { CONTACT_DATA_ERROR_TEXT } from './contact-data';

/**
 * The three dedicated carrier roles (ADR-016 O-20) as the members screen shows them. Display and input checks only: the API owns
 * every rule (who may grant, who is eligible, the exclusive group). This is a copy of the API's list: a new API role needs it updated here too.
 */
export const DEDICATED_ROLE_LABEL: Readonly<Record<string, string>> = {
  carrier_file_submitter: 'Gửi File B lên cổng hãng',
  carrier_reconciliation_resolver: 'Giải quyết hold đơn (đối soát)',
  carrier_outcome_resolver: 'Giải quyết kết quả của hãng',
};

export const DEDICATED_ROLE_CODES: readonly string[] = Object.keys(DEDICATED_ROLE_LABEL);

export const isDedicatedRole = (code: string): boolean => Object.hasOwn(DEDICATED_ROLE_LABEL, code);

/** The dedicated roles among a member's role codes, in the order of the screen. */
export const heldDedicated = (roles: readonly string[]): string[] => DEDICATED_ROLE_CODES.filter((c) => roles.includes(c));

export const DEDICATED_ROLE_ERROR_TEXT: Readonly<Record<string, string>> = {
  ...CONTACT_DATA_ERROR_TEXT,
  GRANTOR_NOT_OWNER: 'Chỉ chủ shop mới cấp hoặc thu hồi vai trò này.',
  SELF_GRANT_NOT_ALLOWED: 'Không thể tự cấp vai trò chuyên biệt cho chính mình.',
  RECIPIENT_NOT_ELIGIBLE: 'Người này chưa đủ điều kiện nhận vai trò (cần vai trò nền tảng phù hợp).',
  ROLE_CONFLICT: 'Người này đang giữ một vai trò chuyên biệt khác cùng nhóm; thu hồi vai trò đó trước.',
  MEMBER_NOT_ACTIVE: 'Thành viên không còn hoạt động.',
  NOT_A_DEDICATED_ROLE: 'Đây không phải vai trò chuyên biệt.',
  OPERATOR_NOT_ALLOWED: 'Nhân viên Trung tâm vận hành không được cấp vai trò này.',
  FORBIDDEN: 'Bạn không có quyền quản lý thành viên.',
  VALIDATION_FAILED: 'Thiếu vai trò hoặc lý do (ít nhất 3 ký tự).',
  NOT_FOUND: 'Không tìm thấy thành viên.',
};

export const dedicatedErrorText = (code: string | undefined, status: number): string => DEDICATED_ROLE_ERROR_TEXT[code ?? ''] ?? `Không thực hiện được (${code ?? status}).`;
