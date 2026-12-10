import pg from 'pg';
import { STOP_BEFORE_HELD_MESSAGE, type HeldMigration } from './held.ts';
import { checkResolution, inspectTarget, MIGRATIONS_DIR, planFor, refusalOf, SEARCH_PATH } from './migrate-inspect.ts';
import {
  commitFailureKind,
  commitReplyKind,
  MIGRATION_LOCK_CLASS,
  MIGRATION_LOCK_OBJECT,
  MigrationFailed,
  MigrationRefused,
  OutcomeUnknown,
  quietly,
} from './migrate-guard.ts';

export { MIGRATIONS_DIR };

/**
 * Least-privilege runtime role. NOSUPERUSER, NOBYPASSRLS, NOINHERIT, not the owner of any table. migrate() only checks that
 * it meets the policy (role-policy.ts); it is created and repaired by provision.ts (db:provision-role) and by nothing else.
 */
export const APP_ROLE = 'lsc_app';

export interface MigrateOptions {
  /**
   * Apply only the migrations before the first held one, and say so. Never applies a held migration, and never
   * lifts the refusal of a database that already records one. Only the boolean true counts.
   */
  stopBeforeHeld?: boolean;
  /**
   * Holds added to the repository's own for this run only (plan.ts PlanOptions.extraHeld). It can only add a hold,
   * never lift one. Not offered by the command line; used by tests to exercise the guard on a real file.
   */
  extraHeld?: readonly HeldMigration[];
  log?: (message: string) => void;
}

type Client = pg.Client;

interface Accepted {
  applied: string[];
  stoppedBeforeHeld: boolean;
}

/**
 * One transaction for the whole run (ADR-018 D2.1). Everything up to the plan only reads; the history table and
 * the migrations are written after the planner has accepted, and are committed together or not at all.
 */
async function runInTransaction(client: Client, opts: MigrateOptions, state: { commitSent: boolean; committed: boolean }): Promise<Accepted> {
  await client.query('BEGIN');
  // Everything up to the plan only reads, in the order of ADR-018 D2.1; the lock is taken here.
  const inspection = await inspectTarget(client, 'take', opts.log);
  const plan = planFor(inspection, opts.stopBeforeHeld, opts.extraHeld);
  if (plan.status === 'rejected' || plan.status === 'held_pending') throw refusalOf(plan);

  // Accepted. From here on this run writes, and all of it is in this transaction. No role is created, altered or repaired.
  await client.query('CREATE TABLE IF NOT EXISTS public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const migration of plan.apply) {
    await client.query(SEARCH_PATH);
    await checkResolution(client);
    try {
      await client.query(migration.sql);
    } catch (err) {
      throw new MigrationFailed(`Migration ${migration.name} failed: ${(err as Error).message}`, { cause: err });
    }
    await client.query('INSERT INTO public.schema_migrations (name) VALUES ($1)', [migration.name]);
  }

  const stillHeld = await client.query<{ held: boolean }>(
    `SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_locks l
         WHERE l.locktype = 'advisory'
           AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
           AND l.classid = ${MIGRATION_LOCK_CLASS} AND l.objid = ${MIGRATION_LOCK_OBJECT} AND l.objsubid = 2
           AND l.pid = pg_catalog.pg_backend_pid() AND l.granted
     ) AS held`,
  );
  if (stillHeld.rows[0]?.held !== true) throw new MigrationRefused('LOCKED', 'this session no longer holds the migration lock; nothing was committed');

  state.commitSent = true;
  let reply: pg.QueryResult;
  try {
    reply = await client.query('COMMIT');
  } catch (err) {
    if (commitFailureKind(err) === 'NOT_COMMITTED') {
      throw new MigrationFailed(`the server refused COMMIT; nothing was committed: ${(err as Error).message}`, { cause: err });
    }
    throw new OutcomeUnknown((err as Error)?.message ?? 'the connection ended');
  }
  if (commitReplyKind(reply.command) !== 'COMMITTED') {
    throw new MigrationFailed(`the server answered COMMIT with ${String(reply.command)}; nothing was committed`);
  }
  state.committed = true; // only the server's own answer to COMMIT says so
  return { applied: plan.apply.map((m) => m.name), stoppedBeforeHeld: plan.status === 'stopped_before_held' };
}

/**
 * Applies the pending SQL migrations in number order, all in one transaction. A held migration is never applied
 * (held.ts): while one is pending the run is refused, or, with stopBeforeHeld, stops before it. Nothing is
 * written before the plan is accepted. If COMMIT is sent and no answer settles it, OutcomeUnknown is thrown; the
 * run is not retried.
 *
 * Not covered: a role changed after it was read (the policy is checked once, at the start of the run); a pooler or
 * proxy between this and the server; a standby was never started in a test.
 */
export async function migrate(adminUrl: string, opts: MigrateOptions): Promise<string[]> {
  const client = new pg.Client({ connectionString: adminUrl });
  // A connection that drops while no query is waiting is reported here; the next query reports it too.
  client.on('error', () => {});
  await client.connect();
  const state = { commitSent: false, committed: false };
  let result: Accepted;
  try {
    result = await runInTransaction(client, opts, state);
  } catch (err) {
    // After COMMIT was sent, the transaction is not ours to roll back: the answer, or the lack of it, decides.
    if (!state.commitSent) await client.query('ROLLBACK').catch(() => {});
    await client.end().catch(() => {});
    if (err instanceof MigrationRefused || err instanceof MigrationFailed || err instanceof OutcomeUnknown) throw err;
    if (state.commitSent) {
      // Not an answer of the server, and COMMIT is out: nothing here shows that it was rolled back.
      throw new OutcomeUnknown(`an unexpected error after COMMIT was sent: ${(err as Error).message}`);
    }
    throw new MigrationFailed(`the migration run failed before COMMIT was sent; nothing was committed: ${(err as Error).message}`, { cause: err });
  }
  await client.end().catch(() => {});
  // Committed, and the connection is closed: from here on nothing a logger does can change the result.
  for (const name of result.applied) quietly((message) => opts.log?.(message), `applied ${name}`);
  if (result.stoppedBeforeHeld) quietly(opts.log ?? ((message: string) => console.log(message)), STOP_BEFORE_HELD_MESSAGE);
  return result.applied;
}
