/**
 * The "floor" of the planner (plan.ts checkHeld): a hold of the repository's own registry cannot be lifted by a caller,
 * neither by passing another held list to planMigrations nor through extraHeld. Since 2026-12-10 the registry is empty
 * (founder decision on 0040, ADR-018), so this file replaces held.ts with a registry that holds 0040, to keep the floor
 * tested for a future hold. No database.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../packages/db/src/held', () => ({
  HELD_MIGRATIONS: Object.freeze([
    Object.freeze({
      name: '0040_function_relation_qualification.sql',
      sha256: '018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98',
      reason: 'test: a registry that holds 0040',
    }),
  ]),
  STOP_BEFORE_HELD_MESSAGE: 'test',
}));

const { HELD_MIGRATIONS } = await import('../../../packages/db/src/held');
const { planMigrations, planRepositoryMigrations } = await import('../../../packages/db/src/plan');

const MIGRATIONS = join(__dirname, '../../../packages/db/migrations');
const HELD_0040 = '0040_function_relation_qualification.sql';
const repository = () =>
  readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .map((name) => ({ name, bytes: readFileSync(join(MIGRATIONS, name)) }));
/** A database at 0039: every file before 0040 (not "every file but 0040": 0041 and later come after it). */
const upTo39 = () => ({ applied: repository().map((f) => f.name).filter((n) => n < HELD_0040), databaseHasObjects: true });
const codes = (plan: ReturnType<typeof planMigrations>) => (plan.status === 'rejected' ? plan.problems.map((p) => p.code) : []);

describe('the floor of the repository registry (held.ts replaced for this file)', () => {
  it('the replaced registry holds 0040, so the planner of the repository refuses a database at 0039', () => {
    expect(HELD_MIGRATIONS.map((h) => h.name)).toEqual([HELD_0040]);
    expect(planRepositoryMigrations(repository(), upTo39())).toEqual({ status: 'held_pending', held: HELD_0040 });
  });

  it('passing an empty held list to planMigrations does not lift it, by name or by content', () => {
    expect(planMigrations(repository(), upTo39(), [])).toEqual({ status: 'held_pending', held: HELD_0040 });
    const renamed = repository().map((f) => (f.name === HELD_0040 ? { ...f, name: '0040_renamed.sql' } : f));
    expect(codes(planMigrations(renamed, upTo39(), []))).toContain('HELD_NAME_MISMATCH');
  });

  it('extraHeld naming another file adds that hold and does not replace the repository one', () => {
    const other = repository().find((f) => f.name.startsWith('0039_'))!;
    const extra = [{ name: other.name, sha256: createHash('sha256').update(other.bytes).digest('hex'), reason: 'test' }];
    const atThirtyEight = { applied: upTo39().applied.filter((n) => n !== other.name), databaseHasObjects: true };
    expect(planRepositoryMigrations(repository(), atThirtyEight, { extraHeld: extra })).toEqual({ status: 'held_pending', held: other.name });
    // An empty extraHeld, or one with another hash for 0040, leaves the repository hold and its pinned hash in force.
    expect(planRepositoryMigrations(repository(), upTo39(), { extraHeld: [] })).toEqual({ status: 'held_pending', held: HELD_0040 });
    const forged = [{ name: HELD_0040, sha256: 'f'.repeat(64), reason: 'forged' }];
    expect(codes(planRepositoryMigrations(repository(), upTo39(), { extraHeld: forged }))).toContain('HELD_HASH_MISMATCH');
  });

  it('a forged hash for 0040 passed as a held list does not replace the pinned one', () => {
    const forged = [{ name: HELD_0040, sha256: 'f'.repeat(64), reason: 'forged' }];
    expect(codes(planMigrations(repository(), upTo39(), forged))).toContain('HELD_HASH_MISMATCH');
  });
});
