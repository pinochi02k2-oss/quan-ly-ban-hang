import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { queryMany } from '../../../shared/infrastructure/db/sql';
import { Outbox } from '../application/outbox.port';

const idRow = z.object({ id: z.string() });

@Injectable()
export class PgOutbox extends Outbox {
  async enqueue(tx: Tx, tenantId: string, topic: string, payload: Record<string, unknown>): Promise<string> {
    const [row] = await this.insert(tx, tenantId, topic, [payload]);
    if (!row) throw new Error('outbox insert returned no id');
    return row.id;
  }

  async enqueueAll(tx: Tx, tenantId: string, topic: string, payloads: readonly Record<string, unknown>[]): Promise<void> {
    if (payloads.length > 0) await this.insert(tx, tenantId, topic, payloads);
  }

  private insert(tx: Tx, tenantId: string, topic: string, payloads: readonly Record<string, unknown>[]): Promise<{ id: string }[]> {
    // The trace of the request or job that enqueues them, set by Db (ADR-022 WO-2); an empty setting is none.
    return queryMany(
      tx,
      idRow,
      "INSERT INTO outbox_events (tenant_id, topic, payload, trace_id) SELECT $1, $2, unnest($3::jsonb[]), nullif(current_setting('app.trace_id', true), '')::uuid RETURNING id",
      [tenantId, topic, payloads.map((p) => JSON.stringify(p))],
    );
  }
}
