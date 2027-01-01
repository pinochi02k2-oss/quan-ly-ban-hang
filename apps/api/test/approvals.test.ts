import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recheckVersions } from '../src/cli/shops-loop';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { CreateBatchForRun, MarkStaleVersions } from '../src/modules/exports/application/versions';
import { ineligibility, planDecision, sodCheck, type DecisionItem } from '../src/modules/exports/domain/approval';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { NotifyApprovalEvent } from '../src/modules/notifications/application/notifications';
import { orderRef } from '../src/modules/payments/domain/vietqr';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { addShopMember, createWorld, type World } from './support/world';

const it_ = (id: string, over: Partial<DecisionItem> = {}): DecisionItem => ({
  id,
  orderId: `o-${id}`,
  orderRef: `LS-${id}`,
  finalCod: '100000',
  netVerifiedPaid: '0',
  paymentStatus: 'UNPAID',
  calcVersion: 'FIN-1',
  blocksSubmission: false,
  exceptionCodes: [],
  ...over,
});

describe('approval decision rules (ORDER_APPROVAL §4, pure)', () => {
  const items = [it_('a'), it_('b', { exceptionCodes: ['ADDRESS_INVALID'] }), it_('c', { exceptionCodes: ['ADDRESS_NEEDS_REVIEW', 'ZERO_VALUE_ORDER'] }), it_('d', { blocksSubmission: true })];

  it('V-6 eligibility: critical exceptions and a calculator block are not approvable; review-only codes are', () => {
    expect(ineligibility(items[0]!)).toEqual([]);
    expect(ineligibility(items[1]!)).toEqual(['ADDRESS_INVALID']);
    expect(ineligibility(items[2]!)).toEqual([]);
    expect(ineligibility(items[3]!)).toEqual(['BLOCKS_SUBMISSION']);
    for (const c of ['PAYMENT_REVIEW_REQUIRED', 'REFUND_PENDING', 'DEPOSIT_REQUIRED_MISSING', 'STOCK_CONFLICT', 'NO_ITEMS', 'DUPLICATE_ORDER_SUSPECTED']) expect(ineligibility(it_('x', { exceptionCodes: [c] }))).toEqual([c]);
  });

  it('APPROVE_ALL approves the eligible and rejects the rest with reasons; every item gets an outcome', () => {
    const p = planDecision(items, { decision: 'APPROVE_ALL' });
    expect(p.ok && p.status).toBe('PARTIALLY_APPROVED');
    if (!p.ok) return;
    expect(p.outcomes.map((o) => [o.item.id, o.outcome, o.reason])).toEqual([
      ['a', 'APPROVED', null],
      ['b', 'REJECTED', 'NOT_ELIGIBLE: ADDRESS_INVALID'],
      ['c', 'APPROVED', null],
      ['d', 'REJECTED', 'NOT_ELIGIBLE: BLOCKS_SUBMISSION'],
    ]);
    const all = planDecision([it_('a')], { decision: 'APPROVE_ALL' });
    expect(all.ok && all.status).toBe('APPROVED');
    expect(planDecision([items[1]!], { decision: 'APPROVE_ALL' })).toEqual({ ok: false, code: 'NOTHING_TO_APPROVE' });
  });

  it('APPROVE_SELECTED: V-7 unknown items, V-6 ineligible items and duplicates are refused; unlisted items are NOT_SELECTED', () => {
    expect(planDecision(items, { decision: 'APPROVE_SELECTED', approveItemIds: ['a', 'zz'], rejectItems: [] })).toEqual({ ok: false, code: 'UNKNOWN_ITEM', itemIds: ['zz'] });
    expect(planDecision(items, { decision: 'APPROVE_SELECTED', approveItemIds: ['a', 'b'], rejectItems: [] })).toEqual({ ok: false, code: 'ITEM_NOT_ELIGIBLE', items: [{ itemId: 'b', orderRef: 'LS-b', reasons: ['ADDRESS_INVALID'] }] });
    expect(planDecision(items, { decision: 'APPROVE_SELECTED', approveItemIds: ['a'], rejectItems: [{ itemId: 'a', reason: 'x' }] })).toEqual({ ok: false, code: 'DUPLICATE_ITEM', itemIds: ['a'] });
    const p = planDecision(items, { decision: 'APPROVE_SELECTED', approveItemIds: ['c'], rejectItems: [{ itemId: 'a', reason: 'khách đổi ý' }] });
    expect(p.ok && p.outcomes.map((o) => [o.item.id, o.outcome, o.reason])).toEqual([
      ['a', 'REJECTED', 'khách đổi ý'],
      ['b', 'REJECTED', 'NOT_SELECTED'],
      ['c', 'APPROVED', null],
      ['d', 'REJECTED', 'NOT_SELECTED'],
    ]);
    const r = planDecision(items, { decision: 'REJECT_VERSION', reason: 'sai giá' });
    expect(r.ok && [r.status, r.outcomes.every((o) => o.outcome === 'REJECTED' && o.reason === 'sai giá')]).toEqual(['REJECTED', true]);
  });

  it('V-3 SoD-2: the generator cannot approve unless the owner-approved waiver is active; system-generated versions are fine', () => {
    expect(sodCheck({ approverUserId: 'u1', generatedBy: null, waiverActive: false })).toEqual({ ok: true, waived: false });
    expect(sodCheck({ approverUserId: 'u1', generatedBy: 'u2', waiverActive: false })).toEqual({ ok: true, waived: false });
    expect(sodCheck({ approverUserId: 'u1', generatedBy: 'u1', waiverActive: false })).toEqual({ ok: false, waived: false });
    expect(sodCheck({ approverUserId: 'u1', generatedBy: 'u1', waiverActive: true })).toEqual({ ok: true, waived: true });
  });
});

