import { describe, expect, it } from 'vitest';
import { bench, type Flow } from './support/interleave';

/**
 * CNF-30: a call fails at a named point while another one waits for it. Nothing of it may be left, and the other one has to end as if the
 * first had never begun. The 30 points were approved by the founder on 2026-12-24 (docs/phase-12/STEP_11D_PLAN.md §4.2): after each lock
 * on rows, after the first audit entry, and just before the commit. The entries themselves are written at the end, so at "the first
 * audit entry" a call has only noted it, and at "the commit" all of them are written.
 */
const POINTS = {
  decide: ['order_export_batches', 'order_export_versions', 'policy_heads', 'order_approval_requests', 'orders', 'the first audit entry', 'the commit'],
  // Its first transaction; the second one begins after the carrier has answered.
  resubmit: ['policy_heads', 'orders', 'order_holds', 'carrier_batch_results', 'the first audit entry', 'the commit'],
  // The proposal, then the version that was active until now.
  policyBack: ['policy_heads', 'automation_policies', 'automation_policies', 'the first audit entry', 'the commit'],
  line: ['orders', 'product_variants', 'stock_reservations', 'order_items', 'order_payment_summaries', 'the first audit entry', 'the commit'],
  verify: ['orders', 'payment_transactions', 'order_payment_summaries', 'the first audit entry', 'the commit'],
} as const;

describe('a call that breaks off, and one that waits for it (11.D: CNF-30)', { timeout: 60_000 }, () => {
  const { flows, collide, oneByOne, series } = bench('bo', 4);
  /** One that needs the first lock of the call, so that it waits at every point. */
  const WAITING = { decide: 'decide', resubmit: 'policy', policyBack: 'decide', line: 'decide', verify: 'edit' } as const;

  it('the list has 30 points', () => {
    expect(Object.values(POINTS).flat()).toHaveLength(30);
  });

  for (const name of Object.keys(POINTS) as (keyof typeof POINTS)[]) {
    describe(`${name}, while ${WAITING[name]} waits`, () => {
      const pair = [flows[name], flows[WAITING[name]]] as const;
      const points: readonly string[] = POINTS[name];
      let alone: ReturnType<typeof oneByOne> | undefined;

      it('a call that does not break off comes by exactly these points', async () => {
        const { points: seen, end } = await oneByOne(pair, [0]);
        expect((end.results as string[])[0]).toBe('ok');
        expect(name === 'resubmit' ? seen[0]!.slice(0, points.length) : seen[0]).toEqual(points);
      });

      for (const [stop, point] of points.entries()) {
        it(`${stop + 1}. after ${point}`, async () => {
          const run = await collide(pair, 0, stop, true);
          expect(run).toMatchObject({ point, waited: true, results: ['BROKEN_OFF', 'ok'] });
          alone ??= oneByOne(pair, [1]);
          expect({ ...run.end, results: ['-', 'ok'] }).toEqual((await alone).end);
        });
      }
    });
  }

  it('all five at once, 50 times, and in each run one of them breaks off at the next of the 30 points', { timeout: 480_000 }, async () => {
    // Prepared in this order, so that nothing that comes later makes the approval of the batch invalid that is being sent. The payment is
    // of an order that is not in it: one with an unchecked payment is not approved.
    const all: Record<keyof typeof POINTS, Flow> = { verify: (x) => flows.verify(x, x.orders.third), policyBack: flows.policyBack, resubmit: flows.resubmit, line: flows.line, decide: flows.decide };
    const names = Object.keys(all) as (keyof typeof POINTS)[];
    const breaks = names.flatMap((name, call) => POINTS[name].map((_, stop) => ({ call, stop })));
    const { odd, tally, ...seen } = await series(Object.values(all), 50, { breakAt: (run) => breaks[run % breaks.length]! });
    console.log(`${names.join(' / ')}: ${JSON.stringify(seen)}\n${JSON.stringify(tally, null, 1)}`);
    expect(odd).toEqual([]);
    expect(seen.overlapping, 'runs with two transactions open at the same time').toBeGreaterThan(0);
    expect(Object.keys(tally).filter((results) => results.includes('BROKEN_OFF'))).not.toEqual([]);
  });
});
