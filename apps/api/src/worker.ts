import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { OutboxRelay, type OutboxHandler } from './modules/outbox/infrastructure/outbox-relay';
import { TransactionRunner } from './shared/application/transaction';

/** Phase 0 handlers are no-ops; real consumers (Excel generation, carrier dispatch) come later. */
const handlers: Record<string, OutboxHandler> = {
  'membership.roles_changed': () => Promise.resolve(),
};

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule.register(loadConfig()));
  app.enableShutdownHooks();
  const relay = new OutboxRelay(app.get(TransactionRunner), handlers);
  let stopping = false;
  process.on('SIGINT', () => (stopping = true));
  process.on('SIGTERM', () => (stopping = true));
  console.log('Outbox relay started.');
  while (!stopping) {
    const r = await relay.runOnce().catch((err: unknown) => {
      console.error('relay error', err);
      return { claimed: 0, completed: 0, failed: 0 };
    });
    if (r.claimed === 0) await new Promise((res) => setTimeout(res, 1000));
  }
  await app.close();
}

void main();
