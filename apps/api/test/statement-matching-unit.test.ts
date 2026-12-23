import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { StatementLine } from '../src/modules/payments/domain/bank-statement';
import { AMOUNT_TIME_WINDOW_MS, matchStatement, type Known, type OpenPayment } from '../src/modules/payments/domain/statement-matching';
import { findOrderRef, orderRef } from '../src/modules/payments/domain/vietqr';
import { Money } from '../src/shared/domain/money';

const NOON = Date.UTC(2026, 11, 10, 5);
const HALF_DAY = 12 * 3_600_000;
const order = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
/** Orders 0 to 2 can be paid, 3 is cancelled, 4 has a twin with the same reference, 5 does not exist. */
const ORDERS = [0, 1, 2, 3, 4].map(order);
const TWIN = order(4).replace(/0$/, '1');

const line = (lineNo: number, amount: string, at: number, about: number | null): StatementLine => ({
  lineNo,
  lineKey: `ref:${lineNo}`,
  bankRef: String(lineNo),
  amount: Money.parse(amount),
  occurredAt: new Date(at),
  description: about === null ? 'CHUYEN TIEN' : `CK LSC ${orderRef(order(about))} CAM ON`,
});
const known = (payments: (OpenPayment & { transfer: boolean })[]): Known => {
  const byTime = [...payments].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  return {
    orderIds: new Map(ORDERS.map((id) => [orderRef(id), id === order(4) ? [id, TWIN] : [id]])),
    isCancelled: (id) => id === order(3),
    ofOrders: byTime.filter((p) => ORDERS.slice(0, 4).includes(p.orderId)),
    transfers: byTime.filter((p) => p.transfer),
  };
};

/** The rules written as the import used to run them: line by line, over everything that is still open. */
function lineByLine(lines: StatementLine[], k: Known) {
  const claimed = new Set<string>();
  return lines.map((l) => {
    const outcome = (() => {
      const ref = findOrderRef(l.description);
      if (ref) {
        const found = k.orderIds.get(ref) ?? [];
        if (found.length !== 1) return ['MISMATCH', found.length ? 'ORDER_REF_AMBIGUOUS' : 'ORDER_REF_UNKNOWN', null, null];
        if (k.isCancelled(found[0]!)) return ['MISMATCH', 'ORDER_CANCELLED', found[0]!, null];
        const open = k.ofOrders.filter((p) => p.orderId === found[0] && p.amount.equals(l.amount) && !claimed.has(p.id));
        return ['PROPOSED', 'ORDER_REF', found[0]!, open[0]?.id ?? null];
      }
      const open = k.transfers.filter((p) => p.amount.equals(l.amount) && Math.abs(p.at - l.occurredAt.getTime()) <= AMOUNT_TIME_WINDOW_MS && !claimed.has(p.id));
      return open.length === 1 ? ['PROPOSED', 'AMOUNT_TIME', open[0]!.orderId, open[0]!.id] : ['UNMATCHED', open.length ? 'AMBIGUOUS' : null, null, null];
    })();
    if (outcome[3]) claimed.add(outcome[3]);
    return outcome;
  });
}

describe('matching statement lines (REC-14)', () => {
  it('REC-14 gives every line the outcome of the rules applied line by line, whatever the lines and the open payments', () => {
    const amount = fc.constantFrom('50000', '70000');
    const payment = fc.record({
      orderId: fc.constantFrom(...ORDERS, TWIN),
      amount: amount.map((a) => Money.parse(a)),
      // Half days, sometimes a microsecond off, so that many payments lie exactly on an end of the window or just outside it.
      at: fc.tuple(fc.integer({ min: -8, max: 8 }), fc.constantFrom(-0.001, 0, 0, 0.001)).map(([n, off]) => NOON + n * HALF_DAY + off),
      transfer: fc.boolean(),
    });
    const statementLine = fc.tuple(amount, fc.integer({ min: -4, max: 4 }), fc.option(fc.integer({ min: 0, max: 5 })));
    const seen = new Set<string>();
    fc.assert(
      fc.property(fc.array(payment, { maxLength: 14 }), fc.array(statementLine, { maxLength: 14 }), (payments, statement) => {
        const k = known(payments.map((p, i) => ({ ...p, id: `p${String(i).padStart(2, '0')}` })));
        const lines = statement.map(([a, day, about], i) => line(i + 2, a, NOON + day * HALF_DAY, about));
        const got = matchStatement(lines, k);
        expect(got.map((m) => m.line)).toEqual(lines);
        const outcomes = got.map((m) => [m.status, m.matchRule ?? m.note, m.orderId, m.transactionId]);
        expect(outcomes).toEqual(lineByLine(lines, k));
        for (const o of outcomes) seen.add(`${o[0]} ${o[1]}${o[0] === 'PROPOSED' && !o[3] ? ' new' : ''}`);
      }),
      { numRuns: 3000 },
    );
    expect([...seen].sort(), 'the runs reached every outcome').toEqual([
      'MISMATCH ORDER_CANCELLED',
      'MISMATCH ORDER_REF_AMBIGUOUS',
      'MISMATCH ORDER_REF_UNKNOWN',
      'PROPOSED AMOUNT_TIME',
      'PROPOSED ORDER_REF',
      'PROPOSED ORDER_REF new',
      'UNMATCHED AMBIGUOUS',
      'UNMATCHED null',
    ]);
  });

  it('REC-14 the work does not grow with lines times payments: 20,000 lines and 40,000 open payments of one amount', () => {
    const N = 20_000;
    let looked = 0;
    const payments = Array.from({ length: 2 * N }, (_, i) => ({
      id: `p${String(i).padStart(5, '0')}`,
      orderId: order(i % 3),
      amount: Money.parse('50000'),
      get at() {
        looked++;
        return NOON + i;
      },
      transfer: true,
    }));
    const k = known(payments);
    // The first half names orders and takes their oldest payments, one after the other. The second half looks by amount
    // and time, from the 20,000th payment on.
    const lines = Array.from({ length: N }, (_, i) => (i < N / 2 ? line(i + 2, '50000', NOON, i % 3) : line(i + 2, '50000', NOON + AMOUNT_TIME_WINDOW_MS + N, null)));
    looked = 0;
    const got = matchStatement(lines, k);
    // About 20 payments for each line. Passing the taken ones every time, or all those before the window, takes tens of millions.
    expect(looked).toBeLessThan(1_000_000);
    expect(new Set(got.map((m) => m.transactionId)).size).toBe(N / 2 + 1);
    expect(got.at(-1)).toMatchObject({ status: 'UNMATCHED', note: 'AMBIGUOUS' });
  });
});
