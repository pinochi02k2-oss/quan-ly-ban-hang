import { Injectable } from '@nestjs/common';
import type { Tx } from '../db/db.service';

@Injectable()
export class OutboxService {
  /** Enqueue inside the domain transaction. Payload must not contain PII. */
  async enqueue(tx: Tx, tenantId: string, topic: string, payload: Record<string, unknown>): Promise<string> {
    const { rows } = await tx.query<{ id: string }>(
      'INSERT INTO outbox (tenant_id, topic, payload) VALUES ($1, $2, $3) RETURNING id',
      [tenantId, topic, JSON.stringify(payload)],
    );
    return rows[0]!.id;
  }
}
