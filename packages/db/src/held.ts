/**
 * Migrations that are in the repository but must not be applied by an ordinary run (ADR-018 D1).
 * Data only: nothing here reads the environment, a file or a database, and nothing here grants an exception.
 *
 * Empty since the founder's decision of 2026-12-10 (ADR-018, under its Status line): `0040_function_relation_qualification.sql`
 * (SHA-256 018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98) is no longer held, so disposable and
 * development databases are migrated through it. Applying it to a persistent database still needs the founder's separate
 * approval (ADR-021 G-SCHEMA, G-DATA), and an independent human review before any database with real data or production.
 * The registry and the planner stay as the mechanism for a future held migration.
 */
export interface HeldMigration {
  readonly name: string;
  /** SHA-256 of the exact bytes of the held file, lower-case hex. */
  readonly sha256: string;
  readonly reason: string;
}

export const HELD_MIGRATIONS: readonly HeldMigration[] = Object.freeze([]);

/** Printed whenever a run stops before a held migration (ADR-018 D1.4). */
export const STOP_BEFORE_HELD_MESSAGE =
  'Only migrations before the held migration were applied. The held migration was neither applied nor approved. ' +
  'This does not certify that the database is safe to run the application.';
