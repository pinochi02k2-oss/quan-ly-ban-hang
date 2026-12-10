/**
 * What a migration run, and the status command, look at before anything may be written (ADR-018 D1, D2,
 * Proposed): the same reads and the same judgements, in the same order, so that "status" says what "migrate" does.
 * Private to this package. Nothing here writes; the caller owns the transaction.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  MIGRATION_LOCK_CLASS,
  MIGRATION_LOCK_OBJECT,
  MigrationRefused,
  resolutionProblem,
  sessionRefusal,
} from './migrate-guard.ts';
import type { HeldMigration } from './held.ts';
import { planRepositoryMigrations, type MigrationFile, type MigrationPlan } from './plan.ts';
import { inspectRoleCatalog } from './role-catalog.ts';
import type { RolePolicyResult } from './role-policy.ts';
import { RolePolicyRefused } from './role-refusal.ts';

export const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

/** Search path of a run: names mean public, and the temporary schema is looked at last. pg_catalog is searched first by itself. */
export const SEARCH_PATH = 'SET LOCAL search_path = public, pg_temp';

/** The migration history table as this runner creates and reads it, and nothing else. */
const HISTORY_COLUMNS = ['name:text:true', 'applied_at:timestamp with time zone:true'];

export type Client = pg.Client;

export interface Fingerprint {
  readonly systemIdentifier: string;
  readonly databaseOid: string;
  readonly database: string;
}

export interface Inspection {
  readonly fingerprint: Fingerprint;
  /** The role as read for the policy; always `compliant` here, because anything else is a refusal. */
  readonly role: RolePolicyResult;
  /** Names recorded in the history table, in name order. */
  readonly applied: readonly string[];
  readonly databaseHasObjects: boolean;
  /** The files, read once; what is planned is what these bytes say. */
  readonly files: readonly MigrationFile[];
}

export async function checkResolution(client: Client): Promise<void> {
  const { rows } = await client.query<{ current_schema: string | null; creation: string[]; search: string[] }>(
    `SELECT pg_catalog.current_schema()::text AS current_schema,
            pg_catalog.current_schemas(false)::text[] AS creation,
            pg_catalog.current_schemas(true)::text[] AS search`,
  );
  const row = rows[0];
  const problem = row
    ? resolutionProblem({ currentSchema: row.current_schema, creationSchemas: row.creation, searchSchemas: row.search })
    : 'the name resolution could not be read';
  if (problem) throw new MigrationRefused('SEARCH_PATH', problem);
}

export async function readFingerprint(client: Client): Promise<Fingerprint> {
  let found: { system_identifier: string; database_oid: string; database: string } | undefined;
  try {
    found = (
      await client.query<{ system_identifier: string; database_oid: string; database: string }>(
        `SELECT s.system_identifier::text AS system_identifier, d.oid::text AS database_oid, d.datname::text AS database
           FROM pg_catalog.pg_control_system() s CROSS JOIN pg_catalog.pg_database d
          WHERE d.datname = pg_catalog.current_database()`,
      )
    ).rows[0];
  } catch (err) {
    throw new MigrationRefused('FINGERPRINT', `the identity of the server could not be read: ${(err as Error).message}`);
  }
  if (!found) throw new MigrationRefused('FINGERPRINT', 'the identity of the server could not be read');
  return { systemIdentifier: found.system_identifier, databaseOid: found.database_oid, database: found.database };
}

