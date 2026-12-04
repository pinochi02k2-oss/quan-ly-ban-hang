/** The held-migration registry (ADR-018 D1). No database. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HELD_MIGRATIONS, STOP_BEFORE_HELD_MESSAGE } from '../../../packages/db/src/held';

const MIGRATIONS = join(__dirname, '../../../packages/db/migrations');
const HELD_SOURCE = readFileSync(join(__dirname, '../../../packages/db/src/held.ts'), 'utf8');

describe('held migrations', () => {
  it('holds exactly 0040, pinned to the reviewed SHA-256', () => {
    expect(HELD_MIGRATIONS.map((h) => [h.name, h.sha256])).toEqual([
      ['0040_function_relation_qualification.sql', '018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98'],
    ]);
  });

  it('the pinned SHA-256 is that of the file in the repository', () => {
    for (const held of HELD_MIGRATIONS) {
      expect(createHash('sha256').update(readFileSync(join(MIGRATIONS, held.name))).digest('hex'), held.name).toBe(held.sha256);
    }
  });

  it('the registry cannot be emptied or edited at run time', () => {
    const list = HELD_MIGRATIONS as unknown as { sha256: string }[];
    expect(() => list.pop()).toThrow(TypeError);
    expect(() => list.push({ sha256: 'x' })).toThrow(TypeError);
    expect(() => {
      list[0]!.sha256 = 'x';
    }).toThrow(TypeError);
    expect(HELD_MIGRATIONS).toHaveLength(1);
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
