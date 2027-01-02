/**
 * In-app notification texts and recipients per event (AUTOMATION_WORKFLOWS §8). Pure.
 * Texts carry references and counts only: never a buyer's name, phone or address.
 */
export const NOTIFICATION_KINDS = ['APPROVAL_REQUIRED', 'APPROVAL_DECIDED', 'APPROVAL_INVALIDATED', 'FOLLOWUP_HANDED_TO_STAFF', 'CHANGE_REQUESTED', 'CHANGE_REQUEST_DECIDED', 'CHANGE_REQUEST_ENDED', 'IMPORT_BLOCKED', 'IMPORT_POSSIBLE'] as const;
/** Must match the notifications.kind CHECK (migrations 0025, 0035, 0065, 0066, 0071). */
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface VersionFacts {
  /** It waits for a decision. */
  pending: boolean;
  batchId: string;
  versionNo: number;
  livestreamTitle: string;
}

export interface Message {
  kind: NotificationKind;
  title: string;
  body: string;
  link: string;
}
/** Members holding this permission receive it (operators are notified from their own console later). */
export interface PermissionMessage extends Message {
  recipientsWith: 'batches.approve' | 'batches.generate' | 'shipments.dispatch';
}

/** FR-NTF-1 "follow-up intervention": a stalled shipment needs a person (no channel, or the levels ran out). */
export function followUpHandedToStaff(p: { waybill: string; carrierCode: string; reason: 'NO_CHANNEL' | 'LEVELS_EXHAUSTED'; level: number }): PermissionMessage {
  return {
    kind: 'FOLLOWUP_HANDED_TO_STAFF',
    title: 'Đơn đứng yên cần nhân viên xử lý',
    body:
      p.reason === 'NO_CHANNEL'
        ? `Vận đơn ${p.waybill} (${p.carrierCode}) đứng yên và nhà vận chuyển không có kênh nhắc tự động: cần gọi bưu cục.`
        : `Vận đơn ${p.waybill} (${p.carrierCode}) vẫn chưa giao sau ${p.level - 1} lần nhắc: cần nhân viên xử lý.`,
    link: '/app/shipments',
    recipientsWith: 'shipments.dispatch',
  };
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const where = (v: VersionFacts) => `Livestream "${clip(v.livestreamTitle, 80)}" — phiên bản v${v.versionNo}`;
const linkTo = (v: VersionFacts) => `/app/batches/${v.batchId}`;

/** It stands for the versions that follow as well, so it does not name this one or count its orders. */
export function approvalRequired(v: VersionFacts): PermissionMessage {
  return { kind: 'APPROVAL_REQUIRED', title: 'Có lô đơn cần duyệt', body: `Livestream "${clip(v.livestreamTitle, 80)}" có đơn đang chờ duyệt.`, link: linkTo(v), recipientsWith: 'batches.approve' };
}

const DECIDED_TITLE: Record<string, string> = { APPROVED: 'Lô đơn đã được duyệt', PARTIALLY_APPROVED: 'Lô đơn được duyệt một phần', REJECTED: 'Lô đơn bị từ chối' };

export function approvalDecided(v: VersionFacts, d: { resultingStatus: string; approvedCount: number; rejectedCount: number }): PermissionMessage {
  return {
    kind: 'APPROVAL_DECIDED',
    title: DECIDED_TITLE[d.resultingStatus] ?? 'Lô đơn đã có quyết định',
    body: `${where(v)}: ${d.approvedCount} đơn được duyệt, ${d.rejectedCount} đơn không duyệt.`,
    link: linkTo(v),
    recipientsWith: 'batches.generate',
  };
}

/** Without the cause: that is an English note for the audit log. */
export function approvalInvalidated(v: VersionFacts): PermissionMessage {
  return {
    kind: 'APPROVAL_INVALIDATED',
    title: 'Quyết định duyệt đã bị vô hiệu',
    body: `${where(v)} đã thay đổi sau khi duyệt. Phiên bản mới cần được duyệt lại.`,
    link: linkTo(v),
    recipientsWith: 'batches.approve',
  };
}

/** What the texts about a request to change or to cancel an order that a carrier has need to know (ADR-016 §3.3). */
export interface ChangeRequestFacts {
  id: string;
  /** It asks for the cancellation of the order. */
  cancel: boolean;
  status: string;
  /** The parcel still has to be changed or cancelled by hand on the portal of the carrier. */
  onPortal: boolean;
}

const requestLink = (r: ChangeRequestFacts) => `/app/change-requests/${r.id}`;

/** When nobody can decide about it, the owners are told what is missing. */
export function changeRequested(r: ChangeRequestFacts, canDecide: boolean): Message {
  const verb = r.cancel ? 'huỷ' : 'đổi';
  return canDecide
    ? { kind: 'CHANGE_REQUESTED', title: `Có yêu cầu ${verb} đơn chờ duyệt`, body: `Một đơn đã gửi cho hãng cần ${verb}. Chưa có gì thay đổi cho tới khi có người duyệt.`, link: requestLink(r) }
    : {
        kind: 'CHANGE_REQUESTED',
        title: `Yêu cầu ${verb} đơn chưa có ai duyệt được`,
        body: `Một đơn đã gửi cho hãng cần ${verb}, nhưng ngoài người tạo yêu cầu thì chưa ai duyệt được. Chủ shop cấp vai trò "Duyệt thay đổi đơn đã gửi" cho một chủ shop hoặc quản lý khác; người đó cần bật xác thực 2 lớp.`,
        link: '/app/members',
      };
}

export function changeDecided(r: ChangeRequestFacts): Message {
  const verb = r.cancel ? 'huỷ' : 'đổi';
  const message = (title: string, body: string): Message => ({ kind: 'CHANGE_REQUEST_DECIDED', title, body, link: requestLink(r) });
  if (r.status === 'REJECTED') return message(`Yêu cầu ${verb} đơn không được duyệt`, 'Đơn giữ nguyên. Lý do có trong yêu cầu.');
  const next = r.cancel
    ? r.status !== 'APPROVED'
      ? ENDED_BODY[r.status]!
      : r.onPortal
        ? 'Giờ cần huỷ vận đơn trên cổng của hãng rồi ghi lại kết quả kèm ảnh chụp.'
        : 'Không cần làm gì trên cổng của hãng. Đơn được huỷ khi shop không còn giữ tiền của khách.'
    : r.onPortal
      ? 'Đơn trong hệ thống đã đổi. Giờ cần sửa trên cổng của hãng rồi ghi lại kết quả.'
      : 'Đơn trong hệ thống đã đổi. Không cần sửa gì trên cổng của hãng.';
  return message(`Yêu cầu ${verb} đơn đã được duyệt`, next);
}

const ENDED_BODY: Record<string, string> = { APPLIED: 'Đơn đã được huỷ, hàng của đơn đã trả về kho.', FAILED: 'Không huỷ được, đơn giữ nguyên. Lý do có trong yêu cầu.' };

/** An approved cancellation has come to its end. */
export function cancellationEnded(r: ChangeRequestFacts): Message {
  return { kind: 'CHANGE_REQUEST_ENDED', title: r.status === 'APPLIED' ? 'Đơn đã được huỷ' : 'Không huỷ được đơn', body: ENDED_BODY[r.status]!, link: requestLink(r) };
}

/** OD-8: the batch of the version that has waited longest, and how many rows wait. */
export interface ImportWarningFacts {
  open: boolean;
  waiting: number;
  batchId: string;
}

export function importBlocked(w: ImportWarningFacts): Message {
  return {
    kind: 'IMPORT_BLOCKED',
    title: 'Chưa nhập được kết quả của hãng',
    body: `${w.waiting} đơn đã nộp lên cổng của hãng đang chờ vận đơn, nhưng không ai nhập được tệp kết quả khi shop đang cho LSC quyền gửi hàng. Mở lô để xem quyền đó hết hạn lúc nào và cách gỡ.`,
    link: `/app/batches/${w.batchId}`,
  };
}

export function importPossible(w: ImportWarningFacts): Message {
  return { kind: 'IMPORT_POSSIBLE', title: 'Đã nhập được kết quả của hãng', body: `${w.waiting} đơn vẫn đang chờ vận đơn. Giờ có thể nhập tệp kết quả lấy từ cổng của hãng.`, link: `/app/batches/${w.batchId}` };
}
