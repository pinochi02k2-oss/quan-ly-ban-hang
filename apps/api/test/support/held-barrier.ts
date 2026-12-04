/**
 * Test-only barrier: the SQL of the held migration 0040 must never be sent to a database by a test (ADR-018 D1.5,
 * D8.2). It replaces `query` on the prototype of the `pg` client the code under test uses and throws BEFORE the
 * original function, so before any network I/O. Not part of any production API.
 *
 * The runner sends a migration as one query and writes its name afterwards, so the SQL is recognised by its
 * content: the whole file, any statement of it that no other migration has, or any line of it that no other
 * migration has. The name in a query's values is recognised too. `heldCoverage()` shows that every statement of the
 * file is covered by one of these rules.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const MIGRATIONS = path.join(__dirname, '../../../../packages/db/migrations');
export const HELD_NAME = '0040_function_relation_qualification.sql';
const HELD_SHA256 = '018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98';

export class BarrierTripped extends Error {}

type QueryFunction = (this: unknown, ...args: unknown[]) => unknown;
interface Target {
  query: QueryFunction;
}

/** Top-level statements without comments. String literals, quoted names and dollar-quoted bodies are kept whole. */
export function statementsOf(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    const comment = /^--[^\n]*|^\/\*[\s\S]*?\*\//.exec(rest);
    if (comment) {
      current += ' ';
      i += comment[0].length;
      continue;
    }
    const tag = /^\$[A-Za-z_]*\$/.exec(rest)?.[0];
    const quoted = tag ? undefined : /^'(?:[^']|'')*'|^"(?:[^"]|"")*"/.exec(rest)?.[0];
    if (tag) {
      const end = sql.indexOf(tag, i + tag.length);
      if (end < 0) throw new Error(`unterminated ${tag}`);
      current += sql.slice(i, end + tag.length);
      i = end + tag.length;
    } else if (quoted) {
      current += quoted;
      i += quoted.length;
    } else if (sql[i] === ';') {
      if (current.trim()) out.push(current.trim());
      current = '';
      i += 1;
    } else {
      current += sql[i];
      i += 1;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
const significantLines = (sql: string) =>
  sql
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length >= 24 && !line.startsWith('--'));

interface Held {
  content: string;
  signatureLines: string[];
  uniqueStatements: string[];
  uncovered: string[];
}

let held: Held | undefined;

function loadHeld(): Held {
  if (held) return held;
  const bytes = readFileSync(path.join(MIGRATIONS, HELD_NAME));
  if (createHash('sha256').update(bytes).digest('hex') !== HELD_SHA256) throw new Error('the held migration is not the reviewed file');
  const content = bytes.toString('utf8');
  const others = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f !== HELD_NAME);
  const otherLines = new Set<string>();
  const otherStatements = new Set<string>();
  for (const file of others) {
    const sql = readFileSync(path.join(MIGRATIONS, file), 'utf8');
    for (const line of significantLines(sql)) otherLines.add(line);
    for (const statement of statementsOf(sql)) otherStatements.add(squash(statement));
  }
  const signatureLines = [...new Set(significantLines(content))].filter((line) => !otherLines.has(line));
  const all = statementsOf(content).map(squash);
  const uniqueStatements = all.filter((statement) => !otherStatements.has(statement));
  const uncovered = statementsOf(content)
    .filter((statement) => {
      const lines = significantLines(statement);
      return !lines.some((line) => signatureLines.includes(line)) && otherStatements.has(squash(statement));
    })
    .map((statement) => squash(statement).slice(0, 80));
  held = { content, signatureLines, uniqueStatements, uncovered };
  return held;
}

/** The statements of the held file that no rule would recognise. Empty when the barrier covers all of it. */
export function heldCoverage(): { statements: number; signatureLines: number; uncovered: string[] } {
  const h = loadHeld();
  return { statements: statementsOf(h.content).length, signatureLines: h.signatureLines.length, uncovered: h.uncovered };
}

/** Why this query is, or carries, the held migration; undefined for any other query. */
export function whyHeld(text: string, values: readonly unknown[] = []): string | undefined {
  const h = loadHeld();
  if (text === h.content) return 'the whole file';
  if (text.includes(HELD_NAME) || values.some((v) => typeof v === 'string' && v.includes(HELD_NAME))) return 'its name';
  if (h.signatureLines.some((line) => text.includes(line))) return 'a line only it has';
  const flat = squash(text);
  if (h.uniqueStatements.some((statement) => flat.includes(statement))) return 'a statement only it has';
  return undefined;
}

function queryParts(args: readonly unknown[]): { text: string; values: readonly unknown[] } {
  const first = args[0];
  if (typeof first === 'string') return { text: first, values: Array.isArray(args[1]) ? (args[1] as unknown[]) : [] };
  if (first && typeof first === 'object') {
    const config = first as { text?: unknown; values?: unknown };
    return { text: typeof config.text === 'string' ? config.text : '', values: Array.isArray(config.values) ? (config.values as unknown[]) : [] };
  }
  return { text: '', values: [] };
}

/** What the run is known to have sent, without keeping any text: no password can end up here. */
const MARKS: [string, (text: string) => boolean][] = [
  ['begin', (text) => text === 'BEGIN'],
  ['readonly', (text) => text === 'BEGIN TRANSACTION READ ONLY'],
  ['lock', (text) => /pg_try_advisory_xact_lock\(\s*1280525056\s*,\s*1\s*\)/.test(text)],
  ['history', (text) => /INSERT INTO public\.schema_migrations/.test(text)],
  ['commit', (text) => text === 'COMMIT'],
];

export interface HeldBarrier {
  /** Every query seen through the patched function. */
  observed(): number;
  /** True if a query with this mark was seen: begin, lock, history, commit. */
  seen(mark: string): boolean;
  /** Forgets what was seen, so that the next test asks the question again. Does not forget what was stopped. */
  resetMarks(): void;
  /** One line per query that was stopped. Any entry fails the test that caused it. */
  tripped(): readonly string[];
  /** The function that was replaced, for a test's own fixtures. */
  originalQuery: QueryFunction;
  uninstall(): void;
}

let installed = false;

export function installHeldBarrier(target: Target = pg.Client.prototype as unknown as Target): HeldBarrier {
  if (installed && target === (pg.Client.prototype as unknown as Target)) throw new Error('the held barrier is already installed');
  loadHeld(); // fails here, not later, if the file cannot be covered or is not the reviewed one
  const original = target.query;
  let observed = 0;
  const marks = new Set<string>();
  const stopped: string[] = [];
  target.query = function (this: unknown, ...args: unknown[]) {
    observed += 1;
    const { text, values } = queryParts(args);
    const why = whyHeld(text, values);
    if (why) {
      stopped.push(`stopped a query carrying ${why}`);
      throw new BarrierTripped(`the held migration was about to be sent (${why})`);
    }
    for (const [mark, matches] of MARKS) if (matches(text)) marks.add(mark);
    return original.apply(this, args);
  };
  if (target === (pg.Client.prototype as unknown as Target)) installed = true;
  return {
    observed: () => observed,
    seen: (mark) => marks.has(mark),
    resetMarks: () => marks.clear(),
    tripped: () => stopped,
    originalQuery: original,
    uninstall() {
      target.query = original;
      if (target === (pg.Client.prototype as unknown as Target)) installed = false;
    },
  };
}