interface VersionBody {
  id: string;
  status: string;
  contentHash: string;
  generatedBy: string | null;
  items: { id: string; orderId: string; finalCod: string }[];
}
interface Approval {
  request: { id: string; status: string; closeReason: string | null } | null;
  decision: { id: string; decision: string; resultingStatus: string; sodWaived: boolean; effectiveState: string; invalidationCause: string | null; financialSnapshot: { totals: Record<string, unknown> }; actorKind: string; idempotencyKey: string; userAgent: string | null } | null;
  items: { exportItemId: string; orderId: string; outcome: string; reason: string | null }[];
}

describe('the approval gate on export versions (7.6, ORDER_APPROVAL §3–§6)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let shopAdmin: string;
  let accountId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'apr');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    shopAdmin = (await login(h, world.a.admin, world.a.slug)).accessToken;
    accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const actor = () => ({ tenantId: world.a.id, userId: null });
  const orderOf = async (live: string, author: string) =>
    (
      await admin.query<{ id: string; customer_id: string }>(
        'SELECT DISTINCT o.id, o.customer_id FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN live_comments lc ON lc.order_item_id = oi.id WHERE o.livestream_id = $1 AND lc.author_platform_id = $2',
        [live, author],
      )
    ).rows[0]!;
  const pay = async (orderId: string, amount: string, purpose: string) => {
    const r = await h.http().post(`/orders/${orderId}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount, method: 'BANK_TRANSFER', purpose, occurredAt: new Date().toISOString() });
    await h.http().post(`/payments/${(r.body as { transaction: { id: string } }).transaction.id}/verify`).set(bearer(owner)).send({ evidenceRef: 'sk#1' });
  };
  const version = async (id: string) => (await h.http().get(`/export-versions/${id}`).set(bearer(owner))).body as VersionBody;
  const approval = async (id: string) => (await h.http().get(`/export-versions/${id}/approval`).set(bearer(owner))).body as Approval;
  const currentOf = async (batchId: string) => ((await h.http().get(`/export-batches/${batchId}`).set(bearer(owner))).body as { currentVersionId: string }).currentVersionId;
  const decide = (versionId: string, body: Record<string, unknown>, token = owner, key = randomUUID()) =>
    h.http().post(`/export-versions/${versionId}/approval-decisions`).set(bearer(token)).set('Idempotency-Key', key).set('User-Agent', 'apr-test').send(body);
  /** Files, then the request: what the outbox consumers do after a version is generated. */
  const ready = async (versionId: string) => {
    await h.app.get(GenerateExportFiles).execute(actor(), versionId);
    return h.app.get(OpenApprovalRequest).execute(actor(), versionId);
  };
  const editNotes = async (orderId: string, notes: string) => {
    const ver = ((await h.http().get(`/orders/${orderId}`).set(bearer(owner))).body as { version: number }).version;
    await h.http().patch(`/orders/${orderId}`).set(bearer(owner)).set('If-Match', `"${ver}"`).send({ notes });
  };

  /** Fully paid and deposit orders with addresses, an unpaid one without. Consolidated; v1 with files, awaiting approval. */
  const scenario = async () => {
    const sfx = randomUUID().slice(0, 6);
    const p = (await h.http().post('/products').set(bearer(owner)).send({ name: `Áo ${sfx}`, variants: [{ sku: `AO-${sfx}`, price: '500000', sellableQty: 10 }] })).body as { id: string };
    const live = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: accountId, title: `Live ${sfx}` })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(owner)).send({ liveCode: 'A12', productId: p.id });
    await h.http().post(`/livestreams/${live}/start`).set(bearer(owner));
    await h
      .http()
      .post(`/livestreams/${live}/comments/import`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ comments: ['paid', 'deposit', 'unpaid'].map((a, i) => ({ platformCommentId: `${a}-${live}`, authorPlatformId: `${a}-${sfx}`, authorName: a, text: 'A12', platformCreatedAt: new Date(Date.now() - 60_000 + i * 1000).toISOString() })) });
    const paid = await orderOf(live, `paid-${sfx}`);
    const deposit = await orderOf(live, `deposit-${sfx}`);
    const unpaid = await orderOf(live, `unpaid-${sfx}`);
    for (const o of [paid, deposit]) {
      const addr = (await h.http().post(`/customers/${o.customer_id}/addresses`).set(bearer(owner)).send({ recipientName: 'Người nhận', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' })).body as { id: string };
      const v = ((await h.http().get(`/orders/${o.id}`).set(bearer(owner))).body as { version: number }).version;
      await h.http().patch(`/orders/${o.id}`).set(bearer(owner)).set('If-Match', `"${v}"`).send({ addressId: addr.id });
    }
    await pay(paid.id, '500000', 'FULL');
    await pay(deposit.id, '200000', 'DEPOSIT');
    await h.http().post(`/livestreams/${live}/end`).set(bearer(owner));
    const run = await h.app.get(ConsolidateLivestream).execute(actor(), live, 'LIVESTREAM_ENDED');
    const { batch } = await h.app.get(CreateBatchForRun).execute(actor(), { runId: run.id, livestreamId: live });
    const versionId = batch.currentVersionId!;
    const opened = await ready(versionId);
    expect(opened.requestId).not.toBeNull();
    return { live, batchId: batch.id, versionId, paid: paid.id, deposit: deposit.id, unpaid: unpaid.id };
  };

  it('step 3: a version with its files gets one approval request and moves to PENDING_APPROVAL', async () => {
    const s = await scenario();
    expect((await version(s.versionId)).status).toBe('PENDING_APPROVAL');
    const a = await approval(s.versionId);
    expect(a).toMatchObject({ request: { status: 'OPEN' }, decision: null, items: [] });
    expect((await h.app.get(OpenApprovalRequest).execute(actor(), s.versionId)).requestId).toBe(a.request!.id);
  });

  it('ORDER_APPROVAL §8 inbox, totals and eligibility come from the API (no client re-implements money or V-6)', async () => {
    const s = await scenario();
    const inbox = (await h.http().get('/export-batches?status=PENDING_APPROVAL').set(bearer(staff))).body as { items: { id: string; versionStatus: string; orderCount: number; livestreamTitle: string }[] };
    expect(inbox.items.find((b) => b.id === s.batchId)).toMatchObject({ versionStatus: 'PENDING_APPROVAL', orderCount: 3 });
    expect(inbox.items.every((b) => b.versionStatus === 'PENDING_APPROVAL')).toBe(true);
    expect((await h.http().get('/export-batches?status=NOPE').set(bearer(staff))).status).toBe(400);
    const v = (await h.http().get(`/export-versions/${s.versionId}`).set(bearer(staff))).body as {
      totals: Record<string, unknown>;
      items: { orderId: string; ineligibleReasons: string[] }[];
    };
    expect(v.totals).toEqual({ orderCount: 3, merchandiseTotal: '1500000', netVerifiedPaid: '700000', outstandingMerchandise: '800000', finalCod: '800000' });
    expect(v.items.find((i) => i.orderId === s.unpaid)!.ineligibleReasons).toEqual(['ADDRESS_INVALID']);
    expect(v.items.find((i) => i.orderId === s.paid)!.ineligibleReasons).toEqual([]);
  });

  it('APR-02 refusals: no batches.approve → 403; a stale hash, ineligible or unknown items → refused; nothing is recorded', async () => {
    const s = await scenario();
    const v = await version(s.versionId);
    const all = { decision: 'APPROVE_ALL', contentHashSeen: v.contentHash };
    expect((await decide(s.versionId, all, staff)).status).toBe(403);
    expect((await decide(s.versionId, all, shopAdmin)).status).toBe(403);
    const stale = await decide(s.versionId, { ...all, contentHashSeen: 'f'.repeat(64) });
    expect([stale.status, stale.body.code]).toEqual([409, 'STALE_VERSION']);
    const unpaidItem = v.items.find((i) => i.orderId === s.unpaid)!.id;
    const ineligible = await decide(s.versionId, { decision: 'APPROVE_SELECTED', contentHashSeen: v.contentHash, approveItemIds: [unpaidItem] });
    expect([ineligible.status, ineligible.body.code]).toEqual([409, 'ITEM_NOT_ELIGIBLE']);
    const unknown = await decide(s.versionId, { decision: 'APPROVE_SELECTED', contentHashSeen: v.contentHash, approveItemIds: [randomUUID()] });
    expect([unknown.status, unknown.body.code]).toEqual([400, 'UNKNOWN_ITEM']);
    expect((await decide(s.versionId, { decision: 'REJECT_VERSION', contentHashSeen: v.contentHash })).status).toBe(400); // a reason is required
    expect(await approval(s.versionId)).toMatchObject({ request: { status: 'OPEN' }, decision: null });
    expect((await version(s.versionId)).status).toBe('PENDING_APPROVAL');
  });

  it('APPROVE_ALL: eligible items approved, the order without address rejected; the record of §5; audit, outbox; one decision per version; V-9', async () => {
    const s = await scenario();
    const v = await version(s.versionId);
    const key = randomUUID();
    const body = { decision: 'APPROVE_ALL', contentHashSeen: v.contentHash };
    const r = await decide(s.versionId, body, owner, key);
    expect(r.status).toBe(201);
    expect(r.body.decision).toMatchObject({ decision: 'APPROVE_ALL', resultingStatus: 'PARTIALLY_APPROVED', sodWaived: false, actorKind: 'shop_user', effectiveState: 'EFFECTIVE', idempotencyKey: key, userAgent: 'apr-test' });
    expect(r.body.decision.financialSnapshot.totals).toEqual({ approvedCount: 2, rejectedCount: 1, finalCod: '300000', netVerifiedPaid: '700000' });
    const outcome = (orderId: string) => (r.body.items as Approval['items']).find((i) => i.orderId === orderId);
    expect(outcome(s.paid)).toMatchObject({ outcome: 'APPROVED', reason: null });
    expect(outcome(s.deposit)).toMatchObject({ outcome: 'APPROVED' });
    expect(outcome(s.unpaid)).toMatchObject({ outcome: 'REJECTED', reason: 'NOT_ELIGIBLE: ADDRESS_INVALID' });
    expect((await version(s.versionId)).status).toBe('PARTIALLY_APPROVED');
    expect((await approval(s.versionId)).request!.status).toBe('DECIDED');
    // V-9: the same key replays; the same key with other content is refused.
    const replay = await decide(s.versionId, body, owner, key);
    expect([replay.status, replay.headers['idempotent-replayed'], replay.body.decision.id]).toEqual([201, 'true', r.body.decision.id]);
    expect((await decide(s.versionId, { decision: 'REJECT_VERSION', contentHashSeen: v.contentHash, reason: 'x' }, owner, key)).body.code).toBe('IDEMPOTENCY_CONFLICT');
    // A second decision on the same version is refused (V-4).
    expect((await decide(s.versionId, body)).body.code).toBe('VERSION_NOT_CURRENT');
    const audits = (await admin.query<{ action: string }>("SELECT action FROM audit_logs WHERE tenant_id = $1 AND action LIKE 'approval.%' AND (entity_id = $2 OR data->>'decisionId' = $2)", [world.a.id, r.body.decision.id])).rows.map((x) => x.action);
    expect(audits.sort()).toEqual(['approval.decided', 'approval.item_rejected']);
    expect((await admin.query("SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND topic = 'approval.granted' AND payload->>'decisionId' = $2", [world.a.id, r.body.decision.id])).rowCount).toBe(1);
    // Append-only.
    const g = await admin.query("SELECT has_table_privilege('lsc_app', 'approval_decisions', 'UPDATE') AS u, has_table_privilege('lsc_app', 'approval_items', 'DELETE') AS d");
    expect(g.rows[0]).toEqual({ u: false, d: false });
  });

  it('APR-09 / §6: an edit after approval makes the version STALE, invalidates the decision (never edits it) and v2 waits for a new decision', async () => {
    const s = await scenario();
    const v = await version(s.versionId);
    const r = await decide(s.versionId, { decision: 'APPROVE_ALL', contentHashSeen: v.contentHash });
    await editNotes(s.unpaid, 'Gọi trước khi giao');
    expect(await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.unpaid }, 'order changed')).toEqual({ stale: 1, regenerated: 1 });
    const a = await approval(s.versionId);
    expect(a.decision).toMatchObject({ id: r.body.decision.id, resultingStatus: 'PARTIALLY_APPROVED', effectiveState: 'INVALIDATED', invalidationCause: 'order changed' });
    expect((await version(s.versionId)).status).toBe('SUPERSEDED');
    const v2 = await currentOf(s.batchId);
    expect(v2).not.toBe(s.versionId);
    expect((await version(v2)).status).toBe('GENERATED');
    expect((await decide(v2, { decision: 'APPROVE_ALL', contentHashSeen: (await version(v2)).contentHash })).body.code).toBe('VERSION_NOT_CURRENT'); // no files/request yet
    await ready(v2);
    expect((await decide(v2, { decision: 'APPROVE_ALL', contentHashSeen: (await version(v2)).contentHash })).status).toBe(201);
    expect((await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'approval.invalidated' AND entity_id = $2", [world.a.id, r.body.decision.id])).rowCount).toBe(1);
  });

  it('EXP-20 `exports:recheck` replaces a version that no longer matches without any event, and only that one; nobody made the new one, so the person who approved the old one may approve it', async () => {
    const s = await scenario();
    const v1 = await version(s.versionId);
    const run = async () => {
      const lines: string[] = [];
      expect(await recheckVersions([world.a.id, world.b.id], h.app.get(MarkStaleVersions), { log: (l) => lines.push(l), error: (l) => lines.push(l) })).toBe(0);
      return lines.map((l) => JSON.parse(l) as object);
    };
    const nothing = [world.a, world.b].map((t) => ({ tenantId: t.id, stale: 0, regenerated: 0 }));
    await run(); // what the tests before this one left behind
    expect(await run()).toEqual(nothing);
    expect((await decide(s.versionId, { decision: 'APPROVE_ALL', contentHashSeen: v1.contentHash })).status).toBe(201);
    await admin.query("UPDATE orders SET notes = 'Gọi trước', version = version + 1 WHERE id = $1", [s.paid]); // as if the build compared versions in a new way
    expect(await run()).toEqual([{ tenantId: world.a.id, stale: 1, regenerated: 1 }, nothing[1]]);
    expect(await run()).toEqual(nothing);

    expect((await approval(s.versionId)).decision).toMatchObject({ effectiveState: 'INVALIDATED', invalidationCause: 'versions rechecked' });
    const v2 = await currentOf(s.batchId);
    await ready(v2);
    const next = await version(v2);
    expect([next.id === v1.id, next.generatedBy]).toEqual([false, null]);
    const again = await decide(v2, { decision: 'APPROVE_ALL', contentHashSeen: next.contentHash });
    expect([again.status, (again.body as Approval).decision?.sodWaived]).toEqual([201, false]);
  });

  it('APR-10 basis: a payment verified after the request but before the stale check is caught by the live re-hash (V-5); the request of a stale version closes', async () => {
    const s = await scenario();
    const v = await version(s.versionId);
    await pay(s.deposit, '100000', 'DEPOSIT');
    const r = await decide(s.versionId, { decision: 'APPROVE_ALL', contentHashSeen: v.contentHash });
    expect([r.status, r.body.code, r.body.meta?.reason]).toEqual([409, 'STALE_VERSION', 'LIVE_DATA_CHANGED']);
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.deposit }, 'payment verified');
    expect((await approval(s.versionId)).request).toMatchObject({ status: 'CLOSED', closeReason: 'payment verified' });
    expect((await approval(s.versionId)).decision).toBeNull();
  });

  it('REC-07 a payment recorded by a bank statement is announced like one recorded by hand: the approved version becomes STALE, the decision is invalidated and the order waits for review', async () => {
    const s = await scenario();
    const r = await decide(s.versionId, { decision: 'APPROVE_ALL', contentHashSeen: (await version(s.versionId)).contentHash });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    // The buyer transfers the 300,000 the carrier would collect; the import records it as PENDING.
    const run = await h
      .http()
      .post('/reconciliation/statements')
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ format: 'GENERIC_CSV', filename: 'sao-ke.csv', content: `date,amount,description,reference\n${new Date().toISOString()},300000,CK LSC ${orderRef(s.deposit)},FT${randomUUID().slice(0, 10)}` });
    expect(run.status, JSON.stringify(run.body)).toBe(201);
    const item = (run.body as { items: { status: string; orderId: string; transactionId: string; createdTransaction: boolean }[] }).items[0]!;
    expect(item).toMatchObject({ status: 'PROPOSED', orderId: s.deposit, createdTransaction: true });
    const events = await admin.query<{ payload: { orderId: string } }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'payment.recorded' AND payload->>'transactionId' = $2", [world.a.id, item.transactionId]);
    expect(events.rows.map((e) => e.payload)).toEqual([{ transactionId: item.transactionId, orderId: s.deposit }]);
    // What the worker does with that event.
    expect(await h.app.get(MarkStaleVersions).execute(actor(), { orderId: events.rows[0]!.payload.orderId }, 'payment recorded')).toEqual({ stale: 1, regenerated: 1 });
    expect((await approval(s.versionId)).decision).toMatchObject({ id: r.body.decision.id, effectiveState: 'INVALIDATED', invalidationCause: 'payment recorded' });
    const v2 = (await h.http().get(`/export-versions/${await currentOf(s.batchId)}`).set(bearer(owner))).body as { items: { orderId: string; ineligibleReasons: string[] }[] };
    expect(v2.items.find((i) => i.orderId === s.deposit)!.ineligibleReasons).toContain('PAYMENT_REVIEW_REQUIRED');
  });

  it('the database refuses a decision on a version that is not awaiting approval, even from a privileged connection', async () => {
    const s = await scenario();
    await editNotes(s.unpaid, 'đổi');
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.unpaid }, 'order changed');
    const v2 = await currentOf(s.batchId);
    const req = (await approval(s.versionId)).request!;
    const v = await version(v2);
    await expect(
      admin.query(
        `INSERT INTO approval_decisions (tenant_id, request_id, export_batch_id, export_version_id, version_no, decision, resulting_status, approved_by, actor_kind, sod_waived, content_hash_seen, financial_snapshot, idempotency_key)
         VALUES ($1, $2, $3, $4, 2, 'APPROVE_ALL', 'APPROVED', $5, 'shop_user', false, $6, '{}', 'k')`,
        [world.a.id, req.id, s.batchId, v2, world.a.owner.id, v.contentHash],
      ),
    ).rejects.toMatchObject({ code: '23000' });
  });

  it('APR-07 every decision and invalidation is in the audit log and the chain verifies', async () => {
    const r = (await admin.query('SELECT * FROM audit_verify_chain($1)', [world.a.id])).rows[0];
    expect(r.ok).toBe(true);
  });

  /** What the worker does with an approval outbox event of this version. */
  const notify = async (topic: 'approval.requested' | 'approval.granted' | 'approval.rejected' | 'approval.invalidated', versionId: string) => {
    const e = (await admin.query<{ id: string; payload: { versionId: string; decisionId: string } }>("SELECT id, payload FROM outbox_events WHERE tenant_id = $1 AND topic = $2 AND payload->>'versionId' = $3", [world.a.id, topic, versionId])).rows[0]!;
    return h.app.get(NotifyApprovalEvent).execute(world.a.id, { topic, id: e.id, payload: e.payload } as Parameters<NotifyApprovalEvent['execute']>[1]);
  };
  const inbox = async (token: string) => (await h.http().get('/notifications').set(bearer(token))).body as { unreadCount: number; items: { id: string; kind: string; title: string; body: string; link: string; entityId: string }[] };

  it('7.8 notifications: approvers learn a batch waits (once per event), staff learn the decision, approvers learn an invalidation; no buyer data in texts', async () => {
    const s = await scenario();
    const before = { owner: (await inbox(owner)).unreadCount, staff: (await inbox(staff)).unreadCount, admin: (await inbox(shopAdmin)).unreadCount };
    expect((await notify('approval.requested', s.versionId)).created).toBeGreaterThanOrEqual(1);
    expect((await notify('approval.requested', s.versionId)).created).toBe(0); // at-least-once delivery, one notification
    const mine = await inbox(owner);
    expect(mine.unreadCount).toBe(before.owner + 1);
    const n = mine.items.find((i) => i.kind === 'APPROVAL_REQUIRED' && i.entityId === s.versionId)!;
    expect(n).toMatchObject({ title: 'Có lô đơn cần duyệt', link: `/app/batches/${s.batchId}` });
    expect(n.body).toMatch(/^Livestream ".+" có đơn đang chờ duyệt\.$/);
    expect(JSON.stringify(mine.items)).not.toMatch(/0912345678|Người nhận|Hàng Bài/);
    expect((await inbox(staff)).unreadCount).toBe(before.staff); // no batches.approve
    expect((await inbox(shopAdmin)).unreadCount).toBe(before.admin);

    await decide(s.versionId, { decision: 'APPROVE_ALL', contentHashSeen: (await version(s.versionId)).contentHash });
    await notify('approval.granted', s.versionId);
    const staffInbox = await inbox(staff);
    expect(staffInbox.items[0]).toMatchObject({ kind: 'APPROVAL_DECIDED', title: 'Lô đơn được duyệt một phần' });
    expect(staffInbox.items[0]!.body).toContain('2 đơn được duyệt, 1 đơn không duyệt');
    expect((await inbox(owner)).items.some((i) => i.kind === 'APPROVAL_DECIDED' && i.entityId !== s.versionId && i.link === `/app/batches/${s.batchId}`)).toBe(false); // the decider is not told

    await editNotes(s.unpaid, 'đổi giờ giao');
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.unpaid }, 'order changed');
    await notify('approval.invalidated', s.versionId);
    const undone = (await inbox(owner)).items[0]!;
    expect(undone).toMatchObject({ kind: 'APPROVAL_INVALIDATED', title: 'Quyết định duyệt đã bị vô hiệu' });
    expect(undone.body, 'no English cause in it').toMatch(/^Livestream ".+" — phiên bản v1 đã thay đổi sau khi duyệt\. Phiên bản mới cần được duyệt lại\.$/);
  });

  it('7.8 a user reads only their own notifications: another member gets 404; read-all; read_at is set once', async () => {
    const s = await scenario();
    await notify('approval.requested', s.versionId);
    const n = (await inbox(owner)).items.find((i) => i.entityId === s.versionId)!;
    expect((await h.http().post(`/notifications/${n.id}/read`).set(bearer(staff))).status).toBe(404);
    const before = (await inbox(owner)).unreadCount;
    const r = await h.http().post(`/notifications/${n.id}/read`).set(bearer(owner));
    expect([r.status, r.body.unreadCount]).toEqual([200, before - 1]);
    expect((await h.http().post(`/notifications/${n.id}/read`).set(bearer(owner))).status).toBe(200); // idempotent
    expect((await h.http().get('/notifications?unread=true').set(bearer(owner))).body.items.some((i: { id: string }) => i.id === n.id)).toBe(false);
    await expect(admin.query("UPDATE notifications SET read_at = now() + interval '1 day' WHERE id = $1", [n.id])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query("UPDATE notifications SET title = 'x' WHERE id = $1", [n.id])).rejects.toMatchObject({ code: '23000' });
    expect((await h.http().post('/notifications/read-all').set(bearer(owner))).body.unreadCount).toBe(0);
    expect((await inbox(owner)).unreadCount).toBe(0);
  });

  describe('NTF-03 an approver is asked once for a batch, however many versions follow each other', () => {
    let manager: string;
    beforeAll(async () => {
      manager = (await login(h, await addShopMember(admin, world.a.id, 'manager', ['shop_manager']), world.a.slug)).accessToken;
    });
    /** Staff change an order: the next version, with its request for an approval. */
    const nextVersion = async (s: Awaited<ReturnType<typeof scenario>>) => {
      await editNotes(s.unpaid, `giao lúc ${randomUUID()}`);
      await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.unpaid }, 'order changed');
      const id = await currentOf(s.batchId);
      await ready(id);
      return id;
    };
    const told = async (versionId: string) => (await notify('approval.requested', versionId)).created;
    /** The unread messages of the owner and of the manager that this batch waits for them. */
    const unread = async (batchId: string) =>
      Promise.all(
        [owner, manager].map(async (token) => {
          const { items } = (await h.http().get('/notifications?unread=true').set(bearer(token))).body as { items: { id: string; kind: string; link: string }[] };
          return items.filter((i) => i.kind === 'APPROVAL_REQUIRED' && i.link === `/app/batches/${batchId}`);
        }),
      );
    const counts = async (batchId: string) => (await unread(batchId)).map((m) => m.length);
    const approveNow = async (versionId: string) => expect((await decide(versionId, { decision: 'APPROVE_ALL', contentHashSeen: (await version(versionId)).contentHash })).status).toBe(201);

    it('not again while their message is unread; again after they have read it, each by themselves', async () => {
      const s = await scenario();
      expect(await told(s.versionId)).toBe(2);
      for (let n = 0; n < 3; n++) expect(await told(await nextVersion(s))).toBe(0);
      expect(await counts(s.batchId)).toEqual([1, 1]);
      const [[mine]] = (await unread(s.batchId)) as [{ id: string }[], unknown];
      expect((await h.http().post(`/notifications/${mine!.id}/read`).set(bearer(owner))).status).toBe(200);
      expect(await told(await nextVersion(s)), 'the owner only').toBe(1);
      expect(await counts(s.batchId)).toEqual([1, 1]);
      expect(await told((await scenario()).versionId), 'another batch is another matter').toBe(2);
    });

    it('again after a decision, whoever made it, also when the old message was never read', async () => {
      const s = await scenario();
      expect(await told(s.versionId)).toBe(2);
      await approveNow(s.versionId);
      expect(await told(await nextVersion(s))).toBe(2);
      expect(await counts(s.batchId)).toEqual([2, 2]);
      const v3 = await nextVersion(s);
      expect(await told(v3)).toBe(0);
      const hash = (await version(v3)).contentHash;
      expect((await decide(v3, { decision: 'REJECT_VERSION', reason: 'sai giá', contentHashSeen: hash })).status).toBe(201);
      expect(await told(await nextVersion(s))).toBe(2);
    });

    it('none about a version that was decided or replaced before the message was written, and such a one keeps nobody from the next', async () => {
      const s = await scenario();
      const v2 = await nextVersion(s);
      expect(await told(s.versionId), 'replaced').toBe(0);
      await approveNow(v2);
      expect(await told(v2), 'decided').toBe(0);
      expect(await counts(s.batchId)).toEqual([0, 0]);
      expect(await told(await nextVersion(s))).toBe(2);
    });
  });

  // Last: it activates a tenant-wide policy.
  it('V-3 SoD-2: whoever generated the version cannot approve it, unless the owner-approved waiver is active (then recorded)', async () => {
    const s = await scenario();
    const regen = await h.http().post(`/export-batches/${s.batchId}/regenerate`).set(bearer(owner));
    const v2 = (regen.body as { id: string }).id;
    expect((await approval(s.versionId)).request).toMatchObject({ status: 'CLOSED', closeReason: 'superseded by v2' });
    await ready(v2);
    expect((await version(v2)).generatedBy).toBe(world.a.owner.id);
    const body = async () => ({ decision: 'APPROVE_ALL', contentHashSeen: (await version(v2)).contentHash });
    const refused = await decide(v2, await body());
    expect([refused.status, refused.body.code]).toEqual([403, 'SOD_VIOLATION']);
    const p = await h.http().post('/policies/approval/versions').set(bearer(owner)).send({ value: { sodWaiver: true }, reason: 'shop một người' });
    expect((await h.http().post(`/policy-versions/${(p.body as { id: string }).id}/approve`).set(bearer(owner))).status).toBe(200);
    const ok = await decide(v2, await body());
    expect(ok.status).toBe(201);
    expect(ok.body.decision.sodWaived).toBe(true);
    expect((await admin.query("SELECT data->>'sodWaived' AS w FROM audit_logs WHERE tenant_id = $1 AND action = 'approval.decided' AND entity_id = $2", [world.a.id, ok.body.decision.id])).rows[0].w).toBe('true');
  });
});
