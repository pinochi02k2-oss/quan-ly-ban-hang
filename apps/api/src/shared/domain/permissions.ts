/** Must match the `permissions` table (asserted by test/rbac.test.ts). */
export const PERMISSIONS = [
  'tenant.settings_manage',
  'members.read',
  'members.manage',
  'roles.manage',
  'audit.read',
  'integrations.manage',
  'catalog.read',
  'catalog.manage',
  'live.manage',
  'orders.read',
  'orders.manage',
  'customers.manage',
  'messaging.send',
  'payments.read',
  'payments.record',
  'payments.verify',
  'payments.reverse',
  'batches.read',
  'batches.generate',
  'batches.approve',
  'carriers.manage',
  'shipments.dispatch',
  'shipments.read',
  'reconciliation.manage',
  'tenant.authorize_operations',
  'analytics.read',
  // Dedicated roles only (ADR-016 §3.6; migrations 0042, 0064 and 0065): no ordinary role has one of these.
  'orders.confirm', // not privileged (T-1); the others are
  'orders.change_request.approve',
  'batches.submit_file_b',
  'carrier.reconciliation.resolve',
  'shipments.reconciliation.resolve',
  'shipments.reconciliation.read_evidence',
  // Reports a late carrier success and opens the order hold (ADR-016 amendment of 2026-12-12, H-1; migration 0053). Ordinary roles shop_owner and shop_manager.
  'shipments.reconciliation.report_late_success',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS);

export function isPermission(value: string): value is Permission {
  return PERMISSION_SET.has(value);
}
