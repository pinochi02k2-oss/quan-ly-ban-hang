import type { ShipmentStatus } from './tracking';

/**
 * Shipper follow-up (directive §12, AUTOMATION_WORKFLOWS §5). Pure.
 * - Start: the shipment sits at a trigger status with no event for `idleHours`.
 * - Each level sends one request through the carrier's channel and waits `levelWaitsHours[level-1]`; when the
 *   levels run out it is handed to staff. Without a channel the first step is a staff task (a manual call).
 * - Stop at once on DELIVERED / CANCELLED / RETURNED, staff resolution or a withdrawn shipping account.
 */
export interface FollowUpPolicy {
  enabled: boolean;
  triggerStatuses: ShipmentStatus[];
  idleHours: number;
  /** One entry per level (1–3): hours to wait after that level's request. */
  levelWaitsHours: number[];
}

export const STOP_STATUSES: readonly ShipmentStatus[] = ['DELIVERED', 'CANCELLED', 'RETURNED'];
export type StopReason = 'DELIVERED' | 'CANCELLED' | 'RETURNED' | 'RESOLVED_BY_STAFF' | 'AUTHORIZATION_WITHDRAWN';

const HOUR = 3_600_000;

export function shouldStart(s: { status: ShipmentStatus; lastEventAt: Date | null; createdAt: Date }, policy: FollowUpPolicy, now: Date): boolean {
  if (!policy.enabled || !policy.triggerStatuses.includes(s.status)) return false;
  const since = s.lastEventAt ?? s.createdAt;
  return now.getTime() - since.getTime() >= policy.idleHours * HOUR;
}

export function stopReasonFor(status: ShipmentStatus): StopReason | null {
  return (STOP_STATUSES as readonly string[]).includes(status) ? (status as StopReason) : null;
}

export type FollowUpStep =
  | { kind: 'WAIT' }
  | { kind: 'STOP'; reason: StopReason }
  | { kind: 'MESSAGE'; level: number; nextDueAt: Date }
  | { kind: 'STAFF_TASK'; level: number }
  | { kind: 'HANDED_TO_STAFF'; level: number };

/**
 * What a due follow-up does now. Stop conditions are checked first, every time (FUP-02/03): a shipment that
 * reached a final status, or whose account was withdrawn, is never contacted again.
 */
export function nextStep(
  f: { level: number; nextDueAt: Date | null },
  ctx: { shipmentStatus: ShipmentStatus; accountActive: boolean; channelAvailable: boolean },
  policy: FollowUpPolicy,
  now: Date,
): FollowUpStep {
  const final = stopReasonFor(ctx.shipmentStatus);
  if (final) return { kind: 'STOP', reason: final };
  if (!ctx.accountActive) return { kind: 'STOP', reason: 'AUTHORIZATION_WITHDRAWN' };
  if (f.nextDueAt && f.nextDueAt > now) return { kind: 'WAIT' };
  const levels = Math.min(3, policy.levelWaitsHours.length);
  if (!ctx.channelAvailable) return { kind: 'STAFF_TASK', level: f.level + 1 };
  if (f.level >= levels) return { kind: 'HANDED_TO_STAFF', level: f.level + 1 };
  const level = f.level + 1;
  return { kind: 'MESSAGE', level, nextDueAt: new Date(now.getTime() + policy.levelWaitsHours[level - 1]! * HOUR) };
}

/** The request text: it speaks for the shop, never as carrier staff, and holds no buyer data. */
export function followUpMessage(p: { shopName: string; waybill: string; level: number }): string {
  return `[${p.shopName}] Shop nhờ bưu cục hỗ trợ giao đơn ${p.waybill} đang chờ giao (lần nhắc ${p.level}). Tin này do shop gửi, không phải nhân viên nhà vận chuyển. Cảm ơn bưu cục!`;
}
