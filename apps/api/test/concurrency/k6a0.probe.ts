import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OrderService } from '../../src/modules/orders/application/order-service';
import { TransactionRunner } from '../../src/shared/application/transaction';
import { activity, assertTemporaryDatabase, report, runTag, Session, taggedHarness, track } from '../support/concurrency';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld, type World } from '../support/world';

/**
 * K6a-0 (probe, not a deadlock test): does refreshing an order's payment summary, when the summary row
 * already exists, wait on an order row held FOR UPDATE by another transaction? CONS-1d needs "no".
 */
describe('K6a-0 summary upsert against an order held FOR UPDATE', () => {
  let admin: pg.Pool;
  let h: Harness;
  let probe: Harness;
  let world: World;
  let owner: string;
  const tag = runTag('k6a0');

  beforeAll(async () => {
    admin = adminPool();
    report('K6a-0', { database: await assertTemporaryDatabase(admin) });
    world = await createWorld(admin, 'k6a0');
    h = await createHarness();
    probe = await taggedHarness(`${tag}-P`);
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await probe?.close();
    await h?.close();
    await admin?.end();
  });

  it('K6a-0 records whether the probe waits on S', async () => {
    const sku = `TEST-K6A0-${randomUUID().slice(0, 6)}`;
    const p = (await h.http().post('/products').set(bearer(owner)).send({ name: sku, variants: [{ sku, price: '100000', sellableQty: 5 }] })).body as { variants: { id: string }[] };
    const customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'TEST K6a0' })).body as { id: string }).id;
    const o = await h.http().post('/orders').set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ customerId, items: [{ variantId: p.variants[0]!.id, quantity: 1 }] });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    const orderId = (o.body as { id: string }).id;
    const before = (await admin.query('SELECT final_cod::text, computed_at FROM order_payment_summaries WHERE order_id = $1', [orderId])).rows;
    expect(before).toHaveLength(1); // the summary row exists: the upsert takes its UPDATE path

    const s = await Session.open(`${tag}-S`);
    try {
      await s.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
      const sPid = await s.pid();
      const tx = probe.app.get(TransactionRunner);
      const service = probe.app.get(OrderService);
      const ROLLBACK = new Error('probe rollback');
      const run = track('P', () =>
        tx.inTenant({ tenantId: world.a.id, userId: null }, async (t) => {
          await service.refresh(t, { tenantId: world.a.id }, orderId);
          throw ROLLBACK; // the probe writes nothing
        }),
      );
      let blocked: unknown = null;
      let settled: Awaited<typeof run> | null = null;
      void run.then((r) => (settled = r));
      const until = Date.now() + 5_000;
      while (Date.now() < until && !settled && !blocked) {
        const a = await activity(admin, tag);
        const w = a.find((b) => b.app === `${tag}-P` && b.state === 'active' && b.waitType === 'Lock' && b.blockedBy.includes(sPid));
        if (w) blocked = w;
        else await new Promise((r) => setTimeout(r, 25));
      }
      report('K6a-0', { sPid, blockedByS: blocked, settledBeforeRelease: settled });
      await s.rollbackAndClose();
      const end = await run;
      report('K6a-0', { outcome: end, summaryUnchanged: JSON.stringify((await admin.query('SELECT final_cod::text, computed_at FROM order_payment_summaries WHERE order_id = $1', [orderId])).rows) === JSON.stringify(before) });
      expect(end.ok).toBe(false);
      expect(end.message).toBe('probe rollback');
    } catch (e) {
      await s.rollbackAndClose().catch(() => undefined);
      throw e;
    }
  }, 60_000);
});
