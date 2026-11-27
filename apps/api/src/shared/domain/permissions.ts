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
  'service_authorizations.manage',
  'analytics.read',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSIONS);

export function isPermission(value: string): value is Permission {
  return PERMISSION_SET.has(value);
}
