/**
 * Prints the target of a migration run, what is recorded, and what a run would do with and without
 * --stop-before-held. Read-only: applies nothing. Exits 0 whenever it could read the database, also when it
 * predicts that a run would be refused (ADR-018 D1).
 */
import { migrationStatus, type MigrationStatus, type Outcome } from '../status.ts';
import { cliWording, EXIT, parseStatusArgs, STATUS_USAGE, UsageError } from './args.ts';

const show = (value: string | boolean | null) => (value === null ? 'unknown' : String(value));

function describe(outcome: Outcome): string {
  if (outcome.result === 'would_apply') return `apply ${outcome.files.length} file(s)`;
  if (outcome.result === 'would_stop_before_held') return `apply ${outcome.files.length} file(s), then stop before ${outcome.held}`;
  return `be refused (${outcome.code}): ${cliWording(outcome.code, outcome.detail)}`;
}

function print(status: MigrationStatus): void {
  const { target, applied, pending, unknown, held, session, outcomes } = status;
  console.log(`host: ${target.host}`);
  console.log(`port: ${target.port}`);
  console.log(`database: ${target.database}`);
  console.log(`user: ${target.user}`);
  console.log(`server version: ${target.serverVersion}`);
  console.log(`system identifier: ${show(target.systemIdentifier)}`);
  console.log(`database oid: ${show(target.databaseOid)}`);
  console.log(`applied: ${applied.length}${applied.length ? ` (latest ${applied.at(-1)})` : ''}`);
  // Files with no record. Not what a run applies: a held file is listed here and is never applied.
  console.log(`pending: ${pending.length} (files with no record; what a run would do is below)`);
  for (const name of pending) console.log(`  ${name}`);
  if (unknown.length) {
    console.log(`recorded but not in this working tree: ${unknown.length}`);
    for (const name of unknown) console.log(`  ${name}`);
  }
  console.log(`held, pending: ${held.pending.length ? held.pending.join(', ') : 'none'}`);
  console.log(`held, recorded in this database: ${held.recorded.length ? held.recorded.join(', ') : 'none'}`);
  console.log(`session: standby ${show(session.inRecovery)}, replication role ${show(session.replicationRole)}, migration lock held by another session ${show(session.lockHeldByAnotherSession)}`);
  console.log(`a run without --stop-before-held would ${describe(outcomes.default)}`);
  console.log(`a run with --stop-before-held would ${describe(outcomes.stopBeforeHeld)}`);
  console.log('Nothing was changed.');
}

async function main(): Promise<number> {
  try {
    parseStatusArgs(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`${err.message}\n${STATUS_USAGE}`);
    return EXIT.USAGE;
  }

  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) {
    console.error('DATABASE_ADMIN_URL must be set (see .env.example).');
    return EXIT.ERROR;
  }

  try {
    print(await migrationStatus(adminUrl));
    return EXIT.OK;
  } catch (err) {
    // Only the message: an error object can carry the connection string, password included.
    console.error(`migration status failed: ${(err as Error).message}`);
    return EXIT.ERROR;
  }
}

process.exitCode = await main();
