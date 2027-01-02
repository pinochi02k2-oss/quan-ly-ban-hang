/**
 * Role-based navigation (ADR-006). Hiding an entry is a convenience only: every API endpoint
 * enforces its own permission check, so a hidden page is still refused server-side.
 */
export interface NavItem {
  href: string;
  label: string;
}

const ITEMS: { href: string; label: string; requires?: string; operatorOnly?: boolean }[] = [
  { href: '/app', label: 'Tổng quan' },
  { href: '/app/notifications', label: 'Thông báo' },
  { href: '/app/orders', label: 'Đơn hàng', requires: 'orders.read' },
  { href: '/app/livestreams', label: 'Livestream', requires: 'live.manage' },
  { href: '/app/review-queue', label: 'Bình luận chờ xử lý', requires: 'orders.manage' },
  { href: '/app/change-requests', label: 'Yêu cầu đổi/huỷ đơn', requires: 'orders.read' },
  { href: '/app/goods', label: 'Hàng hoá', requires: 'catalog.read' },
  { href: '/app/members', label: 'Thành viên & vai trò', requires: 'members.read' },
  { href: '/app/audit', label: 'Nhật ký kiểm toán', requires: 'audit.read' },
  { href: '/app/batches', label: 'Duyệt đơn xuất', requires: 'batches.read' },
  { href: '/app/shipments', label: 'Vận chuyển', requires: 'shipments.read' },
  { href: '/app/carrier-reconciliation', label: 'Chờ đối soát hãng', requires: 'shipments.dispatch' },
  { href: '/app/order-holds', label: 'Hold đơn', requires: 'shipments.reconciliation.read_evidence' },
  { href: '/app/shop-settings', label: 'Cài đặt shop', requires: 'integrations.manage' },
  { href: '/app/ops', label: 'Trung tâm vận hành', operatorOnly: true },
];

export function buildNavigation(permissions: readonly string[], opts: { isOperator: boolean }): NavItem[] {
  const granted = new Set(permissions);
  return ITEMS.filter((i) => (i.operatorOnly ? opts.isOperator : !i.requires || granted.has(i.requires))).map(({ href, label }) => ({ href, label }));
}
