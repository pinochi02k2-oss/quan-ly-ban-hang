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

/** What an operator may see and do with the outbox (ADR-022 WO-5). `health` and `scheduleLookups` cover every shop, the others the current one only. */
export abstract class OutboxOperations {
  abstract find(tx: Tx, eventId: string): Promise<(StoredFailure & { topic: string }) | undefined>;
  /** A dead event waits again with all its attempts. Returns its new replay number, or null when it is not dead. */
  abstract replay(tx: Tx, eventId: string): Promise<number | null>;
  abstract shopExists(tx: Tx): Promise<boolean>;
  abstract listDead(tx: Tx, limit: number): Promise<{ count: number; events: DeadEvent[] }>;
  /** Counts over every shop. */
  abstract health(tx: Tx): Promise<WorkerHealth>;
  /** One `carrier.lookups_due` event for each shop with a due lookup, at most one per slot (WO-4). Returns how many were inserted. */
  abstract scheduleLookups(tx: Tx): Promise<number>;
}
