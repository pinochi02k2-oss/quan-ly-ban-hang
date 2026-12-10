import pg from 'pg';
import { HELD_MIGRATIONS, type HeldMigration } from './held.ts';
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
import { inspectRoleCatalog } from './role-catalog.ts';
import type { RolePolicyResult } from './role-policy.ts';
import { RolePolicyRefused } from './role-refusal.ts';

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
  /**
   * The application role against the policy of ADR-018 D3, read whether or not another refusal came first. Never null:
   * a catalog that cannot be read is `unassessable`, not an empty list and not `compliant`. Bounded text; see role-policy.ts.
   */
  role: RolePolicyResult;
  /**
   * Whether `applied` was read. False when the history could not be read (for instance after an error of the server):
   * `applied` is then empty and `pending` is every file, and neither is a fact. Everything derived from them is unknown.
   */
  appliedKnown: boolean;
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

/** The SQLSTATE of an error, if it has one, and nothing else of it. */
function sqlstateOf(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? `SQLSTATE ${code}` : 'no SQLSTATE';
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

export interface MigrationStatusOptions {
  /** Holds added to the repository's own, as for migrate() (MigrateOptions.extraHeld): can only add. Used by tests. */
  extraHeld?: readonly HeldMigration[];
}

/**
 * Where a migration run would go and what it would do, for each option. Changes nothing: one read-only
 * transaction, which the server itself holds to that, no schema_migrations created, no role touched, no lock taken
 * (it reads who holds one). A database that a run would refuse is reported as such, not thrown. Not a check that
 * applied files are unchanged. The prediction is as of the moment it reads.
 */
export async function migrationStatus(adminUrl: string, opts: MigrationStatusOptions = {}): Promise<MigrationStatus> {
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
      if (err instanceof MigrationRefused) {
        refusal = err;
        await client.query('ROLLBACK TO SAVEPOINT inspect');
        await client.query('RELEASE SAVEPOINT inspect');
        await client.query(SEARCH_PATH); // the rollback undid it
      } else if (err instanceof pg.DatabaseError && sqlstateOf(err) !== 'no SQLSTATE') {
        // An error of the server that nothing turned into a refusal. If the transaction can be taken back to the savepoint,
        // it is usable again and the rest of the status can be read, the role included; if it cannot, this is not a state
        // to report on, and the original error ends the command, with the error of the recovery attached as its cause.
        try {
          await client.query('ROLLBACK TO SAVEPOINT inspect');
          await client.query('RELEASE SAVEPOINT inspect');
          await client.query(SEARCH_PATH); // the rollback undid it
        } catch (recovery) {
          if (err.cause === undefined) err.cause = recovery;
          throw err;
        }
        // Only the SQLSTATE of the error: its text can hold data.
        refusal = new MigrationRefused('INSPECTION_FAILED', `the inspection could not be completed (${sqlstateOf(err)}); the transaction was recovered, and the role was read on its own`);
      } else {
        // Anything else (an error of the program, of the file system, of the connection) is not a state of the database to
        // report: it ends the command, with its own message.
        throw err;
      }
    }

    // The role has a result of its own. It is read after the inspection was rolled back to its savepoint (so the
    // transaction is usable again) unless the inspection already has it. The reader never throws: a transaction that
    // cannot be read in is `unassessable`.
    const role: RolePolicyResult = inspection?.role ?? (refusal instanceof RolePolicyRefused ? refusal.role : await inspectRoleCatalog(client));

    const session = await attempt(client, async () => {
      const { rows } = await client.query<{ in_recovery: boolean | null; replication_role: string | null }>(
        `SELECT pg_catalog.pg_is_in_recovery() AS in_recovery, pg_catalog.current_setting('session_replication_role', true) AS replication_role`,
      );
      return { inRecovery: rows[0]?.in_recovery ?? null, replicationRole: rows[0]?.replication_role ?? null };
    });
    const lockHeld = await attempt(client, () => lockHeldByAnother(client));

    const files = inspection?.files ?? (await readMigrationFiles());
    const read =
      inspection?.applied.slice() ??
      (await attempt(client, async () => {
        const table = await client.query<{ yes: boolean }>("SELECT pg_catalog.to_regclass('public.schema_migrations') IS NOT NULL AS yes");
        return table.rows[0]?.yes ? (await client.query<{ name: string }>('SELECT name FROM public.schema_migrations ORDER BY name')).rows.map((r) => r.name) : [];
      }));
    const appliedKnown = read !== undefined;
    const applied = read ?? [];
    const fingerprint: Fingerprint | undefined = inspection?.fingerprint ?? (await attempt(client, () => readFingerprint(client)));

    const names = files.map((f) => f.name).sort();
    // The same rule as the planner (plan.ts planRepositoryMigrations): anything but an array adds nothing.
    const heldNames = [...HELD_MIGRATIONS, ...(Array.isArray(opts.extraHeld) ? opts.extraHeld : [])].map((h) => h.name);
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
      role,
      appliedKnown,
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
        default: refusal ? refusedOutcome(refusal) : outcomeOf(planFor(inspection!, undefined, opts.extraHeld)),
        stopBeforeHeld: refusal ? refusedOutcome(refusal) : outcomeOf(planFor(inspection!, true, opts.extraHeld)),
      },
    };
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end().catch(() => {});
  }
}
