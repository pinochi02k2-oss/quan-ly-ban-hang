/**
 * Migrations that are in the repository but must not be applied by an ordinary run (ADR-018 D1, Proposed).
 * Data only: nothing here reads the environment, a file or a database, and nothing here grants an exception.
 */
export interface HeldMigration {
  readonly name: string;
  /** SHA-256 of the exact bytes of the held file, lower-case hex. */
  readonly sha256: string;
  readonly reason: string;
}

export const HELD_MIGRATIONS: readonly HeldMigration[] = Object.freeze([
  Object.freeze({
    name: '0040_function_relation_qualification.sql',
    sha256: '018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98',
    reason: 'Not approved for any persistent database; independent human review is deferred.',
  }),
]);

/** Printed whenever a run stops before a held migration (ADR-018 D1.4). */
export const STOP_BEFORE_HELD_MESSAGE =
  'Only migrations before the held migration were applied. The held migration was neither applied nor approved. ' +
  'This does not certify that the database is safe to run the application.';
