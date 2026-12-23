import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import { AppModule } from '../app.module';
import { RunDueLookups } from '../modules/shipping/application/lookups';
import { ReadWorkerHealth } from '../modules/worker-operations/application/use-cases';
import { configOrRefuse, failureText, Refusal } from './failure-text';
import { lookupsThenHealth } from './lookups-loop';

/**
 * Runs the due carrier lookups of one shop (--tenant <slug>) or of every shop (ADR-016 N-3; Phase 11 step 11.B.8b).
 * The same use case as the `carrier.lookups_due` job. A cron runs it every 30 seconds (founder decision 11.B.8b Q3, Q4;
 * docs/DEPLOYMENT_AND_OPERATIONS.md). It only looks up; it never sends anything to a carrier.
 * It ends with one `worker.health` line (ADR-022 WO-1).
 *   npm run carrier:lookups -- [--tenant <slug>]
 */
async function main() {
  const idx = process.argv.indexOf('--tenant');
  const slug = idx >= 0 ? process.argv[idx + 1] : undefined;
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Refusal('DATABASE_ADMIN_URL is required to list the tenants');
  const config = configOrRefuse();
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const tenants = (await admin.query<{ id: string }>('SELECT id FROM tenants WHERE $1::text IS NULL OR slug = $1 ORDER BY slug', [slug ?? null])).rows;
  await admin.end();
  if (tenants.length === 0) throw new Refusal(slug ? 'the tenant given by --tenant was not found' : 'no tenants');

  const app = await NestFactory.createApplicationContext(AppModule.register(config), { logger: ['error', 'warn'] });
  try {
    const health = app.get(ReadWorkerHealth);
    const failed = await lookupsThenHealth(
      tenants.map((t) => t.id),
      app.get(RunDueLookups),
      () => health.execute(),
      console,
    );
    if (failed > 0) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void main().catch((err: unknown) => {
  console.error(failureText(err));
  process.exit(1);
});
