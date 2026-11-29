import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DecideApproval, OpenApprovalRequest } from '../../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../../src/modules/exports/application/files';
import { CreateBatchForRun, MarkStaleVersions } from '../../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../../src/modules/live/application/consolidation';
import { UpdateOrder } from '../../src/modules/orders/application/use-cases';
import { assertTargetDatabase, auditChain, authFor, measure, read, report, runCycle, runTag, taggedHarness, whenMeasured, type Session } from '../support/concurrency';
import { approvedScenario } from '../support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld } from '../support/world';

/** K5a (DL-1) and K5b (DL-2): R and I only, on today's code. Each scenario has its own tenant. */
describe('K5 deadlock reproduction around MarkStaleVersions (R) and invariants (I)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let t1: Harness;
  let t2: Harness;
  const tag = runTag('k5');

  beforeAll(async () => {
    admin = adminPool();
    report('K5', { database: await assertTargetDatabase(admin), tag });
    h = await createHarness();
    t1 = await taggedHarness(`${tag}-T1`);
    t2 = await taggedHarness(`${tag}-T2`);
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
    const accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `TEST-${randomUUID().slice(0, 8)}`, displayName: 'TEST page' })).body as { id: string }).id;
    return { world, owner, staff, accountId, ownerAuth: await authFor(admin, world.a.id, world.a.owner) };
  };
  const editNotes = async (owner: string, orderId: string, notes: string) => {
    const v = ((await h.http().get(`/orders/${orderId}`).set(bearer(owner))).body as { version: number }).version;
    const r = await h.http().patch(`/orders/${orderId}`).set(bearer(owner)).set('If-Match', `"${v}"`).send({ notes });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const lockSummary = (orderId: string) => async (s: Session) => {
    expect((await s.query('SELECT order_id FROM order_payment_summaries WHERE order_id = $1 FOR UPDATE', [orderId])).rowCount).toBe(1);
  };
  const versionState = async (versionId: string) =>
    (
      await admin.query<{ status: string; decisions: string; invalidations: string }>(
        `SELECT v.status,
                (SELECT count(*) FROM approval_decisions d WHERE d.export_version_id = v.id)::text AS decisions,
                (SELECT count(*) FROM approval_invalidations i JOIN approval_decisions d ON d.id = i.decision_id WHERE d.export_version_id = v.id)::text AS invalidations
           FROM order_export_versions v WHERE v.id = $1`,
        [versionId],
      )
    ).rows[0]!;

  it('K5a DL-1: MarkStaleVersions holds audit (approval invalidated) and waits for KEY SHARE on order O; an edit of O holds O and waits for audit', async () => {
    const t = await tenant('k5a');
    const s = await approvedScenario(h, admin, { tenantId: t.world.a.id, owner: t.owner, staff: t.staff, socialAccountId: t.accountId });
    await editNotes(t.owner, s.orders.unpaid, 'TEST K5a committed change'); // the live hash now differs
    const orderO = s.orders.deposit;
    const vO = ((await h.http().get(`/orders/${orderO}`).set(bearer(t.owner))).body as { version: number }).version;
    const state = async () => ({
      audit: await auditChain(admin, t.world.a.id),
      version: await measure('version state', () => versionState(s.versionId)),
      versions: await measure('Q-VER', () => read.versions(admin, t.world.a.id, [s.batchId])), // T1 marker
      orders: await measure('Q-ORDER', () => read.orders(admin, t.world.a.id, [orderO, s.orders.unpaid])), // T2 marker: note of O
      drift: await measure('Q-DRIFT', () => read.drift(admin, t.world.a.id, [s.versionId])),
      requests: await measure('Q-REQ', () => read.requests(admin, t.world.a.id, [s.versionId])),
    });
    const before = await state();
    const r = await runCycle(admin, tag, {
      tenantId: t.world.a.id,
      lock: lockSummary(orderO),
      first: { name: 'T2', run: () => t2.app.get(UpdateOrder).execute(t.ownerAuth, orderO, vO, { notes: 'TEST K5a' }) },
      second: { name: 'T1', run: () => t1.app.get(MarkStaleVersions).execute({ tenantId: t.world.a.id, userId: null }, { orderId: s.orders.unpaid }, 'TEST K5a') },
    });
    const after = await state();
    report('K5a', {
      ...r,
      ids: { orderO, unpaid: s.orders.unpaid, versionId: s.versionId, batchId: s.batchId },
      markers: { T1: 'versions: the version left its state and a new one exists', T2: 'orders: notes of orderO = TEST K5a' },
      before,
      after,
    });
    whenMeasured(after.audit, (a) => expect(a.ok).toBe(true));
  }, 120_000);

  /** approvedScenario without the decision: v1 PENDING_APPROVAL with its files and an open request. */
  const pendingBatch = async (t: Awaited<ReturnType<typeof tenant>>) => {
    const actor = { tenantId: t.world.a.id, userId: null };
    const sfx = randomUUID().slice(0, 6);
    const product = (await h.http().post('/products').set(bearer(t.owner)).send({ name: `TEST ${sfx}`, variants: [{ sku: `TEST-K5B-${sfx}`, price: '500000', sellableQty: 10 }] })).body as { id: string };
    const live = ((await h.http().post('/livestreams').set(bearer(t.owner)).send({ socialAccountId: t.accountId, title: `TEST ${sfx}` })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(t.owner)).send({ liveCode: 'K51', productId: product.id });
    await h.http().post(`/livestreams/${live}/start`).set(bearer(t.owner));
    const author = `TEST-paid-${sfx}`;
    await h.http().post(`/livestreams/${live}/comments/import`).set(bearer(t.owner)).set('Idempotency-Key', randomUUID()).send({ comments: [{ platformCommentId: `TEST-${randomUUID()}`, authorPlatformId: author, authorName: author, text: 'K51', platformCreatedAt: new Date(Date.now() - 60_000).toISOString() }] });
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
    return { live, batchId: batch.id, versionId, orderId: order.id };
  };

  it('K5b DL-2: MarkStaleVersions(all) holds audit after batch 1 and waits for batch 2; a decision on batch 2 holds it and waits for audit', async () => {
    const t = await tenant('k5b');
    const b1 = await pendingBatch(t);
    const b2 = await pendingBatch(t);
    await editNotes(t.owner, b1.orderId, 'TEST K5b committed change'); // only batch 1's livestream changes
    const hash2 = ((await h.http().get(`/export-versions/${b2.versionId}`).set(bearer(t.owner))).body as { contentHash: string }).contentHash;
    const candidates = (
      await admin.query<{ batch_id: string; status: string }>(
        'SELECT b.id AS batch_id, v.status FROM order_export_batches b JOIN order_export_versions v ON v.id = b.current_version_id WHERE b.tenant_id = $1 ORDER BY b.created_at, b.id',
        [t.world.a.id],
      )
    ).rows;
    const versionIds = [b1.versionId, b2.versionId];
    const state = async () => ({
      audit: await auditChain(admin, t.world.a.id),
      b1: await measure('version state B1', () => versionState(b1.versionId)),
      b2: await measure('version state B2', () => versionState(b2.versionId)),
      versions: await measure('Q-VER', () => read.versions(admin, t.world.a.id, [b1.batchId, b2.batchId])), // T1 marker: batch 1
      decisions: await measure('Q-DEC', () => read.decisions(admin, t.world.a.id, [b2.versionId])), // T2 marker
      decisionsOnB2: await measure('decisions on B2', () => read.count(admin, 'SELECT count(*) AS n FROM approval_decisions WHERE tenant_id = $1 AND export_version_id = $2', [t.world.a.id, b2.versionId])),
      drift: await measure('Q-DRIFT', () => read.drift(admin, t.world.a.id, versionIds)),
      requests: await measure('Q-REQ', () => read.requests(admin, t.world.a.id, versionIds)),
    });
    const before = await state();
    expect(candidates.map((c) => c.batch_id)).toEqual([b1.batchId, b2.batchId]); // B2 is a candidate and comes after B1
    const r = await runCycle(admin, tag, {
      tenantId: t.world.a.id,
      lock: async (s) => {
        expect((await s.query('SELECT id FROM order_approval_requests WHERE version_id = $1 FOR UPDATE', [b2.versionId])).rowCount).toBe(1);
      },
      first: { name: 'T2', run: () => t2.app.get(DecideApproval).execute(t.ownerAuth, b2.versionId, { decision: 'APPROVE_ALL', contentHashSeen: hash2 }, { ip: null, userAgent: null, idempotencyKey: randomUUID() }) },
      second: { name: 'T1', run: () => t1.app.get(MarkStaleVersions).execute({ tenantId: t.world.a.id, userId: null }, { all: true }, 'TEST K5b') },
    });
    const after = await state();
    report('K5b', {
      ...r,
      ids: { b1: { batchId: b1.batchId, versionId: b1.versionId }, b2: { batchId: b2.batchId, versionId: b2.versionId } },
      markers: { T1: 'versions: a new version of batch 1', T2: 'decisions: one on the version of batch 2' },
      candidates,
      before,
      after,
    });
    whenMeasured(after.audit, (a) => expect(a.ok).toBe(true));
    whenMeasured(after.decisionsOnB2, (n) => expect(n).toBeLessThanOrEqual(1));
  }, 120_000);
});
