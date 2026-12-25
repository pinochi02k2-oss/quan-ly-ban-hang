import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { writeLast } from '../../../shared/infrastructure/db/db';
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

const seqHash = z.object({ seq: z.number().int(), hash: z.string() });

interface KeptEntry {
  action: string;
  json: string;
}

/**
 * All entries of a transaction with one statement, just before its commit, so the audit lock of the shop is held for a moment only.
 * The trigger of the table builds the chain row by row, in the order of the calls. Adds `_trace` inside `data`, where the hash chain
 * covers it (ADR-022 WO-2); the key is reserved: a caller's own is dropped.
 */
async function writeEntries(tx: Tx, entries: readonly KeptEntry[]): Promise<void> {
  try {
    await execute(
      tx,
      `INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, data)
       SELECT e.tenant_id, e.actor_user_id, e.action, e.entity_type, e.entity_id, (e.data - '_trace') || CASE
                WHEN nullif(current_setting('app.trace_id', true), '') IS NULL THEN '{}'::jsonb
                ELSE jsonb_build_object('_trace', jsonb_build_object(
                  'id', current_setting('app.trace_id', true),
                  'eventId', nullif(current_setting('app.trace_event_id', true), '')))
              END
         FROM ROWS FROM (jsonb_to_recordset($1::jsonb)
                AS ("tenantId" uuid, "actorUserId" uuid, action text, "entityType" text, "entityId" text, data jsonb))
              WITH ORDINALITY AS e(tenant_id, actor_user_id, action, entity_type, entity_id, data, n)
        ORDER BY e.n`,
      [`[${entries.map((e) => e.json).join(',')}]`],
    );
  } catch (err) {
    // Far from the calls, so the error says which entries it is about. It stays the same error: the worker logs its class and code.
    if (err instanceof Error) err.message = `audit entries (${[...new Set(entries.map((e) => e.action))].join(', ')}): ${err.message}`;
    throw err;
  }
}

@Injectable()
export class PgAuditLog extends AuditLog {
  async record(tx: Tx, e: AuditEventInput): Promise<void> {
    // The text is made now: what the caller changes later does not reach the entry.
    const json = JSON.stringify({ tenantId: e.tenantId, actorUserId: e.actorUserId, action: e.action, entityType: e.entityType, entityId: e.entityId ?? null, data: e.data ?? {} });
    writeLast(tx, writeEntries, { action: e.action, json });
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

  async head(tx: Tx): Promise<{ seq: number; hash: string } | null> {
    return (await queryOne(tx, seqHash, 'SELECT seq::int AS seq, hash FROM audit_logs ORDER BY seq DESC LIMIT 1')) ?? null;
  }

  async hashesAt(tx: Tx, seqs: readonly number[]): Promise<Map<number, string>> {
    if (seqs.length === 0) return new Map();
    const rows = await queryMany(tx, seqHash, 'SELECT seq::int AS seq, hash FROM audit_logs WHERE seq = ANY($1::bigint[])', [seqs]);
    return new Map(rows.map((r) => [r.seq, r.hash]));
  }
}
