import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import { AppModule } from '../app.module';
import { loadConfig } from '../config';
import { RunDueLookups } from '../modules/shipping/application/lookups';

/**
 * Runs the due carrier lookups of one shop (--tenant <slug>) or of every shop (ADR-016 N-3; Phase 11 step 11.B.8b).
 * The same use case as the `carrier.lookups_due` job. A cron runs it every 30 seconds (founder decision 11.B.8b Q3, Q4;
 * docs/DEPLOYMENT_AND_OPERATIONS.md). It only looks up; it never sends anything to a carrier.
 *   npm run carrier:lookups -- [--tenant <slug>]
 */
async function main() {
  const idx = process.argv.indexOf('--tenant');
  const slug = idx >= 0 ? process.argv[idx + 1] : undefined;
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error('DATABASE_ADMIN_URL is required to list the tenants');
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const tenants = (await admin.query<{ id: string; slug: string }>('SELECT id, slug FROM tenants WHERE $1::text IS NULL OR slug = $1 ORDER BY slug', [slug ?? null])).rows;
  await admin.end();
  if (tenants.length === 0) throw new Error(slug ? `tenant ${slug} not found` : 'no tenants');

  const app = await NestFactory.createApplicationContext(AppModule.register(loadConfig()), { logger: ['error', 'warn'] });
  try {
    const run = app.get(RunDueLookups);
    let failed = 0;
    for (const t of tenants) {
      try {
        console.log(JSON.stringify({ tenant: t.slug, ...(await run.execute({ tenantId: t.id, userId: null })) }));
      } catch (err) {
        failed++; // one shop failing never stops the others
        console.error(JSON.stringify({ tenant: t.slug, error: err instanceof Error ? err.message : String(err) }));
      }
    }
    if (failed > 0) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
