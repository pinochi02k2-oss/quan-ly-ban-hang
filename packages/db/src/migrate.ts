import pg from 'pg';
import { STOP_BEFORE_HELD_MESSAGE } from './held.ts';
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

/** Least-privilege runtime role. NOSUPERUSER, NOBYPASSRLS, not the owner of any table. */
export const APP_ROLE = 'lsc_app';

/**
 * Creates lsc_app with the password, or restates its restrictions. An existing password is changed only with
 * resetPassword: the API and the worker log in with their own copy (DATABASE_URL), so rewriting it on every
 * migration could lock them out.
 */
export async function ensureAppRole(client: pg.Client, appPassword: string, resetPassword = false): Promise<void> {
  if (!appPassword || appPassword.length < 12) {
    throw new Error('APP_DB_PASSWORD must be at least 12 characters');
  }
  const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE]);
  const pw = client.escapeLiteral(appPassword);
  const attrs = 'LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION';
  if (exists.rowCount === 0) {
    await client.query(`CREATE ROLE ${APP_ROLE} ${attrs} PASSWORD ${pw}`);
  } else if (resetPassword) {
    await client.query(`ALTER ROLE ${APP_ROLE} ${attrs} PASSWORD ${pw}`);
  } else {
    await client.query(`ALTER ROLE ${APP_ROLE} ${attrs}`);
  }
}

export interface MigrateOptions {
  appPassword: string;
  /** Also change the password of an existing lsc_app. Default: leave it. */
  resetAppPassword?: boolean;
  /**
   * Apply only the migrations before the first held one, and say so. Never applies a held migration, and never
   * lifts the refusal of a database that already records one. Only the boolean true counts.
   */
  stopBeforeHeld?: boolean;
  log?: (message: string) => void;
}

type Client = pg.Client;

interface Accepted {
  applied: string[];
  stoppedBeforeHeld: boolean;
}

/**
 * One transaction for the whole run (ADR-018 D2.1). Everything up to the plan only reads; the role, the history
 * table and the migrations are written after the planner has accepted, and are committed together or not at all.
 */
async function runInTransaction(client: Client, opts: MigrateOptions, state: { commitSent: boolean; committed: boolean }): Promise<Accepted> {
  await client.query('BEGIN');
  // Everything up to the plan only reads, in the order of ADR-018 D2.1; the lock is taken here.
  const inspection = await inspectTarget(client, 'take', opts.log);
  const plan = planFor(inspection, opts.stopBeforeHeld);
  if (plan.status === 'rejected' || plan.status === 'held_pending') throw refusalOf(plan);

  // Accepted. From here on this run writes, and all of it is in this transaction.
  await ensureAppRole(client, opts.appPassword, opts.resetAppPassword);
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
 * Not covered: the lock is per database while the role lsc_app is per cluster, so two runs on two databases of
 * one cluster are not kept apart; a pooler or proxy between this and the server; a standby was never started in
 * a test.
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
