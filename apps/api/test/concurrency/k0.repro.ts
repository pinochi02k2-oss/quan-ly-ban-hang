import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DecideApproval, OpenApprovalRequest } from '../../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../../src/modules/exports/application/files';
import { CreateBatchForRun, MarkStaleVersions } from '../../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../../src/modules/live/application/consolidation';
import { RefreshOrderSummaries, UpdateOrder } from '../../src/modules/orders/application/use-cases';
import type { OutboxEvent, OutboxHandler, OutboxHandlers } from '../../src/modules/outbox/application/outbox-dispatcher.port';
import { InlineDispatcher, OutboxRelay } from '../../src/modules/outbox/infrastructure/outbox-relay';
import { CheckPostSubmissionChange } from '../../src/modules/shipping/application/tracking';
import { TransactionRunner } from '../../src/shared/application/transaction';
import { assertTemporaryDatabase, auditChainOk, authFor, logSink, report, runCycle, runTag, taggedHarness, type Session } from '../support/concurrency';
import { approvedScenario } from '../support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld } from '../support/world';

/**
 * K0a: how a 40P01 surfaces at the API, and what a client retry does.
 * K0b: how the inline outbox consumer handles a 40P01, and whether its retry repairs the states left by
 * K5a and K5b. The handlers below copy the two worker.ts handlers involved (buildHandlers is not exported);
 * every other event is acknowledged as a no-op so that only the event under test does work.
 * Only the InlineDispatcher path (no REDIS_URL) is exercised; the BullMQ path is not.
 */
