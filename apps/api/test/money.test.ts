import fc from 'fast-check';
import pg from 'pg';
import { describe, expect, inject, it } from 'vitest';
import { CurrencyMismatchError, Money, MoneyRangeError } from '../src/shared/domain/money';

const MAX = 10n ** 19n - 1n;
const RUNS = { numRuns: 10_000 };
const amount = fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n });
const m = (n: bigint) => Money.of(n);

describe('Money (ADR-003)', () => {
  it('MONEY-01 allocate never loses or creates a đồng (property, 10k runs)', () => {
    fc.assert(
      fc.property(amount, fc.array(fc.bigInt({ min: 0n, max: 1_000_000n }), { minLength: 1, maxLength: 12 }), (a, weights) => {
        fc.pre(weights.some((w) => w > 0n));
        const parts = m(a).allocate(weights);
        expect(Money.sum(parts).amount).toBe(a);
        // each part is within 1 đồng of its exact proportional share
        const total = weights.reduce((x, y) => x + y, 0n);
        parts.forEach((p, i) => {
          const exactTimesTotal = a * (weights[i] ?? 0n);
          const diff = p.amount * total - exactTimesTotal;
          expect(diff < 0n ? -diff : diff).toBeLessThanOrEqual(total);
        });
      }),
      RUNS,
    );
  });

  it('MONEY-01b allocate is deterministic and splits 100 by 1:1:1 as 34/33/33', () => {
    expect(m(100n).allocate([1n, 1n, 1n]).map(String)).toEqual(['34', '33', '33']);
    expect(m(-100n).allocate([1n, 1n, 1n]).map(String)).toEqual(['-34', '-33', '-33']);
    expect(() => m(1n).allocate([0n, 0n])).toThrow(MoneyRangeError);
  });

  it('MONEY-02 mixing currencies is an error', () => {
    const foreign = Money.of(1n, 'USD' as 'VND'); // simulates a future second currency
    Object.defineProperty(foreign, 'currency', { value: 'USD' });
    expect(() => m(1n).add(foreign)).toThrow(CurrencyMismatchError);
  });

  it('MONEY-03 values beyond numeric(19,0) are rejected', () => {
    expect(Money.of(MAX).toString()).toBe('9999999999999999999');
    expect(() => Money.of(MAX + 1n)).toThrow(MoneyRangeError);
    expect(() => Money.of(MAX).add(m(1n))).toThrow(MoneyRangeError);
    expect(() => m(1n).times(1.5)).toThrow(MoneyRangeError);
  });

  it('MONEY-04 decimal-string round trip; floats, exponents and junk rejected', () => {
    fc.assert(fc.property(amount, (a) => Money.parse(m(a).toString()).amount === a), RUNS);
    for (const bad of ['1.5', '1e6', ' 1', '', '0x10', '1,000', '+5', '12345678901234567890']) {
      expect(() => Money.parse(bad), bad).toThrow(MoneyRangeError);
    }
    expect(JSON.stringify({ cod: m(600_000n) })).toBe('{"cod":"600000"}');
  });

  it('MONEY-05 algebra: add/subtract inverse, max0, ordering (property, 10k runs)', () => {
    fc.assert(
      fc.property(amount, amount, (a, b) => {
        expect(m(a).add(m(b)).subtract(m(b)).amount).toBe(a);
        expect(m(a).max0().isNegative()).toBe(false);
        expect(m(a).compare(m(b))).toBe(a < b ? -1 : a > b ? 1 : 0);
        expect(m(a).add(m(b)).equals(m(b).add(m(a)))).toBe(true);
      }),
      RUNS,
    );
  });

  it('MONEY-06 PostgreSQL numeric(19,0) round trip is exact at the extremes', async () => {
    const c = new pg.Client({ connectionString: inject('adminUrl') });
    await c.connect();
    try {
      for (const v of [MAX, -MAX, 0n, 800_000n]) {
        const r = await c.query<{ v: string }>('SELECT $1::numeric(19,0)::text AS v', [Money.of(v).toString()]);
        expect(Money.parse(r.rows[0]!.v).amount).toBe(v);
      }
      await expect(c.query("SELECT '10000000000000000000'::numeric(19,0)")).rejects.toMatchObject({ code: '22003' });
    } finally {
      await c.end();
    }
  });
});
