/**
 * What a migration run decides outside the database (ADR-018 D1, D2, Proposed): the errors it ends with, the
 * advisory lock key, and the pure judgements on what the session told it. Private to this package.
 */
import pg from 'pg';

/** The two-integer advisory key: the bytes of "LSC\0", and 1 for "a migration run". Not the bigint key space. */
export const MIGRATION_LOCK_CLASS = 0x4c534300;
export const MIGRATION_LOCK_OBJECT = 1;

export type RefusalCode =
  | 'HELD_PENDING'
  | 'REJECTED'
  | 'LOCKED'
  | 'STANDBY'
  | 'REPLICATION_ROLE'
  | 'SEARCH_PATH'
  | 'SCHEMA_STATE'
  | 'FINGERPRINT'
  /** The application role is missing, or is not what the policy of role-policy.ts requires, or cannot be assessed (ADR-018 D3). */
  | 'ROLE_POLICY'
  /** Provisioning only: the connection is not a superuser (ADR-018 D3). */
  | 'NOT_SUPERUSER'
  /** Provisioning only: `scram_iterations` of the server is not one a verifier can be built for (scram.ts). */
  | 'SCRAM_SETTING'
  /** Status only: the inspection ended with an error that is not a refusal (a SQL error, say); the transaction was recovered and the role was still read. */
  | 'INSPECTION_FAILED';

export interface Problem {
  readonly code: string;
  readonly detail: string;
}

/** The run did not start applying anything, or stopped and rolled back, for a reason known before COMMIT. */
export class MigrationRefused extends Error {
  readonly code: RefusalCode;
  readonly problems: readonly Problem[];
  constructor(code: RefusalCode, detail: string, problems: readonly Problem[] = []) {
    super(`${code}: ${detail}`);
    this.name = 'MigrationRefused';
    this.code = code;
    this.problems = problems;
  }
}

/** A migration, or the connection before COMMIT was sent, failed. Nothing was committed. */
export class MigrationFailed extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MigrationFailed';
  }
}

/** COMMIT was sent and no answer that settles it came back. Never retried here. */
export class OutcomeUnknown extends Error {
  readonly code = 'OUTCOME_UNKNOWN';
  constructor(detail: string, check = 'Check the database with db:migrate:status.') {
    super(
      `OUTCOME_UNKNOWN: COMMIT was sent and no answer settled it (${detail}). Whether the batch was committed is not known. ` +
        `Nothing was retried. ${check}`,
    );
    this.name = 'OutcomeUnknown';
  }
}

/**
 * Gives a message to a logger once the transaction is over. A logger that throws cannot be allowed to change what
 * that transaction did, so its error goes nowhere.
 */
export function quietly(write: (message: string) => void, message: string): void {
  try {
    write(message);
  } catch {
    // The outcome is already settled and was not this logger's to change.
  }
}

export interface SessionFacts {
  readonly inRecovery: boolean | null;
  readonly replicationRole: string | null;
}

/** A standby, or an answer that cannot be read, is refused; so is any replication role but exactly "origin". */
export function sessionRefusal(facts: SessionFacts): { code: 'STANDBY' | 'REPLICATION_ROLE'; detail: string } | undefined {
  if (facts.inRecovery !== false) {
    return { code: 'STANDBY', detail: facts.inRecovery === true ? 'the server is in recovery (a standby)' : 'whether the server is in recovery could not be read' };
  }
  if (facts.replicationRole !== 'origin') {
    return {
      code: 'REPLICATION_ROLE',
      detail: `session_replication_role is ${facts.replicationRole === null ? 'not readable' : JSON.stringify(facts.replicationRole)}, not "origin": triggers would not fire`,
    };
  }
  return undefined;
}

export interface Resolution {
  readonly currentSchema: string | null;
  /** current_schemas(false): where an unqualified CREATE goes first. */
  readonly creationSchemas: readonly string[];
  /** current_schemas(true): the implicit schemas too. */
  readonly searchSchemas: readonly string[];
}

const TEMPORARY = /^pg_temp(_\d+)?$/;

/** Why names would not resolve as a migration needs them to, or undefined. */
export function resolutionProblem(resolution: Resolution): string | undefined {
  if (resolution.currentSchema !== 'public') return `current_schema() is ${JSON.stringify(resolution.currentSchema)}, not "public"`;
  if (resolution.creationSchemas[0] !== 'public') return `objects would be created in ${JSON.stringify(resolution.creationSchemas[0])}, not "public"`;
  const search = resolution.searchSchemas;
  const publicAt = search.indexOf('public');
  const catalogAt = search.indexOf('pg_catalog');
  if (publicAt < 0) return '"public" is not searched';
  if (catalogAt < 0 || catalogAt > publicAt) return '"pg_catalog" is not searched before "public"';
  for (const [index, schema] of search.entries()) {
    if (schema === 'public' || schema === 'pg_catalog') continue;
    if (!TEMPORARY.test(schema)) return `the schema ${JSON.stringify(schema)} is on the search path`;
    if (index < publicAt) return 'the temporary schema is searched before "public"';
  }
  return undefined;
}

/** What an error from the COMMIT query means. Only an ERROR answer from the server proves it was not committed. */
export function commitFailureKind(err: unknown): 'NOT_COMMITTED' | 'UNKNOWN' {
  return err instanceof pg.DatabaseError && err.severity === 'ERROR' ? 'NOT_COMMITTED' : 'UNKNOWN';
}

/** What the command tag of the answer to COMMIT means: the server answers "ROLLBACK" to a COMMIT of an aborted transaction. */
export function commitReplyKind(command: string | undefined): 'COMMITTED' | 'NOT_COMMITTED' {
  return command === 'COMMIT' ? 'COMMITTED' : 'NOT_COMMITTED';
}
