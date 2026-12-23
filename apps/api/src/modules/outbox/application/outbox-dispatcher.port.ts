export interface OutboxEvent {
  id: string;
  tenantId: string;
  topic: string;
  payload: Record<string, unknown>;
  attempts: number;
}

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
