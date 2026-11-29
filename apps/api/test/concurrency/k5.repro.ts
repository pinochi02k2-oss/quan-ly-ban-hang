import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DecideApproval, OpenApprovalRequest } from '../../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../../src/modules/exports/application/files';
import { CreateBatchForRun, MarkStaleVersions } from '../../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../../src/modules/live/application/consolidation';
import { UpdateOrder } from '../../src/modules/orders/application/use-cases';
import { assertTemporaryDatabase, auditChainOk, authFor, report, runCycle, runTag, taggedHarness, type Session } from '../support/concurrency';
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
    report('K5', { database: await assertTemporaryDatabase(admin), tag });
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
  const versionsOf = async (batchId: string) => (await admin.query<{ version_no: number; status: string }>('SELECT version_no, status FROM order_export_versions WHERE batch_id = $1 ORDER BY version_no', [batchId])).rows;

  it('K5a DL-1: MarkStaleVersions holds audit (approval invalidated) and waits for KEY SHARE on order O; an edit of O holds O and waits for audit', async () => {
    const t = await tenant('k5a');
    const s = await approvedScenario(h, admin, { tenantId: t.world.a.id, owner: t.owner, staff: t.staff, socialAccountId: t.accountId });
    await editNotes(t.owner, s.orders.unpaid, 'TEST K5a committed change'); // the live hash now differs
    const orderO = s.orders.deposit;
    const vO = ((await h.http().get(`/orders/${orderO}`).set(bearer(t.owner))).body as { version: number }).version;
    const before = { version: await versionState(s.versionId), batch: await versionsOf(s.batchId) };
    const r = await runCycle(admin, tag, {
      tenantId: t.world.a.id,
      lock: lockSummary(orderO),
      first: { name: 'T2', run: () => t2.app.get(UpdateOrder).execute(t.ownerAuth, orderO, vO, { notes: 'TEST K5a' }) },
      second: { name: 'T1', run: () => t1.app.get(MarkStaleVersions).execute({ tenantId: t.world.a.id, userId: null }, { orderId: s.orders.unpaid }, 'TEST K5a') },
    });
    const after = { version: await versionState(s.versionId), batch: await versionsOf(s.batchId) };
    const inv = { audit: await auditChainOk(admin, t.world.a.id), before, after };
    report('K5a', { ...r, I: inv });
    expect(inv.audit.ok).toBe(true);
    expect(r.verdict).toBe('R REPRODUCED (one 40P01, the other committed)');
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
    const before = { b1: await versionState(b1.versionId), b2: await versionState(b2.versionId), candidates };
    expect(candidates.map((c) => c.batch_id)).toEqual([b1.batchId, b2.batchId]); // B2 is a candidate and comes after B1
    const r = await runCycle(admin, tag, {
      tenantId: t.world.a.id,
      lock: async (s) => {
        expect((await s.query('SELECT id FROM order_approval_requests WHERE version_id = $1 FOR UPDATE', [b2.versionId])).rowCount).toBe(1);
      },
      first: { name: 'T2', run: () => t2.app.get(DecideApproval).execute(t.ownerAuth, b2.versionId, { decision: 'APPROVE_ALL', contentHashSeen: hash2 }, { ip: null, userAgent: null, idempotencyKey: randomUUID() }) },
      second: { name: 'T1', run: () => t1.app.get(MarkStaleVersions).execute({ tenantId: t.world.a.id, userId: null }, { all: true }, 'TEST K5b') },
    });
    const after = { b1: await versionState(b1.versionId), b2: await versionState(b2.versionId), b1Versions: await versionsOf(b1.batchId), b2Versions: await versionsOf(b2.batchId) };
    const inv = { audit: await auditChainOk(admin, t.world.a.id), before, after };
    report('K5b', { ...r, I: inv });
    expect(inv.audit.ok).toBe(true);
    expect(Number(after.b2.decisions)).toBeLessThanOrEqual(1);
    expect(r.verdict).toBe('R REPRODUCED (one 40P01, the other committed)');
  }, 120_000);
});
