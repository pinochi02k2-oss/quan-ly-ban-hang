import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import { AppModule } from '../app.module';
import { loadConfig } from '../config';
import { ReencryptTenant } from '../modules/keys/application/reencrypt';
import { KeyManagement } from '../shared/application/keys';

/**
 * Key operations (ADR-014), run by an operator:
 *   npm run keys -w @lsc/api -- rotate    --tenant <slug>   new data key; the old one is retired (still decrypts)
 *   npm run keys -w @lsc/api -- rewrap    --tenant <slug>   re-wrap every data key under the active KEK
 *   npm run keys -w @lsc/api -- reencrypt --tenant <slug>   re-seal current data under the active data key
 * The tenant slug is resolved with DATABASE_ADMIN_URL (the app role cannot read tenants without a context).
 */
async function main() {
  const [command, flag, slug] = process.argv.slice(2);
  if (!command || !['rotate', 'rewrap', 'reencrypt'].includes(command) || flag !== '--tenant' || !slug) {
    console.error('usage: keys <rotate|rewrap|reencrypt> --tenant <slug>');
    process.exit(2);
  }
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error('DATABASE_ADMIN_URL is required to resolve the tenant');
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  const tenant = (await admin.query<{ id: string }>('SELECT id FROM tenants WHERE slug = $1', [slug])).rows[0];
  await admin.end();
  if (!tenant) throw new Error(`no tenant ${slug}`);

  const app = await NestFactory.createApplicationContext(AppModule.register(loadConfig()), { logger: ['error', 'warn'] });
  try {
    const keys = app.get(KeyManagement);
    const result =
      command === 'rotate'
        ? await keys.rotateDataKey(tenant.id)
        : command === 'rewrap'
          ? { rewrapped: await keys.rewrapDataKeys(tenant.id) }
          : await app.get(ReencryptTenant).execute(tenant.id);
    console.log(JSON.stringify({ command, tenant: slug, ...result }));
  } finally {
    await app.close();
  }
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