describe('K0 handling of 40P01 at the API and in the outbox consumer', () => {
  let admin: pg.Pool;
  let h: Harness;
  let t1: Harness;
  let t2: Harness;
  const tag = runTag('k0');
  const logs = { T1: { level: 'error', lines: [] as string[] }, T2: { level: 'error', lines: [] as string[] } };

  beforeAll(async () => {
    admin = adminPool();
    report('K0', { database: await assertTemporaryDatabase(admin), tag });
    h = await createHarness({ logLevel: 'error', logDestination: logSink(logs.T1.lines) });
    t1 = await taggedHarness(`${tag}-T1`, logs.T1);
    t2 = await taggedHarness(`${tag}-T2`, logs.T1);
  });
  afterAll(async () => {
    await t2?.close();
    await t1?.close();
    await h?.close();
    await admin?.end();
  });

  const tenant = async (label: string) => {
    const world = await createWorld(admin, label);
    const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const shopAdmin = (await login(h, world.a.admin, world.a.slug)).accessToken;
    const accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `TEST-${randomUUID().slice(0, 8)}`, displayName: 'TEST page' })).body as { id: string }).id;
    return { world, owner, staff, shopAdmin, accountId, ownerAuth: await authFor(admin, world.a.id, world.a.owner) };
  };
  type T = Awaited<ReturnType<typeof tenant>>;
  const deadlocks = async () => Number((await admin.query<{ d: string }>('SELECT deadlocks::text AS d FROM pg_stat_database WHERE datname = current_database()')).rows[0]!.d);
  const deadlocksAfter = async (before: number) => {
    for (let i = 0; i < 40; i++) {
      const d = await deadlocks();
      if (d > before) return d;
      await new Promise((r) => setTimeout(r, 100));
    }
    return deadlocks();
  };
  const lockSummary = (orderId: string) => async (s: Session) => {
    expect((await s.query('SELECT order_id FROM order_payment_summaries WHERE order_id = $1 FOR UPDATE', [orderId])).rowCount).toBe(1);
  };
  const editNotes = async (t: T, orderId: string, notes: string) => {
    const v = ((await h.http().get(`/orders/${orderId}`).set(bearer(t.owner))).body as { version: number }).version;
    const r = await h.http().patch(`/orders/${orderId}`).set(bearer(t.owner)).set('If-Match', `"${v}"`).send({ notes });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };

  // ---------------- K0a ----------------
  it('K0a: a 40P01 inside an HTTP request; the answer, the idempotency key, and a retry with the same key', async () => {
    const t = await tenant('k0a');
    const sku = `TEST-K0A-${randomUUID().slice(0, 6)}`;
    const prod = (await h.http().post('/products').set(bearer(t.owner)).send({ name: sku, variants: [{ sku, price: '100000', sellableQty: 20 }] })).body as { id: string };
    const live = ((await h.http().post('/livestreams').set(bearer(t.owner)).send({ socialAccountId: t.accountId, title: 'TEST K0a' })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(t.owner)).send({ liveCode: 'K01', productId: prod.id });
    await h.http().post(`/livestreams/${live}/start`).set(bearer(t.owner));
    let clock = Date.now() - 3_600_000;
    const c = (author: string) => ({ platformCommentId: `TEST-${randomUUID()}`, authorPlatformId: author, authorName: author, text: 'K01', platformCreatedAt: new Date((clock += 1000)).toISOString() });
    const a1 = `TEST-a1-${randomUUID().slice(0, 6)}`;
    const a2 = `TEST-a2-${randomUUID().slice(0, 6)}`;
    expect((await h.http().post(`/livestreams/${live}/comments/import`).set(bearer(t.owner)).set('Idempotency-Key', randomUUID()).send({ comments: [c(a1), c(a2)] })).status).toBe(200);
    const orderB = (await admin.query<{ id: string }>("SELECT id FROM orders WHERE livestream_id = $1 AND source_ref = 'live:' || $1 || ':' || (SELECT customer_id FROM customer_identities WHERE platform_user_id = $2)", [live, a2])).rows[0]!.id;
    const vB = ((await h.http().get(`/orders/${orderB}`).set(bearer(t.owner))).body as { version: number }).version;
    const key = `TEST-K0A-${randomUUID()}`;
    const batch = { comments: [c(a1), c(a2)] };
    const importReq = (srv: Harness) => srv.http().post(`/livestreams/${live}/comments/import`).set(bearer(t.owner)).set('Idempotency-Key', key).send(batch);
    const patchReq = (srv: Harness) => srv.http().patch(`/orders/${orderB}`).set(bearer(t.owner)).set('If-Match', `"${vB}"`).send({ notes: 'TEST K0a' });
    const d0 = await deadlocks();
    const r = await runCycle(admin, tag, {
      tenantId: t.world.a.id,
      lock: lockSummary(orderB),
      first: { name: 'T2', run: async () => { const x = await patchReq(t2); return { status: x.status, body: x.body }; } },
      second: { name: 'T1', run: async () => { const x = await importReq(t1); return { status: x.status, body: x.body }; } },
    });
    const d1 = await deadlocksAfter(d0);
    const answers = r.outcomes.map((o) => ({ name: o.name, ok: o.ok, value: o.value }));
    const keyRow = async () => (await admin.query<{ status: string; response_status: number | null }>('SELECT status, response_status FROM idempotency_keys WHERE key = $1', [key])).rows;
    const keyAfterDeadlock = await keyRow();
    const storedComments = async () => Number((await admin.query<{ n: string }>('SELECT count(*)::text AS n FROM live_comments WHERE platform_comment_id = ANY($1)', [batch.comments.map((x) => x.platformCommentId)])).rows[0]!.n);
    const commentsAfterDeadlock = await storedComments();
    const failed = answers.find((a) => (a.value as { status: number }).status >= 500);
    let retry: unknown = null;
    if (failed?.name === 'T1') {
      const x = await importReq(h);
      retry = { status: x.status, body: x.body, keyAfterRetry: await keyRow(), commentsAfterRetry: await storedComments() };
    } else if (failed?.name === 'T2') {
      const x = await patchReq(h);
      retry = { status: x.status, body: x.body };
    }
    // The server log of the failed request (error level only; the stack, never request bodies).
    const failedRequestId = ((failed?.value as { body?: { requestId?: string } } | undefined)?.body?.requestId) ?? null;
    const serverLog = [...logs.T1.lines, ...logs.T2.lines]
      .filter((l) => failedRequestId !== null && l.includes(failedRequestId))
      .map((l) => {
        const j = JSON.parse(l) as { level?: number; context?: string; msg?: string; err?: string; requestId?: string };
        return { level: j.level, context: j.context, msg: j.msg, mentions40P01: l.includes('40P01'), mentionsDeadlock: l.includes('deadlock detected'), errHead: String(j.err ?? '').slice(0, 300) };
      });
    const inv = { audit: await auditChainOk(admin, t.world.a.id) };
    report('K0a', { failedRequestId, serverLog, serverLogLinesTotal: logs.T1.lines.length + logs.T2.lines.length, waits: { first: r.firstWait, second: r.secondWait }, auditBeforeRelease: r.auditBeforeRelease, answers, pgStatDeadlocks: { before: d0, after: d1 }, keyAfterDeadlock, commentsAfterDeadlock, retry, I: inv });
    expect(inv.audit.ok).toBe(true);
    expect(d1).toBe(d0 + 1);
    expect(failed).toBeDefined();
  }, 120_000);

  // ---------------- K0b helpers ----------------
  /** Real worker behaviour only for the chosen event ids (copied from worker.ts); every other event is a no-op. */
  const handlersFor = (app: Harness, real: Set<string>): OutboxHandlers =>
    new Proxy({} as OutboxHandlers, {
      get: (_t, topic: string): OutboxHandler => async (event: OutboxEvent) => {
        if (!real.has(event.id)) return;
        const actor = { tenantId: event.tenantId, userId: null };
        if (topic === 'order.changed') {
          const orderId = (event.payload as { orderId: string }).orderId;
          await app.app.get(MarkStaleVersions).execute(actor, { orderId }, 'order changed');
          await app.app.get(CheckPostSubmissionChange).execute(actor, orderId);
        } else if (topic === 'policy.activated') {
          await app.app.get(RefreshOrderSummaries).execute(event.tenantId);
          await app.app.get(MarkStaleVersions).execute(actor, { all: true }, 'policy activated');
        } else throw new Error(`K0b: no copied handler for ${topic}`);
      },
    });
  /** The worker's inline dispatcher with its default retry settings (8 attempts, 15 s × attempts). */
  const relayOn = (app: Harness, real: Set<string>) => new OutboxRelay(app.app.get(TransactionRunner), new InlineDispatcher(app.app.get(TransactionRunner), handlersFor(app, real)), { batchSize: 200 });
  const drainAsNoop = async () => {
    const relay = relayOn(h, new Set());
    for (let i = 0; i < 50; i++) if ((await relay.runOnce()).claimed === 0) return;
  };
  const eventRow = async (id: string) =>
    (await admin.query<{ status: string; attempts: number; last_error: string | null; available_at: Date }>('SELECT status, attempts, last_error, available_at FROM outbox_events WHERE id = $1', [id])).rows[0]!;
  const waitAvailable = async (id: string) => {
    const e = await eventRow(id);
    const ms = e.available_at.getTime() - Date.now();
    if (ms > 0) await new Promise((r) => setTimeout(r, ms + 500));
  };
  const versionState = async (versionId: string) =>
    (
      await admin.query<{ status: string; decisions: string; invalidations: string }>(
        `SELECT v.status, (SELECT count(*) FROM approval_decisions d WHERE d.export_version_id = v.id)::text AS decisions,
                (SELECT count(*) FROM approval_invalidations i JOIN approval_decisions d ON d.id = i.decision_id WHERE d.export_version_id = v.id)::text AS invalidations
           FROM order_export_versions v WHERE v.id = $1`,
        [versionId],
      )
    ).rows[0]!;
  const batchState = async (batchId: string) => ({
    versions: (await admin.query<{ version_no: number; status: string }>('SELECT version_no, status FROM order_export_versions WHERE batch_id = $1 ORDER BY version_no', [batchId])).rows,
    current: (await admin.query<{ version_no: number | null }>('SELECT v.version_no FROM order_export_batches b LEFT JOIN order_export_versions v ON v.id = b.current_version_id WHERE b.id = $1', [batchId])).rows[0]!.version_no,
  });

  // ---------------- K0b-a (K5a state) ----------------
  it('K0b-a: the consumer of order.changed is aborted by 40P01 (K5a); does the outbox retry make the version STALE and invalidate the approval?', async () => {
    const t = await tenant('k0ba');
    const s = await approvedScenario(h, admin, { tenantId: t.world.a.id, owner: t.owner, staff: t.staff, socialAccountId: t.accountId });
    await drainAsNoop();
    await editNotes(t, s.orders.unpaid, 'TEST K0b-a committed change');
    const e1 = (await admin.query<{ id: string }>("SELECT id FROM outbox_events WHERE tenant_id = $1 AND topic = 'order.changed' AND payload->>'orderId' = $2 AND status = 'pending' ORDER BY created_at DESC LIMIT 1", [t.world.a.id, s.orders.unpaid])).rows[0]!.id;
    const orderO = s.orders.deposit;
    const vO = ((await h.http().get(`/orders/${orderO}`).set(bearer(t.owner))).body as { version: number }).version;
    const relay1 = relayOn(t1, new Set([e1]));
    const d0 = await deadlocks();
    const r = await runCycle(admin, tag, {
      tenantId: t.world.a.id,
      lock: lockSummary(orderO),
      first: { name: 'T2', run: () => t2.app.get(UpdateOrder).execute(t.ownerAuth, orderO, vO, { notes: 'TEST K0b-a' }) },
      second: { name: 'T1', run: () => relay1.runOnce() },
    });
    const d1 = await deadlocksAfter(d0);
    const afterDeadlock = { event: await eventRow(e1), version: await versionState(s.versionId), batch: await batchState(s.batchId) };
    // The retry, as the worker loop would run it once the backoff has passed.
    await waitAvailable(e1);
    const retry = await relayOn(h, new Set([e1])).runOnce();
    const afterRetry = { event: await eventRow(e1), version: await versionState(s.versionId), batch: await batchState(s.batchId) };
    const inv = { audit: await auditChainOk(admin, t.world.a.id) };
    report('K0b-a', { waits: { first: r.firstWait, second: r.secondWait }, auditBeforeRelease: r.auditBeforeRelease, outcomes: r.outcomes.map((o) => ({ name: o.name, ok: o.ok, value: o.value, code: o.code })), pgStatDeadlocks: { before: d0, after: d1 }, afterDeadlock, retry, afterRetry, I: inv });
    expect(inv.audit.ok).toBe(true);
    expect(d1).toBe(d0 + 1);
  }, 180_000);

  // ---------------- K0b-b (K5b state) ----------------
  const pendingBatch = async (t: T) => {
    const actor = { tenantId: t.world.a.id, userId: null };
    const sfx = randomUUID().slice(0, 6);
    const product = (await h.http().post('/products').set(bearer(t.owner)).send({ name: `TEST ${sfx}`, variants: [{ sku: `TEST-K0B-${sfx}`, price: '500000', sellableQty: 10 }] })).body as { id: string };
    const live = ((await h.http().post('/livestreams').set(bearer(t.owner)).send({ socialAccountId: t.accountId, title: `TEST ${sfx}` })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(t.owner)).send({ liveCode: 'K02', productId: product.id });
    await h.http().post(`/livestreams/${live}/start`).set(bearer(t.owner));
    const author = `TEST-paid-${sfx}`;
    await h.http().post(`/livestreams/${live}/comments/import`).set(bearer(t.owner)).set('Idempotency-Key', randomUUID()).send({ comments: [{ platformCommentId: `TEST-${randomUUID()}`, authorPlatformId: author, authorName: author, text: 'K02', platformCreatedAt: new Date(Date.now() - 60_000).toISOString() }] });
    const order = (await admin.query<{ id: string; customer_id: string }>("SELECT id, customer_id FROM orders WHERE livestream_id = $1 AND source = 'COMMENT'", [live])).rows[0]!;
    const addr = (await h.http().post(`/customers/${order.customer_id}/addresses`).set(bearer(t.owner)).send({ recipientName: 'TEST Người nhận', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '5 TEST' })).body as { id: string };
    const v = ((await h.http().get(`/orders/${order.id}`).set(bearer(t.owner))).body as { version: number }).version;
    await h.http().patch(`/orders/${order.id}`).set(bearer(t.owner)).set('If-Match', `"${v}"`).send({ addressId: addr.id });
    await h.http().post(`/livestreams/${live}/end`).set(bearer(t.owner));
    const run = await h.app.get(ConsolidateLivestream).execute(actor, live, 'LIVESTREAM_ENDED');
    const { batch } = await h.app.get(CreateBatchForRun).execute(actor, { runId: run.id, livestreamId: live });
    const versionId = batch.currentVersionId!;
    await h.app.get(GenerateExportFiles).execute(actor, versionId);
    await h.app.get(OpenApprovalRequest).execute(actor, versionId);
    return { batchId: batch.id, versionId, orderId: order.id };
  };

  it('K0b-b: the consumer of policy.activated is aborted by 40P01 (K5b); does the outbox retry make B1 STALE?', async () => {
    const t = await tenant('k0bb');
    const b1 = await pendingBatch(t);
    const b2 = await pendingBatch(t);
    await drainAsNoop();
    await editNotes(t, b1.orderId, 'TEST K0b-b committed change'); // only B1's livestream changes
    const pv = await h.http().post('/policies/messaging/versions').set(bearer(t.shopAdmin)).send({ value: { autoSendTemplates: [] }, reason: 'TEST K0b-b' });
    expect(pv.status, JSON.stringify(pv.body)).toBe(201);
    expect((await h.http().post(`/policy-versions/${(pv.body as { id: string }).id}/approve`).set(bearer(t.owner))).status).toBeLessThan(300);
    const ep = (await admin.query<{ id: string }>("SELECT id FROM outbox_events WHERE tenant_id = $1 AND topic = 'policy.activated' AND status = 'pending' ORDER BY created_at DESC LIMIT 1", [t.world.a.id])).rows[0]!.id;
    const hash2 = ((await h.http().get(`/export-versions/${b2.versionId}`).set(bearer(t.owner))).body as { contentHash: string }).contentHash;
    const relay1 = relayOn(t1, new Set([ep]));
    const d0 = await deadlocks();
    const r = await runCycle(admin, tag, {
      tenantId: t.world.a.id,
      lock: async (s) => {
        expect((await s.query('SELECT id FROM order_approval_requests WHERE version_id = $1 FOR UPDATE', [b2.versionId])).rowCount).toBe(1);
      },
      first: { name: 'T2', run: () => t2.app.get(DecideApproval).execute(t.ownerAuth, b2.versionId, { decision: 'APPROVE_ALL', contentHashSeen: hash2 }, { ip: null, userAgent: null, idempotencyKey: randomUUID() }) },
      second: { name: 'T1', run: () => relay1.runOnce() },
    });
    const d1 = await deadlocksAfter(d0);
    const afterDeadlock = { event: await eventRow(ep), b1: { ...(await versionState(b1.versionId)), ...(await batchState(b1.batchId)) }, b2: { ...(await versionState(b2.versionId)), ...(await batchState(b2.batchId)) } };
    await waitAvailable(ep);
    const retry = await relayOn(h, new Set([ep])).runOnce();
    const afterRetry = { event: await eventRow(ep), b1: { ...(await versionState(b1.versionId)), ...(await batchState(b1.batchId)) }, b2: { ...(await versionState(b2.versionId)), ...(await batchState(b2.batchId)) } };
    const inv = { audit: await auditChainOk(admin, t.world.a.id) };
    report('K0b-b', { waits: { first: r.firstWait, second: r.secondWait }, auditBeforeRelease: r.auditBeforeRelease, outcomes: r.outcomes.map((o) => ({ name: o.name, ok: o.ok, value: o.value, code: o.code })), pgStatDeadlocks: { before: d0, after: d1 }, afterDeadlock, retry, afterRetry, I: inv });
    expect(inv.audit.ok).toBe(true);
    expect(d1).toBe(d0 + 1);
  }, 180_000);
});
