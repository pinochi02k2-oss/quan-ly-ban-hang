import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import { AppModule } from '../app.module';
import { loadConfig } from '../config';
import { AnchorAuditHead } from '../modules/audit/application/use-cases/audit-queries';

/**
 * Anchors the audit head of one shop (--tenant <slug>) or of every shop in the write-once store (ADR-015).
 * The same use case as the scheduled `audit.anchor` job; an operator or a cron runs it.
 *   npm run audit:anchor -- [--tenant <slug>]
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
    const anchor = app.get(AnchorAuditHead);
    for (const t of tenants) console.log(JSON.stringify({ tenant: t.slug, ...(await anchor.execute({ tenantId: t.id })) }));
  } finally {
    await app.close();
  }
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
