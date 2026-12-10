/** The held-migration registry (ADR-018 D1; founder decision of 2026-12-10 on 0040). No database. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HELD_MIGRATIONS, STOP_BEFORE_HELD_MESSAGE } from '../../../packages/db/src/held';

const MIGRATIONS = join(__dirname, '../../../packages/db/migrations');
const HELD_SOURCE = readFileSync(join(__dirname, '../../../packages/db/src/held.ts'), 'utf8');
const NAME_0040 = '0040_function_relation_qualification.sql';
const SHA_0040 = '018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98';

describe('held migrations', () => {
  it('holds nothing since the founder decision of 2026-12-10: 0040 is released for disposable and development databases', () => {
    expect(HELD_MIGRATIONS).toEqual([]);
  });

  it('0040 in the repository is still the reviewed file (its SHA-256 is unchanged)', () => {
    expect(createHash('sha256').update(readFileSync(join(MIGRATIONS, NAME_0040))).digest('hex')).toBe(SHA_0040);
  });

  it('the registry cannot be filled or edited at run time', () => {
    const list = HELD_MIGRATIONS as unknown as { name: string; sha256: string; reason: string }[];
    expect(() => list.push({ name: 'x', sha256: 'x', reason: 'x' })).toThrow(TypeError);
    expect(HELD_MIGRATIONS).toHaveLength(0);
  });

  it('the registry module imports nothing and reads no environment', () => {
    expect(HELD_SOURCE).not.toMatch(/^\s*import\s/m);
    expect(HELD_SOURCE).not.toMatch(/process\s*\.|import\.meta|require\s*\(/);
  });

  it('the stop-before message says what was not done and what is not certified', () => {
    expect(STOP_BEFORE_HELD_MESSAGE).toBe(
      'Only migrations before the held migration were applied. The held migration was neither applied nor approved. This does not certify that the database is safe to run the application.',
    );
  });
});
