import { z } from 'zod';
import type { TransactionRunner, Tx } from '../../../shared/application/transaction';
import { execute, queryMany } from '../../../shared/infrastructure/db/sql';

export interface OutboxEvent {
  id: string;
  tenantId: string;
  topic: string;
  payload: Record<string, unknown>;
  attempts: number;
}

/** Handlers run inside a tenant-scoped transaction. Delivery is at-least-once: be idempotent. */
export type OutboxHandler = (event: OutboxEvent, tx: Tx) => Promise<void>;

export interface RelayOptions {
  batchSize?: number;
  leaseSeconds?: number;
  maxAttempts?: number;
  backoffSeconds?: number;
}

const eventRow = z.object({
  id: z.string(),
  tenantId: z.string(),
  topic: z.string(),
  payload: z.record(z.string(), z.unknown()),
  attempts: z.number().int(),
});

export class OutboxRelay {
  private readonly opts: Required<RelayOptions>;

  constructor(
    private readonly tx: TransactionRunner,
    private readonly handlers: Record<string, OutboxHandler>,
    opts: RelayOptions = {},
  ) {
    this.opts = { batchSize: 20, leaseSeconds: 60, maxAttempts: 8, backoffSeconds: 15, ...opts };
  }

  /** Claims and processes one batch. */
  async runOnce(): Promise<{ claimed: number; completed: number; failed: number }> {
    const claimed = await this.tx.withoutTenant((t) =>
      queryMany(t, eventRow, `SELECT id, tenant_id AS "tenantId", topic, payload, attempts FROM outbox_claim($1, $2)`, [
        this.opts.batchSize,
        this.opts.leaseSeconds,
      ]),
    );

    let completed = 0;
    let failed = 0;
    for (const event of claimed) {
      try {
        const handler = this.handlers[event.topic];
        if (!handler) throw new Error(`no handler for topic ${event.topic}`);
        await this.tx.inTenant({ tenantId: event.tenantId }, (t) => handler(event, t));
        await this.tx.withoutTenant((t) => execute(t, 'SELECT outbox_complete($1)', [event.id]));
        completed++;
      } catch (err) {
        failed++;
        const message = err instanceof Error ? err.message : String(err);
        await this.tx.withoutTenant((t) =>
          execute(t, 'SELECT outbox_fail($1, $2, $3, $4)', [event.id, message, this.opts.maxAttempts, this.opts.backoffSeconds]),
        );
      }
    }
    return { claimed: claimed.length, completed, failed };
  }
}
