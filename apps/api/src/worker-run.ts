import { NestFactory } from '@nestjs/core';
import type { Worker } from 'bullmq';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { BullmqDispatcher, redisConnection, type QueueSettings } from './modules/outbox/infrastructure/bullmq';
import { InlineDispatcher, OutboxRelay, relayTurn } from './modules/outbox/infrastructure/outbox-relay';
import { ReadWorkerHealth, ScheduleDueLookups } from './modules/worker-operations/application/use-cases';
import { TransactionRunner } from './shared/application/transaction';
import { jobLogTo } from './shared/infrastructure/observability/job-log';
import { startHealthReports } from './worker-health';
import { startLookupSchedule } from './worker-schedule';
import { buildHandlers } from './worker-handlers';
import { checkQueues, routeOf, startQueueWorkers } from './worker-queues';

/**
 * The worker process: the queue workers, the relay loop, the health report and the lookup schedule, until SIGINT or SIGTERM.
 * It rejects before any of them starts when the configuration, the queue routes or the connection budget is wrong.
 */
export async function runWorker(): Promise<void> {
  const config = loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule.register(config, { databasePoolMax: config.WORKER_DATABASE_POOL_MAX }), { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  const log = app.get(Logger);
  const jobLog = jobLogTo(log);
  const tx = app.get(TransactionRunner);
  const handlers = buildHandlers(app);
  // ADR-022 WO-3: throws before a job, the relay or a timer starts, and the process ends with exit code 1.
  const budget = checkQueues(handlers, config.WORKER_DATABASE_POOL_MAX);
  log.log(`Queue routes checked: ${budget.jobs} jobs at once and ${budget.spare} spare connections, pool of ${budget.pool}`);

  let workers: Worker[] = [];
  let dispatcher: BullmqDispatcher | InlineDispatcher;
  if (config.REDIS_URL) {
    const settings: QueueSettings = { connection: redisConnection(config.REDIS_URL), log: jobLog };
    dispatcher = new BullmqDispatcher(settings, tx, routeOf);
    workers = startQueueWorkers(tx, handlers, settings);
    log.log(`Outbox relay + ${workers.length} BullMQ workers started`);
  } else {
    dispatcher = new InlineDispatcher(tx, handlers, undefined, jobLog);
    log.warn('REDIS_URL not set: running outbox handlers inline (development only)');
  }
  const relay = new OutboxRelay(tx, dispatcher, { log: jobLog });

  const health = app.get(ReadWorkerHealth);
  const stopHealth = startHealthReports(() => health.execute(), jobLog);
  // ADR-022 WO-4: off unless the setting says on; the D2 host's command stays the primary path.
  const schedule = app.get(ScheduleDueLookups);
  const stopSchedule = startLookupSchedule(config.CARRIER_LOOKUP_SCHEDULE, () => schedule.execute(), jobLog);
  log.log(`Schedule of the carrier lookups in this worker: ${config.CARRIER_LOOKUP_SCHEDULE}`);

  let stopping = false;
  process.on('SIGINT', () => (stopping = true));
  process.on('SIGTERM', () => (stopping = true));
  while (!stopping) {
    const r = await relayTurn(relay, jobLog);
    if (r.claimed === 0) await new Promise((res) => setTimeout(res, 1000));
  }
  await Promise.all([stopHealth(), stopSchedule()]);
  await Promise.all(workers.map((w) => w.close()));
  if (dispatcher instanceof BullmqDispatcher) await dispatcher.close();
  await app.close();
}
