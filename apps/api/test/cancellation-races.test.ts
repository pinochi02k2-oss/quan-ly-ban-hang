import { describe, expect, it } from 'vitest';
import { bench } from './support/interleave';

/**
 * Step E2 of 11.E: the cancellation of an order that a carrier has, each of its steps against another flow about the same order
 * (STEP_11E_PLAN §6). One of the two stands still right after each of its new locks while the other one runs. The end is always that of one
 * after the other, and the second one sees what the first one did: no money goes back while the parcel can still reach the buyer.
 */
describe('cancellations of sent orders and other flows about the same order, forced to meet (CHG-32)', { timeout: 120_000 }, () => {
  const { flows, meet } = bench('cnr');
  type Name = keyof typeof flows;
  const BLOCKED = 'REFUND_BLOCKED_BY_CANCELLATION';
  const PICKED_UP = 'CANCEL_NOT_POSSIBLE_AFTER_PICKUP';
  const PAIRS: [Name, Name, string[]][] = [
    // The money goes back before somebody asks for the cancellation, or not until the parcel is out of the way.
    ['cancel', 'refund', [`ok / ${BLOCKED}`, 'ok / ok']],
    ['cancel', 'verifyRefund', [`ok / ${BLOCKED}`, 'ok / ok']],
    ['verifyRefund', 'cancelledOnPortal', [`${BLOCKED} / ok`, 'ok / ok']],
    ['verifyRefundAfterFailure', 'approveCancelAfterFailure', [`${BLOCKED} / ok`, 'ok / ok']],
    ['verifyRefundAfterPortal', 'pickup', [`${BLOCKED} / ok`, 'ok / ok']],
    // Somebody reports a second waybill: before the refund it stops the money, after it the money is gone, and the hold is there all the same.
    ['verifyRefundAfterPortal', 'hold', [`${BLOCKED} / ok`, 'ok / ok']],
    ['refundAfterPortal', 'hold', [`${BLOCKED} / ok`, 'ok / ok']],
    ['cancelEarly', 'makeShipment', ['SHIPMENT_NOT_READY / ok', 'ok / ok']],
    // The carrier picks the parcel up before the approval, before the outcome, or after it: then the parcel moves on, and somebody is told.
    ['approveCancel', 'pickup', [`${PICKED_UP} / ok`, 'ok / ok']],
    ['cancelledOnPortal', 'pickup', [`${PICKED_UP} / ok`, 'ok / ok']],
    ['finish', 'pickup', ['ok / ok']],
    // Two events that both end it.
    ['finish', 'finish', ['NOT_ENDED / ok', 'ok / NOT_ENDED']],
    ['finish', 'hold', ['NOT_ENDED / ok', 'ok / ok']],
    ['cancelledOnPortal', 'hold', ['ok / ok']],
    ['finish', 'edit', ['ok / ORDER_CANCELLED', 'ok / ORDER_LOCKED_AFTER_SUBMISSION']],
    ['finish', 'consolidate', ['ok / ok']],
    ['finishAfterFailure', 'resubmit', ['ok / CHANGE_REQUEST_OPEN', 'ok / FAILED_FINAL']],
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
