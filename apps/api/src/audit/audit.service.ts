import { Injectable } from '@nestjs/common';
import type { Tx } from '../db/db.service';

export interface AuditEventInput {
  tenantId: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  /** Never put PII (phone, address, e-mail) here; reference entity ids instead. */
  data?: Record<string, unknown>;
}

/**
 * Writes to the hash-chained, append-only audit log. Always called with the transaction that
 * performs the change, so the audit record commits or rolls back together with it.
 */
@Injectable()
export class AuditService {
  async record(tx: Tx, e: AuditEventInput): Promise<void> {
    await tx.query(
      `INSERT INTO audit_events (tenant_id, actor_user_id, action, entity_type, entity_id, data)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [e.tenantId, e.actorUserId, e.action, e.entityType, e.entityId ?? null, JSON.stringify(e.data ?? {})],
    );
  }

  async list(tx: Tx, afterSeq: number, limit: number) {
    const { rows } = await tx.query(
      `SELECT seq::int AS seq, id, occurred_at AS "occurredAt", actor_user_id AS "actorUserId", action,
              entity_type AS "entityType", entity_id AS "entityId", data, hash
         FROM audit_events WHERE seq > $1 ORDER BY seq LIMIT $2`,
      [afterSeq, limit],
    );
    return rows;
  }

  async verify(tx: Tx) {
    const { rows } = await tx.query(
      `SELECT ok, events_checked::int AS "eventsChecked", first_bad_seq::int AS "firstBadSeq", reason,
              head_hash AS "headHash"
         FROM audit_verify_chain(app_current_tenant())`,
    );
    return rows[0] as { ok: boolean; eventsChecked: number; firstBadSeq: number | null; reason: string | null; headHash: string | null };
  }
}
