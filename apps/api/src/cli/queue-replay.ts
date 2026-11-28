import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { z } from 'zod';
import { AppModule } from '../app.module';
import { loadConfig } from '../config';
import { AuditLog } from '../modules/audit/application/audit-log.port';
import { QUEUES, redisConnection } from '../modules/outbox/infrastructure/bullmq';
import { replayDeadLetter } from '../modules/outbox/infrastructure/dead-letters';
import { TransactionRunner } from '../shared/application/transaction';

const args = z.object({ queue: z.enum(QUEUES), event: z.uuid(), actor: z.uuid(), reason: z.string().trim().min(5).max(500) });

/**
 * Operator action (runbook "Dead-lettered event"): re-queues one dead-lettered event after its cause is fixed.
 * Audited in the event's tenant with the operator as actor (QUE-02).
 *   npm run queue:replay -- --queue <name> --event <event-id> --actor <user-id> --reason "<why it is safe now>"
 */
async function main() {
  const flag = (name: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const parsed = args.safeParse({ queue: flag('queue'), event: flag('event'), actor: flag('actor'), reason: flag('reason') });
  if (!parsed.success) {
    console.error(`usage: queue:replay --queue <${QUEUES.join('|')}> --event <uuid> --actor <user uuid> --reason "<text>"`);
    process.exit(2);
  }
  const config = loadConfig();
  if (!config.REDIS_URL) throw new Error('REDIS_URL is required: dead letters live in Redis');
  const app = await NestFactory.createApplicationContext(AppModule.register(config), { logger: ['error', 'warn'] });
  try {
    const p = parsed.data;
    const replayId = await replayDeadLetter(
      { queue: p.queue, eventId: p.event, actorUserId: p.actor, reason: p.reason },
      { tx: app.get(TransactionRunner), audit: app.get(AuditLog), settings: { connection: redisConnection(config.REDIS_URL) } },
    );
    console.log(JSON.stringify({ replayed: p.event, queue: p.queue, replayJobId: replayId }));
  } finally {
    await app.close();
  }
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