/** The oid of public.schema_migrations if it is the table this runner creates; undefined if there is none; a refusal if it is anything else. */
async function readHistoryTable(client: Client): Promise<string | undefined> {
  try {
    const found = await client.query<{ oid: string | null }>(`SELECT pg_catalog.to_regclass('public.schema_migrations')::oid::text AS oid`);
    const oid = found.rows[0]?.oid;
    if (!oid) return undefined;
    const { rows } = await client.query<{
      relkind: string;
      persistence: string;
      partition: boolean;
      columns: string[];
      primary_key: string[] | null;
      extension_member: boolean;
    }>(
      `SELECT c.relkind::text AS relkind, c.relpersistence::text AS persistence, c.relispartition AS partition,
              (SELECT pg_catalog.array_agg(a.attname::text || ':' || pg_catalog.format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text ORDER BY a.attnum)
                 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
              (SELECT pg_catalog.array_agg(a.attname::text ORDER BY k.ord)
                 FROM pg_catalog.pg_index i
                 CROSS JOIN LATERAL pg_catalog.unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
                 JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
                WHERE i.indrelid = c.oid AND i.indisprimary) AS primary_key,
              EXISTS (SELECT 1 FROM pg_catalog.pg_depend d
                       WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid AND d.deptype = 'e') AS extension_member
         FROM pg_catalog.pg_class c WHERE c.oid = $1::pg_catalog.oid`,
      [oid],
    );
    const table = rows[0];
    const fits =
      table &&
      table.relkind === 'r' &&
      table.persistence === 'p' &&
      !table.partition &&
      !table.extension_member &&
      JSON.stringify(table.columns) === JSON.stringify(HISTORY_COLUMNS) &&
      JSON.stringify(table.primary_key) === JSON.stringify(['name']);
    if (!fits) throw new MigrationRefused('SCHEMA_STATE', 'public.schema_migrations is not the migration history table of this runner');
    return oid;
  } catch (err) {
    if (err instanceof MigrationRefused) throw err;
    throw new MigrationRefused('SCHEMA_STATE', `the migration history could not be read: ${(err as Error).message}`);
  }
}

/**
 * Whether schema public holds an object of the application: a relation (table, partitioned table, view,
 * materialized view, sequence, foreign table, composite type), a routine (function, procedure, aggregate, window)
 * or a type (base, domain, enum, range, multirange; array types and the row types of relations are not counted
 * twice). What an extension owns is left out, and so is the history table of this runner. Indexes are not counted
 * on their own.
 *
 * NOT looked at: operators, operator classes and families, collations, conversions, text search objects,
 * statistics objects, casts, triggers, rules, policies, privileges, default privileges, other schemas, event
 * triggers, publications, foreign servers, large objects. This is not a check for every PostgreSQL object.
 */
async function schemaHasObjects(client: Client, historyOid: string | undefined): Promise<boolean> {
  const { rows } = await client.query<{ n: number }>(
    `SELECT (
        (SELECT count(*) FROM pg_catalog.pg_class c
          WHERE c.relnamespace = 'public'::pg_catalog.regnamespace AND c.relkind IN ('r','p','v','m','S','f','c')
            AND c.oid IS DISTINCT FROM $1::pg_catalog.oid
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid AND d.deptype = 'e'))
      + (SELECT count(*) FROM pg_catalog.pg_proc p
          WHERE p.pronamespace = 'public'::pg_catalog.regnamespace
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND d.objid = p.oid AND d.deptype = 'e'))
      + (SELECT count(*) FROM pg_catalog.pg_type t
          WHERE t.typnamespace = 'public'::pg_catalog.regnamespace AND t.typtype IN ('b','d','e','r','m') AND t.typcategory <> 'A'
            AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.pg_type'::pg_catalog.regclass AND d.objid = t.oid AND d.deptype = 'e'))
      )::int AS n`,
    [historyOid ?? null],
  );
  return (rows[0]?.n ?? 1) > 0;
}

export async function readMigrationFiles(): Promise<MigrationFile[]> {
  const names = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql'));
  return Promise.all(names.map(async (name) => ({ name, bytes: await readFile(path.join(MIGRATIONS_DIR, name)) })));
}

/** 'take' is what a run does; 'observe' is what status does, and only reads who holds the lock. */
export type LockMode = 'take' | 'observe';

