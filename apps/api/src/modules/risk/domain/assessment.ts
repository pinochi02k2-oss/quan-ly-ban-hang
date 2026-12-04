/**
 * Explainable customer risk (directive §7, AUTOMATION_WORKFLOWS §6). Pure.
 * - The score is the sum of the policy weights of the events in the window, and the result lists every one.
 * - 🔒 HIGH needs enough history (min orders observed) AND at least `minNegativeEvents` (never fewer than 2)
 *   negative events AND the high threshold: one failed delivery can never make a customer high risk.
 * - 🔒 There is no fraud label. The output is a level and suggestions for a person; it changes nothing.
 */
export const RISK_KINDS = ['DELIVERY_FAILED', 'RETURNED', 'UNREACHABLE_CONFIRMATION', 'PAID_ON_TIME'] as const;
export type RiskKind = (typeof RISK_KINDS)[number];
export const NEGATIVE_KINDS: readonly RiskKind[] = ['DELIVERY_FAILED', 'RETURNED', 'UNREACHABLE_CONFIRMATION'];

export interface RiskPolicy {
  windowDays: number;
  minOrders: number;
  minNegativeEvents: number;
  thresholds: { medium: number; high: number };
  weights: Record<RiskKind, number>;
}

export interface RiskEvent {
  id: string;
  kind: RiskKind;
  orderId: string | null;
  reason: string | null;
  sourceType: 'SHIPMENT' | 'MANUAL';
  occurredAt: Date;
}

export type RiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';
/** Why the level is lower than the score alone would give. */
export type RiskCap = 'NOT_ENOUGH_ORDERS' | 'NOT_ENOUGH_NEGATIVE_EVENTS';
/** What a person may choose to do; never applied automatically. */
export type RiskSuggestion = 'CALL_BEFORE_SHIPPING' | 'REQUIRE_DEPOSIT';

export interface Assessment {
  level: RiskLevel;
  score: number;
  ordersObserved: number;
  negativeEvents: number;
  caps: RiskCap[];
  suggestions: RiskSuggestion[];
  window: { days: number; from: Date };
  /** Every event that counted, with its weight: the explanation of the score. */
  contributions: (RiskEvent & { weight: number })[];
}

export function windowStart(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 86_400_000);
}

export function assess(events: readonly RiskEvent[], ordersObserved: number, policy: RiskPolicy, now: Date): Assessment {
  const from = windowStart(now, policy.windowDays);
  const inWindow = events.filter((e) => e.occurredAt >= from).sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  const contributions = inWindow.map((e) => ({ ...e, weight: policy.weights[e.kind] }));
  const score = contributions.reduce((s, c) => s + c.weight, 0);
  const negativeEvents = inWindow.filter((e) => NEGATIVE_KINDS.includes(e.kind)).length;
  // The 2-event floor holds even if a policy row were edited by hand.
  const minNegative = Math.max(2, policy.minNegativeEvents);
  const caps: RiskCap[] = [];
  let level: RiskLevel = score >= policy.thresholds.high ? 'HIGH' : score >= policy.thresholds.medium ? 'MEDIUM' : 'LOW';
  if (level === 'HIGH') {
    if (ordersObserved < policy.minOrders) caps.push('NOT_ENOUGH_ORDERS');
    if (negativeEvents < minNegative) caps.push('NOT_ENOUGH_NEGATIVE_EVENTS');
    if (caps.length > 0) level = 'MEDIUM';
  }
  const suggestions: RiskSuggestion[] = level === 'HIGH' ? ['CALL_BEFORE_SHIPPING', 'REQUIRE_DEPOSIT'] : level === 'MEDIUM' ? ['CALL_BEFORE_SHIPPING'] : [];
  return { level, score, ordersObserved, negativeEvents, caps, suggestions, window: { days: policy.windowDays, from }, contributions };
}

/** Which shipment outcome becomes which event (AUTOMATION_WORKFLOWS §6). Delivered COD = paid on delivery. */
export function eventForShipmentStatus(status: string): RiskKind | null {
  if (status === 'DELIVERY_FAILED') return 'DELIVERY_FAILED';
  if (status === 'RETURNED') return 'RETURNED';
  if (status === 'DELIVERED') return 'PAID_ON_TIME';
  return null;
}
