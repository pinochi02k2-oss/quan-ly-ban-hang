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

/**
 * Hash-chained, append-only audit log. record() must be called with the transaction that performs
 * the change, so the audit entry commits or rolls back together with it.
 */
export abstract class AuditLog {
  abstract record(tx: Tx, event: AuditEventInput): Promise<void>;
  abstract list(tx: Tx, afterSeq: number, limit: number): Promise<AuditEventView[]>;
  abstract verifyCurrentTenant(tx: Tx): Promise<AuditChainStatus>;
  /** The current tenant's newest event (the chain head), or null for an empty chain. */
  abstract head(tx: Tx): Promise<{ seq: number; hash: string } | null>;
  /** Hashes of the current tenant's events at these positions (a missing position is absent from the map). */
  abstract hashesAt(tx: Tx, seqs: readonly number[]): Promise<Map<number, string>>;
}
