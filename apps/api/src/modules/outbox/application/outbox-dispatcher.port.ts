import type { Trace } from '../../../shared/application/trace-context';

export interface OutboxEvent {
  id: string;
  tenantId: string;
  topic: string;
  payload: Record<string, unknown>;
  attempts: number;
  /** ADR-022 WO-2: the trace of the request or job that made the event; without one the event's own id is used. */
  traceId?: string | null;
  /** ADR-022 WO-5: how often the event was replayed; none counts as 0. */
  replay?: number;
}

export const traceOf = (e: Pick<OutboxEvent, 'id' | 'traceId'>): Trace => ({ traceId: e.traceId ?? e.id, eventId: e.id });

/**
 * No transaction is open when a handler runs (ADR-022 WO-3 point 1): one that needs the database opens its own for
 * `event.tenantId`, so a job never holds two connections. Delivery is at-least-once: handlers must be idempotent.
 */
export type OutboxHandler = (event: OutboxEvent) => Promise<void>;
export type OutboxHandlers = Readonly<Record<string, OutboxHandler>>;

/**
 * Hands a claimed outbox event to whatever executes it: BullMQ in production (ADR-008), or an
 * inline executor in tests and single-process tools. Completion is reported back to the outbox
 * by the executor, not by the relay.
 */
export abstract class OutboxDispatcher {
  abstract dispatch(event: OutboxEvent): Promise<void>;
}
