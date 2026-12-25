import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { recheckVersions } from '../src/cli/shops-loop';
import { AuditLog } from '../src/modules/audit/application/audit-log.port';
import { ApprovalRepository } from '../src/modules/exports/application/approval-ports';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { SnapshotBuilder } from '../src/modules/exports/application/snapshot-builder';
import { MarkStaleVersions, RegenerateVersion, VersionService } from '../src/modules/exports/application/versions';
import type { FrozenItem } from '../src/modules/exports/domain/snapshot';
import { OrderRepository } from '../src/modules/orders/application/ports';
import { Outbox } from '../src/modules/outbox/application/outbox.port';
import { CarrierAdapters } from '../src/modules/shipping/application/ports';
import { CheckPostSubmissionChange } from '../src/modules/shipping/application/tracking';
import { TransactionRunner } from '../src/shared/application/transaction';
import type { AuthContext } from '../src/shared/domain/auth-context';
import { buildHandlers } from '../src/worker-handlers';
import { addressOnEveryOrder, pendingScenario } from './support/flows';
import { adminPool, bearer, createHarness, type Harness } from './support/harness';
import { holdNext, lockProbe } from './support/locks';
import { openShop } from './support/shop';

type Scenario = Awaited<ReturnType<typeof pendingScenario>>;

/**
 * Step 4 of 11.D: the decision about a version confirms the orders it approves (ADR-016 §3.1, D1.5 to D1.7, R-05, R-07). Here the rules
 * and the moments with an outcome of their own; every pair of flows at the same time, both ways round: confirm-interleave.test.ts.
 */
