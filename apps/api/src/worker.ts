import 'reflect-metadata';
import { startTracing } from './shared/infrastructure/observability/tracing';
startTracing('lsc-worker');

import { NestFactory } from '@nestjs/core';
import type { Worker } from 'bullmq';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { BullmqDispatcher, QUEUES, redisConnection, startEventWorker, type QueueSettings } from './modules/outbox/infrastructure/bullmq';
import { InlineDispatcher, OutboxRelay, type OutboxHandlers } from './modules/outbox/infrastructure/outbox-relay';
import { TransactionRunner } from './shared/application/transaction';

/** Phase 5 consumers are no-ops; real consumers (Excel, carrier submission, …) arrive in later phases. */
const handlers: OutboxHandlers = {
  'membership.roles_changed': () => Promise.resolve(),
  // Phase 7 consumers: invalidate affected export versions (ORDER_APPROVAL_WORKFLOW), refresh projections.
  'order.created': () => Promise.resolve(),
  'order.changed': () => Promise.resolve(),
  'order.confirmed': () => Promise.resolve(),
  'order.cancelled': () => Promise.resolve(),
  // Phase 7: a ledger change marks affected export/approval versions stale (COD-12).
  'payment.recorded': () => Promise.resolve(),
  'payment.verified': () => Promise.resolve(),
  'payment.rejected': () => Promise.resolve(),
  'payment.refund_recorded': () => Promise.resolve(),
  // Step 6.4: turns stored webhook events into comments.
  'webhook.received': () => Promise.resolve(),
};

async function main() {
  const config = loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule.register(config), { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  const log = app.get(Logger);
  const tx = app.get(TransactionRunner);

  const workers: Worker[] = [];
  let dispatcher: BullmqDispatcher | InlineDispatcher;
  if (config.REDIS_URL) {
    const settings: QueueSettings = { connection: redisConnection(config.REDIS_URL) };
    dispatcher = new BullmqDispatcher(settings);
    for (const q of QUEUES) workers.push(startEventWorker(q, tx, handlers, settings));
    log.log(`Outbox relay + ${workers.length} BullMQ workers started`);
  } else {
    dispatcher = new InlineDispatcher(tx, handlers);
    log.warn('REDIS_URL not set: running outbox handlers inline (development only)');
  }
  const relay = new OutboxRelay(tx, dispatcher);

  let stopping = false;
  process.on('SIGINT', () => (stopping = true));
  process.on('SIGTERM', () => (stopping = true));
  while (!stopping) {
    const r = await relay.runOnce().catch((err: unknown) => {
      log.error({ err }, 'outbox relay error');
      return { claimed: 0, dispatched: 0, failed: 0 };
    });
    if (r.claimed === 0) await new Promise((res) => setTimeout(res, 1000));
  }
  await Promise.all(workers.map((w) => w.close()));
  if (dispatcher instanceof BullmqDispatcher) await dispatcher.close();
  await app.close();
}

void main();
