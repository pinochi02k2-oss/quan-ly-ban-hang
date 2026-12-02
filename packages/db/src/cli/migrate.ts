/**
 * Applies the pending migrations, all in one transaction. A held migration is never applied: while one is pending
 * the run is refused, and with --stop-before-held it applies only what comes before it (ADR-018 D1).
 * Exit codes: see EXIT in ./args.ts.
 */
import { STOP_BEFORE_HELD_MESSAGE } from '../held.ts';
import { migrate } from '../migrate.ts';
import { EXIT, exitCodeOf, failureLine, hintFor, MIGRATE_USAGE, parseMigrateArgs, STOP_FLAG, UsageError, type MigrateArgs } from './args.ts';

async function main(): Promise<number> {
  let args: MigrateArgs;
  try {
    args = parseMigrateArgs(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`${err.message}\n${MIGRATE_USAGE}`);
    return EXIT.USAGE;
  }

  const adminUrl = process.env.DATABASE_ADMIN_URL;
  const appPassword = process.env.APP_DB_PASSWORD;
  if (!adminUrl || !appPassword) {
    console.error('DATABASE_ADMIN_URL and APP_DB_PASSWORD must be set (see .env.example).');
    return EXIT.ERROR;
  }

  // migrate() prints the notice itself whenever it stops; seeing it is how this command knows that it stopped.
  let stopped = false;
  const log = (message: string) => {
    if (message === STOP_BEFORE_HELD_MESSAGE) stopped = true;
    console.log(message);
  };

  try {
    const applied = await migrate(adminUrl, { appPassword, stopBeforeHeld: args.stopBeforeHeld, log });
    if (stopped) {
      console.log(`${applied.length} migration(s) applied, before the held migration.`);
      console.log(`The database is NOT up to date: a held migration is pending (${STOP_FLAG} was given).`);
    } else {
      console.log(applied.length ? `${applied.length} migration(s) applied.` : 'Database is up to date.');
    }
    return EXIT.OK;
  } catch (err) {
    // Only the message: an error object can carry the connection string, password included.
    console.error(failureLine(err));
    const hint = hintFor(err);
    if (hint) console.error(hint);
    return exitCodeOf(err);
  }
}

process.exitCode = await main();
