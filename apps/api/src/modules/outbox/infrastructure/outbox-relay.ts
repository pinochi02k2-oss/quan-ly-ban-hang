import type { TransactionRunner } from '../../../shared/application/transaction';
import { OutboxDispatcher, type OutboxEvent, type OutboxHandler, type OutboxHandlers } from '../application/outbox-dispatcher.port';
import { OutboxStore } from './outbox-store';

export type { OutboxEvent, OutboxHandler, OutboxHandlers };

export interface RelayOptions {
  batchSize?: number;
  /** How long a claimed event may stay "processing" before it is reclaimed and re-dispatched. */
  leaseSeconds?: number;
  maxAttempts?: number;
  backoffSeconds?: number;
}

/** Claims outbox events and hands them to the dispatcher. Dispatch failures return the event to the queue. */
export class OutboxRelay {
  private readonly opts: Required<RelayOptions>;
  private readonly store: OutboxStore;

  constructor(
    tx: TransactionRunner,
    private readonly dispatcher: OutboxDispatcher,
    opts: RelayOptions = {},
  ) {
    this.opts = { batchSize: 20, leaseSeconds: 600, maxAttempts: 8, backoffSeconds: 15, ...opts };
    this.store = new OutboxStore(tx);
  }

  async runOnce(): Promise<{ claimed: number; dispatched: number; failed: number }> {
    const claimed = await this.store.claim(this.opts.batchSize, this.opts.leaseSeconds);
    let dispatched = 0;
    let failed = 0;
    for (const event of claimed) {
      try {
        await this.dispatcher.dispatch(event);
        dispatched++;
      } catch (err) {
        failed++;
        await this.store.fail(event.id, err instanceof Error ? err.message : String(err), this.opts.maxAttempts, this.opts.backoffSeconds);
      }
    }
    return { claimed: claimed.length, dispatched, failed };
  }
}

/**
 * Executes handlers immediately in-process (tests, single-process tools). Completion and failure
 * are recorded on the outbox row exactly as the BullMQ worker does.
 */
export class InlineDispatcher extends OutboxDispatcher {
  private readonly store: OutboxStore;

  constructor(
    private readonly tx: TransactionRunner,
    private readonly handlers: OutboxHandlers,
    private readonly retry: { maxAttempts: number; backoffSeconds: number } = { maxAttempts: 8, backoffSeconds: 15 },
  ) {
    super();
    this.store = new OutboxStore(tx);
  }

  async dispatch(event: OutboxEvent): Promise<void> {
    try {
      const handler = this.handlers[event.topic];
      if (!handler) throw new Error(`no handler for topic ${event.topic}`);
      await this.tx.inTenant({ tenantId: event.tenantId }, (t) => handler(event, t));
      await this.store.complete(event.id);
    } catch (err) {
      await this.store.fail(event.id, err instanceof Error ? err.message : String(err), this.retry.maxAttempts, this.retry.backoffSeconds);
    }
  }
}
