import pg from 'pg';
import { HELD_MIGRATIONS } from './held.ts';
import { MigrationRefused, type Problem, type RefusalCode } from './migrate-guard.ts';
import {
  inspectTarget,
  lockHeldByAnother,
  planFor,
  readFingerprint,
  readMigrationFiles,
  refusalOf,
  SEARCH_PATH,
  type Fingerprint,
  type Inspection,
} from './migrate-inspect.ts';
import type { MigrationPlan } from './plan.ts';

/** What a migration run would do, for one option. The same judgement as migrate(), without writing. */
export type Outcome =
  | { result: 'would_apply'; files: string[] }
  | { result: 'would_stop_before_held'; files: string[]; held: string }
  | { result: 'would_refuse'; code: RefusalCode; detail: string; problems?: Problem[] };

export interface MigrationStatus {
  target: {
    host: string;
    port: number;
    database: string;
    user: string;
    serverVersion: string;
    /** Null when the server would not tell (a run would be refused for that). */
    systemIdentifier: string | null;
    databaseOid: string | null;
  };
  /** Names recorded in public.schema_migrations. */
  applied: string[];
  /** Files with no record: not "what a run would apply" (see outcomes), which a held file can stop. */
  pending: string[];
  /** Recorded names with no file in this working tree. */
  unknown: string[];
  /** Held files that are waiting, and held files that the database already records (which a run refuses). */
  held: { pending: string[]; recorded: string[] };
  /** What the session says; null where it could not be read. */
  session: { inRecovery: boolean | null; replicationRole: string | null; lockHeldByAnotherSession: boolean | null };
  outcomes: {
    /** migrate() with no option. */
    default: Outcome;
    /** migrate() with stopBeforeHeld. */
    stopBeforeHeld: Outcome;
  };
}

/** Runs one read inside a savepoint, so that a failure of it leaves the rest of the transaction usable. */
async function attempt<T>(client: pg.Client, work: () => Promise<T>): Promise<T | undefined> {
  await client.query('SAVEPOINT attempt');
  try {
    const value = await work();
    await client.query('RELEASE SAVEPOINT attempt');
    return value;
  } catch {
    await client.query('ROLLBACK TO SAVEPOINT attempt');
    await client.query('RELEASE SAVEPOINT attempt');
    return undefined;
  }
}

const refusedOutcome = (refusal: MigrationRefused): Outcome => ({
  result: 'would_refuse',
  code: refusal.code,
  detail: refusal.message,
  ...(refusal.problems.length > 0 ? { problems: [...refusal.problems] } : {}),
});

function outcomeOf(plan: MigrationPlan): Outcome {
  if (plan.status === 'rejected' || plan.status === 'held_pending') return refusedOutcome(refusalOf(plan));
  const files = plan.apply.map((m) => m.name);
  return plan.status === 'stopped_before_held' ? { result: 'would_stop_before_held', files, held: plan.held } : { result: 'would_apply', files };
}

/**
 * Where a migration run would go and what it would do, for each option. Changes nothing: one read-only
 * transaction, which the server itself holds to that, no schema_migrations created, no role touched, no lock taken
 * (it reads who holds one). A database that a run would refuse is reported as such, not thrown. Not a check that
 * applied files are unchanged. The prediction is as of the moment it reads.
 */
export async function migrationStatus(adminUrl: string): Promise<MigrationStatus> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    const server = await client.query<{ database: string; user: string; version: string }>(
      `SELECT pg_catalog.current_database()::text AS database, current_user::text AS user, pg_catalog.current_setting('server_version') AS version`,
    );

    // The same reads and refusals as a run, in the same order, with the lock only observed.
    let inspection: Inspection | undefined;
    let refusal: MigrationRefused | undefined;
    await client.query('SAVEPOINT inspect');
    try {
      inspection = await inspectTarget(client, 'observe');
      await client.query('RELEASE SAVEPOINT inspect');
    } catch (err) {
      if (!(err instanceof MigrationRefused)) throw err;
      refusal = err;
      await client.query('ROLLBACK TO SAVEPOINT inspect');
      await client.query('RELEASE SAVEPOINT inspect');
      await client.query(SEARCH_PATH); // the rollback undid it
    }

    const session = await attempt(client, async () => {
      const { rows } = await client.query<{ in_recovery: boolean | null; replication_role: string | null }>(
        `SELECT pg_catalog.pg_is_in_recovery() AS in_recovery, pg_catalog.current_setting('session_replication_role', true) AS replication_role`,
      );
      return { inRecovery: rows[0]?.in_recovery ?? null, replicationRole: rows[0]?.replication_role ?? null };
    });
    const lockHeld = await attempt(client, () => lockHeldByAnother(client));

    const files = inspection?.files ?? (await readMigrationFiles());
    const applied =
      inspection?.applied.slice() ??
      (await attempt(client, async () => {
        const table = await client.query<{ yes: boolean }>("SELECT pg_catalog.to_regclass('public.schema_migrations') IS NOT NULL AS yes");
        return table.rows[0]?.yes ? (await client.query<{ name: string }>('SELECT name FROM public.schema_migrations ORDER BY name')).rows.map((r) => r.name) : [];
      })) ??
      [];
    const fingerprint: Fingerprint | undefined = inspection?.fingerprint ?? (await attempt(client, () => readFingerprint(client)));

    const names = files.map((f) => f.name).sort();
    const heldNames = HELD_MIGRATIONS.map((h) => h.name);
    return {
      target: {
        host: client.host,
        port: client.port,
        database: server.rows[0]!.database,
        user: server.rows[0]!.user,
        serverVersion: server.rows[0]!.version,
        systemIdentifier: fingerprint?.systemIdentifier ?? null,
        databaseOid: fingerprint?.databaseOid ?? null,
      },
      applied,
      pending: names.filter((name) => !applied.includes(name)),
      unknown: applied.filter((name) => !names.includes(name)),
      held: {
        pending: heldNames.filter((name) => names.includes(name) && !applied.includes(name)),
        recorded: heldNames.filter((name) => applied.includes(name)),
      },
      session: {
        inRecovery: session?.inRecovery ?? null,
        replicationRole: session?.replicationRole ?? null,
        lockHeldByAnotherSession: lockHeld ?? null,
      },
      outcomes: {
        default: refusal ? refusedOutcome(refusal) : outcomeOf(planFor(inspection!, undefined)),
        stopBeforeHeld: refusal ? refusedOutcome(refusal) : outcomeOf(planFor(inspection!, true)),
      },
    };
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end().catch(() => {});
  }
}
