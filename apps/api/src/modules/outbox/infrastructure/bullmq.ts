import { Job, Queue, Worker, type ConnectionOptions, type JobsOptions } from 'bullmq';
import { z } from 'zod';
import { runInTrace } from '../../../shared/application/trace-context';
import type { TransactionRunner } from '../../../shared/application/transaction';
import { describeError, jobCompleted, jobFailed, jobStalled, noJobLog, workerError, type JobIds, type JobLog, type JobTimes } from '../../../shared/infrastructure/observability/job-log';
import { OutboxDispatcher, traceOf, type OutboxEvent, type OutboxHandlers } from '../application/outbox-dispatcher.port';
import { OutboxStore } from './outbox-store';

/** Queues per concern (ADR-008). Topics not listed go to "events". */
export const QUEUES = ['events', 'consolidation', 'excel', 'carrier-submit', 'tracking', 'followup', 'ai', 'notifications', 'reconciliation', 'retention'] as const;
export type QueueName = (typeof QUEUES)[number];

export const dlqName = (q: QueueName) => `${q}-dlq`;

/** BullMQ connection options from a redis:// or rediss:// URL. Workers require maxRetriesPerRequest = null. */
export function redisConnection(url: string): ConnectionOptions {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port || 6379),
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    db: u.pathname.length > 1 ? Number(u.pathname.slice(1)) : 0,
    tls: u.protocol === 'rediss:' ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}

export function queueForTopic(topic: string, routes: Readonly<Record<string, QueueName>> = {}): QueueName {
  return routes[topic] ?? 'events';
}

export const jobData = z.object({
  eventId: z.string(),
  tenantId: z.string(),
  topic: z.string(),
  payload: z.record(z.string(), z.unknown()),
  /** Optional: a relay from before 11.H.2a sends none. A malformed one counts as none and never fails the job. */
  traceId: z.uuid().optional().catch(undefined),
});
export type EventJobData = z.infer<typeof jobData>;

/** The trace a job runs under: its own, or its event's id; null when the data is not an event's. For log lines, which are written outside the job's context. */
export function traceIdInJob(raw: unknown): string | null {
  const data = jobData.safeParse(raw);
  return data.success ? (data.data.traceId ?? data.data.eventId) : null;
}

export interface QueueSettings {
  connection: ConnectionOptions;
  prefix?: string;
  routes?: Readonly<Record<string, QueueName>>;
  attempts?: number;
  backoffMs?: number;
  log?: JobLog;
  /** Tests only (WRK-04): BullMQ's defaults (30 s each) apply in the worker. */
  stall?: { lockDurationMs: number; checkIntervalMs: number };
}

function jobOptions(s: QueueSettings, eventId: string): JobsOptions {
  return {
    // jobId = outbox event id: re-publishing the same event while its job exists is a no-op (QUE-01).
    jobId: eventId,
    attempts: s.attempts ?? 5,
    backoff: { type: 'exponential', delay: s.backoffMs ?? 2_000 },
    // Keep finished jobs for a day so late re-publishes are still de-duplicated.
    removeOnComplete: { age: 24 * 3600 },
    removeOnFail: false,
  };
}

/** Publishes claimed outbox events to BullMQ. */
export class BullmqDispatcher extends OutboxDispatcher {
  private readonly queues = new Map<QueueName, Queue>();

  constructor(private readonly settings: QueueSettings) {
    super();
  }

  queue(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, { connection: this.settings.connection, prefix: this.settings.prefix });
      // Without a listener BullMQ prints the raw error to the console.
      q.on('error', (err) => (this.settings.log ?? noJobLog)(workerError(name, err)));
      this.queues.set(name, q);
    }
    return q;
  }

  async dispatch(event: OutboxEvent): Promise<void> {
    const data: EventJobData = { eventId: event.id, tenantId: event.tenantId, topic: event.topic, payload: event.payload, ...(event.traceId ? { traceId: event.traceId } : {}) };
    await this.queue(queueForTopic(event.topic, this.settings.routes)).add(event.topic, data, jobOptions(this.settings, event.id));
  }

  async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}

/**
 * What BullMQ gets instead of the original error: it stores the message and stack of every failed attempt in Redis, so
 * this one holds only class and code (ADR-022 WO-1). The original stays in memory for the listener.
 * Its name is fixed: BullMQ recognises its control errors (UnrecoverableError, DelayedError, …) by name.
 */
export class JobFailure extends Error {
  readonly #original: unknown;

  constructor(original: unknown) {
    const { errorClass, errorCode } = describeError(original);
    super(`${errorClass}:${errorCode}`);
    this.name = 'JobFailure';
    this.stack = '';
    this.#original = original;
  }

