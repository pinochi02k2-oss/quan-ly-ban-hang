import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { AuditLog, type AuditChainStatus, type AuditEventInput, type AuditEventView } from '../application/audit-log.port';

const eventRow = z.object({
  seq: z.number().int(),
  id: z.string(),
  occurredAt: z.date(),
  actorUserId: z.string().nullable(),
  action: z.string(),
  entityType: z.string(),
  entityId: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
  hash: z.string(),
});

const chainRow = z.object({
  ok: z.boolean(),
  eventsChecked: z.number().int(),
  firstBadSeq: z.number().int().nullable(),
  reason: z.string().nullable(),
  headHash: z.string().nullable(),
});

@Injectable()
export class PgAuditLog extends AuditLog {
  async record(tx: Tx, e: AuditEventInput): Promise<void> {
    await execute(
      tx,
      `INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, data)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [e.tenantId, e.actorUserId, e.action, e.entityType, e.entityId ?? null, JSON.stringify(e.data ?? {})],
    );
  }

  list(tx: Tx, afterSeq: number, limit: number): Promise<AuditEventView[]> {
    return queryMany(
      tx,
      eventRow,
      `SELECT seq::int AS seq, id, occurred_at AS "occurredAt", actor_user_id AS "actorUserId", action,
              entity_type AS "entityType", entity_id AS "entityId", data, hash
         FROM audit_logs WHERE seq > $1 ORDER BY seq LIMIT $2`,
      [afterSeq, limit],
    );
  }

  async verifyCurrentTenant(tx: Tx): Promise<AuditChainStatus> {
    const row = await queryOne(
      tx,
      chainRow,
      `SELECT ok, events_checked::int AS "eventsChecked", first_bad_seq::int AS "firstBadSeq", reason,
              head_hash AS "headHash"
         FROM audit_verify_chain(app_current_tenant())`,
    );
    if (!row) throw new Error('audit_verify_chain returned no row');
    return row;
  }
}
