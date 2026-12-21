/**
 * `node src/cli/on-database.ts <database> <migrate-status|preflight-0041|preflight-o08>`: runs one read-only command of
 * this package against another database of the same server (the ONE-06 drill's restored copy, STAGING_RUNBOOK §8).
 * DATABASE_ADMIN_URL keeps its host and credentials; only the database name is replaced. Exit 2 on a wrong argument;
 * otherwise the exit code of the command.
 */
import { UsageError } from './args.ts';
import { ON_DATABASE_USAGE, parseOnDatabaseArgs, withDatabase } from '../database-override.ts';

let target: ReturnType<typeof parseOnDatabaseArgs> | undefined;
try {
  target = parseOnDatabaseArgs(process.argv.slice(2));
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) throw new Error('DATABASE_ADMIN_URL must be set (see .env.example).');
  process.env.DATABASE_ADMIN_URL = withDatabase(url, target.database);
} catch (err) {
  console.error(err instanceof UsageError ? `${err.message}\n${ON_DATABASE_USAGE}` : (err as Error).message);
  process.exitCode = err instanceof UsageError ? 2 : 1;
}
if (target) {
  console.log(`on database: ${target.database}`);
  // The commands read their own arguments: they take none.
  process.argv.splice(2);
  await import(`./${target.command}.ts`);
}
