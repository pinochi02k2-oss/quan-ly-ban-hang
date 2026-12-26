import { describe, expect, it } from 'vitest';
import { bench, type Flow } from './support/interleave';

/**
 * The same flows without force: all at once, 50 times each, as the rows of TEST_STRATEGY ask. A series only adds to the forced meetings of
 * `confirm-interleave.test.ts`: that nothing happened proves little by itself. How many runs overlapped, and in how many one call was seen
 * waiting for another, is printed and has no minimum; but a series in which no run overlapped would show nothing at all.
 */
describe('flows that change or read the same orders, all at once (11.D: CNF-14, 17, 22, 24)', { timeout: 240_000 }, () => {
  const { flows, series } = bench('sr', 4);
  const SERIES: { row: string; names: (keyof typeof flows)[]; refused?: string }[] = [
    { row: 'CNF-14', names: ['consolidate', 'decide'] },
    { row: 'CNF-17', names: ['consolidate', 'statement', 'decide'] },
    { row: 'CNF-22', names: ['lastPiece', 'careless', 'line', 'edit'], refused: '55P03' },
    { row: 'CNF-24', names: ['consolidate', 'comments', 'statement', 'decide'] },
  ];
  for (const { row, names, refused } of SERIES) {
    it(`${row} ${names.join(', ')}: 50 times without a deadlock, and always the end of one after the other`, async () => {
      const { odd, tally, ...seen } = await series(names.map((name): Flow => flows[name]), 50, { refused });
      console.log(`${row} ${names.join(' / ')}: ${JSON.stringify(seen)}\n${JSON.stringify(tally, null, 1)}`);
      expect(odd).toEqual([]);
      expect(seen.overlapping, 'runs with two transactions open at the same time').toBeGreaterThan(0);
    });
  }
});
