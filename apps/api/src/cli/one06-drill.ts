import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import { AppModule } from '../app.module';
import { loadConfig } from '../config';
import { regressionAppFrom, sealerFrom } from './drill/app-bindings';
import { DrillRefused, expectedCounts, generateDrillData, onDatabase, parseVolumes, regression, regressionTargetProblem, summarize } from './drill/one06-data';

/**
 * ONE-06 on staging: the restore drill's data set, its summary and its regression (docs/STAGING_RUNBOOK.md §8).
 * Runs in the API image as a one-off task (`dist/cli/one06-drill.js`), or locally against a DISPOSABLE database.
 *
 *   one06-drill.js generate   [--tenants N] [--orders N] [--database NAME]   (or DRILL_TENANTS, DRILL_ORDERS_PER_TENANT)
 *   one06-drill.js summary    [--database NAME]    read-only: counts, fingerprints, schema objects, one digest
 *   one06-drill.js regression --database NAME      the checks on the restored copy (never the task's own database); exit 1 if one fails
 *
 * --database replaces the database name of DATABASE_ADMIN_URL and DATABASE_URL (same host, same roles), so the copy
 * is reached with the task's own secrets. Exit codes: 0 done, 1 error or a failed check, 2 usage, 3 refused.
 * Output is one JSON object per line. No connection string, password or key is ever printed.
 */
const USAGE = 'usage: one06-drill.js generate|summary|regression [--tenants N] [--orders N] [--database NAME]';
const DB_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

class UsageError extends Error {}

function parse(argv: readonly string[]) {
  const [command, ...rest] = argv;
  if (command !== 'generate' && command !== 'summary' && command !== 'regression') throw new UsageError(USAGE);
  const opts: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i]!;
    const value = rest[i + 1];
    // The value of an unknown argument is never printed: it may be a pasted connection string.
    if (!['--tenants', '--orders', '--database'].includes(flag) || value === undefined) throw new UsageError(`unknown or incomplete argument at position ${i + 2}`);
    if (flag !== '--database' && command !== 'generate') throw new UsageError(`${flag} applies to generate only`);
    if (flag in opts) throw new UsageError(`${flag} given twice`);
    opts[flag] = value;
  }
  const database = opts['--database'];
  if (database !== undefined && !DB_NAME.test(database)) throw new UsageError('--database must be a plain PostgreSQL database name (a-z, 0-9, _)');
  return { command, database, tenants: opts['--tenants'] ?? process.env.DRILL_TENANTS, orders: opts['--orders'] ?? process.env.DRILL_ORDERS_PER_TENANT };
}

/**
 * What an unexpected error may print: a PostgreSQL error (it has a SQLSTATE code; its text names a table or a rule,
 * never the password) and the configuration check's own message; anything else only by its name, since an error
 * object or its cause can carry the connection string.
 */
function safeMessage(err: unknown): string {
  if (!(err instanceof Error)) return 'unknown error';
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return `${code}: ${err.message}`;
  if (err.message.startsWith('Invalid configuration:')) return err.message;
  return `${err.name} (message withheld)`;
}

async function main(): Promise<number> {
  let args: ReturnType<typeof parse>;
  try {
    args = parse(process.argv.slice(2));
  } catch (err) {
    console.error((err as Error).message);
    return 2;
  }
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) {
    console.error('DATABASE_ADMIN_URL must be set (the superuser connection of the database host)');
    return 1;
  }
  if (args.command === 'regression') {
    const problem = regressionTargetProblem(adminUrl, args.database);
    if (problem) {
      console.error(problem);
      return 2;
    }
  }
  if (args.database) {
    process.env.DATABASE_ADMIN_URL = onDatabase(adminUrl, args.database);
    if (process.env.DATABASE_URL) process.env.DATABASE_URL = onDatabase(process.env.DATABASE_URL, args.database);
  }
  const database = new URL(process.env.DATABASE_ADMIN_URL!).pathname.slice(1);
  const out = (o: object) => console.log(JSON.stringify({ database, ...o }));

  const admin = new pg.Pool({ connectionString: process.env.DATABASE_ADMIN_URL, max: 4 });
  admin.on('error', () => undefined);
  try {
    if (args.command === 'summary') {
      const c = await admin.connect();
      try {
        out({ step: 'summary', ...(await summarize(c)) });
      } finally {
        c.release();
      }
      return 0;
    }
    const volumes = args.command === 'generate' ? parseVolumes({ tenants: args.tenants, orders: args.orders }) : undefined;
    const app = await NestFactory.createApplicationContext(AppModule.register(loadConfig()), { logger: ['error', 'warn'] });
    try {
      if (volumes) {
        const report = await generateDrillData(admin, sealerFrom(app), volumes, (line) => console.log(line));
        out({ step: 'generate', ...report, expected: expectedCounts(volumes) });
        return 0;
      }
      const checks = await regression(admin, regressionAppFrom(app));
      for (const c of checks) out({ step: 'regression', ...c });
      const failed = checks.filter((c) => !c.ok).length;
      out({ step: 'regression', result: failed === 0 ? 'PASS' : 'FAIL', checks: checks.length, failed });
      return failed === 0 ? 0 : 1;
    } finally {
      await app.close();
    }
  } catch (err) {
    if (err instanceof DrillRefused) {
      out({ step: args.command, refused: err.code, message: err.message });
      return 3;
    }
    out({ step: args.command, error: safeMessage(err) });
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
