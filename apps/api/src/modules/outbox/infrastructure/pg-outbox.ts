import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { queryOne } from '../../../shared/infrastructure/db/sql';
import { Outbox } from '../application/outbox.port';

const idRow = z.object({ id: z.string() });

@Injectable()
export class PgOutbox extends Outbox {
  async enqueue(tx: Tx, tenantId: string, topic: string, payload: Record<string, unknown>): Promise<string> {
    const row = await queryOne(tx, idRow, 'INSERT INTO outbox_events (tenant_id, topic, payload) VALUES ($1, $2, $3) RETURNING id', [
      tenantId,
      topic,
      JSON.stringify(payload),
    ]);
    if (!row) throw new Error('outbox insert returned no id');
    return row.id;
  }
}