/** pg_locks, read only: whether a session other than this one holds the migration lock of this database. */
export async function lockHeldByAnother(client: Client): Promise<boolean> {
  const { rows } = await client.query<{ held: boolean }>(
    `SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_locks l
         WHERE l.locktype = 'advisory'
           AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
           AND l.classid = ${MIGRATION_LOCK_CLASS} AND l.objid = ${MIGRATION_LOCK_OBJECT} AND l.objsubid = 2
           AND l.granted AND l.pid <> pg_catalog.pg_backend_pid()
     ) AS held`,
  );
  return rows[0]?.held === true;
}

/**
 * The reads and refusals that come before any plan, in this order: name resolution, the lock, standby and
 * replication role, the identity of the server, the role policy, the history table, the objects of the schema, the files. Throws
 * MigrationRefused at the first that fails. The caller has opened the transaction.
 */
export async function inspectTarget(client: Client, lock: LockMode, log?: (message: string) => void): Promise<Inspection> {
  await client.query(SEARCH_PATH);
  await checkResolution(client);

  if (lock === 'take') {
    const taken = await client.query<{ held: boolean }>(
      `SELECT pg_catalog.pg_try_advisory_xact_lock(${MIGRATION_LOCK_CLASS}, ${MIGRATION_LOCK_OBJECT}) AS held`,
    );
    if (taken.rows[0]?.held !== true) throw new MigrationRefused('LOCKED', 'another session holds the migration lock of this database');
  } else if (await lockHeldByAnother(client)) {
    throw new MigrationRefused('LOCKED', 'another session holds the migration lock of this database');
  }

  const facts = await client.query<{ in_recovery: boolean | null; replication_role: string | null }>(
    `SELECT pg_catalog.pg_is_in_recovery() AS in_recovery, pg_catalog.current_setting('session_replication_role', true) AS replication_role`,
  );
  const refusal = sessionRefusal({ inRecovery: facts.rows[0]?.in_recovery ?? null, replicationRole: facts.rows[0]?.replication_role ?? null });
  if (refusal) throw new MigrationRefused(refusal.code, refusal.detail);

  const fingerprint = await readFingerprint(client);
  log?.(`target ${client.host}:${client.port} database ${fingerprint.database} (oid ${fingerprint.databaseOid}) system identifier ${fingerprint.systemIdentifier}`);

  // The role policy (ADR-018 D3, S4.2B): after the identity of the server is known and logged, before the history, the
  // files and the planner. Only a role that meets the policy goes on; nothing here creates or repairs a role.
  const role = await inspectRoleCatalog(client);
  if (role.status !== 'compliant') throw new RolePolicyRefused(role, 'the role ');

  const historyOid = await readHistoryTable(client);
  const applied = historyOid
    ? (await client.query<{ name: string }>('SELECT name FROM public.schema_migrations ORDER BY name')).rows.map((r) => r.name)
    : [];
  const databaseHasObjects = await schemaHasObjects(client, historyOid);
  return { fingerprint, role, applied, databaseHasObjects, files: await readMigrationFiles() };
}

/** The plan of the planner of S1 for what was read. */
export function planFor(inspection: Inspection, stopBeforeHeld: boolean | undefined, extraHeld?: readonly HeldMigration[]): MigrationPlan {
  return planRepositoryMigrations(
    inspection.files,
    { applied: inspection.applied, databaseHasObjects: inspection.databaseHasObjects },
    { stopBeforeHeld, ...(extraHeld ? { extraHeld } : {}) },
  );
}

/** The refusal a plan stands for. */
export function refusalOf(plan: Extract<MigrationPlan, { status: 'rejected' | 'held_pending' }>): MigrationRefused {
  if (plan.status === 'rejected') {
    return new MigrationRefused('REJECTED', plan.problems.map((p) => `${p.code} ${p.detail}`).join('; '), plan.problems);
  }
  return new MigrationRefused('HELD_PENDING', `${plan.held} is held and pending; nothing was applied. Use stopBeforeHeld to apply only what comes before it.`);
}
