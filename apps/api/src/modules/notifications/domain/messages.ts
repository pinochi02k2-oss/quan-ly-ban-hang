/**
 * In-app notification texts and recipients per event (AUTOMATION_WORKFLOWS §8). Pure.
 * Texts carry references and counts only: never a buyer's name, phone or address.
 */
export const NOTIFICATION_KINDS = ['APPROVAL_REQUIRED', 'APPROVAL_DECIDED', 'APPROVAL_INVALIDATED', 'FOLLOWUP_HANDED_TO_STAFF', 'CHANGE_REQUESTED', 'CHANGE_REQUEST_DECIDED'] as const;
/** Must match the notifications.kind CHECK (migrations 0025, 0035, 0065). */
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface VersionFacts {
  batchId: string;
  versionNo: number;
  orderCount: number;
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

export function approvalRequired(v: VersionFacts): PermissionMessage {
  return { kind: 'APPROVAL_REQUIRED', title: 'Có lô đơn cần duyệt', body: `${where(v)}: ${v.orderCount} đơn đang chờ duyệt.`, link: linkTo(v), recipientsWith: 'batches.approve' };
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

export function approvalInvalidated(v: VersionFacts, cause: string): PermissionMessage {
  return {
    kind: 'APPROVAL_INVALIDATED',
    title: 'Quyết định duyệt đã bị vô hiệu',
    body: `${where(v)} đã thay đổi sau khi duyệt (${clip(cause, 120)}). Phiên bản mới cần được duyệt lại.`,
    link: linkTo(v),
    recipientsWith: 'batches.approve',
  };
}

/** A request to change an order that a carrier has (ADR-016 §3.3). When nobody can decide about it, the owners are told what is missing. */
export function changeRequested(p: { orderId: string; canDecide: boolean }): Message {
  return p.canDecide
    ? { kind: 'CHANGE_REQUESTED', title: 'Có yêu cầu đổi đơn chờ duyệt', body: 'Một đơn đã gửi cho hãng cần đổi. Chưa có gì thay đổi cho tới khi có người duyệt.', link: `/app/orders/${p.orderId}` }
    : {
        kind: 'CHANGE_REQUESTED',
        title: 'Yêu cầu đổi đơn chưa có ai duyệt được',
        body: 'Một đơn đã gửi cho hãng cần đổi, nhưng ngoài người tạo yêu cầu thì chưa ai duyệt được. Chủ shop cấp vai trò "Duyệt thay đổi đơn đã gửi" cho một chủ shop hoặc quản lý khác; người đó cần bật xác thực 2 lớp.',
        link: '/app/members',
      };
}

/** `onPortal`: the parcel still has to be changed by hand on the portal of the carrier. */
export function changeDecided(p: { orderId: string; approved: boolean; onPortal: boolean }): Message {
  const link = `/app/orders/${p.orderId}`;
  if (!p.approved) return { kind: 'CHANGE_REQUEST_DECIDED', title: 'Yêu cầu đổi đơn không được duyệt', body: 'Đơn giữ nguyên. Lý do có trong yêu cầu.', link };
  const body = p.onPortal ? 'Đơn trong hệ thống đã đổi. Giờ cần sửa trên cổng của hãng rồi ghi lại kết quả.' : 'Đơn trong hệ thống đã đổi. Không cần sửa gì trên cổng của hãng.';
  return { kind: 'CHANGE_REQUEST_DECIDED', title: 'Yêu cầu đổi đơn đã được duyệt', body, link };
}
