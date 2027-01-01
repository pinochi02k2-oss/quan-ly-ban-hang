import { beforeAll, describe, expect, it } from 'vitest';
import { R13Switch } from '../src/modules/exports/application/r13-switch';
import { bench } from './support/interleave';

type Bench = ReturnType<typeof bench>;
type Pair = [one: keyof Bench['flows'], other: keyof Bench['flows'], results: string[]];
const LOCKED = 'ok / ORDER_LOCKED_AFTER_SUBMISSION';

/**
 * Step E3 of 11.E: staff change or cancel an order themselves while something is about to lock it (STEP_11E_PLAN §6). One of the two stands
 * still right after each of its new locks while the other one runs. The end is always that of one after the other: either the change comes
 * first, and what was approved is not sent any more, or it is refused.
 */
const forced = ({ flows, meet }: Bench, pairs: Pair[]) => {
  for (const [a, b, results] of pairs) {
    it(`${a} and ${b}: no deadlock, and always the end of one after the other`, async () => {
      const { odd, ...seen } = await meet([flows[a], flows[b]]);
      console.log(`${a} / ${b}: ${JSON.stringify(seen)}`);
      expect(odd).toEqual([]);
      expect(seen.results).toEqual(results);
      for (const waited of seen.waited) expect(waited, 'where the one stood still and the other one waited for it').not.toEqual([]);
    });
  }
};

describe('direct changes of an order and what locks it, forced to meet (LCK-21)', { timeout: 120_000 }, () => {
  forced(bench('olr'), [
    // The order goes to the carrier, through the API or by hand.
    ['submit', 'edit', ['STALE_ITEM / ok', LOCKED]],
    ['submitUnpaid', 'cancelNow', ['STALE_ITEM / ok', LOCKED]],
    ['importResults', 'edit', [LOCKED, 'ok / ok']],
    // A hold is put on it.
    ['hold', 'edit', [LOCKED, 'ok / ok']],
    ['hold', 'cancelNow', [LOCKED, 'ok / ok']],
    ['hold', 'comments', ['ok / ok']],
    ['holdGiver', 'consolidate', ['ok / ok']],
    // The carrier reports that it has cancelled the parcel; from then on the order can be cancelled directly, unless something else comes first.
    ['carrierCancels', 'cancelSent', [LOCKED, 'ok / ok']],
    ['askEnded', 'cancelEnded', ['ORDER_CANCELLED / ok', 'ok / CHANGE_REQUEST_OPEN']],
    ['hold', 'cancelEnded', [LOCKED, 'ok / ok']],
  ]);
});

describe('the same with a File B, for which the R-13 switch has to be on (LCK-21)', { timeout: 120_000 }, () => {
  const b = bench('olf');
  beforeAll(() => {
    b.app().get(R13Switch).on = true;
  });
  forced(b, [['startFileB', 'edit', ['STALE_VERSION / ok', LOCKED]]]);
});
