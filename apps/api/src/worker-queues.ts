import type { Worker } from 'bullmq';
import type { OutboxHandlers } from './modules/outbox/application/outbox-dispatcher.port';
import { QUEUES, startEventWorker, type QueueName, type QueueSettings } from './modules/outbox/infrastructure/bullmq';
import type { TransactionRunner } from './shared/application/transaction';

/**
 * The queue of every topic (ADR-022 WO-3 point 2). There is no default: a topic that is missing here stops the start of the
 * worker. Before a route is changed, read runbook 11: an event whose job is still open in the old queue can run twice (WR-4).
 */
export const TOPIC_ROUTES: Readonly<Record<string, QueueName>> = {
  'carrier.submit_item': 'carrier-submit',
  // Alone in its queue, so that nothing delays the lookups of UNKNOWN carrier rows.
  'carrier.lookups_due': 'reconciliation',
  'export.version_generated': 'excel',
  'tracking.poll': 'tracking',
  'followup.tick': 'followup',
  'privacy.retention': 'retention',
  'shipping.cod_sweep': 'retention',
  'audit.anchor': 'retention',

  'membership.roles_changed': 'events',
  'order.created': 'events',
  'order.changed': 'events',
  'order.confirmed': 'events',
  'order.cancelled': 'events',
  'order.change_requested': 'events',
  'order.change_decided': 'events',
  'order.change_ended': 'events',
  'order.hold_opened': 'events',
  'order.hold_resolved': 'events',
  'order.late_waybill_kept': 'events',
  'payment.recorded': 'events',
  'payment.verified': 'events',
  'payment.rejected': 'events',
  'payment.refund_recorded': 'events',
  'webhook.received': 'events',
  'policy.activated': 'events',
  'livestream.ended': 'events',
  'consolidation.completed': 'events',
  'export.files_generated': 'events',
  'export.version_stale': 'events',
  'approval.requested': 'events',
  'approval.granted': 'events',
  'approval.rejected': 'events',
  'approval.invalidated': 'events',
  'carrier.item_succeeded': 'events',
  'carrier.item_failed': 'events',
  'carrier.cod_mismatch': 'events',
  'carrier.exception_opened': 'events',
  'carrier.absence_declaration_incident': 'events',
  'shipping.dispatch_completed': 'events',
  'shipping.import_blocked': 'events',
  'shipping.import_possible': 'events',
  'shipment.status_changed': 'events',
  'shipment.exception_opened': 'events',
  'followup.handed_to_staff': 'events',
  'message.sent': 'events',
  'ai.review_decided': 'events',
};

/** Jobs at once of each queue in one worker process: starting values, not measurements (ADR-022 WO-3). */
export const JOBS_AT_ONCE: Readonly<Record<QueueName, number>> = {
  events: 5,
  'carrier-submit': 2,
  reconciliation: 1,
  excel: 1,
  tracking: 1,
  followup: 1,
  retention: 1,
  // No topic yet, so outside the budget.
  consolidation: 1,
  ai: 1,
  notifications: 1,
};

/** For the relay, the health report, the lookup schedule and the listener of dead jobs: enough that none waits for ever (STEP_11H4_PLAN §4). */
export const SPARE_CONNECTIONS = 2;

export const routeOf = (topic: string): QueueName | undefined => (Object.hasOwn(TOPIC_ROUTES, topic) ? TOPIC_ROUTES[topic] : undefined);

export interface ConnectionBudget {
  jobs: number;
  spare: number;
  pool: number;
}

/** Refuses a handler without a route, a route without a handler and a route to an unknown queue. */
export function checkRoutes(handlers: OutboxHandlers, routes: Readonly<Record<string, string>> = TOPIC_ROUTES): void {
  const known = new Set<string>(QUEUES);
  const list = (label: string, names: string[]) => (names.length > 0 ? [`${label}: ${names.join(', ')}`] : []);
  const problems = [
    ...list('no route', Object.keys(handlers).filter((t) => !Object.hasOwn(routes, t))),
    ...list('no handler', Object.keys(routes).filter((t) => !Object.hasOwn(handlers, t))),
    ...list('unknown queue', Object.entries(routes).filter(([, q]) => !known.has(q)).map(([t, q]) => `${t} → ${q}`)),
  ];
  if (problems.length > 0) throw new Error(`Invalid queue routes: ${problems.join('; ')}`);
}

/** Every job holds one connection at most, so the jobs of all queues that have a topic, and the spare ones, must fit the pool. */
export function checkBudget(pool: number, routes: Readonly<Record<string, QueueName>> = TOPIC_ROUTES, atOnce: Readonly<Record<QueueName, number>> = JOBS_AT_ONCE): ConnectionBudget {
  const jobs = [...new Set(Object.values(routes))].reduce((sum, queue) => sum + atOnce[queue], 0);
  if (jobs + SPARE_CONNECTIONS > pool)
    throw new Error(`${jobs} jobs at once and ${SPARE_CONNECTIONS} spare connections need a pool of ${jobs + SPARE_CONNECTIONS}; WORKER_DATABASE_POOL_MAX is ${pool}`);
  return { jobs, spare: SPARE_CONNECTIONS, pool };
}

/** What the worker checks before it starts anything, with or without Redis. One call, so that neither check can be left out alone. */
export function checkQueues(handlers: OutboxHandlers, pool: number): ConnectionBudget {
  checkRoutes(handlers);
  return checkBudget(pool);
}

/** One BullMQ worker per queue, each with the full handler table (ADR-022 WO-0): a topic in the wrong queue is still handled. */
export function startQueueWorkers(tx: TransactionRunner, handlers: OutboxHandlers, settings: QueueSettings): Worker[] {
  return QUEUES.map((queue) => startEventWorker(queue, tx, handlers, { ...settings, concurrency: JOBS_AT_ONCE[queue] }));
}
