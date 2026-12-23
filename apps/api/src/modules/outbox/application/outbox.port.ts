import type { Tx } from '../../../shared/application/transaction';

/** Transactional outbox. Enqueue inside the domain transaction. Payloads must not contain PII. */
export abstract class Outbox {
  abstract enqueue(tx: Tx, tenantId: string, topic: string, payload: Record<string, unknown>): Promise<string>;
  /** One event per payload. */
  abstract enqueueAll(tx: Tx, tenantId: string, topic: string, payloads: readonly Record<string, unknown>[]): Promise<void>;
}
