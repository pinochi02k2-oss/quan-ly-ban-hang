import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import { AppModule } from '../app.module';
import { MarkStaleVersions } from '../modules/exports/application/versions';
import { configOrRefuse, failureText, Refusal } from './failure-text';
import { recheckVersions, tenantArg } from './shops-loop';

/**
 * Compares every version that is not sent yet with the live data again, and replaces those that differ, for one shop
 * (--tenant <slug>) or for every shop. Normally the event of an order, a payment or a policy does this (ORD-02). A build that
 * compares versions in another way than the one before sends no event, so run it after such a change, also after going back
 * (docs/phase-12/STEP_11D_PLAN.md §5). It can be run at any time and again: a version that still matches stays.
 *   npm run exports:recheck -- [--tenant <slug>]
 */
async function main() {
  const slug = tenantArg(process.argv.slice(2), 'exports:recheck');
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Refusal('DATABASE_ADMIN_URL is required to list the tenants');
  const config = configOrRefuse();
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const tenants = (await admin.query<{ id: string }>('SELECT id FROM tenants WHERE $1::text IS NULL OR slug = $1 ORDER BY slug', [slug])).rows;
  await admin.end();
  if (tenants.length === 0) throw new Refusal(slug ? 'the tenant given by --tenant was not found' : 'no tenants');

  const app = await NestFactory.createApplicationContext(AppModule.register(config), { logger: ['error', 'warn'] });
  try {
    const failed = await recheckVersions(
      tenants.map((t) => t.id),
      app.get(MarkStaleVersions),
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
