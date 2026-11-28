/**
 * In-app notification texts and recipients per event (AUTOMATION_WORKFLOWS §8). Pure.
 * Texts carry references and counts only: never a buyer's name, phone or address.
 */
export const NOTIFICATION_KINDS = ['APPROVAL_REQUIRED', 'APPROVAL_DECIDED', 'APPROVAL_INVALIDATED', 'FOLLOWUP_HANDED_TO_STAFF'] as const;
/** Must match the notifications.kind CHECK (migrations 0025, 0035). */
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
  /** Members holding this permission receive it (operators are notified from their own console later). */
  recipientsWith: 'batches.approve' | 'batches.generate' | 'shipments.dispatch';
}

/** FR-NTF-1 "follow-up intervention": a stalled shipment needs a person (no channel, or the levels ran out). */
export function followUpHandedToStaff(p: { waybill: string; carrierCode: string; reason: 'NO_CHANNEL' | 'LEVELS_EXHAUSTED'; level: number }): Message {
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

export function approvalRequired(v: VersionFacts): Message {
  return { kind: 'APPROVAL_REQUIRED', title: 'Có lô đơn cần duyệt', body: `${where(v)}: ${v.orderCount} đơn đang chờ duyệt.`, link: linkTo(v), recipientsWith: 'batches.approve' };
}

const DECIDED_TITLE: Record<string, string> = { APPROVED: 'Lô đơn đã được duyệt', PARTIALLY_APPROVED: 'Lô đơn được duyệt một phần', REJECTED: 'Lô đơn bị từ chối' };

export function approvalDecided(v: VersionFacts, d: { resultingStatus: string; approvedCount: number; rejectedCount: number }): Message {
  return {
    kind: 'APPROVAL_DECIDED',
    title: DECIDED_TITLE[d.resultingStatus] ?? 'Lô đơn đã có quyết định',
    body: `${where(v)}: ${d.approvedCount} đơn được duyệt, ${d.rejectedCount} đơn không duyệt.`,
    link: linkTo(v),
    recipientsWith: 'batches.generate',
  };
}

export function approvalInvalidated(v: VersionFacts, cause: string): Message {
  return {
    kind: 'APPROVAL_INVALIDATED',
    title: 'Quyết định duyệt đã bị vô hiệu',
    body: `${where(v)} đã thay đổi sau khi duyệt (${clip(cause, 120)}). Phiên bản mới cần được duyệt lại.`,
    link: linkTo(v),
    recipientsWith: 'batches.approve',
  };
}
