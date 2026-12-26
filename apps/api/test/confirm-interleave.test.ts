import { describe, expect, it } from 'vitest';
import { bench } from './support/interleave';

/**
 * Step 4 of 11.D: a decision confirms the orders that it approves, so it now locks them, as payments, changes of an order, consolidations,
 * statement imports, comments and submissions do. Here each two of these flows meet on the same orders, at every place where one of them
 * has just taken a new lock (ADR-016 §3.1, §3.4; R-05, NR-6).
 */
describe('flows that change or read the same orders, forced to meet (11.D: CNF-10, 13, 14, 17, 22, 24, 30)', { timeout: 120_000 }, () => {
  const { db, flows, meet, shop, start, waitsFor } = bench('il');
  const PAIRS: [keyof typeof flows, keyof typeof flows][] = [
    ['line', 'decide'],
    ['edit', 'decide'],
    ['record', 'decide'],
    ['verify', 'decide'],
    ['consolidate', 'decide'],
    ['decide', 'recheck'],
    ['statement', 'decide'],
    ['comments', 'decide'],
    ['submit', 'decide'],
    ['policy', 'decide'],
    ['consolidate', 'statement'],
    ['consolidate', 'comments'],
    ['statement', 'comments'],
    ['lastPiece', 'line'],
    ['consolidate', 'edit'],
    ['edit', 'line'],
    ['verify', 'line'],
    ['submit', 'policy'],
    ['submit', 'line'],
    ['submit', 'record'],
    ['policy', 'line'],
    ['policy', 'record'],
    ['line', 'record'],
  ];
  for (const [a, b] of PAIRS) {
    it(`${a} and ${b}: no deadlock, and always the end of one after the other`, async () => {
      const { odd, ...seen } = await meet([flows[a], flows[b]]);
      console.log(`${a} / ${b}: ${JSON.stringify(seen)}`);
      expect(odd).toEqual([]);
      for (const waited of seen.waited) expect(waited, 'where the one stood still and the other one waited for it').not.toEqual([]);
    });
  }

  // The trigger of 0063 takes the lock for it, and does not wait for it (O-04, X-3). It can only wait for the line itself.
  const LINE_IS_LOCKED = ['order_items', 'order_payment_summaries', 'the commit'];
  for (const [other, waits] of [['decide', []], ['lastPiece', []], ['line', LINE_IS_LOCKED], ['edit', []]] as const) {
    it(`CNF-22 a program that writes a line without the order lock, and ${other}: it is refused with 55P03, or comes first or last; never a deadlock`, async () => {
      const { odd, ...seen } = await meet([flows.careless, flows[other]], '55P03');
      console.log(`careless / ${other}: ${JSON.stringify(seen)}`);
      expect(odd).toEqual([]);
      expect(seen.results).toContain('55P03 / ok');
      expect(seen.waited[0], 'where it stood still and the other one waited for it').not.toEqual([]);
      expect(seen.waited[1], 'where the other one stood still and it waited').toEqual(waits);
    });
  }

  for (const name of ['decide', 'consolidate', 'statement', 'comments'] as const) {
    it(`R-05 ${name}: three orders that come with the highest id first are locked by ascending id`, async () => {
      const x = await shop();
      const [low, middle, high] = Object.values(x.orders).sort() as [string, string, string];
      // What lists orders by time has the highest id first; the statement and the comments are made in that order (`flows`).
      await db().query("UPDATE orders SET created_at = created_at - array_position($1::uuid[], id) * interval '1 minute' WHERE id = ANY($1::uuid[])", [[low, middle, high]]);
      const call = await flows[name](x);
      if (name === 'decide') {
        const version = 'SELECT v.id FROM order_export_versions v JOIN order_export_batches b ON b.current_version_id = v.id WHERE b.livestream_id = $1';
        expect((await db().query<{ id: string }>(`SELECT order_id AS id FROM order_export_items WHERE version_id = (${version}) ORDER BY position`, [x.live])).rows.map((r) => r.id)).toEqual([high, middle, low]);
      }
      const isFree = (table: string, where: string, id: string) =>
        db()
          .query(`SELECT 1 FROM ${table} WHERE ${where} = $1 FOR NO KEY UPDATE NOWAIT`, [id])
          .then(
            () => true,
            (e: { code?: string }) => {
              if (e.code !== '55P03') throw e;
              return false;
            },
          );
      const free = async () => [await isFree('orders', 'id', low), await isFree('orders', 'id', middle), await isFree('orders', 'id', high)];
      const holder = await db().connect();
      try {
        await holder.query('BEGIN');
        const { pid } = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid FROM orders WHERE id = $1 FOR NO KEY UPDATE', [middle])).rows[0]!;
        // Before the flow begins the probe finds the one lock of this transaction. So what it finds besides is the flow's.
        expect(await free()).toEqual([true, false, true]);
        const c = start(call);
        expect(await waitsFor(pid, c.ended), 'the flow waits for the order in the middle').toBe(true);
        expect(await free()).toEqual([false, false, true]);
        expect(await isFree('product_variants', 'tenant_id', x.tenantId), 'no stock is locked before all orders are').toBe(true);
        await holder.query('COMMIT');
        expect(await c.ended).toBe('ok');
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
    });
  }
});
