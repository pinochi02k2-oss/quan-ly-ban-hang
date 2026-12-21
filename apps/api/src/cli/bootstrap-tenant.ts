import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import { AppModule } from '../app.module';
import { loadConfig } from '../config';
import { KeyRing } from '../shared/infrastructure/security/key-ring';
import { BootstrapRefused, BootstrapUsageError, bootstrapTenant, parseBootstrapArgs, PASSWORD_ENV } from './bootstrap/bootstrap-tenant-core';

/**
 * The first shop and its owner on staging (docs/STAGING_RUNBOOK.md §6.1). Runs in the API image as the `bootstrap`
 * one-off task (`dist/cli/bootstrap-tenant.js`):
 *
 *   bootstrap-tenant.js --slug SLUG --name "SHOP NAME" --owner-email EMAIL --owner-name "OWNER NAME"
 *
 * The owner's password comes from BOOTSTRAP_OWNER_PASSWORD (the task definition fills it from Secrets Manager); it is
 * never an argument and never printed. Output: one JSON line, `{"tenantId":…,"slug":…}` on success, or the refusal.
 * Exit codes: 0 done, 1 error, 2 usage (an invalid argument), 3 refused (production label, slug taken, e-mail taken).
 * No connection string, password, key or e-mail is ever printed.
 */

/**
 * What an unexpected error may print: a PostgreSQL error (it has a SQLSTATE code; its message names a table or a rule,
 * never a value) and the configuration check's own message; anything else only by its name.
 */
function safeMessage(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown error';
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return `${code}: ${err.message}`;
  if (err.message.startsWith('Invalid configuration:')) return err.message;
  return `${err.name} (message withheld)`;
}

async function main(): Promise<number> {
  const out = (o: object) => console.log(JSON.stringify(o));
  let args: ReturnType<typeof parseBootstrapArgs>;
  try {
    args = parseBootstrapArgs(process.argv.slice(2), process.env);
  } catch (err) {
    out({ step: 'bootstrap-tenant', usage: err instanceof BootstrapUsageError ? err.message : 'invalid arguments' });
    return 2;
  }
  // Nothing else in this process reads the password: it leaves the environment before the application starts.
  delete process.env[PASSWORD_ENV];
  if (!process.env.DATABASE_ADMIN_URL) {
    out({ step: 'bootstrap-tenant', error: 'DATABASE_ADMIN_URL must be set (the superuser connection of the database host)' });
    return 1;
  }

  const admin = new pg.Pool({ connectionString: process.env.DATABASE_ADMIN_URL, max: 2 });
  admin.on('error', () => undefined);
  try {
    const app = await NestFactory.createApplicationContext(AppModule.register(loadConfig()), { logger: ['error', 'warn'] });
    try {
      out(await bootstrapTenant(admin, app.get(KeyRing), args));
      return 0;
    } finally {
      await app.close();
    }
  } catch (err) {
    if (err instanceof BootstrapRefused) {
      out({ step: 'bootstrap-tenant', refused: err.code, message: err.message });
      return 3;
    }
    out({ step: 'bootstrap-tenant', error: safeMessage(err) });
    return 1;
  } finally {
    await admin.end();
  }
}

void main().then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    process.exitCode = 1;
  },
);
