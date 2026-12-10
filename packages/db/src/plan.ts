/**
 * Decides what a migration run may apply, before anything is written (ADR-018 D1, Proposed). Pure: the caller
 * reads the files once and the history from the database; this reads neither, and reads no environment.
 *
 * There is deliberately no way here to authorize a held migration. A plan that is refused carries no list of
 * files, so a caller cannot apply part of it by mistake.
 */
import { createHash } from 'node:crypto';
import { HELD_MIGRATIONS, type HeldMigration } from './held.ts';

export interface MigrationFile {
  readonly name: string;
  /** The bytes as read from disk, once. What is hashed here is what the plan hands back to be executed. */
  readonly bytes: Uint8Array;
}

export interface MigrationHistory {
  /** Names recorded in schema_migrations; empty if the table is absent or empty. */
  readonly applied: readonly string[];
  /** Whether the target schema already holds objects. Only matters when nothing is recorded. */
  readonly databaseHasObjects: boolean;
}

export interface PlanOptions {
  /** Apply only what comes before the first pending held migration. Only the boolean true asks for it. */
  readonly stopBeforeHeld?: boolean;
  /**
   * Holds added to the repository's own (held.ts) for this plan only. It can only add: the repository's holds always
   * apply too, and nothing here can lift one. Used by tests to exercise the guard on a real file.
   */
  readonly extraHeld?: readonly HeldMigration[];
}

export interface PlannedMigration {
  readonly name: string;
  readonly sha256: string;
  readonly sql: string;
}

export type ProblemCode =
  | 'NO_FILES'
  | 'INVALID_FILE_NAME'
  | 'DUPLICATE_FILE'
  | 'DUPLICATE_NUMBER'
  | 'MISSING_NUMBER'
  | 'BYTE_ORDER_MARK'
  | 'INVALID_UTF8'
  | 'HELD_FILE_MISSING'
  | 'HELD_HASH_MISMATCH'
  | 'HELD_NAME_MISMATCH'
  | 'HELD_RECORDED'
  | 'DUPLICATE_HISTORY'
  | 'UNKNOWN_APPLIED'
  | 'OUT_OF_ORDER_HISTORY'
  | 'UNTRACKED_OBJECTS';

export interface Problem {
  readonly code: ProblemCode;
  readonly detail: string;
}

export type MigrationPlan =
  | { readonly status: 'apply'; readonly apply: readonly PlannedMigration[] }
  | { readonly status: 'stopped_before_held'; readonly apply: readonly PlannedMigration[]; readonly held: string }
  | { readonly status: 'held_pending'; readonly held: string }
  | { readonly status: 'rejected'; readonly problems: readonly Problem[] };

/** Numbers start at 0001 (ADR-018 D1.6), so 0000 is not a migration name. */
const FILE_NAME = /^(?!0000)(\d{4})_[a-z0-9_]+\.sql$/;

interface ReadFile extends PlannedMigration {
  readonly number: number;
}

function readFiles(files: readonly MigrationFile[], problems: Problem[]): ReadFile[] {
  const read: ReadFile[] = [];
  const names = new Set<string>();
  const numbers = new Map<number, string>();
  if (files.length === 0) problems.push({ code: 'NO_FILES', detail: 'no migration file was given' });
  for (const { name, bytes } of files) {
    const match = FILE_NAME.exec(name);
    if (!match) {
      problems.push({ code: 'INVALID_FILE_NAME', detail: name });
      continue;
    }
    if (names.has(name)) {
      problems.push({ code: 'DUPLICATE_FILE', detail: name });
      continue;
    }
    names.add(name);
    const number = Number(match[1]);
    const other = numbers.get(number);
    if (other !== undefined) problems.push({ code: 'DUPLICATE_NUMBER', detail: `${other} and ${name}` });
    numbers.set(number, name);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    let sql = '';
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      problems.push({ code: 'BYTE_ORDER_MARK', detail: name });
    } else {
      try {
        // fatal: no replacement characters, so the text sent to the server encodes back to the hashed bytes.
        sql = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        problems.push({ code: 'INVALID_UTF8', detail: name });
      }
    }
    read.push({ name, sha256, sql, number });
  }
  read.sort((a, b) => a.number - b.number || (a.name < b.name ? -1 : 1));
  const highest = read.at(-1)?.number ?? 0;
  for (let n = 1; n <= highest; n++) {
    if (!numbers.has(n)) problems.push({ code: 'MISSING_NUMBER', detail: String(n).padStart(4, '0') });
  }
  return read;
}

