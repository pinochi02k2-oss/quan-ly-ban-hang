import { runInTrace } from '../../../shared/application/trace-context';
import type { TransactionRunner } from '../../../shared/application/transaction';
import { jobCompleted, jobFailed, noJobLog, publishError, relayError, type JobIds, type JobLog } from '../../../shared/infrastructure/observability/job-log';
import { OutboxDispatcher, traceOf, type OutboxEvent, type OutboxHandler, type OutboxHandlers } from '../application/outbox-dispatcher.port';
import { publishedJobId } from './job-id';
import { OutboxStore } from './outbox-store';

export type { OutboxEvent, OutboxHandler, OutboxHandlers };

export interface RelayOptions {
  batchSize?: number;
  /** How long a claimed event may stay "processing" before it is reclaimed and re-dispatched. */
  leaseSeconds?: number;
  maxAttempts?: number;
  backoffSeconds?: number;
  log?: JobLog;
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
    this.opts = { batchSize: 20, leaseSeconds: 600, maxAttempts: 8, backoffSeconds: 15, log: noJobLog, ...opts };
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
        this.opts.log(publishError(event, err));
        await this.store.fail(event.id, err, this.opts.maxAttempts, this.opts.backoffSeconds);
      }
    }
    return { claimed: claimed.length, dispatched, failed };
  }
}

/** One turn of the worker's loop: an error (e.g. the database is away) is logged by class and code, and the loop goes on. */
export async function relayTurn(relay: Pick<OutboxRelay, 'runOnce'>, log: JobLog): Promise<{ claimed: number; dispatched: number; failed: number }> {
  try {
    return await relay.runOnce();
  } catch (err) {
    log(relayError(err));
    return { claimed: 0, dispatched: 0, failed: 0 };
  }
}

/**
 * Executes handlers immediately in-process (tests, single-process tools). Completion and failure
 * are recorded on the outbox row exactly as the BullMQ worker does.
 */
export class InlineDispatcher extends OutboxDispatcher {
  private readonly store: OutboxStore;

  constructor(
    tx: TransactionRunner,
    private readonly handlers: OutboxHandlers,
    private readonly retry: { maxAttempts: number; backoffSeconds: number } = { maxAttempts: 8, backoffSeconds: 15 },
    private readonly log: JobLog = noJobLog,
  ) {
    super();
    this.store = new OutboxStore(tx);
  }

  async dispatch(event: OutboxEvent): Promise<void> {
    const startedAt = Date.now();
    const ids: JobIds = { topic: event.topic, queue: 'inline', jobId: publishedJobId(event), eventId: event.id, tenantId: event.tenantId, traceId: traceOf(event).traceId, attempt: event.attempts, maxAttempts: this.retry.maxAttempts };
    const times = () => ({ durationMs: Date.now() - startedAt, waitMs: null });
    try {
      const handler = this.handlers[event.topic];
      if (!handler) throw new Error(`no handler for topic ${event.topic}`);
      await runInTrace(traceOf(event), async () => {
        await handler(event);
        await this.store.complete(event.id);
      });
    } catch (err) {
      const status = await this.store.fail(event.id, err, this.retry.maxAttempts, this.retry.backoffSeconds);
      this.log(jobFailed(status === 'pending' ? 'job.retry' : 'job.dead', ids, times(), err));
      return;
    }
    this.log(jobCompleted(ids, times()));
  }
}
