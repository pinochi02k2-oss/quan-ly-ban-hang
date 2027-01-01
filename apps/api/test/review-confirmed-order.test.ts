import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiProviders } from '../src/modules/ai/application/ports';
import type { BoundAiProviders } from '../src/modules/ai/infrastructure/providers';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { SubmissionGate } from '../src/modules/exports/application/submission-gate';
import { CreateBatchForRun, MarkStaleVersions } from '../src/modules/exports/application/versions';
import { ApplyAiReview, type ReviewDecided } from '../src/modules/live/application/apply-ai-review';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { OrderRepository } from '../src/modules/orders/application/ports';
import { insertCarrierRow, insertResolvedHold, LIVE_ROWS } from './support/carrier-rows';
import { pendingScenario, startDispatch } from './support/flows';
import { adminPool, bearer, createHarness, type Harness } from './support/harness';
import { holdNext, lockProbe } from './support/locks';
import { openShop } from './support/shop';

/**
 * RVW-02, step 4 of 11.D (STEP_11D_PLAN §3): a line from a comment that waits for a person, and the buyer's order is confirmed meanwhile,
 * as every approved order now is. The buyer has one shirt of 500,000, of which 200,000 are paid.
 */
describe('a review item whose buyer has a confirmed order (RVW-02)', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: Awaited<ReturnType<typeof openShop>>;
  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openShop(h, admin, 'rvwc');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const post = (path: string, body: object, token = x.owner) => h.http().post(path).set(bearer(token)).set('Idempotency-Key', randomUUID()).send(body).then((r) => r);
  /** A comment of a buyer that waits for a person. The rules cannot read it unless `ai` is null: then the AI says, this sure, that it is one A12 more. */
  const comment = async (live: string, text: string, ai: number | null = 0.7, buyer: 'deposit' | 'unpaid' = 'deposit') => {
    if (ai !== null) (h.app.get(AiProviders) as BoundAiProviders).simulator!.enqueue({ kind: 'OK', output: { isOrder: true, liveCode: 'A12', quantity: 1, variantHint: null }, confidence: ai, model: 'sim-1', inputTokens: 1, outputTokens: 1 });
    const author = (await admin.query<{ id: string }>("SELECT author_platform_id AS id FROM live_comments WHERE livestream_id = $1 AND author_platform_id LIKE $2 LIMIT 1", [live, `${buyer}-%`])).rows[0]!.id;
    const platformCommentId = randomUUID();
    const r = await post(`/livestreams/${live}/comments/import`, { comments: [{ platformCommentId, authorPlatformId: author, authorName: buyer, text }] });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ ordered: 0, review: 1 });
    return (
      await admin.query<{ id: string; reasons: string[]; aiReview: string | null }>(
        "SELECT r.id, r.reasons, c.parse_result->'ai'->>'reviewId' AS \"aiReview\" FROM review_queue_items r JOIN live_comments c ON c.id = r.comment_id WHERE c.platform_comment_id = $1 AND r.status = 'OPEN'",
        [platformCommentId],
      )
    ).rows[0]!;
  };
  /** The scenario with a comment that waits: the livestream does not know the code Z9. */
  const scenario = async (buyer: 'deposit' | 'unpaid' = 'deposit') => {
    let review!: Awaited<ReturnType<typeof comment>>;
    const s = await pendingScenario(h, admin, { ...x.seller, beforeEnd: async (live) => void (review = await comment(live, 'chốt Z9', 0.7, buyer)) });
    expect(review.reasons).toContain('UNKNOWN_CODE');
    return { ...s, review, order: s.orders[buyer] };
  };
  type Scenario = Awaited<ReturnType<typeof scenario>>;

  const state = async (id: string) => (await admin.query<{ status: string; version: number; content: number }>('SELECT status, version, content_version AS content FROM orders WHERE id = $1', [id])).rows[0]!;
  const lines = async (id: string) => (await admin.query<{ line: string }>("SELECT status || ' ' || quantity AS line FROM order_items WHERE order_id = $1 ORDER BY created_at, id", [id])).rows.map((r) => r.line);
  const variantOf = async (id: string) => (await admin.query<{ v: string }>('SELECT variant_id AS v FROM order_items WHERE order_id = $1 LIMIT 1', [id])).rows[0]!.v;
  const approve = async (s: Scenario, orderIds = [s.orders.paid, s.orders.deposit]) => {
    const items = (await admin.query<{ id: string }>('SELECT id FROM order_export_items WHERE version_id = $1 AND order_id = ANY($2::uuid[])', [s.versionId, orderIds])).rows.map((r) => r.id);
    const d = await x.decide(s.versionId, await x.hashOf(s.versionId), { decision: 'APPROVE_SELECTED', approveItemIds: items, rejectItems: [] });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    return d.body.items.find((i) => i.orderId === s.order)!.id;
  };
  const confirmByHand = (s: Pick<Scenario, 'order'>) => x.confirmByHand(s.order);
  /** Starts the dispatch of the version: it is being sent now, and nothing is at the carrier yet. The result sends what was approved. */
  const start = (s: Scenario) => startDispatch(h, admin, { ...x.seller, shippingAccountId: x.account.id }, s.versionId);
  /** Dispatches the version; the carrier answers with these faults first. */
  const send = async (s: Scenario, ...faults: string[]) => {
    if (faults.length > 0) expect((await post(`/shipping-accounts/${x.account.id}/simulator/faults`, { faults })).status).toBeLessThan(300);
    await (await start(s))();
  };
  /** What the dispatch of the version has come to: for the other order, then for this one. */
  const sent = async (s: Scenario) =>
    (await admin.query<{ outcome: string }>('SELECT i.outcome FROM carrier_dispatch_items i JOIN approval_items a ON a.id = i.approval_item_id WHERE a.version_id = $1 ORDER BY a.order_id = $2', [s.versionId, s.order])).rows.map((r) => r.outcome);
  /** A carrier row of the order, as if the version had been sent that far. */
  const carrierRow = (s: Scenario, approvalItemId: string, ...row: [status: string, held?: (typeof LIVE_ROWS)[number]['held']]) =>
    insertCarrierRow(admin, { versionId: s.versionId, approvalItemId, staffId: x.a.staff.id, accountId: x.account.id }, ...row);
  const versionStatus = async (id: string) => (await admin.query<{ s: string }>('SELECT status AS s FROM order_export_versions WHERE id = $1', [id])).rows[0]!.s;
  const recheck = (orderId: string) => h.app.get(MarkStaleVersions).execute(x.actor, { orderId }, 'order changed');

  /** The two ways a person says yes. Each returns what then writes the line, and that says 'added' or why not. */
  const WAYS: [string, (s: Scenario) => Promise<() => Promise<string>>][] = [
    [
      'somebody resolves the review item',
      async (s) => {
        const variantId = await variantOf(s.order);
        return async () => {
          const r = await post(`/review-queue/${s.review.id}/resolve`, { action: 'CREATE_ITEM', variantId, quantity: 1 });
          return r.status === 200 ? 'added' : `${r.status} ${(r.body as { code: string }).code}`;
        };
      },
    ],
    [
      'somebody accepts the proposal of the AI',
      async (s) => {
        expect((await post(`/ai-reviews/${s.review.aiReview}/decide`, { decision: 'ACCEPT' })).body).toMatchObject({ status: 'ACCEPTED' });
        const event = (await admin.query<{ payload: ReviewDecided }>("SELECT payload FROM outbox_events WHERE topic = 'ai.review_decided' AND payload->>'reviewId' = $1", [s.review.aiReview])).rows[0]!.payload;
        return async () => {
          const r = await h.app.get(ApplyAiReview).execute(x.a.id, event);
          return r.applied ? 'added' : `409 ${r.reason}`; // the consumer of the worker has no status; written as the other way's
        };
      },
    ],
  ];

  describe.each(WAYS)('%s', (_name, way) => {
    it.each<{ order: string; buyer?: 'unpaid'; bring: (s: Scenario) => Promise<unknown>; refused: string }>([
      { order: 'is at the carrier', bring: async (s) => (await approve(s), await send(s)), refused: 'REVIEW_AFTER_SUBMISSION' },
      { order: 'may be at the carrier (its answer was lost)', bring: async (s) => (await approve(s), await send(s, 'TIMEOUT_AFTER_CREATE', 'TIMEOUT_AFTER_CREATE')), refused: 'REVIEW_AFTER_SUBMISSION' },
      { order: 'is being sent', bring: async (s) => (await approve(s), await start(s)), refused: 'REVIEW_AFTER_SUBMISSION' },
      {
        order: 'has an open hold',
        bring: async (s) => {
          await approve(s);
          expect((await post(`/orders/${s.order}/hold-reports`, { carrierCode: 'GHN', waybill: `GHN-${randomUUID().slice(0, 6)}`, reason: 'khách báo có hai vận đơn' })).status).toBe(201);
        },
        refused: 'REVIEW_AFTER_SUBMISSION',
      },
      { order: 'needs stock that is not there', bring: async (s) => (await approve(s), await admin.query('UPDATE product_variants SET sellable_qty = 0 WHERE id = $1', [await variantOf(s.order)])), refused: 'INSUFFICIENT_STOCK' },
      { order: 'was cancelled', buyer: 'unpaid', bring: (s) => x.act(s.order, 'post', `/orders/${s.order}/cancel`, { reason: 'Khách đổi ý' }), refused: 'ORDER_NOT_DRAFT' },
    ])('the order $order: $refused, nothing is stored and the item stays open', async ({ buyer, bring, refused }) => {
      const s = await scenario(buyer);
      await bring(s);
      const answer = await way(s);
      const before = await x.written();
      expect(await answer()).toBe(`409 ${refused}`);
      expect(await x.written()).toEqual(before);
      expect((await admin.query('SELECT status FROM review_queue_items WHERE id = $1', [s.review.id])).rows).toEqual([{ status: 'OPEN' }]);
    });

    it('the order is approved: the line goes in, the order stays CONFIRMED and counts one change; the approval ends, and the next version is sent with the new COD', async () => {
      const s = await scenario();
      const old = await approve(s);
      const before = await state(s.order);
      expect(before.status).toBe('CONFIRMED');
      const answer = await way(s);
      const waiting = await x.written();
      expect(await answer()).toBe('added');
      expect(await state(s.order)).toEqual({ status: 'CONFIRMED', version: before.version + 1, content: before.content + 1 });
      expect(await lines(s.order)).toEqual(['ACTIVE 1', 'ACTIVE 1']);
      expect((await admin.query("SELECT status <> 'OPEN' AS closed FROM review_queue_items WHERE id = $1", [s.review.id])).rows).toEqual([{ closed: true }]);
      expect((await x.written()).stock).toBe((waiting.stock as number) - 1);
      const calls = x.calls();
      expect(await x.submit(old), 'before the worker has looked at the version').toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
      expect(await x.submit(old), 'this refusal has replaced the version').toEqual({ outcome: 'REFUSED', reason: 'APPROVAL_INVALIDATED' });
      expect(await recheck(s.order)).toEqual({ stale: 0, regenerated: 0 });
      expect(x.calls()).toEqual(calls);
      const next = (await admin.query<{ id: string }>('SELECT current_version_id AS id FROM order_export_batches WHERE id = $1', [s.batchId])).rows[0]!.id;
      await h.app.get(GenerateExportFiles).execute(x.actor, next);
      await h.app.get(OpenApprovalRequest).execute(x.actor, next);
      expect(await versionStatus(next)).toBe('PENDING_APPROVAL');
      const item = (await x.decide(next, await x.hashOf(next))).body.items.find((i) => i.orderId === s.order)!;
      expect(await x.submit(item.id)).toMatchObject({ outcome: 'SUCCEEDED' });
      expect(await x.sent(item.id)).toEqual([{ status: 'SUCCEEDED', cod: '800000' }]);
    });

    it.each<[string, (s: Scenario) => Promise<unknown>]>([
      ['was confirmed by hand, and its version waits for a decision', confirmByHand],
      ['is approved, and a hold on it was taken back', async (s) => (await approve(s), await insertResolvedHold(admin, { tenantId: x.a.id, orderId: s.order, userId: x.a.owner.id }))],
    ])('the order %s: the line goes in, and the version is replaced', async (_what, bring) => {
      const s = await scenario();
      await bring(s);
      expect(await (await way(s))()).toBe('added');
      expect([(await state(s.order)).status, await lines(s.order)]).toEqual(['CONFIRMED', ['ACTIVE 1', 'ACTIVE 1']]);
      expect(await recheck(s.order)).toEqual({ stale: 1, regenerated: 1 });
    });

    // `bring` returns what sends the rest of the version, when that is still to come.
    it.each<{ when: string; bring: (s: Scenario) => Promise<void | (() => Promise<void>)>; version: string; outcomes: string[] }>([
      { when: 'the carrier has refused the order for good', bring: async (s) => (await approve(s, [s.order]), send(s, 'REJECT')), version: 'PARTIALLY_SUBMITTED', outcomes: ['FAILED_FINAL'] },
      { when: 'the version was sent without the order', bring: async (s) => (await confirmByHand(s), await approve(s, [s.orders.paid]), send(s)), version: 'SUBMITTED', outcomes: ['SUCCEEDED'] },
      { when: 'the version is being sent without the order', bring: async (s) => (await confirmByHand(s), await approve(s, [s.orders.paid]), start(s)), version: 'SUBMITTING', outcomes: ['SUCCEEDED'] },
      {
        when: 'the carrier has refused the order for good, and the other one is still being sent',
        bring: async (s) => {
          const [item, rest] = [await approve(s), await start(s)];
          await carrierRow(s, item, 'FAILED_FINAL');
          return rest;
        },
        version: 'SUBMITTING',
        outcomes: ['SUCCEEDED', 'FAILED_FINAL'],
      },
    ])('$when: the line goes in, no new version comes by itself, and the next consolidation takes the order', async ({ bring, version, outcomes }) => {
      const s = await scenario();
      const rest = await bring(s);
      expect(await versionStatus(s.versionId)).toBe(version);
      expect(await (await way(s))()).toBe('added');
      expect([(await state(s.order)).status, await lines(s.order)]).toEqual(['CONFIRMED', ['ACTIVE 1', 'ACTIVE 1']]);
      await rest?.();
      expect(await sent(s)).toEqual(outcomes);
      expect(await recheck(s.order)).toEqual({ stale: 0, regenerated: 0 });
      const run = await h.app.get(ConsolidateLivestream).execute(x.actor, s.live, 'MANUAL');
      const { batch } = await h.app.get(CreateBatchForRun).execute(x.actor, { runId: run.id, livestreamId: s.live });
      const item = (await admin.query<{ cod: string; codes: string[] }>('SELECT final_cod::text AS cod, exception_codes AS codes FROM order_export_items WHERE version_id = $1 AND order_id = $2', [batch.currentVersionId, s.order])).rows;
      expect(item).toEqual([{ cod: '800000', codes: [] }]);
    });
  });

  it.each(LIVE_ROWS)('a carrier row that is $status stands for a parcel: the line does not go in', async ({ status, held }) => {
    const s = await scenario();
    await carrierRow(s, await approve(s), status, held);
    expect(await (await WAYS[0]![1](s))()).toBe('409 REVIEW_AFTER_SUBMISSION');
  });

  it('a line that nobody has looked at does not go into a confirmed order: from the rules and from a sure AI it goes to a person, who may put it in', async () => {
    const s = await pendingScenario(h, admin, {
      ...x.seller,
      beforeEnd: async (live) => {
        const order = (await admin.query<{ id: string }>("SELECT i.order_id AS id FROM order_items i JOIN live_comments c ON c.order_item_id = i.id WHERE c.livestream_id = $1 AND c.author_platform_id LIKE 'deposit-%'", [live])).rows[0]!.id;
        await confirmByHand({ order });
        const before = await state(order);
        const [sure, byAi] = [await comment(live, 'A12', null), await comment(live, 'chốt Z9', 0.95)];
        expect([sure.reasons, byAi.reasons]).toEqual([['ORDER_NOT_DRAFT'], ['ORDER_NOT_DRAFT']]);
        expect(await state(order)).toEqual(before);
        const variantId = await variantOf(order);
        for (const { id } of [sure, byAi]) expect((await post(`/review-queue/${id}/resolve`, { action: 'CREATE_ITEM', variantId, quantity: 1 })).status).toBe(200);
        expect(await state(order)).toEqual({ status: 'CONFIRMED', version: before.version + 2, content: before.content + 2 });
      },
    });
    expect(await lines(s.orders.deposit)).toEqual(['ACTIVE 1', 'ACTIVE 1', 'ACTIVE 1']);
  });

  describe('at the same moment as the order is sent', () => {
    const waitsFor = (pid: number) => lockProbe(admin).waitsFor(pid);

    it('the line is being added: the submission waits, and then sends nothing (STALE_ITEM)', async () => {
      const s = await scenario();
      const item = await approve(s);
      const [answer, calls] = [await WAYS[0]![1](s), x.calls()];
      const held = holdNext(h.app.get(OrderRepository), 'addItem');
      const adding = answer();
      let submitting!: ReturnType<typeof x.submit>;
      try {
        const pid = await held.pid;
        submitting = x.submit(item);
        await waitsFor(pid);
      } finally {
        held.release();
      }
      expect([await adding, await submitting]).toEqual(['added', { outcome: 'REFUSED', reason: 'STALE_ITEM' }]);
      expect([x.calls(), await x.sent(item)]).toEqual([calls, []]);
    });

    it('the order is being sent: the review waits, and is then refused', async () => {
      const s = await scenario();
      const item = await approve(s);
      const answer = await WAYS[0]![1](s);
      const held = holdNext(h.app.get(SubmissionGate), 'stillFresh');
      const submitting = x.submit(item);
      let adding!: Promise<string>;
      try {
        const pid = await held.pid;
        adding = answer();
        await waitsFor(pid);
      } finally {
        held.release();
      }
      expect([await submitting, await adding]).toMatchObject([{ outcome: 'SUCCEEDED' }, '409 REVIEW_AFTER_SUBMISSION']);
      expect(await lines(s.order)).toEqual(['ACTIVE 1']);
    });

    it('a dispatch that starts before the worker has looked at the changed version sends nothing for this order', async () => {
      const s = await scenario();
      const item = await approve(s);
      expect(await (await WAYS[0]![1](s))()).toBe('added');
      await send(s);
      expect(await sent(s)).toEqual(['SUCCEEDED', 'REFUSED:STALE_ITEM']);
      expect(await x.sent(item)).toEqual([]);
      expect(await lines(s.order)).toEqual(['ACTIVE 1', 'ACTIVE 1']);
    });
  });
});
