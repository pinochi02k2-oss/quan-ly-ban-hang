import { z } from 'zod';
import type { TransactionRunner } from '../../../shared/application/transaction';
import { execute, queryMany } from '../../../shared/infrastructure/db/sql';
import type { OutboxEvent } from '../application/outbox-dispatcher.port';

const eventRow = z.object({
  id: z.string(),
  tenantId: z.string(),
  topic: z.string(),
  payload: z.record(z.string(), z.unknown()),
  attempts: z.number().int(),
});

/** Cross-tenant outbox state transitions (SECURITY DEFINER functions; payloads carry no PII). */
export class OutboxStore {
  constructor(private readonly tx: TransactionRunner) {}

  claim(limit: number, leaseSeconds: number): Promise<OutboxEvent[]> {
    return this.tx.withoutTenant((t) =>
      queryMany(t, eventRow, 'SELECT id, tenant_id AS "tenantId", topic, payload, attempts FROM outbox_claim($1, $2)', [limit, leaseSeconds]),
    );
  }

  async complete(id: string): Promise<void> {
    await this.tx.withoutTenant((t) => execute(t, 'SELECT outbox_complete($1)', [id]));
  }

  async fail(id: string, error: string, maxAttempts: number, backoffSeconds: number): Promise<void> {
    await this.tx.withoutTenant((t) => execute(t, 'SELECT outbox_fail($1, $2, $3, $4)', [id, error, maxAttempts, backoffSeconds]));
  }

  async dead(id: string, error: string): Promise<void> {
    await this.tx.withoutTenant((t) => execute(t, 'SELECT outbox_dead($1, $2)', [id, error]));
  }

  async reopen(id: string, leaseSeconds: number): Promise<void> {
    await this.tx.withoutTenant((t) => execute(t, 'SELECT outbox_reopen($1, $2)', [id, leaseSeconds]));
  }
}