/**
 * Every entry of `held` must be present unchanged and must not be recorded: a database that records a held
 * migration got it past this guard, so nothing more is applied to it. The repository's own holds also apply to any
 * file or history entry that matches them by name or by content, whatever list the caller passes: an empty list
 * does not lift them.
 */
function checkHeld(files: readonly ReadFile[], applied: readonly string[], held: readonly HeldMigration[], problems: Problem[]): Set<string> {
  const floor = HELD_MIGRATIONS.filter(
    (h) => applied.includes(h.name) || files.some((f) => f.name === h.name || f.sha256 === h.sha256),
  );
  const names = new Set<string>();
  for (const entry of [...held, ...floor]) {
    names.add(entry.name);
    if (applied.includes(entry.name)) problems.push({ code: 'HELD_RECORDED', detail: entry.name });
    const file = files.find((f) => f.name === entry.name);
    if (!file) {
      problems.push({ code: 'HELD_FILE_MISSING', detail: entry.name });
    } else if (file.sha256 !== entry.sha256) {
      problems.push({ code: 'HELD_HASH_MISMATCH', detail: entry.name });
    }
    for (const copy of files.filter((f) => f.sha256 === entry.sha256 && f.name !== entry.name)) {
      problems.push({ code: 'HELD_NAME_MISMATCH', detail: `${copy.name} has the content of ${entry.name}` });
    }
  }
  return names;
}

function checkHistory(files: readonly ReadFile[], history: MigrationHistory, problems: Problem[]): Set<string> {
  const applied = new Set<string>();
  const known = new Set(files.map((f) => f.name));
  for (const name of history.applied) {
    if (applied.has(name)) problems.push({ code: 'DUPLICATE_HISTORY', detail: name });
    else if (!known.has(name)) problems.push({ code: 'UNKNOWN_APPLIED', detail: name });
    applied.add(name);
  }
  // Applied files must be the first files, without a gap: a pending file below an applied one is never run late.
  const lastApplied = files.findLastIndex((f) => applied.has(f.name));
  for (const file of files.slice(0, lastApplied + 1)) {
    if (!applied.has(file.name)) problems.push({ code: 'OUT_OF_ORDER_HISTORY', detail: `${file.name} is not recorded, a later file is` });
  }
  // Anything but an explicit false counts as "has objects".
  if (applied.size === 0 && history.databaseHasObjects !== false) {
    problems.push({ code: 'UNTRACKED_OBJECTS', detail: 'no migration is recorded, but the schema is not empty' });
  }
  return applied;
}

const unique = (problems: readonly Problem[]) => [...new Map(problems.map((p) => [`${p.code} ${p.detail}`, p])).values()];

export function planMigrations(
  files: readonly MigrationFile[],
  history: MigrationHistory,
  held: readonly HeldMigration[],
  options: PlanOptions = {},
): MigrationPlan {
  const problems: Problem[] = [];
  const read = readFiles(files, problems);
  const heldNames = checkHeld(read, history.applied, held, problems);
  const applied = checkHistory(read, history, problems);
  if (problems.length > 0) return { status: 'rejected', problems: unique(problems) };

  // No held migration is recorded here (HELD_RECORDED rejects that above), so a held one can only be pending.
  const pending = read.filter((f) => !applied.has(f.name)).map(({ name, sha256, sql }) => ({ name, sha256, sql }));
  const firstHeld = pending.findIndex((f) => heldNames.has(f.name));
  if (firstHeld === -1) return { status: 'apply', apply: pending };
  const blocking = pending[firstHeld]!.name;
  if (options.stopBeforeHeld === true) return { status: 'stopped_before_held', apply: pending.slice(0, firstHeld), held: blocking };
  return { status: 'held_pending', held: blocking };
}

/**
 * The plan for this repository's own migrations: the repository's held list always applies; a caller can only add
 * to it (PlanOptions.extraHeld), never remove from it.
 */
export function planRepositoryMigrations(files: readonly MigrationFile[], history: MigrationHistory, options: PlanOptions = {}): MigrationPlan {
  const extra = Array.isArray(options.extraHeld) ? options.extraHeld : [];
  return planMigrations(files, history, [...HELD_MIGRATIONS, ...extra], options);
}
