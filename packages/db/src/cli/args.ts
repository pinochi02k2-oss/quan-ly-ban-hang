/**
 * The parts of the migration commands that need no connection: the arguments, the exit codes and the one line a
 * failure prints (ADR-018 D1.4, D1.5, S3c). Pure, so that the no-database tests can cover them.
 */
import { MigrationFailed, MigrationRefused, OutcomeUnknown } from '../migrate-guard.ts';

/** The exit codes of db:migrate. db:migrate:status uses 0 and 1 (and 2 for a wrong argument). */
export const EXIT = {
  /** Done, including the stop before a held migration that the operator asked for. */
  OK: 0,
  /** An ordinary error: a failed migration, a connection that could not be made, a missing setting. */
  ERROR: 1,
  /** The command line was wrong. Nothing was read, and no connection was made. */
  USAGE: 2,
  /** The run was refused before it wrote anything (MigrationRefused), a held migration pending included. */
  REFUSED: 3,
  /** COMMIT was sent and nothing settled it. Not retried. */
  OUTCOME_UNKNOWN: 4,
} as const;

export const STOP_FLAG = '--stop-before-held';

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export interface MigrateArgs {
  readonly stopBeforeHeld: boolean;
}

/**
 * Only `--stop-before-held`, once. Nothing else is accepted, and nothing outside the command line can turn it on:
 * not an environment variable, `CI`, `NODE_ENV` or a prompt (ADR-018 D1.5). This function reads no environment.
 */
export function parseMigrateArgs(argv: readonly string[]): MigrateArgs {
  let stopBeforeHeld = false;
  for (const [index, arg] of argv.entries()) {
    // The value is never printed: an operator can paste a connection string here by mistake, password included.
    if (arg !== STOP_FLAG) throw new UsageError(`unknown argument at position ${index + 1}`);
    if (stopBeforeHeld) throw new UsageError(`${STOP_FLAG} given twice`);
    stopBeforeHeld = true;
  }
  return { stopBeforeHeld };
}

/** The status command takes no argument. The value is never printed (see parseMigrateArgs). */
export function parseStatusArgs(argv: readonly string[]): void {
  if (argv.length > 0) throw new UsageError('unknown argument at position 1');
}

export const REPAIR_FLAG = '--repair-attributes';

export interface ProvisionArgs {
  readonly repairAttributes: boolean;
}

/**
 * Only `--repair-attributes`, once. Nothing else is accepted, and nothing outside the command line turns it on (ADR-018
 * D3.3). The value of an unknown argument is never printed (see parseMigrateArgs).
 */
export function parseProvisionArgs(argv: readonly string[]): ProvisionArgs {
  let repairAttributes = false;
  for (const [index, arg] of argv.entries()) {
    if (arg !== REPAIR_FLAG) throw new UsageError(`unknown argument at position ${index + 1}`);
    if (repairAttributes) throw new UsageError(`${REPAIR_FLAG} given twice`);
    repairAttributes = true;
  }
  return { repairAttributes };
}

/** The password reset takes no argument. The value is never printed. */
export function parseResetArgs(argv: readonly string[]): void {
  if (argv.length > 0) throw new UsageError('unknown argument at position 1');
}

export const PROVISION_USAGE = `usage: db:provision-role [${REPAIR_FLAG}]`;
export const RESET_USAGE = 'usage: db:reset-app-password';

export const MIGRATE_USAGE = `usage: db:migrate [${STOP_FLAG}]`;
export const STATUS_USAGE = 'usage: db:migrate:status';

export function exitCodeOf(err: unknown): number {
  if (err instanceof UsageError) return EXIT.USAGE;
  if (err instanceof MigrationRefused) return EXIT.REFUSED;
  if (err instanceof OutcomeUnknown) return EXIT.OUTCOME_UNKNOWN;
  return EXIT.ERROR; // MigrationFailed and everything else
}

/**
 * The line a failure prints: the message only. An error object, or its cause, can carry the connection string and
 * with it the password, so neither is ever printed.
 */
export function failureLine(err: unknown, subject = 'migration'): string {
  const message = flagWording(err instanceof Error ? err.message : 'unknown error');
  if (err instanceof MigrationRefused) return `${subject} refused: ${message}`;
  if (err instanceof OutcomeUnknown) return `${subject} outcome unknown: ${message}`;
  if (err instanceof MigrationFailed) return `${subject} failed: ${message}`;
  return `${subject} run failed: ${message}`;
}

/**
 * The detail of a refusal as the command line shows it. The message of the library starts with its own code, which the
 * command prints next to it, and names the option of the code (`stopBeforeHeld`); an operator has the flag.
 * Only the text shown here changes: the refusal itself, and its message, are the library's.
 */
export function cliWording(code: string, detail: string): string {
  return flagWording(detail.startsWith(`${code}: `) ? detail.slice(code.length + 2) : detail);
}

/** A message of the library, with the option of the code named as the flag of the command. */
export function flagWording(text: string): string {
  return text.replaceAll('Use stopBeforeHeld', `Run db:migrate with ${STOP_FLAG}`).replaceAll('stopBeforeHeld', STOP_FLAG);
}

/** What to do next, for a refusal that the operator can resolve; never a way around a refusal. */
export function hintFor(err: unknown): string | undefined {
  if (err instanceof MigrationRefused && err.code === 'HELD_PENDING') {
    return `To apply only the migrations before the held one, run again with ${STOP_FLAG}. The held migration is not applied either way.`;
  }
  if (err instanceof MigrationRefused && err.code === 'ROLE_POLICY') {
    const codes = err.problems.map((problem) => problem.code);
    if (codes.length === 1 && codes[0] === 'ROLE_MISSING') return 'To create the role, run db:provision-role with a superuser DATABASE_ADMIN_URL and APP_DB_PASSWORD.';
    if (codes.length > 0 && codes.every((code) => code === 'ATTRIBUTE_WRONG' || code === 'INHERIT')) {
      return `To restate the attributes of the role, run db:provision-role ${REPAIR_FLAG}. The password is not changed.`;
    }
  }
  return undefined;
}
