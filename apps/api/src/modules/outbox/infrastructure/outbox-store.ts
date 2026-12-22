import { z } from 'zod';
import type { TransactionRunner } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { maskPii } from '../../../shared/domain/mask-pii';
import type { OutboxEvent } from '../application/outbox-dispatcher.port';

const eventRow = z.object({
  id: z.string(),
  tenantId: z.string(),
  topic: z.string(),
  payload: z.record(z.string(), z.unknown()),
  attempts: z.number().int(),
  traceId: z.string().nullable(),
});

/** What `last_error` keeps: the message with phones, e-mails and long digit runs masked (ADR-022 WO-1). A name or street is not recognised. */
export const storedErrorText = (err: unknown): string => maskPii(err instanceof Error ? err.message : String(err)).text;

/** Cross-tenant outbox state transitions (SECURITY DEFINER functions; payloads carry no PII). */
export class OutboxStore {
  constructor(private readonly tx: TransactionRunner) {}

  claim(limit: number, leaseSeconds: number): Promise<OutboxEvent[]> {
    return this.tx.withoutTenant((t) =>
      queryMany(t, eventRow, 'SELECT id, tenant_id AS "tenantId", topic, payload, attempts, trace_id AS "traceId" FROM outbox_claim($1, $2)', [limit, leaseSeconds]),
    );
  }

  async complete(id: string): Promise<void> {
    await this.tx.withoutTenant((t) => execute(t, 'SELECT outbox_complete($1)', [id]));
  }

  /** Returns the row's new status, or null when it was not `processing`. */
  async fail(id: string, error: unknown, maxAttempts: number, backoffSeconds: number): Promise<string | null> {
    const row = await this.tx.withoutTenant((t) =>
      queryOne(t, z.object({ status: z.string().nullable() }), 'SELECT outbox_fail($1, $2, $3, $4) AS status', [id, storedErrorText(error), maxAttempts, backoffSeconds]),
    );
    return row?.status ?? null;
  }

  /** Returns false when the row was already done or dead. */
  async dead(id: string, error: unknown): Promise<boolean> {
    const row = await this.tx.withoutTenant((t) => queryOne(t, z.object({ changed: z.boolean() }), 'SELECT outbox_dead($1, $2) AS changed', [id, storedErrorText(error)]));
    return row?.changed ?? false;
  }

  async reopen(id: string, leaseSeconds: number): Promise<void> {
    await this.tx.withoutTenant((t) => execute(t, 'SELECT outbox_reopen($1, $2)', [id, leaseSeconds]));
  }
}
