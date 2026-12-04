import { Queue } from 'bullmq';
import { z } from 'zod';
import type { TransactionRunner } from '../../../shared/application/transaction';
import type { AuditLog } from '../../audit/application/audit-log.port';
import { dlqName, type EventJobData, type QueueName, type QueueSettings } from './bullmq';
import { OutboxStore } from './outbox-store';

const dlqData = z.object({ eventId: z.string(), tenantId: z.string(), topic: z.string(), payload: z.record(z.string(), z.unknown()) });

/**
 * Operator action: re-queues a dead-lettered event. Audited in the event's tenant (actor, event, queue).
 * The replayed job gets a new job id, because the original failed job is kept for evidence.
 */
export async function replayDeadLetter(
  p: { queue: QueueName; eventId: string; actorUserId: string; reason: string },
  deps: { tx: TransactionRunner; audit: AuditLog; settings: QueueSettings },
): Promise<string> {
  const dlq = new Queue(dlqName(p.queue), { connection: deps.settings.connection, prefix: deps.settings.prefix });
  const main = new Queue(p.queue, { connection: deps.settings.connection, prefix: deps.settings.prefix });
  try {
    const job = await dlq.getJob(p.eventId);
    if (!job) throw new Error(`no dead-lettered job ${p.eventId} in ${dlqName(p.queue)}`);
    const data: EventJobData = dlqData.parse(job.data);
    const replayId = `${data.eventId}:replay:${Date.now()}`;
    await new OutboxStore(deps.tx).reopen(data.eventId, 600);
    await main.add(data.topic, data, { jobId: replayId, attempts: 5, backoff: { type: 'exponential', delay: 2_000 }, removeOnComplete: { age: 24 * 3600 }, removeOnFail: false });
    await deps.tx.inTenant({ tenantId: data.tenantId, userId: p.actorUserId }, (t) =>
      deps.audit.record(t, {
        tenantId: data.tenantId,
        actorUserId: p.actorUserId,
        action: 'queue.dead_letter_replayed',
        entityType: 'outbox_event',
        entityId: data.eventId,
        data: { queue: p.queue, replayJobId: replayId, reason: p.reason },
      }),
    );
    await job.remove();
    return replayId;
  } finally {
    await Promise.all([dlq.close(), main.close()]);
  }
}
