/**
 * Shipment state machine (AUTOMATION_WORKFLOWS §4, FR-TRK-1/2). Pure. The database enforces the same
 * edges (shipment_transition_allowed), so a bug here cannot corrupt a shipment either.
 */
export const SHIPMENT_STATUSES = ['CREATED', 'PICKUP_PENDING', 'PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED', 'CANCELLED'] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

const EDGES: Readonly<Record<ShipmentStatus, readonly ShipmentStatus[]>> = {
  CREATED: ['PICKUP_PENDING', 'PICKED_UP', 'CANCELLED'],
  PICKUP_PENDING: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['IN_TRANSIT', 'AT_DELIVERY_HUB', 'RETURNING'],
  IN_TRANSIT: ['AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'RETURNING'],
  AT_DELIVERY_HUB: ['OUT_FOR_DELIVERY', 'IN_TRANSIT', 'RETURNING'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'DELIVERY_FAILED'],
  DELIVERY_FAILED: ['OUT_FOR_DELIVERY', 'AT_DELIVERY_HUB', 'RETURNING'],
  RETURNING: ['RETURNED'],
  DELIVERED: [],
  RETURNED: [],
  CANCELLED: [],
};

export const TERMINAL: readonly ShipmentStatus[] = ['DELIVERED', 'RETURNED', 'CANCELLED'];

export function canTransition(from: ShipmentStatus, to: ShipmentStatus): boolean {
  return EDGES[from].includes(to);
}

export type EventOutcome = 'APPLIED' | 'NO_CHANGE' | 'OUT_OF_ORDER' | 'INVALID_TRANSITION' | 'UNKNOWN_STATUS';

/**
 * What one tracking event does to a shipment:
 * - an unmapped raw status → UNKNOWN_STATUS (review);
 * - the current status again → NO_CHANGE;
 * - an allowed edge from the current status, not older than the last applied event → APPLIED;
 * - an event older than the last applied one that does not apply → OUT_OF_ORDER (stored as history: the
 *   status moves only forward);
 * - a newer event on an edge that does not exist → INVALID_TRANSITION (review; the status is unchanged).
 */
export function classifyEvent(current: ShipmentStatus, lastEventAt: Date | null, normalized: ShipmentStatus | null, occurredAt: Date): EventOutcome {
  if (normalized === null) return 'UNKNOWN_STATUS';
  if (normalized === current) return 'NO_CHANGE';
  const older = lastEventAt !== null && occurredAt.getTime() < lastEventAt.getTime();
  if (canTransition(current, normalized) && !older) return 'APPLIED';
  return older ? 'OUT_OF_ORDER' : 'INVALID_TRANSITION';
}
