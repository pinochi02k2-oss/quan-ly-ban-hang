import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import type { WorkerHealth } from '../../../shared/application/worker-health';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { parseErrorSummary } from '../../../shared/infrastructure/observability/job-log';
import { OutboxOperations, type DeadEvent, type StoredFailure } from '../application/outbox-operations.port';

const int = z.number().int();
const healthRow = z.object({
  deadEvents: int,
  stuckEvents: int,
  reclaimedEvents: int,
  oldestWaitingSeconds: int,
  lookupsLate: int,
  unknownOver1h: int,
  unknownOver25h: int,
  requestingExpired: int,
});
const foundRow = z.object({ topic: z.string(), lastError: z.string().nullable() });
const deadRow = foundRow.extend({ id: z.string(), createdAt: z.date() });

/** Reads only the `[Class:CODE] ` that `storedErrorText` puts first. */
export function storedSummary(lastError: string | null): StoredFailure {
  const prefix = /^\[([^\]\s]{1,140})\] /.exec(lastError ?? '')?.[1];
  return (prefix ? parseErrorSummary(prefix) : null) ?? { errorClass: 'UNKNOWN', errorCode: 'UNKNOWN' };
}

@Injectable()
export class PgOutboxOperations extends OutboxOperations {
  async find(tx: Tx, eventId: string): Promise<(StoredFailure & { topic: string }) | undefined> {
    const r = await queryOne(tx, foundRow, 'SELECT topic, last_error AS "lastError" FROM outbox_events WHERE id = $1', [eventId]);
    return r && { topic: r.topic, ...storedSummary(r.lastError) };
  }

  async replay(tx: Tx, eventId: string): Promise<number | null> {
    const r = await queryOne(tx, z.object({ replay: int.nullable() }), 'SELECT outbox_replay($1) AS replay', [eventId]);
    return r?.replay ?? null;
  }

  async shopExists(tx: Tx): Promise<boolean> {
    return !!(await queryOne(tx, z.object({ id: z.string() }), 'SELECT id FROM tenants WHERE id = app_current_tenant()'));
  }

  async listDead(tx: Tx, limit: number): Promise<{ count: number; events: DeadEvent[] }> {
    const dead = await queryOne(tx, z.object({ n: int }), "SELECT count(*)::int AS n FROM outbox_events WHERE status = 'dead'");
    const rows = await queryMany(
      tx,
      deadRow,
      `SELECT id, topic, created_at AS "createdAt", last_error AS "lastError" FROM outbox_events WHERE status = 'dead' ORDER BY created_at DESC, id LIMIT $1`,
      [limit],
    );
    return { count: dead?.n ?? 0, events: rows.map((r) => ({ id: r.id, topic: r.topic, createdAt: r.createdAt, ...storedSummary(r.lastError) })) };
  }

  async health(tx: Tx): Promise<WorkerHealth> {
    const r = await queryOne(
      tx,
      healthRow,
      `SELECT dead_events AS "deadEvents", stuck_events AS "stuckEvents", reclaimed_events AS "reclaimedEvents", oldest_waiting_seconds AS "oldestWaitingSeconds",
              lookups_late AS "lookupsLate", unknown_over_1h AS "unknownOver1h", unknown_over_25h AS "unknownOver25h", requesting_expired AS "requestingExpired"
         FROM worker_health()`,
    );
    if (!r) throw new Error('worker_health returned no row');
    return r;
  }

  async scheduleLookups(tx: Tx): Promise<number> {
    // The function limits its waits for locks itself (0061); this limits the whole call.
    await execute(tx, "SELECT set_config('statement_timeout', '8000', true)");
    const r = await queryOne(tx, z.object({ inserted: int }), 'SELECT outbox_schedule_lookups() AS inserted');
    if (!r) throw new Error('outbox_schedule_lookups returned no row');
    return r.inserted;
  }
}