  /** An error that is not a JobFailure comes from BullMQ itself (e.g. a stalled job). */
  static originalOf(err: unknown): unknown {
    return err instanceof JobFailure ? err.#original : err;
  }
}

function idsOf(queue: string, jobId: string | null, job: Job | undefined, attempt: number | null): JobIds {
  const data = jobData.safeParse(job?.data);
  return {
    topic: job?.name ?? null,
    queue,
    jobId,
    eventId: data.success ? data.data.eventId : null,
    tenantId: data.success ? data.data.tenantId : null,
    traceId: traceIdInJob(job?.data),
    attempt,
    maxAttempts: job ? (job.opts.attempts ?? 1) : null,
  };
}

function timesOf(job: Job): JobTimes {
  const started = job.processedOn;
  if (started === undefined) return { durationMs: null, waitMs: null };
  return { durationMs: Math.max(0, (job.finishedOn ?? Date.now()) - started), waitMs: Math.max(0, started - job.timestamp) };
}

/**
 * Consumes one queue. The handler opens its own transaction for the event's tenant (QUE-03); then the worker completes the
 * outbox row. After the final failed attempt the event is dead-lettered: outbox row → "dead" and a
 * copy of the job goes to "<queue>-dlq" for inspection and audited manual replay (QUE-02).
 */
export function startEventWorker(
  name: QueueName,
  tx: TransactionRunner,
  handlers: OutboxHandlers,
  settings: QueueSettings & { concurrency?: number },
): Worker {
  const store = new OutboxStore(tx);
  const log = settings.log ?? noJobLog;
  const worker = new Worker(
    name,
    async (job: Job) => {
      try {
        const data = jobData.parse(job.data);
        const handler = handlers[data.topic];
        if (!handler) throw new Error(`no handler for topic ${data.topic}`);
        const event: OutboxEvent = { id: data.eventId, tenantId: data.tenantId, topic: data.topic, payload: data.payload, attempts: job.attemptsMade + 1, traceId: data.traceId ?? null };
        await runInTrace(traceOf(event), async () => {
          await handler(event);
          await store.complete(event.id);
        });
      } catch (err) {
        throw new JobFailure(err); // also for a database error of complete(): nothing raw reaches Redis
      }
    },
    {
      connection: settings.connection,
      prefix: settings.prefix,
      concurrency: settings.concurrency ?? 5,
      ...(settings.stall ? { lockDuration: settings.stall.lockDurationMs, stalledInterval: settings.stall.checkIntervalMs } : {}),
    },
  );
  worker.on('error', (err) => log(workerError(name, err)));
  worker.on('completed', (job) => log(jobCompleted(idsOf(name, job.id ?? null, job, job.attemptsMade), timesOf(job))));
  worker.on('stalled', (jobId) => {
    // BullMQ passes only the id. A stalled job runs again, or fails for good and reaches the 'failed' listener.
    void Job.fromId(worker, jobId)
      .then((job) => log(jobStalled(idsOf(name, jobId, job, job ? (job.finishedOn ? job.attemptsMade : job.attemptsMade + 1) : null))))
      .catch((err: unknown) => log(workerError(name, err)));
  });
  worker.on('failed', (job, err) => {
    if (!job) return;
    const original = JobFailure.originalOf(err);
    // BullMQ can give a job up before its last attempt (stalled twice): only a finished job has `finishedOn` (F-9, WRK-04).
    const final = job.finishedOn !== undefined || job.attemptsMade >= (job.opts.attempts ?? 1);
    log(jobFailed(final ? 'job.dead' : 'job.retry', idsOf(name, job.id ?? null, job, job.attemptsMade), timesOf(job), original));
    if (!final) return;
    const parsed = jobData.safeParse(job.data);
    if (!parsed.success) return;
    void (async () => {
      // No copy for a row that is already done: replaying it would run finished work again.
      if (!(await store.dead(parsed.data.eventId, original))) return;
      const dlq = new Queue(dlqName(name), { connection: settings.connection, prefix: settings.prefix });
      dlq.on('error', (e) => log(workerError(dlqName(name), e)));
      try {
        await dlq.add(job.name, { ...parsed.data, ...describeError(original), failedAt: new Date().toISOString() }, { jobId: parsed.data.eventId, removeOnComplete: false, removeOnFail: false });
      } finally {
        await dlq.close();
      }
    })().catch((e: unknown) => log(workerError(name, e))); // unhandled, it would end the process
  });
  return worker;
}

/** Repeating job that runs once per interval no matter how many workers are running (QUE-04). */
export async function upsertSchedule(queue: Queue, schedulerId: string, everyMs: number, topic: string, data: Record<string, unknown>): Promise<void> {
  await queue.upsertJobScheduler(schedulerId, { every: everyMs }, { name: topic, data, opts: { removeOnComplete: { age: 3600 }, removeOnFail: false } });
}
