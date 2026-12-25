import type { Tx } from '../../../shared/application/transaction';

export interface AuditEventInput {
  tenantId: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  /** Never put PII (phone, address, e-mail) here; reference entity ids instead. */
  data?: Record<string, unknown>;
}

export interface AuditEventView {
  seq: number;
  id: string;
  occurredAt: Date;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  data: Record<string, unknown>;
  hash: string;
}

export interface AuditChainStatus {
  ok: boolean;
  eventsChecked: number;
  firstBadSeq: number | null;
  reason: string | null;
  headHash: string | null;
}

/** Hash-chained, append-only audit log. */
export abstract class AuditLog {
  /**
   * Keeps an entry for the end of the transaction that performs the change: all entries of a transaction are written together, just
   * before its commit, in the order of the calls (ADR-023, LO-1). So an entry takes no lock while the transaction goes on, `occurredAt`
   * is the end of the transaction, and an entry that the database refuses undoes the transaction then, not at the call. The entry
   * commits or rolls back with the change. The reads below do not show it before that.
   */
  abstract record(tx: Tx, event: AuditEventInput): Promise<void>;
  abstract list(tx: Tx, afterSeq: number, limit: number): Promise<AuditEventView[]>;
  abstract verifyCurrentTenant(tx: Tx): Promise<AuditChainStatus>;
  /** The current tenant's newest event (the chain head), or null for an empty chain. */
  abstract head(tx: Tx): Promise<{ seq: number; hash: string } | null>;
  /** Hashes of the current tenant's events at these positions (a missing position is absent from the map). */
  abstract hashesAt(tx: Tx, seqs: readonly number[]): Promise<Map<number, string>>;
}
