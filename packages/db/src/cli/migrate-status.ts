/**
 * Prints the target of a migration run, what is recorded, and what a run would do with and without
 * --stop-before-held. Read-only: applies nothing. Exits 0 whenever it could read the database, also when it
 * predicts that a run would be refused (ADR-018 D1), and also when part of the inspection did not complete: it then
 * says so on the output (`INSPECTION_FAILED`, and what it could not read is printed as unknown), so that a person
 * reading it, and not an exit code, decides what to do.
 */
import { POLICY_ROLE, type RolePolicyResult } from '../role-policy.ts';
import { migrationStatus, type MigrationStatus, type Outcome } from '../status.ts';
import { cliWording, EXIT, parseStatusArgs, STATUS_USAGE, UsageError } from './args.ts';

const show = (value: string | boolean | null) => (value === null ? 'unknown' : String(value));

function describe(outcome: Outcome): string {
  if (outcome.result === 'would_apply') return `apply ${outcome.files.length} file(s)`;
  if (outcome.result === 'would_stop_before_held') return `apply ${outcome.files.length} file(s), then stop before ${outcome.held}`;
  return `be refused (${outcome.code}): ${cliWording(outcome.code, outcome.detail)}`;
}

/** The most problems of the role that the command lists; the counts of the line above them are exact. */
const MAX_ROLE_LINES = 10;

/** One line for the role: its state and the exact counts. A role that cannot be assessed is said so, never left out. */
function describeRole(role: RolePolicyResult): string {
  if (role.status === 'compliant') return `role ${POLICY_ROLE}: compliant`;
  return `role ${POLICY_ROLE}: ${role.status} (${role.summary.problems} problem(s); member of ${role.summary.memberOf} role(s), ${role.summary.hasMembers} member(s))`;
}

function print(status: MigrationStatus): void {
  const { target, role, appliedKnown, applied, pending, unknown, held, session, outcomes } = status;
  console.log(`host: ${target.host}`);
  console.log(`port: ${target.port}`);
  console.log(`database: ${target.database}`);
  console.log(`user: ${target.user}`);
  console.log(`server version: ${target.serverVersion}`);
  console.log(`system identifier: ${show(target.systemIdentifier)}`);
  console.log(`database oid: ${show(target.databaseOid)}`);
  if (!appliedKnown) {
    // The history was not read: an empty list is not a fact, and nothing derived from it is printed as one.
    console.log('applied: unknown (the history could not be read)');
    console.log('pending: unknown');
  } else {
    console.log(`applied: ${applied.length}${applied.length ? ` (latest ${applied.at(-1)})` : ''}`);
    // Files with no record. Not what a run applies: a held file is listed here and is never applied.
    console.log(`pending: ${pending.length} (files with no record; what a run would do is below)`);
    for (const name of pending) console.log(`  ${name}`);
  }
  if (appliedKnown && unknown.length) {
    console.log(`recorded but not in this working tree: ${unknown.length}`);
    for (const name of unknown) console.log(`  ${name}`);
  }
  console.log(`held, pending: ${appliedKnown ? (held.pending.length ? held.pending.join(', ') : 'none') : 'unknown'}`);
  console.log(`held, recorded in this database: ${appliedKnown ? (held.recorded.length ? held.recorded.join(', ') : 'none') : 'unknown'}`);
  console.log(`session: standby ${show(session.inRecovery)}, replication role ${show(session.replicationRole)}, migration lock held by another session ${show(session.lockHeldByAnotherSession)}`);
  console.log(describeRole(role));
  for (const problem of role.problems.slice(0, MAX_ROLE_LINES)) console.log(`  ${problem.code}: ${problem.detail}`);
  if (role.problems.length > MAX_ROLE_LINES) console.log(`  (${role.problems.length - MAX_ROLE_LINES} more not shown here)`);
  console.log(`a run without --stop-before-held would ${describe(outcomes.default)}`);
  console.log(`a run with --stop-before-held would ${describe(outcomes.stopBeforeHeld)}`);
  const failed = [outcomes.default, outcomes.stopBeforeHeld].some((outcome) => outcome.result === 'would_refuse' && outcome.code === 'INSPECTION_FAILED');
  if (failed || !appliedKnown) console.log('WARNING: the inspection did not complete; what is printed as unknown was not read, and the outcomes above are not a full prediction.');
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
