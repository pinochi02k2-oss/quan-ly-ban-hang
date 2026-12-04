import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('post-livestream consolidation (7.1, EXCEL §2, AUTOMATION_WORKFLOWS §3)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let accountId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'cons');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const setup = async (stock: number) => {
    const sfx = randomUUID().slice(0, 6);
    const p = (await h.http().post('/products').set(bearer(owner)).send({ name: `B7 ${sfx}`, variants: [{ sku: `B7-${sfx}`, price: '200000', sellableQty: stock }] })).body as { id: string; variants: { id: string }[] };
    const live = (await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: accountId, title: `Live ${sfx}` })).body as { id: string };
    await h.http().post(`/livestreams/${live.id}/items`).set(bearer(owner)).send({ liveCode: 'B7', productId: p.id });
    await h.http().post(`/livestreams/${live.id}/start`).set(bearer(owner));
    return { live: live.id, variant: p.variants[0]!.id };
  };
  const comment = (live: string, author: string, platformCommentId: string, at: number) =>
    h
      .http()
      .post(`/livestreams/${live}/comments/import`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ comments: [{ platformCommentId, authorPlatformId: author, authorName: author, text: 'chốt B7', platformCreatedAt: new Date(at).toISOString() }] });
  const end = (live: string) => h.http().post(`/livestreams/${live}/end`).set(bearer(owner));
  const consolidate = (live: string, trigger: 'LIVESTREAM_ENDED' | 'MANUAL' = 'LIVESTREAM_ENDED') => h.app.get(ConsolidateLivestream).execute({ tenantId: world.a.id, userId: null }, live, trigger);
  const allocation = async (variant: string) =>
    (
      await admin.query<{ comment: string; status: string }>(
        'SELECT lc.platform_comment_id AS comment, oi.status FROM order_items oi JOIN live_comments lc ON lc.order_item_id = oi.id WHERE oi.variant_id = $1 ORDER BY lc.order_key',
        [variant],
      )
    ).rows;
  const stockOf = async (variant: string) => {
    const q = await admin.query<{ sellable: number; reserved: string }>(
      "SELECT v.sellable_qty AS sellable, coalesce((SELECT sum(quantity) FROM stock_reservations r WHERE r.variant_id = v.id AND r.status = 'RESERVED'), 0)::text AS reserved FROM product_variants v WHERE v.id = $1",
      [variant],
    );
    return q.rows[0]!;
  };

  it('CON-01 a comment that ARRIVED late but was WRITTEN first wins the stock back at consolidation; the automatic run happens once', async () => {
    const { live, variant } = await setup(1);
    const t0 = Date.now() - 120_000;
    await comment(live, 'late-writer', `late-${live}`, t0 + 30_000); // arrives first → takes the only unit
    await comment(live, 'early-writer', `early-${live}`, t0); // arrives second → waitlisted (the Phase 6 limitation)
    expect(await allocation(variant)).toEqual([
      { comment: `early-${live}`, status: 'WAITLISTED' },
      { comment: `late-${live}`, status: 'ACTIVE' },
    ]);
    await end(live);
    const run = await consolidate(live);
    expect(run).toMatchObject({ runNo: 1, trigger: 'LIVESTREAM_ENDED', status: 'COMPLETED' });
    expect(run.stats).toMatchObject({ reallocation: { promoted: 1, demoted: 1, shortfalls: 0, ordersChanged: 2 } });
    expect(await allocation(variant)).toEqual([
      { comment: `early-${live}`, status: 'ACTIVE' },
      { comment: `late-${live}`, status: 'WAITLISTED' },
    ]);
    expect(await stockOf(variant)).toEqual({ sellable: 0, reserved: '1' });
    const again = await consolidate(live);
    expect(again.id).toBe(run.id); // idempotent
    expect((await h.http().get(`/livestreams/${live}/consolidation-runs`).set(bearer(owner))).body.items).toHaveLength(1);
    const events = await admin.query("SELECT topic FROM outbox_events WHERE tenant_id = $1 AND payload->>'livestreamId' = $2 AND topic = 'consolidation.completed'", [world.a.id, live]);
    expect(events.rowCount).toBe(1);
    const audit = await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'order.stock_reallocated'", [world.a.id]);
    expect(audit.rowCount).toBeGreaterThanOrEqual(2);
  });

  it('CON-02 a CONFIRMED order keeps the stock it holds; only DRAFT orders are reallocated', async () => {
    const { live, variant } = await setup(1);
    const t0 = Date.now() - 120_000;
    await comment(live, 'confirmed-late', `cl-${live}`, t0 + 30_000);
    await comment(live, 'draft-early', `de-${live}`, t0);
    const orderId = (await admin.query<{ id: string }>("SELECT o.id FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN live_comments lc ON lc.order_item_id = oi.id WHERE lc.platform_comment_id = $1", [`cl-${live}`])).rows[0]!.id;
    const order = (await h.http().get(`/orders/${orderId}`).set(bearer(owner))).body as { customerId: string; version: number };
    const address = (await h.http().post(`/customers/${order.customerId}/addresses`).set(bearer(owner)).send({ recipientName: 'A', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '1 Phố Huế' })).body as { id: string };
    const patched = (await h.http().patch(`/orders/${orderId}`).set(bearer(owner)).set('If-Match', `"${order.version}"`).send({ addressId: address.id })).body as { version: number };
    expect((await h.http().post(`/orders/${orderId}/confirm`).set(bearer(owner)).set('If-Match', `"${patched.version}"`)).status).toBe(200);
    await end(live);
    const run = await consolidate(live);
    expect(run.stats).toMatchObject({ reallocation: { promoted: 0, demoted: 0 } });
    expect(await allocation(variant)).toEqual([
      { comment: `de-${live}`, status: 'WAITLISTED' },
      { comment: `cl-${live}`, status: 'ACTIVE' },
    ]);
  });

  it('CON-03 consolidation needs an ENDED livestream; staff can start further MANUAL runs', async () => {
    const { live } = await setup(2);
    const early = await h.http().post(`/livestreams/${live}/consolidate`).set(bearer(owner));
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('LIVESTREAM_NOT_ENDED');
    await end(live);
    await consolidate(live);
    const manual = await h.http().post(`/livestreams/${live}/consolidate`).set(bearer(owner));
    expect(manual.status, JSON.stringify(manual.body)).toBe(200);
    expect(manual.body).toMatchObject({ runNo: 2, trigger: 'MANUAL', status: 'COMPLETED', startedBy: world.a.owner.id });
    const runs = (await h.http().get(`/livestreams/${live}/consolidation-runs`).set(bearer(owner))).body.items as { runNo: number }[];
    expect(runs.map((r) => r.runNo)).toEqual([2, 1]);
  });

  it('CON-04 a comment received while LIVE but still pending is processed at consolidation, not rejected', async () => {
    const { live, variant } = await setup(2);
    await admin.query(
      "INSERT INTO live_comments (tenant_id, livestream_id, platform, platform_comment_id, author_platform_id, author_name, raw_text, ordering_source) VALUES ($1, $2, 'MANUAL', $3, 'late-proc', 'Late Proc', 'B7', 'ARRIVAL')",
      [world.a.id, live, `pend-${live}`],
    );
    await end(live);
    const run = await consolidate(live);
    expect(run.stats).toMatchObject({ comments: { ordered: 1 } });
    expect(await allocation(variant)).toEqual([{ comment: `pend-${live}`, status: 'ACTIVE' }]);
  });

  it('CON-05 every order of the livestream gets a fresh payment summary', async () => {
    const { live } = await setup(3);
    await comment(live, 'sum-1', `s1-${live}`, Date.now() - 60_000);
    await comment(live, 'sum-2', `s2-${live}`, Date.now() - 50_000);
    await admin.query('DELETE FROM order_payment_summaries WHERE order_id IN (SELECT id FROM orders WHERE livestream_id = $1)', [live]);
    await end(live);
    const run = await consolidate(live);
    expect(run.stats).toMatchObject({ orders: 2 });
    const n = await admin.query('SELECT 1 FROM order_payment_summaries s JOIN orders o ON o.id = s.order_id WHERE o.livestream_id = $1', [live]);
    expect(n.rowCount).toBe(2);
  });
});