describe('a decision confirms the orders it approves (11.D step 4)', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: Awaited<ReturnType<typeof openShop>>;
  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openShop(h, admin, 'confirm');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const pending = (beforeEnd?: (live: string) => Promise<void>, shop = x) => pendingScenario(h, admin, { ...shop.seller, beforeEnd });
  /** The line that a buyer of the scenario has, while the livestream runs. */
  const lineOf = async (live: string, buyer: 'paid' | 'deposit' | 'unpaid') =>
    (
      await admin.query<{ id: string; order: string; variant: string }>(
        'SELECT i.id, i.order_id AS "order", i.variant_id AS variant FROM order_items i JOIN live_comments c ON c.order_item_id = i.id WHERE c.livestream_id = $1 AND c.author_platform_id LIKE $2',
        [live, `${buyer}-%`],
      )
    ).rows[0]!;
  const order = async (id: string) => (await admin.query<{ status: string; version: number; content: number }>('SELECT status, version, content_version AS content FROM orders WHERE id = $1', [id])).rows[0]!;
  /** The item of an order in a version, as a decision names it. */
  const itemOf = async (versionId: string, orderId: string) =>
    (await admin.query<{ id: string; codes: string[]; cod: string }>('SELECT id, exception_codes AS codes, final_cod::text AS cod FROM order_export_items WHERE version_id = $1 AND order_id = $2', [versionId, orderId])).rows[0]!;
  /** What was written about the confirmation of an order. */
  const confirmations = async (orderId: string) => ({
    audit: (await admin.query("SELECT actor_user_id AS by, data - '_trace' AS data FROM audit_logs WHERE tenant_id = $1 AND action = 'order.confirmed' AND entity_type = 'order' AND entity_id = $2 ORDER BY seq", [x.a.id, orderId])).rows,
    events: (await admin.query<{ payload: object }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'order.confirmed' AND payload->>'orderId' = $2 ORDER BY created_at", [x.a.id, orderId])).rows.map((r) => r.payload),
  });
  const current = async (s: Scenario) => (await admin.query<{ id: string; status: string }>('SELECT v.id, v.status FROM order_export_batches b JOIN order_export_versions v ON v.id = b.current_version_id WHERE b.id = $1', [s.batchId])).rows[0]!;
  /** What the worker does with a change of an order: the check of the version, and for a new one its files and its request. */
  const worker = async (s: Scenario, orderId: string) => {
    const done = await h.app.get(MarkStaleVersions).execute(x.actor, { orderId }, 'order changed');
    const { id } = await current(s);
    await h.app.get(GenerateExportFiles).execute(x.actor, id);
    await h.app.get(OpenApprovalRequest).execute(x.actor, id);
    return { ...done, versionId: id };
  };
  const cancel = (orderId: string) => x.act(orderId, 'post', `/orders/${orderId}/cancel`, { reason: 'Khách đổi ý' });
  const note = (orderId: string, notes: string | null) => x.act(orderId, 'patch', `/orders/${orderId}`, { notes });

  it('CNF-01 / CV-02 / CV-07 the approval of one order confirms it in the same transaction: its version goes up, the count of its content does not; one audit entry and one event name the decision', async () => {
    const s = await pending();
    const { deposit, paid } = s.orders;
    const [before, other] = [await order(deposit), await order(paid)];
    const d = await x.decide(s.versionId, await x.hashOf(s.versionId), { decision: 'APPROVE_SELECTED', approveItemIds: [(await itemOf(s.versionId, deposit)).id], rejectItems: [] });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    const decisionId = d.body.decision.id;
    expect(await order(deposit)).toEqual({ status: 'CONFIRMED', version: before.version + 1, content: before.content });
    expect((await admin.query('SELECT (SELECT xmin::text FROM orders WHERE id = $1) = (SELECT xmin::text FROM approval_decisions WHERE id = $2) AS same', [deposit, decisionId])).rows).toEqual([{ same: true }]);
    expect(await confirmations(deposit)).toEqual({
      audit: [{ by: x.a.owner.id, data: { decisionId, source: 'approval' } }],
      events: [{ orderId: deposit, version: before.version + 1, decisionId, source: 'approval' }],
    });
    // Not chosen: as it was.
    expect(await order(paid)).toEqual(other);
    expect(await confirmations(paid)).toEqual({ audit: [], events: [] });
  });

  it('CNF-01 the event of such a confirmation starts no check of the versions, the one of a confirmation by hand does; a check for another reason leaves the version alone', async () => {
    const s = await pending();
    expect((await x.decide(s.versionId, await x.hashOf(s.versionId))).status).toBe(201);
    const checks = [vi.spyOn(h.app.get(MarkStaleVersions), 'execute'), vi.spyOn(h.app.get(CheckPostSubmissionChange), 'execute')];
    try {
      const handle = (payload: object) => buildHandlers(h.app)['order.confirmed']!({ id: s.orders.paid, tenantId: x.a.id, topic: 'order.confirmed', payload: { ...payload }, attempts: 1 });
      const [byApproval] = (await confirmations(s.orders.paid)).events;
      await handle(byApproval!);
      expect(checks.map((c) => c.mock.calls.length)).toEqual([0, 0]);
      await handle({ orderId: s.orders.paid, version: 9 });
      expect(checks.map((c) => c.mock.calls.length)).toEqual([1, 1]);
    } finally {
      for (const c of checks) c.mockRestore();
    }
    expect(await h.app.get(MarkStaleVersions).execute(x.actor, { orderId: s.orders.paid }, 'another reason')).toEqual({ stale: 0, regenerated: 0 });
    expect((await current(s)).status).toBe('PARTIALLY_APPROVED');
  });

  it('CNF-02 the approval of several orders confirms each of them, and each is then sent with the COD that was approved', async () => {
    const s = await pending(addressOnEveryOrder(h, admin, x.owner));
    const d = await x.decide(s.versionId, await x.hashOf(s.versionId));
    expect([d.status, d.body.decision.resultingStatus]).toEqual([201, 'APPROVED']);
    for (const [orderId, cod] of [[s.orders.paid, '0'], [s.orders.deposit, '300000'], [s.orders.unpaid, '500000']] as const) {
      expect((await order(orderId)).status).toBe('CONFIRMED');
      const item = d.body.items.find((i) => i.orderId === orderId)!;
      expect(await x.submit(item.id)).toMatchObject({ outcome: 'SUCCEEDED' });
      expect(await x.sent(item.id)).toEqual([{ status: 'SUCCEEDED', cod }]);
    }
  });

  it('CNF-03 / CNF-04 only what is approved is confirmed: an order that may not be approved stays a draft, and so does every order of a rejected version', async () => {
    // The unpaid order has no address, and somebody has recorded a payment for the deposit order that nobody has verified.
    const s = await pending(async (live) => {
      const { order: id } = await lineOf(live, 'deposit');
      await x.created(`/orders/${id}/payments`, { amount: '50000', method: 'BANK_TRANSFER', purpose: 'BALANCE', occurredAt: new Date().toISOString() }, x.staff);
    });
    const { paid, deposit, unpaid } = s.orders;
    const before = [await order(deposit), await order(unpaid)];
    const [waiting, hash] = [await itemOf(s.versionId, deposit), await x.hashOf(s.versionId)];
    expect(waiting.codes).toEqual(['PAYMENT_REVIEW_REQUIRED']);
    const chosen = await x.decide(s.versionId, hash, { decision: 'APPROVE_SELECTED', approveItemIds: [waiting.id], rejectItems: [] });
    expect([chosen.status, chosen.body.code]).toEqual([409, 'ITEM_NOT_ELIGIBLE']);
    const d = await x.decide(s.versionId, hash);
    expect([d.status, d.body.decision.resultingStatus]).toEqual([201, 'PARTIALLY_APPROVED']);
    expect([paid, deposit, unpaid].map((id) => d.body.items.find((i) => i.orderId === id)!.outcome)).toEqual(['APPROVED', 'REJECTED', 'REJECTED']);
    expect((await order(paid)).status).toBe('CONFIRMED');
    expect([await order(deposit), await order(unpaid)]).toEqual(before);
    expect(before.map((o) => o.status)).toEqual(['DRAFT', 'DRAFT']);
    for (const id of [deposit, unpaid]) expect(await confirmations(id)).toEqual({ audit: [], events: [] });

    const t = await pending();
    const drafts = [await order(t.orders.paid), await order(t.orders.deposit)];
    expect((await x.decide(t.versionId, await x.hashOf(t.versionId), { decision: 'REJECT_VERSION', reason: 'Sai địa chỉ kho' })).status).toBe(201);
    expect([await order(t.orders.paid), await order(t.orders.deposit)]).toEqual(drafts);
  });

  it('CNF-05 the same decision again: with its key the same answer, with another key VERSION_NOT_CURRENT; no order is confirmed twice', async () => {
    const s = await pending();
    const [hash, key] = [await x.hashOf(s.versionId), randomUUID()];
    const first = await x.decide(s.versionId, hash, undefined, key);
    expect([first.status, first.replayed]).toEqual([201, false]);
    const [after, written] = [await order(s.orders.paid), await x.written()];
    const again = await x.decide(s.versionId, hash, undefined, key);
    expect([again.status, again.replayed, again.body]).toEqual([201, true, first.body]);
    const other = await x.decide(s.versionId, hash);
    expect([other.status, other.body.code]).toEqual([409, 'VERSION_NOT_CURRENT']);
    expect([await order(s.orders.paid), await x.written()]).toEqual([after, written]);
  });

  describe('CNF-06 a failure after the outcomes are written undoes all of it', () => {
    it.each([
      ['when the orders are confirmed', () => holdNext(h.app.get(OrderRepository), 'confirmDrafts')],
      ['at the audit entry of a confirmed order', () => holdNext(h.app.get(AuditLog), 'record', (a) => (a[1] as { action: string }).action === 'order.confirmed')],
      ['at the event of a confirmed order', () => holdNext(h.app.get(Outbox), 'enqueue', (a) => a[2] === 'order.confirmed')],
      ['at the end', () => holdNext(h.app.get(ApprovalRepository), 'decisionForVersion')],
    ])('%s: no decision, no outcome, no confirmed order; the same decision then goes through', async (_where, hold) => {
      const s = await pending();
      const hash = await x.hashOf(s.versionId);
      const before = await x.written();
      const outcomes = vi.spyOn(h.app.get(ApprovalRepository), 'insertItems');
      const held = hold();
      const deciding = x.decide(s.versionId, hash);
      try {
        await held.pid;
        expect(outcomes, 'the outcomes were written').toHaveBeenCalledTimes(1);
      } finally {
        outcomes.mockRestore();
        held.fail(new Error('broken off by the test'));
      }
      expect((await deciding).status).toBe(500);
      expect(await x.written()).toEqual(before);
      expect((await x.decide(s.versionId, hash)).status).toBe(201);
      expect((await order(s.orders.paid)).status).toBe('CONFIRMED');
    });

    it('when the database confirms fewer orders than it was told', async () => {
      const s = await pending();
      const hash = await x.hashOf(s.versionId);
      const before = await x.written();
      const confirm = vi.spyOn(h.app.get(OrderRepository), 'confirmDrafts').mockResolvedValueOnce(1); // two are approved
      try {
        expect((await x.decide(s.versionId, hash)).status).toBe(500);
        expect(confirm).toHaveBeenCalledTimes(1);
      } finally {
        confirm.mockRestore();
      }
      expect(await x.written()).toEqual(before);
    });
  });

  describe('an order changes after the comparison of V-5, before the decision locks the orders', () => {
    it.each<[string, (s: Scenario, orderId: string) => Promise<unknown>, cod?: string]>([
      ['CNF-07 / CNF-18 its notes', (_s, id) => note(id, 'Giao buổi sáng'), '500000'],
      ['CNF-07 its notes, and back again', async (_s, id) => (await note(id, 'Giao buổi sáng'), await note(id, null)), '500000'],
      ['CNF-07 it is cancelled', (_s, id) => cancel(id)],
      ['CNF-12 / CNF-18 a payment is verified', (s, id) => s.pay(id, '100000', 'DEPOSIT'), '400000'],
    ])('%s: STALE_VERSION, nothing is decided and no order is confirmed; the next version, as the order is now, can be approved', async (_what, change, cod) => {
      const s = await pending(addressOnEveryOrder(h, admin, x.owner));
      const changed = s.orders.unpaid; // the only one that can be cancelled: the others have a payment
      const hash = await x.hashOf(s.versionId);
      const held = holdNext(h.app.get(VersionService), 'liveHash'); // the version is as the live data; the orders are not locked yet
      const deciding = x.decide(s.versionId, hash);
      let before!: object;
      try {
        await held.pid;
        await change(s, changed);
        before = await x.written();
      } finally {
        held.release();
      }
      const d = await deciding;
      expect([d.status, d.body.code, d.body.meta]).toEqual([409, 'STALE_VERSION', { reason: 'ORDER_CHANGED', orderId: changed }]);
      expect(await x.written()).toEqual(before);
      const next = await worker(s, changed);
      expect(next).toMatchObject({ stale: 1, regenerated: 1 });
      expect((await itemOf(next.versionId, changed))?.cod).toBe(cod);
      expect((await x.decide(next.versionId, await x.hashOf(next.versionId))).status).toBe(201);
      expect((await order(s.orders.paid)).status).toBe('CONFIRMED');
    });

    it('CNF-07 one that this decision does not approve: the decision stands, as if the change had come after it', async () => {
      const s = await pending();
      const hash = await x.hashOf(s.versionId);
      const approveItemIds = [(await itemOf(s.versionId, s.orders.paid)).id];
      const held = holdNext(h.app.get(VersionService), 'liveHash');
      const deciding = x.decide(s.versionId, hash, { decision: 'APPROVE_SELECTED', approveItemIds, rejectItems: [] });
      try {
        await held.pid;
        await note(s.orders.deposit, 'Giao buổi sáng');
      } finally {
        held.release();
      }
      const d = await deciding;
      expect(d.status, JSON.stringify(d.body)).toBe(201);
      expect([(await order(s.orders.paid)).status, (await order(s.orders.deposit)).status]).toEqual(['CONFIRMED', 'DRAFT']);
      expect(await worker(s, s.orders.deposit)).toMatchObject({ stale: 1, regenerated: 1 });
      expect(await x.submit(d.body.items.find((i) => i.outcome === 'APPROVED')!.id)).toEqual({ outcome: 'REFUSED', reason: 'APPROVAL_INVALIDATED' });
    });
  });

  it('R-05 the orders of a decision are locked by ascending id, whatever the order they are named in; a cancelled one is left out', async () => {
    const { paid, deposit, unpaid } = (await pending(addressOnEveryOrder(h, admin, x.owner))).orders;
    await cancel(unpaid);
    const [low, high] = [paid, deposit].sort() as [string, string];
    const { holding, waitsFor } = lockProbe(admin);
    const lock = () => h.app.get(TransactionRunner).inTenant(x.actor, async (t) => (await h.app.get(OrderRepository).lockForDecision(t, [high, unpaid, low])).map((o) => o.id));
    let locking!: Promise<string[]>;
    await holding('SELECT 1 FROM orders WHERE id', low, async (holder, tx) => {
      locking = lock();
      await waitsFor(holder);
      // The higher one is still free, also for this probe, which conflicts with the lock of a decision.
      expect((await tx.query('SELECT 1 FROM orders WHERE id = $1 FOR NO KEY UPDATE NOWAIT', [high])).rowCount).toBe(1);
    });
    expect(await locking).toEqual([low, high]);
    expect(await h.app.get(TransactionRunner).inTenant(x.actor, (t) => h.app.get(OrderRepository).lockForDecision(t, []))).toEqual([]);
  });

  it('CNF-08 somebody who had the order open before the approval gets 412 and has to load it again; it then shows CONFIRMED and can be changed', async () => {
    const s = await pending();
    const url = `/orders/${s.orders.deposit}`;
    const load = () => h.http().get(url).set(bearer(x.owner));
    const save = (etag: string) => h.http().patch(url).set(bearer(x.owner)).set('If-Match', etag).send({ notes: 'Giao buổi sáng' });
    const old = (await load()).headers.etag as string;
    expect((await x.decide(s.versionId, await x.hashOf(s.versionId))).status).toBe(201);
    const refused = await save(old);
    expect([refused.status, refused.body.code]).toEqual([412, 'VERSION_CONFLICT']);
    const now = await load();
    expect(now.body.status).toBe('CONFIRMED');
    expect((await save(now.headers.etag as string)).status).toBe(200);
  });

  it('CNF-11 / RVW-02 a confirmed order stays confirmed: after a change, a new version, a rejection and a second approval, which writes nothing more about it; it can still be cancelled', async () => {
    const s = await pending(addressOnEveryOrder(h, admin, x.owner));
    const { unpaid, paid } = s.orders;
    expect((await x.decide(s.versionId, await x.hashOf(s.versionId))).status).toBe(201);
    const once = await confirmations(unpaid);
    expect(once.audit).toHaveLength(1);
    await note(unpaid, 'Giao buổi sáng');
    const second = await worker(s, unpaid);
    expect(second).toMatchObject({ stale: 1, regenerated: 1 });
    expect((await admin.query('SELECT 1 FROM approval_invalidations i JOIN approval_decisions d ON d.id = i.decision_id WHERE d.export_version_id = $1', [s.versionId])).rowCount).toBe(1);
    expect((await order(unpaid)).status).toBe('CONFIRMED');
    expect((await x.decide(second.versionId, await x.hashOf(second.versionId), { decision: 'REJECT_VERSION', reason: 'Chờ kho' })).status).toBe(201);
    expect((await order(unpaid)).status).toBe('CONFIRMED');
    const auth = { tenantId: x.a.id, userId: x.a.staff.id } as AuthContext; // not the owner, who approves the next version (SoD-2)
    const third = await h.app.get(RegenerateVersion).execute(auth, s.batchId);
    await h.app.get(GenerateExportFiles).execute(x.actor, third.id);
    await h.app.get(OpenApprovalRequest).execute(x.actor, third.id);
    const before = [await order(unpaid), await order(paid)];
    expect(before.map((o) => o.status)).toEqual(['CONFIRMED', 'CONFIRMED']);
    expect((await x.decide(third.id, await x.hashOf(third.id))).status).toBe(201);
    expect([await order(unpaid), await order(paid)]).toEqual(before);
    expect(await confirmations(unpaid)).toEqual(once);
    // The screen cannot set the status either.
    const set = await h.http().patch(`/orders/${unpaid}`).set(bearer(x.owner)).set('If-Match', `"${before[0]!.version}"`).send({ status: 'DRAFT' });
    expect(set.status).toBe(400);
    await cancel(unpaid);
    expect((await order(unpaid)).status).toBe('CANCELLED');
  });

  it('CNF-01 an order that somebody has confirmed by hand is approved like the others, without a second entry or event', async () => {
    const s = await pending();
    await x.act(s.orders.paid, 'post', `/orders/${s.orders.paid}/confirm`);
    const [before, by] = [await order(s.orders.paid), await confirmations(s.orders.paid)];
    expect(by).toEqual({ audit: [{ by: x.a.owner.id, data: {} }], events: [{ orderId: s.orders.paid, version: before.version }] });
    const d = await x.decide(s.versionId, await x.hashOf(s.versionId));
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(d.body.items.find((i) => i.orderId === s.orders.paid)).toMatchObject({ outcome: 'APPROVED' });
    expect([await order(s.orders.paid), await confirmations(s.orders.paid)]).toEqual([before, by]);
    expect((await order(s.orders.deposit)).status).toBe('CONFIRMED');
  });

  it('CNF-16 a payment verified between the last comparison and the call to the carrier: the parcel goes with the COD that was approved, and a person is told', async () => {
    const s = await pending();
    const d = await x.decide(s.versionId, await x.hashOf(s.versionId));
    const item = d.body.items.find((i) => i.orderId === s.orders.deposit)!;
    const carrier = h.app.get(CarrierAdapters).for(x.account)!;
    const create = carrier.createOrder.bind(carrier);
    let recorded: object[] = [];
    const calling = vi.spyOn(carrier, 'createOrder').mockImplementationOnce(async (ctx, draft) => {
      recorded = await x.sent(item.id); // what the submission has committed before it calls
      await s.pay(s.orders.deposit, '300000', 'BALANCE');
      return create(ctx, draft);
    });
    try {
      expect(await x.submit(item.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    } finally {
      calling.mockRestore();
    }
    expect(recorded).toEqual([{ status: 'REQUESTING', cod: '300000' }]);
    expect(await x.sent(item.id)).toEqual([{ status: 'SUCCEEDED', cod: '300000' }]);
    // What the worker does with the event of the payment.
    expect(await h.app.get(CheckPostSubmissionChange).execute(x.actor, s.orders.deposit)).toEqual({ opened: 1 });
    expect((await admin.query("SELECT kind, detail->>'carrierCodSent' AS sent, detail->>'liveFinalCod' AS live FROM carrier_result_exceptions WHERE order_id = $1", [s.orders.deposit])).rows).toEqual([
      { kind: 'POST_SUBMISSION_FINANCIAL_CHANGE', sent: '300000', live: '0' },
    ]);
  });

  describe('an order without a product (NO_ITEMS)', () => {
    /** The buyer without a payment has nothing left in the order: staff removed the line, or nothing is in stock. */
    const empty = (how: 'removed' | 'waitlisted', shop = x) => async (live: string) => {
      await addressOnEveryOrder(h, admin, shop.owner)(live);
      const line = await lineOf(live, 'unpaid');
      await shop.act(line.order, 'post', `/order-items/${line.id}/remove`);
      if (how === 'waitlisted') await shop.act(line.order, 'post', `/orders/${line.order}/items`, { variantId: line.variant, quantity: 99 });
    };

    it.each([
      ['removed', ['NO_ITEMS', 'ZERO_VALUE_ORDER'], ['NO_ITEMS']],
      ['waitlisted', ['NO_ITEMS', 'STOCK_CONFLICT', 'ZERO_VALUE_ORDER'], ['NO_ITEMS', 'STOCK_CONFLICT']],
    ] as const)('whose lines are %s cannot be approved: it is in the version with the reason, and stays a draft', async (how, codes, reasons) => {
      const s = await pending(empty(how));
      const item = await itemOf(s.versionId, s.orders.unpaid);
      expect(item.codes).toEqual(codes);
      const view = (await h.http().get(`/export-versions/${s.versionId}`).set(bearer(x.owner))).body as { contentHash: string; items: { id: string; ineligibleReasons: string[] }[] };
      expect(view.items.find((i) => i.id === item.id)!.ineligibleReasons).toEqual(reasons);
      const chosen = await x.decide(s.versionId, view.contentHash, { decision: 'APPROVE_SELECTED', approveItemIds: [item.id], rejectItems: [] });
      expect([chosen.status, chosen.body.code, chosen.body.meta]).toMatchObject([409, 'ITEM_NOT_ELIGIBLE', { items: [{ itemId: item.id, reasons }] }]);
      const d = await x.decide(s.versionId, view.contentHash);
      expect(d.body.items.find((i) => i.exportItemId === item.id)).toMatchObject({ outcome: 'REJECTED', reason: `NOT_ELIGIBLE: ${reasons.join(', ')}` });
      expect([(await order(s.orders.unpaid)).status, (await order(s.orders.paid)).status]).toEqual(['DRAFT', 'CONFIRMED']);
    });

    it('a version that an older build has made with such an order, approved or waiting, is replaced by `exports:recheck`, and no other version is', async () => {
      const y = await openShop(h, admin, 'older');
      const builder = h.app.get(SnapshotBuilder);
      const { freeze } = builder;
      const older = (i: FrozenItem) => ({ ...i, exceptionCodes: i.exceptionCodes.filter((c) => c !== 'NO_ITEMS') });
      Object.assign(builder, { freeze: async (...a: Parameters<typeof freeze>) => (await freeze.apply(builder, a)).map(older) });
      let [s, waits, other]: Scenario[] = [];
      try {
        [s, waits, other] = [await pending(empty('removed', y), y), await pending(empty('removed', y), y), await pending(undefined, y)];
        for (const v of [s, other]) expect((await y.decide(v.versionId, await y.hashOf(v.versionId))).status).toBe(201);
      } finally {
        Reflect.deleteProperty(builder, 'freeze');
      }
      expect((await order(s!.orders.unpaid)).status, 'the older build approves it').toBe('CONFIRMED');
      const lines: string[] = [];
      expect(await recheckVersions([y.a.id], h.app.get(MarkStaleVersions), { log: (l) => lines.push(l), error: (l) => lines.push(l) })).toBe(0);
      expect(lines).toEqual([JSON.stringify({ tenantId: y.a.id, stale: 2, regenerated: 2 })]);
      for (const v of [s!, waits!]) {
        const next = await current(v);
        expect([next.id === v.versionId, next.status, (await itemOf(next.id, v.orders.unpaid)).codes]).toEqual([false, 'GENERATED', ['NO_ITEMS', 'ZERO_VALUE_ORDER']]);
      }
      expect((await current(other!)).id).toBe(other!.versionId);
      expect((await order(s!.orders.unpaid)).status, 'never back to a draft').toBe('CONFIRMED');
    });
  });
});
