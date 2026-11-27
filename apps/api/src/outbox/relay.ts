import type { Db, Tx } from '../db/db.service';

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

export class OutboxRelay {
  private readonly opts: Required<RelayOptions>;

  constructor(
    private readonly db: Db,
    private readonly handlers: Record<string, OutboxHandler>,
    opts: RelayOptions = {},
  ) {
    this.opts = { batchSize: 20, leaseSeconds: 60, maxAttempts: 8, backoffSeconds: 15, ...opts };
  }

  /** Claims and processes one batch. Returns how many events were completed. */
  async runOnce(): Promise<{ claimed: number; completed: number; failed: number }> {
    const claimed = await this.db.withoutTenant(async (tx) => {
      const { rows } = await tx.query(
        `SELECT id, tenant_id AS "tenantId", topic, payload, attempts FROM outbox_claim($1, $2)`,
        [this.opts.batchSize, this.opts.leaseSeconds],
      );
      return rows as OutboxEvent[];
    });

    let completed = 0;
    let failed = 0;
    for (const event of claimed) {
      try {
        const handler = this.handlers[event.topic];
        if (!handler) throw new Error(`no handler for topic ${event.topic}`);
        await this.db.withTenant({ tenantId: event.tenantId }, (tx) => handler(event, tx));
        await this.db.withoutTenant((tx) => tx.query('SELECT outbox_complete($1)', [event.id]));
        completed++;
      } catch (err) {
        failed++;
        await this.db.withoutTenant((tx) =>
          tx.query('SELECT outbox_fail($1, $2, $3, $4)', [
            event.id,
            (err as Error).message,
            this.opts.maxAttempts,
            this.opts.backoffSeconds,
          ]),
        );
      }
    }
    return { claimed: claimed.length, completed, failed };
  }
}
