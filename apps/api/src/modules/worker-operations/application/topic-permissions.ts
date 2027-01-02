import type { Permission } from '../../../shared/domain/permissions';

/**
 * The permission an actor needs in the shop to replay a dead event of each topic (ADR-022 WO-5; STEP_11H2_PLAN §4.4, D-7):
 * the one a person needs to cause the same effect through the API. Never a read permission, because a replay writes.
 * A topic that is missing here cannot be replayed; a test compares this table with the worker's handlers.
 */
export const TOPIC_PERMISSIONS: Readonly<Record<string, Permission>> = {
  'order.created': 'orders.manage',
  'order.changed': 'orders.manage',
  'order.confirmed': 'orders.manage',
  'order.cancelled': 'orders.manage',
  'order.change_requested': 'orders.manage',
  // Held by a dedicated role only (0065), as `order.hold_resolved` below.
  'order.change_decided': 'orders.change_request.approve',
  'order.change_ended': 'orders.manage',
  'ai.review_decided': 'orders.manage',
  'payment.recorded': 'payments.record',
  'payment.verified': 'payments.verify',
  'payment.rejected': 'payments.verify',
  'payment.refund_recorded': 'payments.reverse',
  'webhook.received': 'live.manage',
  'livestream.ended': 'live.manage',
  // It creates the export batch, so it follows the right to generate batches.
  'consolidation.completed': 'batches.generate',
  'export.version_generated': 'batches.generate',
  'export.files_generated': 'batches.generate',
  'export.version_stale': 'batches.generate',
  'approval.requested': 'batches.generate',
  'approval.granted': 'batches.approve',
  'approval.rejected': 'batches.approve',
  'approval.invalidated': 'batches.approve',
  // Fixed by the ADR: the permission a dispatch needs.
  'carrier.submit_item': 'shipments.dispatch',
  'carrier.item_succeeded': 'shipments.dispatch',
  'carrier.item_failed': 'shipments.dispatch',
  'carrier.cod_mismatch': 'shipments.dispatch',
  'carrier.exception_opened': 'shipments.dispatch',
  'carrier.lookups_due': 'shipments.dispatch',
  'shipping.dispatch_completed': 'shipments.dispatch',
  'shipment.status_changed': 'shipments.dispatch',
  'shipment.exception_opened': 'shipments.dispatch',
  'tracking.poll': 'shipments.dispatch',
  'shipping.cod_sweep': 'shipments.dispatch',
  'shipping.import_blocked': 'shipments.dispatch',
  'shipping.import_possible': 'shipments.dispatch',
  'followup.handed_to_staff': 'shipments.dispatch',
  'order.hold_opened': 'shipments.reconciliation.report_late_success',
  // Held by a dedicated role only (0042): a shop where nobody has it must grant it first.
  'order.hold_resolved': 'shipments.reconciliation.resolve',
  'order.late_waybill_kept': 'shipments.reconciliation.resolve',
  'carrier.absence_declaration_incident': 'shipments.reconciliation.resolve',
  'message.sent': 'messaging.send',
  // It can write to buyers.
  'followup.tick': 'messaging.send',
  'membership.roles_changed': 'members.manage',
  'policy.activated': 'tenant.settings_manage',
  // No person starts these two today; the strictest ordinary permission.
  'privacy.retention': 'tenant.settings_manage',
  'audit.anchor': 'tenant.settings_manage',
};
