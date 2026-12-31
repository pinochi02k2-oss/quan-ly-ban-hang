import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Outlook } from '../src/modules/exports/application/version-outlook';
import { MarkStaleVersions } from '../src/modules/exports/application/versions';
import type { WaitingLivestream } from '../src/modules/exports/application/waiting-orders';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { buildHandlers } from '../src/worker-handlers';
import { buyersOf, type Order } from './support/buyers';
import { insertCarrierRow } from './support/carrier-rows';
import { answer, openChangeShop, type ChangeShop } from './support/changes';
import { addressOnEveryOrder, approveAll, approvedScenario, startDispatch } from './support/flows';
import { adminPool, createHarness, type Harness } from './support/harness';
import type { Decided } from './support/shop';

/** Orders that came after the sending, and the version that is made for them (STEP_REVIEW_SCREEN_PLAN §3.1). */
describe('orders that wait for a next version', { timeout: 120_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;
  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'waiting');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const { one, says, resolve, hold, release, cancel, running } = buyersOf(() => ({ h, admin, x }));
  const listed = async (token = x.staff) => (await x.get<{ items: WaitingLivestream[] }>('/waiting-orders', token)).body.items;
  const waiting = async (live: string) => (await listed()).find((i) => i.livestream.id === live);
  /** "ready", what the order lacks, or "not there". */
  const stateOf = async (o: Order): Promise<string> => {
    const w = await waiting(o.live);
    if (w?.ready.orderIds.includes(o.id)) return 'ready';
    return w?.unfinished.orders.find((u) => u.id === o.id)?.missing.join(' ') ?? 'not there';
  };
  const next = async (live: string, token = x.staff) => {
    const r = await x.post(`/livestreams/${live}/next-version`, token, {});
    return { ...r, runId: (r.body as unknown as { runId?: string }).runId };
  };
  const address = (o: Order) => addressOnEveryOrder(h, admin, x.owner)(o.live);

  const stock = (variantId: string, q: number) => admin.query('UPDATE product_variants SET sellable_qty = $2 WHERE id = $1', [variantId, q]);
  type Sent = Awaited<ReturnType<typeof approvedScenario>> & { variantId: string };
  /** A livestream that has ended, with a version that was sent. One of its three orders had no address, so the approver did not take it. */
  const sentLive = async (): Promise<Sent> => {
    const s = await approvedScenario(h, admin, x.seller);
    await (await startDispatch(h, admin, { ...x.seller, shippingAccountId: x.account.id }, s.versionId))();
    expect(await one('SELECT status FROM order_export_versions WHERE id = $1', [s.versionId])).toEqual({ status: 'SUBMITTED' });
    const { v: variantId } = await one<{ v: string }>('SELECT variant_id AS v FROM order_items WHERE order_id = $1', [s.orders.paid]);
    await stock(variantId, 100);
    return { ...s, variantId };
  };
  type Late = Order & { variantId: string };
  /** Somebody who writes afterwards, and whose comment staff turn into an order. It has no address yet. */
  const late = async (s: Sent, quantity = 1): Promise<Late> => {
    const r = await resolve(await says(s.live, `muon-${randomUUID()}`, 'A12'), { variantId: s.variantId, quantity });
    expect(answer(r)).toBe('200');
    return { id: r.body.order!.id, live: s.live, variantId: s.variantId };
  };
  const lineOf = async (o: Order) => (await one<{ id: string }>('SELECT id FROM order_items WHERE order_id = $1 ORDER BY created_at LIMIT 1', [o.id])).id;
  const pays = async (o: Order): Promise<string> => {
    const r = await x.post(`/orders/${o.id}/payments`, x.staff, { amount: '100000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
    expect(answer(r)).toBe('201');
    return (r.body as unknown as { transaction: { id: string } }).transaction.id;
  };
  /** What the worker does with the events of this livestream and its versions, until nothing is left. */
  const handled = new Set<string>();
  const work = async (live: string) => {
    for (;;) {
      const events = await admin.query<{ id: string; topic: string; payload: Record<string, unknown> }>(
        `SELECT id, topic, payload FROM outbox_events WHERE tenant_id = $1 AND topic IN ('consolidation.completed', 'export.version_generated', 'export.files_generated')
           AND (payload->>'livestreamId' = $2 OR payload->>'versionId' IN (SELECT v.id::text FROM order_export_versions v JOIN order_export_batches b ON b.id = v.batch_id WHERE b.livestream_id::text = $2)) ORDER BY created_at, id`,
        [x.a.id, live],
      );
      const fresh = events.rows.filter((e) => !handled.has(e.id));
      if (fresh.length === 0) return;
      for (const e of fresh) {
        handled.add(e.id);
        await buildHandlers(h.app)[e.topic]!({ ...e, tenantId: x.a.id, attempts: 0 });
      }
    }
  };

  describe('EXP-23 which orders wait', () => {
    let s: Sent;
    beforeAll(async () => {
      s = await sentLive();
    });

    it.each<[what: string, bring: (o: Late) => Promise<unknown>, state: string]>([
      ['as staff made it from the comment', async () => {}, 'ADDRESS'],
      ['with an address', address, 'ready'],
      ['confirmed by hand', async (o) => (await address(o), x.confirmByHand(o.id)), 'ready'],
      ['cancelled', async (o) => (await address(o), cancel(o.id)), 'not there'],
      ['without its only line', async (o) => (await address(o), x.act(o.id, 'post', `/order-items/${await lineOf(o)}/remove`)), 'GOODS'],
      ['without that and without an address', async (o) => x.act(o.id, 'post', `/order-items/${await lineOf(o)}/remove`), 'ADDRESS GOODS'],
      ['with a payment that nobody has checked', async (o) => (await address(o), pays(o)), 'MONEY'],
      ['with a payment that was checked', async (o) => (await address(o), x.settle(await pays(o), 'verify')), 'ready'],
      ['on hold', async (o) => (await address(o), hold(o.id)), 'not there'],
      ['on hold no more', async (o) => (await address(o), await hold(o.id), release(o.id)), 'ready'],
      ['made 59 days ago', async (o) => (await address(o), x.directly("UPDATE orders SET created_at = now() - interval '59 days' WHERE id = $1", [o.id])), 'ready'],
      ['made 61 days ago', async (o) => (await address(o), x.directly("UPDATE orders SET created_at = now() - interval '61 days' WHERE id = $1", [o.id])), 'not there'],
    ])('an order %s', async (_what, bring, state) => {
      const o = await late(s);
      await bring(o);
      const before = await x.written();
      expect(await stateOf(o)).toBe(state);
      expect(await x.written(), 'it only reads').toEqual(before);
    });

    it('an order whose goods are short: a draft waits until the stock is there, a confirmed one until somebody changes it', async () => {
      const own = await sentLive();
      await stock(own.variantId, 5);
      const o = await late(own, 5);
      await address(o);
      expect(await stateOf(o), 'it holds the last five').toBe('ready');
      for (const quantity of [2, 1]) await x.act(o.id, 'post', `/orders/${o.id}/items`, { variantId: own.variantId, quantity });
      expect(await stateOf(o)).toBe('STOCK');
      await stock(own.variantId, 2);
      expect(await stateOf(o), 'enough for each of the two lines, but not for both').toBe('STOCK');
      await stock(own.variantId, 3);
      expect(await stateOf(o), 'the next consolidation gives it these three').toBe('ready');
      await x.directly("UPDATE orders SET status = 'CONFIRMED' WHERE id = $1", [o.id]);
      expect(await stateOf(o), 'a consolidation gives a confirmed one nothing').toBe('STOCK');
    });

    it('an order of the version that was sent: not when a carrier has it; when it was left out, as soon as it lacks nothing', async () => {
      const own = await sentLive();
      const state = (id: string) => stateOf({ id, live: own.live });
      expect(await waiting(own.live), 'what the left-out one lacks is known from its version').toBeUndefined();
      await address({ id: own.orders.unpaid, live: own.live });
      expect([await state(own.orders.paid), await state(own.orders.deposit), await state(own.orders.unpaid)]).toEqual(['not there', 'not there', 'ready']);
    });

    it('an order that the carrier has refused for good, but not one that it has or may have, nor one with a late waybill that was kept', async () => {
      const refused = await x.withRow('FAILED_FINAL');
      const sent = (id: string) => x.directly("UPDATE order_export_versions SET status = 'SUBMITTED' WHERE id = $1", [id]);
      await sent(refused.versionId);
      expect(await stateOf(refused)).toBe('ready');
      await x.keepLate(refused);
      expect(await stateOf(refused)).toBe('not there');
      const unknown = await x.withRow('UNKNOWN_NEEDS_RECONCILIATION', { uncertain: true });
      const there = await x.sent();
      expect((await x.askCancel(there.id)).status).toBe(201);
      for (const o of [unknown, there]) {
        await sent(o.versionId);
        expect(await stateOf(o)).toBe('not there');
      }
    });

    it('only when no version of the livestream is open', async () => {
      const own = await sentLive();
      const o = await late(own);
      await address(o);
      const set = (id: string, status: string) => x.directly('UPDATE order_export_versions SET status = $2 WHERE id = $1', [id, status]);
      const states: Record<string, string> = {};
      const all = (await one<{ d: string }>("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = 'order_export_versions'::regclass AND conname = 'order_export_versions_status_check'", [])).d.match(/[A-Z_]{5,}/g)!.filter((w) => w !== 'CHECK' && w !== 'ARRAY');
      for (const status of all) {
        await set(own.versionId, status);
        states[status] = await stateOf(o);
      }
      expect(states).toEqual({
        ...Object.fromEntries(['GENERATED', 'PENDING_APPROVAL', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'SUBMITTING'].map((k) => [k, 'not there'])),
        ...Object.fromEntries(['SUBMITTED', 'PARTIALLY_SUBMITTED', 'STALE', 'SUPERSEDED'].map((k) => [k, 'ready'])),
      });
      await set(own.versionId, 'SUBMITTED');
      expect((await next(own.live)).status).toBe(200);
      await work(own.live);
      expect(await stateOf(o), 'its second batch has a version').toBe('not there');
      await x.directly("UPDATE order_export_versions v SET status = 'SUBMITTED' FROM order_export_batches b WHERE b.id = v.batch_id AND b.livestream_id = $1 AND v.status <> 'SUBMITTED'", [own.live]);
      expect(await stateOf(o), 'both were sent, and this order was left out again').toBe('ready');
    });

    it('not before the end of the livestream, and not before its first version', async () => {
      const o = await running();
      expect(await stateOf(o)).toBe('not there');
      expect((await next(o.live)).body).toMatchObject({ code: 'LIVESTREAM_NOT_ENDED' });
      expect((await x.post(`/livestreams/${o.live}/end`, x.owner, {})).status).toBe(200);
      expect(await stateOf(o)).toBe('not there');
      expect(answer(await next(o.live)), 'the end of the livestream makes the first one').toBe('409 NO_ORDERS_WAITING');
    });

    it('counts all and names twenty, the newest first; of two livestreams the one that ended last comes first', async () => {
      const [older, newer] = [await sentLive(), await sentLive()];
      await address(await late(newer));
      const orders: Late[] = [];
      for (let n = 0; n < 21; n++) orders.unshift(await late(older));
      const names = orders.slice(0, 20).map((o) => o.id);
      expect(await waiting(older.live)).toMatchObject({ ready: { count: 0, orderIds: [] }, unfinished: { count: 21, orders: names.map((id) => ({ id, missing: ['ADDRESS'] })) } });
      await address(orders[0]!); // of all, also of the one that was left out of the version
      expect(await waiting(older.live)).toMatchObject({ ready: { count: 22, orderIds: names }, unfinished: { count: 0, orders: [] }, inTheMaking: false });
      const { title, endedAt } = await one<{ title: string; endedAt: Date }>('SELECT title, ended_at AS "endedAt" FROM livestreams WHERE id = $1', [older.live]);
      expect((await waiting(older.live))!.livestream).toEqual({ id: older.live, title, endedAt: endedAt.toISOString() });
      const places = (await listed()).map((i) => i.livestream.id);
      expect(places.indexOf(newer.live)).toBeLessThan(places.indexOf(older.live));
      expect(places.indexOf(newer.live)).toBeGreaterThanOrEqual(0);
    });

    it('of this shop, for whoever may read orders', async () => {
      const o = await late(s);
      const mine = new Set((await admin.query<{ id: string }>('SELECT id FROM livestreams WHERE tenant_id = $1', [x.a.id])).rows.map((r) => r.id));
      const all = await listed();
      expect(all.map((i) => i.livestream.id)).toContain(o.live);
      for (const i of all) expect(mine).toContain(i.livestream.id);
      expect((await listed((await x.join('host', ['live_host_assistant'])).token)).map((i) => i.livestream.id), 'who sees no versions').toContain(o.live);
      expect((await x.get('/waiting-orders', (await x.join('no-role', [])).token)).status).toBe(403);
    });
  });

  describe('CHG-40 what a change of an order does to the versions of its livestream, as the edit page says it before', () => {
    const outlook = async (orderId: string) => (await x.get<{ versions: Outlook }>(`/orders/${orderId}/change-options`)).body.versions;
    /** Staff change the order, and the worker looks at the versions. How many it makes anew. */
    const change = async (orderId: string) => {
      await x.act(orderId, 'patch', `/orders/${orderId}`, { notes: `giao lúc ${randomUUID()}` });
      return (await h.app.get(MarkStaleVersions).execute(x.actor, { orderId }, 'order changed')).regenerated;
    };
    const current = async (live: string) => (await one<{ v: string }>('SELECT current_version_id AS v FROM order_export_batches WHERE livestream_id = $1 ORDER BY created_at DESC LIMIT 1', [live])).v;

    it('from the first comment to the first version', async () => {
      const o = await running();
      expect(await outlook(o.id)).toEqual({ next: 'AT_THE_END', approved: 0 });
      expect(await change(o.id)).toBe(0);
      expect((await x.post(`/livestreams/${o.live}/end`, x.owner, {})).status).toBe(200);
      expect(await outlook(o.id), 'the end makes one').toEqual({ next: 'BY_ITSELF', approved: 0 });
      await h.app.get(ConsolidateLivestream).execute(x.actor, o.live, 'LIVESTREAM_ENDED');
      expect(await outlook(o.id), 'it is being made').toEqual({ next: 'BY_ITSELF', approved: 0 });
      await work(o.live);
      expect(await outlook(o.id)).toEqual({ next: 'BY_ITSELF', approved: 0 });
      expect(await change(o.id)).toBe(1);
      expect((await approveAll(h, x.owner, await current(o.live))).status).toBe(409); // the new version has no files yet
      await work(o.live);
      expect((await approveAll(h, x.owner, await current(o.live))).status).toBe(201);
      expect(await outlook(o.id)).toEqual({ next: 'BY_ITSELF', approved: 1 });
    });

    it('approved orders need a new approval, whichever order of the livestream changes; after the sending somebody has to ask for the next version', async () => {
      const s = await approvedScenario(h, admin, x.seller);
      for (const id of Object.values(s.orders)) expect(await outlook(id)).toEqual({ next: 'BY_ITSELF', approved: 2 }); // the third one has no address
      await x.act(s.orders.unpaid, 'patch', `/orders/${s.orders.unpaid}`, { notes: 'giao tối' });
      expect(await outlook(s.orders.paid), 'this change has undone them, though the worker has not looked yet').toEqual({ next: 'BY_ITSELF', approved: 0 });
      expect(await change(s.orders.unpaid)).toBe(1);
      expect(await outlook(s.orders.paid)).toEqual({ next: 'BY_ITSELF', approved: 0 });

      const sent = await sentLive();
      expect(await outlook(sent.orders.unpaid)).toEqual({ next: 'ON_REQUEST', approved: 0 });
      expect(await change(sent.orders.unpaid)).toBe(0);
      await address({ id: sent.orders.unpaid, live: sent.live });
      expect((await next(sent.live)).status).toBe(200);
      expect(await outlook(sent.orders.unpaid), 'asked for, and being made').toEqual({ next: 'BY_ITSELF', approved: 0 });
      await work(sent.live);
      expect(await outlook(sent.orders.unpaid)).toEqual({ next: 'BY_ITSELF', approved: 0 });
      expect((await approveAll(h, x.owner, await current(sent.live))).status).toBe(201);
      expect(await outlook(sent.orders.unpaid), 'without those of the first version, which were sent').toEqual({ next: 'BY_ITSELF', approved: 1 });
      expect(await change(sent.orders.unpaid)).toBe(1);
    });

    it('an approved order whose turn in a sending has not come yet: a change takes it out, and then somebody has to ask for the next version', async () => {
      const s = await approvedScenario(h, admin, x.seller);
      const { paid, deposit, unpaid } = s.orders;
      const send = await startDispatch(h, admin, { ...x.seller, shippingAccountId: x.account.id }, s.versionId);
      const each = async () => [await outlook(paid), await outlook(deposit), await outlook(unpaid)].map((o) => [o.next, o.approved]);
      expect(await each(), 'the third one was not approved').toEqual([['BEING_SENT', 0], ['BEING_SENT', 0], ['ON_REQUEST', 0]]);
      expect(await change(paid)).toBe(0);
      expect(await each()).toEqual([['ON_REQUEST', 0], ['BEING_SENT', 0], ['ON_REQUEST', 0]]);
      await send();
      expect((await admin.query<{ id: string }>('SELECT order_id AS id FROM carrier_batch_results WHERE version_id = $1', [s.versionId])).rows).toEqual([{ id: deposit }]);
      expect([await stateOf({ id: paid, live: s.live }), (await next(s.live)).status]).toEqual(['ready', 200]);
      await work(s.live);
      expect(await outlook(paid)).toEqual({ next: 'BY_ITSELF', approved: 0 });
    });

    it('one that the carrier has refused in a sending that still runs waits for the next version', async () => {
      const s = await approvedScenario(h, admin, x.seller);
      await startDispatch(h, admin, { ...x.seller, shippingAccountId: x.account.id }, s.versionId);
      await insertCarrierRow(admin, { versionId: s.versionId, approvalItemId: s.paid.id, staffId: x.a.staff.id, accountId: x.account.id }, 'FAILED_FINAL');
      expect([(await outlook(s.orders.paid)).next, (await outlook(s.orders.deposit)).next]).toEqual(['ON_REQUEST', 'BEING_SENT']);
    });

    it('a livestream with two open batches: an order counts once, and not at all when it was sent with the other one', async () => {
      const s = await approvedScenario(h, admin, x.seller);
      expect((await x.post(`/livestreams/${s.live}/consolidate`, x.owner, {})).status).toBe(200);
      await work(s.live);
      const second = await current(s.live);
      expect(second).not.toBe(s.versionId);
      expect((await approveAll(h, x.owner, second)).status).toBe(201);
      expect(await outlook(s.orders.unpaid)).toEqual({ next: 'BY_ITSELF', approved: 2 });
      await (await startDispatch(h, admin, { ...x.seller, shippingAccountId: x.account.id }, second))();
      expect(await one('SELECT status FROM order_export_versions WHERE id = $1', [s.versionId]), 'the first one is open all the same').toEqual({ status: 'PARTIALLY_APPROVED' });
      expect(await outlook(s.orders.unpaid)).toEqual({ next: 'BY_ITSELF', approved: 0 });
    });

    it.each([
      ...['GENERATED', 'PENDING_APPROVAL', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'].map((status) => [status, 'BY_ITSELF', 2, 1] as const),
      ...['SUBMITTING', 'SUBMITTED', 'PARTIALLY_SUBMITTED', 'STALE', 'SUPERSEDED'].map((status) => [status, 'ON_REQUEST', 0, 0] as const),
    ])('a version that is %s: %s, and that is what happens', async (status, when, approved, made) => {
      const s = await approvedScenario(h, admin, x.seller);
      await x.directly('UPDATE order_export_versions SET status = $2 WHERE id = $1', [s.versionId, status]);
      expect(await outlook(s.orders.unpaid)).toEqual({ next: when, approved });
      expect(await change(s.orders.unpaid)).toBe(made);
    });

    it('an order without a livestream gets into no version', async () => {
      const { customer } = await one<{ customer: string }>('SELECT customer_id AS customer FROM orders WHERE id = $1', [(await running()).id]);
      const { id } = await x.created('/orders', { customerId: customer, items: [] });
      expect(await outlook(id)).toEqual({ next: 'NEVER', approved: 0 });
      expect(await change(id)).toBe(0);
    });
  });

  describe('EXP-24 the next version', () => {
    const runsOf = async (live: string) => (await admin.query<{ id: string; by: string | null }>('SELECT id, started_by AS by FROM consolidation_runs WHERE livestream_id = $1 ORDER BY run_no', [live])).rows;
    const batchesOf = async (live: string) => (await admin.query<{ version: string; status: string; by: string | null }>('SELECT v.id AS version, v.status, v.generated_by AS by FROM order_export_batches b JOIN order_export_versions v ON v.id = b.current_version_id WHERE b.livestream_id = $1 ORDER BY b.created_at', [live])).rows;

    it('for whoever may make versions; refused when nothing waits, and then nothing is written', async () => {
      const s = await sentLive();
      const refused = async (token?: string) => {
        const before = await x.written();
        const a = answer(await next(s.live, token));
        expect(await x.written(), a).toEqual(before);
        return a;
      };
      expect(await refused(), 'every order was sent, or lacks something').toBe('409 NO_ORDERS_WAITING');
      const o = await late(s);
      expect(await refused(), 'the only one has no address').toBe('409 NO_ORDERS_WAITING');
      await address(o);
      for (const role of ['live_host_assistant', 'finance_reviewer', 'customer_service']) expect(await refused((await x.join(role, [role])).token), role).toMatch(/^403 /);
      expect((await x.post(`/livestreams/${x.others.livestream[0]!}/next-version`, x.staff, {})).status).toBe(404);
      const r = await next(s.live, (await x.join('manager', ['shop_manager'])).token);
      expect(r.status).toBe(200);
      expect(r.runId).toBe((await runsOf(s.live)).at(-1)!.id);
    });

    it('once: a second press waits for the version of the first, but not for longer than an hour', async () => {
      const s = await sentLive();
      const o = await late(s);
      await address(o);
      expect((await next(s.live)).status).toBe(200);
      expect(await waiting(s.live)).toMatchObject({ inTheMaking: true, ready: { count: expect.any(Number) as number } });
      expect(await stateOf(o)).toBe('ready');
      expect(answer(await next(s.live, x.owner))).toBe('409 VERSION_IN_THE_MAKING');
      const { id } = (await runsOf(s.live)).at(-1)!;
      await x.directly("UPDATE consolidation_runs SET completed_at = now() - interval '59 minutes' WHERE id = $1", [id]);
      expect(answer(await next(s.live))).toBe('409 VERSION_IN_THE_MAKING');
      const run = async (status: string, minutes: number) => {
        await x.directly("UPDATE consolidation_runs SET status = $2, completed_at = now() - $3 * interval '1 minute' WHERE id = $1", [id, status, minutes]);
        return (await waiting(s.live))!.inTheMaking;
      };
      expect([await run('FAILED', 1), await run('COMPLETED', 59), await run('COMPLETED', 61)]).toEqual([false, true, false]);
      expect((await next(s.live)).status).toBe(200);
      await work(s.live);
      expect(await batchesOf(s.live), 'the one that was sent, and one for each run').toHaveLength(3);
      expect(await waiting(s.live)).toBeUndefined();
    });

    it('two people at the same moment make one', async () => {
      const s = await sentLive();
      await address(await late(s));
      const both = await Promise.all([next(s.live), next(s.live, x.owner)]);
      expect(both.map(answer).sort()).toEqual(['200', '409 VERSION_IN_THE_MAKING']);
      expect(await runsOf(s.live)).toHaveLength(2);
    });

    it('the whole way: the order that came late gets a version, the person who asked for it approves it, and the carrier gets this order alone', async () => {
      const s = await sentLive();
      const o = await late(s);
      await address(o);
      const calls = x.calls();
      expect((await next(s.live, x.owner)).status).toBe(200);
      expect((await runsOf(s.live)).at(-1)!.by).toBe(x.a.owner.id);
      await work(s.live);
      expect(await waiting(s.live)).toBeUndefined();
      const version = (await batchesOf(s.live)).at(-1)!;
      expect(version).toMatchObject({ status: 'PENDING_APPROVAL', by: null });
      const d = await approveAll(h, x.owner, version.version);
      expect(d.status, JSON.stringify(d.body)).toBe(201);
      const { items } = d.body as Decided;
      const approved = items.filter((i) => i.outcome === 'APPROVED').map((i) => i.orderId);
      expect(approved.sort()).toEqual([o.id, s.orders.unpaid].sort());
      expect(await x.submit(items.find((i) => i.orderId === o.id)!.id)).toMatchObject({ outcome: 'SUCCEEDED' });
      expect(x.calls().create).toBe(calls.create + 1);
      expect((await admin.query('SELECT status FROM carrier_batch_results WHERE order_id = $1', [o.id])).rows).toEqual([{ status: 'SUCCEEDED' }]);
    });
  });
});
