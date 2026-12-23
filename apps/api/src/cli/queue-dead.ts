import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { z } from 'zod';
import { AppModule } from '../app.module';
import { ListDeadEvents } from '../modules/worker-operations/application/use-cases';
import { configOrRefuse, failureText } from './failure-text';

/**
 * Read-only list of one shop's dead events, newest first, at most 100: id, topic, creation time, error class and code (ADR-022
 * WO-5). No message and no payload. The last line holds the count.
 *   npm run queue:dead -- --tenant <shop id>
 */
async function main() {
  const i = process.argv.indexOf('--tenant');
  const tenant = z.uuid().safeParse(i >= 0 ? process.argv[i + 1] : undefined);
  if (!tenant.success) {
    console.error('usage: queue:dead --tenant <shop uuid>');
    process.exit(2);
  }
  const app = await NestFactory.createApplicationContext(AppModule.register(configOrRefuse()), { logger: ['error', 'warn'] });
  try {
    const { count, events } = await app.get(ListDeadEvents).execute(tenant.data);
    for (const e of events) console.log(JSON.stringify(e));
    console.log(JSON.stringify({ count, shown: events.length }));
  } finally {
    await app.close();
  }
}

void main().catch((err: unknown) => {
  console.error(failureText(err));
  process.exit(1);
});
