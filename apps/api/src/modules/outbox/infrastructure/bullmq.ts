import { Queue, Worker, type ConnectionOptions, type Job, type JobsOptions } from 'bullmq';
import { z } from 'zod';
import type { TransactionRunner } from '../../../shared/application/transaction';
import { OutboxDispatcher, type OutboxEvent, type OutboxHandlers } from '../application/outbox-dispatcher.port';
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

const jobData = z.object({
  eventId: z.string(),
  tenantId: z.string(),
  topic: z.string(),
  payload: z.record(z.string(), z.unknown()),
});
export type EventJobData = z.infer<typeof jobData>;

export interface QueueSettings {
  connection: ConnectionOptions;
  prefix?: string;
  routes?: Readonly<Record<string, QueueName>>;
  attempts?: number;
  backoffMs?: number;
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
      this.queues.set(name, q);
    }
    return q;
  }

  async dispatch(event: OutboxEvent): Promise<void> {
    const data: EventJobData = { eventId: event.id, tenantId: event.tenantId, topic: event.topic, payload: event.payload };
    await this.queue(queueForTopic(event.topic, this.settings.routes)).add(event.topic, data, jobOptions(this.settings, event.id));
  }

  async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}

/**
 * Consumes one queue. Each job runs in its event's tenant RLS context (QUE-03), then completes the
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
  const worker = new Worker(
    name,
    async (job: Job) => {
      const data = jobData.parse(job.data);
      const handler = handlers[data.topic];
      if (!handler) throw new Error(`no handler for topic ${data.topic}`);
      const event: OutboxEvent = { id: data.eventId, tenantId: data.tenantId, topic: data.topic, payload: data.payload, attempts: job.attemptsMade + 1 };
      await tx.inTenant({ tenantId: data.tenantId }, (t) => handler(event, t));
      await store.complete(data.eventId);
    },
    { connection: settings.connection, prefix: settings.prefix, concurrency: settings.concurrency ?? 5 },
  );
  worker.on('failed', (job, err) => {
    if (!job) return;
    const maxAttempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < maxAttempts) return;
    const parsed = jobData.safeParse(job.data);
    if (!parsed.success) return;
    void (async () => {
      await store.dead(parsed.data.eventId, err.message);
      const dlq = new Queue(dlqName(name), { connection: settings.connection, prefix: settings.prefix });
      try {
        await dlq.add(job.name, { ...parsed.data, lastError: err.message, failedAt: new Date().toISOString() }, { jobId: parsed.data.eventId, removeOnComplete: false, removeOnFail: false });
      } finally {
        await dlq.close();
      }
    })();
  });
  return worker;
}

/** Repeating job that runs once per interval no matter how many workers are running (QUE-04). */
export async function upsertSchedule(queue: Queue, schedulerId: string, everyMs: number, topic: string, data: Record<string, unknown>): Promise<void> {
  await queue.upsertJobScheduler(schedulerId, { every: everyMs }, { name: topic, data, opts: { removeOnComplete: { age: 3600 }, removeOnFail: false } });
}
