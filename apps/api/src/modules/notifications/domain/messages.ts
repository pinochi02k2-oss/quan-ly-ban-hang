/**
 * In-app notification texts and recipients per event (AUTOMATION_WORKFLOWS §8). Pure.
 * Texts carry references and counts only: never a buyer's name, phone or address.
 */
export type NotificationKind = 'APPROVAL_REQUIRED' | 'APPROVAL_DECIDED' | 'APPROVAL_INVALIDATED';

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
  recipientsWith: 'batches.approve' | 'batches.generate';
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
