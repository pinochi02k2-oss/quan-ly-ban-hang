import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { z } from 'zod';
import { AppModule } from '../app.module';
import { ReplayDeadEvent } from '../modules/worker-operations/application/use-cases';
import { configOrRefuse, failureText } from './failure-text';

const args = z.object({ tenant: z.uuid(), event: z.uuid(), actor: z.uuid(), reason: z.string().trim().min(5).max(500) });

/**
 * Operator action (runbook "Dead-lettered event"): sends one dead event back to the outbox after its cause is fixed; the
 * worker publishes it within about a second. Needs no Redis. Audited in the shop with the given actor (ADR-022 WO-5).
 * `--actor` is a statement by whoever runs the command, not a login: access to this host is the real control.
 *   npm run queue:replay -- --tenant <shop id> --event <event id> --actor <user id> --reason "<why it is safe now>"
 */
async function main() {
  const flag = (name: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const parsed = args.safeParse({ tenant: flag('tenant'), event: flag('event'), actor: flag('actor'), reason: flag('reason') });
  if (!parsed.success) {
    console.error('usage: queue:replay --tenant <shop uuid> --event <uuid> --actor <user uuid> --reason "<5 to 500 characters>"');
    process.exit(2);
  }
  const p = parsed.data;
  const app = await NestFactory.createApplicationContext(AppModule.register(configOrRefuse()), { logger: ['error', 'warn'] });
  try {
    console.log(JSON.stringify(await app.get(ReplayDeadEvent).execute({ tenantId: p.tenant, eventId: p.event, actorUserId: p.actor, reason: p.reason })));
  } finally {
    await app.close();
  }
}

void main().catch((err: unknown) => {
  console.error(failureText(err));
  process.exit(1);
});
