import { describe, expect, it } from 'vitest';
import { bench } from './support/interleave';

/**
 * Part 2 of 11.F (STEP_11F2_PLAN §5.4; ADR-016 T-11): a person opens a new order for a buyer while something else happens to the order that
 * the buyer has. One of the two stands still right after each of its new locks while the other one runs. The end is always that of one
 * after the other: there is a second order only when the first one took no goods at that moment, and never two for one item.
 */
describe('a later order and other flows about the first one, forced to meet (LCK-21, CHG-37)', { timeout: 120_000 }, () => {
  const { flows, meet } = bench('ltr');
  type Name = keyof typeof flows;
  const TAKES = 'ORDER_TAKES_GOODS';
  const PAIRS: [Name, Name, string[]][] = [
    // Something locks the first order, cancels it, or frees it.
    ['submit', 'laterTooEarly', [`ok / ${TAKES}`, 'ok / ok']],
    ['hold', 'laterTooEarly', [`ok / ${TAKES}`, 'ok / ok']],
    ['cancelNow', 'laterTooEarly', [`ok / ${TAKES}`, 'ok / ok']],
    ['laterAfterFailure', 'closeFailed', [`${TAKES} / ok`, 'ok / ok']],
    // The first order stays with the carrier, whoever comes first.
    ['later', 'edit', ['ok / ORDER_LOCKED_AFTER_SUBMISSION']],
    ['later', 'ask', ['ok / ok']],
    ['later', 'approveChange', ['ok / ok']],
    ['later', 'cancel', ['ok / ok']],
    ['later', 'pickup', ['ok / ok']],
    // More goods of the same buyer: by themselves they go into the new order when it is there, and to a person when not.
    ['later', 'comments', ['ok / ok']],
    ['later', 'later', [`${TAKES} / ok`, `ok / ${TAKES}`]],
    ['laterSame', 'laterSame', ['REVIEW_ALREADY_CLOSED / ok', 'ok / REVIEW_ALREADY_CLOSED']],
    // One piece is left, and another buyer waits for it: a consolidation gives it to them, unless the new order has taken it.
    ['laterOnHold', 'lastPiece', ['INSUFFICIENT_STOCK / ok', 'ok / ok']],
    // None is left: what the consolidation takes back from the last buyer goes to the one who waits, never to the new order.
    ['laterOnHold', 'consolidate', ['INSUFFICIENT_STOCK / ok']],
    // The decision about a version that does not know the new order yet is refused.
    ['later', 'decide', ['ok / STALE_VERSION LIVE_DATA_CHANGED', 'ok / ok']],
    ['later', 'policy', ['ok / ok']],
  ];
  for (const [a, b, results] of PAIRS) {
    it(`${a} and ${b}: no deadlock, and always the end of one after the other`, async () => {
      const { odd, ...seen } = await meet([flows[a], flows[b]]);
      console.log(`${a} / ${b}: ${JSON.stringify(seen)}`);
      expect(odd).toEqual([]);
      expect(seen.results).toEqual(results);
      for (const waited of seen.waited) expect(waited, 'where the one stood still and the other one waited for it').not.toEqual([]);
    });
  }
});
