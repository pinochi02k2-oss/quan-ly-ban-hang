import { describe, expect, it } from 'vitest';
import { bench } from './support/interleave';

/**
 * Step E1 of 11.E: asking for a change of an order that a carrier has, deciding about it and writing down what the carrier did, each
 * against another flow about the same order (STEP_11E_PLAN §6). One of the two stands still right after each of its new locks while the
 * other one runs. The end is always that of one after the other, and the second one sees what the first one did.
 */
describe('requests for changes and other flows about the same order, forced to meet (11.E: CHG-08, B-3, B-8, B-10)', { timeout: 120_000 }, () => {
  const { flows, meet } = bench('chr');
  type Name = keyof typeof flows;
  /** Two flows and what they end with; the last word is how the first one may be refused in between, when the other one is only half done. */
  const unknown = 'CARRIER_OUTCOME_UNKNOWN';
  const PAIRS: [Name, Name, string[], string?][] = [
    // Two people ask at once: one request is open.
    ['ask', 'ask', ['CHANGE_REQUEST_OPEN / ok', 'ok / CHANGE_REQUEST_OPEN']],
    // Until the lock of step E3 the order can still be edited: before the request, which then names an old version, or after it.
    ['ask', 'edit', ['VERSION_CONFLICT / ok', 'ok / ok']],
    // Either nothing is sent, or nobody knows yet what the carrier has.
    ['askAfterFailure', 'resubmit', [`${unknown} / ok`, 'ok / CHANGE_REQUEST_OPEN'], unknown],
    // Either the failed row is closed and the order is free, or it stays because a request is open.
    ['askAfterFailure', 'closeFailed', ['ORDER_NOT_LOCKED / ok', 'ok / ok']],
    ['approveChange', 'approveChange', ['CHANGE_REQUEST_NOT_OPEN / ok', 'ok / CHANGE_REQUEST_NOT_OPEN']],
    ['approveChange', 'takeBack', ['CHANGE_REQUEST_NOT_OPEN / ok', 'ok / CHANGE_REQUEST_NOT_OPEN']],
    ['approveChange', 'takeRole', ['APPROVER_ROLE_MISSING / ok', 'ok / ok']],
    ['approveChange', 'edit', ['VERSION_CONFLICT / ok', 'ok / VERSION_CONFLICT']],
    ['approveChange', 'verify', ['ok / ok']],
    ['approveChange', 'consolidate', ['ok / ok']],
    ['approveAfterFailure', 'resubmit', ['ok / CHANGE_REQUEST_OPEN', 'ok / FAILED_FINAL']],
    ['approveAfterFailure', 'closeFailed', ['ok / ok']],
    ['approveAfterFailure', 'regenerate', ['ok / ok']],
    ['approveUndo', 'correctOutcome', ['CHANGE_REQUEST_OUTDATED / ok', 'ok / CHANGED_AGAIN']],
  ];
  for (const [a, b, results, refused] of PAIRS) {
    it(`${a} and ${b}: no deadlock, and always the end of one after the other`, async () => {
      const { odd, ...seen } = await meet([flows[a], flows[b]], refused);
      console.log(`${a} / ${b}: ${JSON.stringify(seen)}`);
      expect(odd).toEqual([]);
      // The carrier can also have answered before the request looks, so that it is about the new parcel.
      expect(seen.results.filter((r) => !(refused && r === 'ok / ok'))).toEqual(results);
      for (const waited of seen.waited) expect(waited, 'where the one stood still and the other one waited for it').not.toEqual([]);
    });
  }
});
