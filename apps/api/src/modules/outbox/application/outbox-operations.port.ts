import type { Tx } from '../../../shared/application/transaction';
import type { WorkerHealth } from '../../../shared/application/worker-health';

/** Class and code of the last error; both `UNKNOWN` for a row written before 11.H.2b. The message never leaves the outbox module. */
export interface StoredFailure {
  errorClass: string;
  errorCode: string;
}

export interface DeadEvent extends StoredFailure {
  id: string;
  topic: string;
  /** When the event was created. The table does not hold when it died; its `job.dead` line does. */
  createdAt: Date;
}

/** What an operator may see and do with the outbox (ADR-022 WO-5). All but `health` work in the current shop only. */
export abstract class OutboxOperations {
  abstract find(tx: Tx, eventId: string): Promise<(StoredFailure & { topic: string }) | undefined>;
  /** A dead event waits again with all its attempts. Returns its new replay number, or null when it is not dead. */
  abstract replay(tx: Tx, eventId: string): Promise<number | null>;
  abstract shopExists(tx: Tx): Promise<boolean>;
  abstract listDead(tx: Tx, limit: number): Promise<{ count: number; events: DeadEvent[] }>;
  /** Counts over every shop. */
  abstract health(tx: Tx): Promise<WorkerHealth>;
}
