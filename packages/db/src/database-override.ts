/**
 * The ONE-06 drill on staging (docs/STAGING_RUNBOOK.md §8): run a READ-ONLY command of this package against another
 * database of the same server, such as the restored copy, with the task's own DATABASE_ADMIN_URL. Only the database
 * name changes; host, port, user and password stay. Pure, so the tests need no server.
 */
import { UsageError } from './cli/args.ts';

/** The commands that may run on another database: they only read. Never migrate, provision or reset. */
export const READ_ONLY_COMMANDS = ['migrate-status', 'preflight-0041', 'preflight-o08'] as const;
export type ReadOnlyCommand = (typeof READ_ONLY_COMMANDS)[number];

const DB_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export const ON_DATABASE_USAGE = `usage: on-database.ts <database> <${READ_ONLY_COMMANDS.join('|')}>`;

/** `<database> <command>`, nothing else. A value is never printed: it may be a pasted connection string. */
export function parseOnDatabaseArgs(argv: readonly string[]): { database: string; command: ReadOnlyCommand } {
  if (argv.length !== 2) throw new UsageError(`expected 2 arguments, got ${argv.length}`);
  const [database, command] = argv as [string, string];
  if (!DB_NAME.test(database)) throw new UsageError('the database must be a plain PostgreSQL database name (a-z, 0-9, _)');
  if (!(READ_ONLY_COMMANDS as readonly string[]).includes(command)) throw new UsageError(`the command must be one of ${READ_ONLY_COMMANDS.join(', ')}`);
  return { database, command: command as ReadOnlyCommand };
}

/** The same connection string with another database name. */
export function withDatabase(url: string, database: string): string {
  if (!DB_NAME.test(database)) throw new UsageError('the database must be a plain PostgreSQL database name (a-z, 0-9, _)');
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}
