import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { Db } from './db/db.service';
import { OutboxRelay, type OutboxHandler } from './outbox/relay';

/** Phase 0 handlers are no-ops; real consumers (Excel generation, carrier dispatch) arrive later. */
const handlers: Record<string, OutboxHandler> = {
  'membership.roles_changed': async () => {},
};

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule.register(loadConfig()));
  app.enableShutdownHooks();
  const relay = new OutboxRelay(app.get(Db), handlers);
  let stopping = false;
  process.on('SIGINT', () => (stopping = true));
  process.on('SIGTERM', () => (stopping = true));
  console.log('Outbox relay started.');
  while (!stopping) {
    const r = await relay.runOnce().catch((err) => {
      console.error('relay error', err);
      return { claimed: 0, completed: 0, failed: 0 };
    });
    if (r.claimed === 0) await new Promise((res) => setTimeout(res, 1000));
  }
  await app.close();
}

void main();
