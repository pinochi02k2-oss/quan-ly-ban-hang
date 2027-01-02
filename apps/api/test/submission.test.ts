import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PREFLIGHT_O08_CHECKS, preflightO08 } from '@lsc/db';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { CreateBatchForRun, MarkStaleVersions } from '../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { SubmissionGate } from '../src/modules/exports/application/submission-gate';
import { orderRef } from '../src/modules/payments/domain/vietqr';
import { addMember, createUser } from '../src/modules/tenancy/infrastructure/provisioning';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { CheckPostSubmissionChange } from '../src/modules/shipping/application/tracking';
import { clientOrderCode } from '../src/modules/shipping/domain/carrier';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/**
 * 8.2: SubmitApprovedItem against the carrier simulator (ORDER_APPROVAL §7, INTEGRATION §3).
 * "Zero carrier calls" is asserted with the simulator's call counters, like a spy.
 */
describe('carrier submission of approved items (8.2: APR-01/02/03/05, SHP-01..04, COD-11/12, DB-4/5/6)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'sub');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const actor = () => ({ tenantId: world.a.id, userId: null });
  const adminToken = async () => (await login(h, world.a.admin, world.a.slug)).accessToken;
  const sim = () => h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
  const calls = () => ({ ...sim().calls });
  const submit = (approvalItemId: string) => h.app.get(SubmitApprovedItem).execute(actor(), { approvalItemId, shippingAccountId: account.id });
  const faults = (list: string[]) => h.http().post(`/shipping-accounts/${account.id}/simulator/faults`).set(bearer(owner)).send({ faults: list });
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

  /** Paid, deposit and unpaid (no address) orders → v1 with files → approved by the owner (APPROVE_ALL: unpaid rejected). */
  const approvedScenario = async () => {
    const sfx = randomUUID().slice(0, 6);
    const p = (await h.http().post('/products').set(bearer(owner)).send({ name: `Áo ${sfx}`, variants: [{ sku: `AO-${sfx}`, price: '500000', sellableQty: 10 }] })).body as { id: string };
    const live = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: socialId, title: `Live ${sfx}` })).body as { id: string }).id;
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
    await h.app.get(GenerateExportFiles).execute(actor(), versionId);
    await h.app.get(OpenApprovalRequest).execute(actor(), versionId);
    const hash = ((await h.http().get(`/export-versions/${versionId}`).set(bearer(owner))).body as { contentHash: string }).contentHash;
    const d = await h.http().post(`/export-versions/${versionId}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_ALL', contentHashSeen: hash });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    const items = d.body.items as { id: string; orderId: string; outcome: string; exportItemId: string }[];
    const by = (orderId: string) => items.find((i) => i.orderId === orderId)!;
    return { versionId, batchId: batch.id, paid: by(paid.id), deposit: by(deposit.id), unpaid: by(unpaid.id), depositOrder: deposit.id, decisionId: d.body.decision.id as string };
  };
  const simOrders = async (code: string) => (await admin.query('SELECT count(*)::int AS n FROM carrier_sim_orders WHERE client_order_code = $1', [code])).rows[0].n as number;

  it('APR-01 / COD-11: an item that is not approved (or does not exist) reaches the carrier zero times; the database refuses it too (DB-4)', async () => {
    const s = await approvedScenario();
    const before = calls();
    expect(await submit(s.unpaid.id)).toEqual({ outcome: 'REFUSED', reason: 'ITEM_NOT_APPROVED' });
    expect(await submit(randomUUID())).toEqual({ outcome: 'REFUSED', reason: 'NOT_FOUND' });
    expect(calls()).toEqual(before);
    await expect(
      admin.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, 'GHN', 'LSC-FORGED', 'REQUESTING', e.final_cod, true
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [s.unpaid.id, account.id],
      ),
    ).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/DB-4/) });
    expect((await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.submission_refused' AND entity_id = $2", [world.a.id, s.unpaid.id])).rowCount).toBe(1);
  });

  it('DB-6 the COD sent must be the frozen final_cod; APR-05 an approved item gets one waybill, a rerun changes nothing', async () => {
    const s = await approvedScenario();
    await expect(
      admin.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, 'GHN', 'LSC-WRONG-COD', 'REQUESTING', e.final_cod + 1, true
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [s.deposit.id, account.id],
      ),
    ).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/DB-6/) });
    const before = calls();
    const paid = await submit(s.paid.id);
    expect(paid).toMatchObject({ outcome: 'SUCCEEDED', codAccepted: '0', exceptionCode: null, alreadyDone: false }); // fully paid → COD 0
    const dep = await submit(s.deposit.id);
    expect(dep).toMatchObject({ outcome: 'SUCCEEDED', codAccepted: '300000' }); // deposit → remaining
    expect(calls().create - before.create).toBe(2);
    const again = await submit(s.paid.id);
    expect(again).toMatchObject({ outcome: 'SUCCEEDED', alreadyDone: true, waybill: (paid as { waybill: string }).waybill });
    expect(calls().create - before.create).toBe(2); // no second call, no second waybill
    const rows = (await admin.query('SELECT status, cod_sent::text, attempts, is_simulated FROM carrier_batch_results WHERE version_id = $1 ORDER BY created_at', [s.versionId])).rows;
    expect(rows).toEqual([
      { status: 'SUCCEEDED', cod_sent: '0', attempts: 1, is_simulated: true },
      { status: 'SUCCEEDED', cod_sent: '300000', attempts: 1, is_simulated: true },
    ]);
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'FAILED_RETRYABLE', waybill = NULL, cod_accepted = NULL WHERE version_id = $1", [s.versionId])).rejects.toMatchObject({ code: '23000' });
  });

  it('APR-02/03, COD-12: a payment verified after approval is caught before the call (layer 2) — zero calls, the decision is invalidated, and stays refused', async () => {
    const s = await approvedScenario();
    await pay(s.depositOrder, '100000', 'DEPOSIT'); // nobody has re-checked the version yet
    const before = calls();
    expect(await submit(s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
    expect(calls()).toEqual(before);
    const approval = (await h.http().get(`/export-versions/${s.versionId}/approval`).set(bearer(owner))).body as { decision: { effectiveState: string } };
    expect(approval.decision.effectiveState).toBe('INVALIDATED');
    expect(['APPROVAL_INVALIDATED', 'VERSION_NOT_CURRENT']).toContain(((await submit(s.paid.id)) as { reason: string }).reason);
    expect(calls()).toEqual(before);
    expect((await admin.query('SELECT count(*)::int AS n FROM carrier_batch_results WHERE version_id = $1', [s.versionId])).rows[0].n).toBe(0);
  });

  it('SHP-01 (changed by 11.B.8a, R-12) a lost answer is looked up, never resent: created-then-timeout → found; timeout-before-create → marked, ABSENT verified (E-1 … E-5) → retried once; lookup outage → still unknown', async () => {
    const s = await approvedScenario();
    await faults(['TIMEOUT_AFTER_CREATE']);
    const first = await submit(s.paid.id);
    expect(first).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'TIMEOUT' });
    const c0 = calls();
    const second = await submit(s.paid.id);
    expect(second).toMatchObject({ outcome: 'SUCCEEDED', codAccepted: '0' });
    expect([calls().create - c0.create, calls().lookup - c0.lookup]).toEqual([0, 1]);
    const code = (await admin.query('SELECT client_order_code FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0].client_order_code as string;
    expect(await simOrders(code)).toBe(1);

    await faults(['TIMEOUT_BEFORE_CREATE', 'LOOKUP_UNAVAILABLE']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'LOOKUP_UNAVAILABLE' }); // no blind resend
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' }); // the simulator's verified E-4 (Q2)
    const r12 = (await admin.query('SELECT uncertain_at, absence_verified_at FROM carrier_batch_results WHERE approval_item_id = $1', [s.deposit.id])).rows[0];
    expect(r12).toEqual({ uncertain_at: expect.any(Date), absence_verified_at: expect.any(Date) });
    const done = await submit(s.deposit.id);
    expect(done).toMatchObject({ outcome: 'SUCCEEDED', codAccepted: '300000' });
    expect((await admin.query('SELECT attempts FROM carrier_batch_results WHERE approval_item_id = $1', [s.deposit.id])).rows[0].attempts).toBe(2);
  });

  it('SHP-02 (changed by 11.B.8a, W-1) a 5xx is possibly accepted: UNKNOWN, marked, looked up (ABSENT verified) and only then resent; a rejection is final; SHP-03 a garbled answer is resolved by lookup; SHP-04 a COD mismatch is flagged and alerted', async () => {
    const s = await approvedScenario();
    await faults(['HTTP_5XX']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'HTTP_503' });
    const c5 = calls();
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' }); // a lookup, no send
    expect([calls().create - c5.create, calls().lookup - c5.lookup]).toEqual([0, 1]);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    await faults(['REJECT']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_FINAL', errorCode: 'SIM_REJECTED' });
    const before = calls();
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_FINAL', alreadyDone: true });
    expect(calls()).toEqual(before);

    const t = await approvedScenario();
    await faults(['MALFORMED', 'COD_MISMATCH']);
    expect(await submit(t.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'MALFORMED' });
    expect(await submit(t.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' }); // it had been created
    const mismatch = await submit(t.deposit.id);
    expect(mismatch).toMatchObject({ outcome: 'SUCCEEDED', codAccepted: '301000', exceptionCode: 'CARRIER_COD_MISMATCH' });
    expect((await admin.query("SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.cod_mismatch' AND payload->>'resultId' = $2", [world.a.id, (mismatch as { resultId: string }).resultId])).rowCount).toBe(1);
  });

  it('11.B.8a Y-1 / Z-1 / E-4: an ABSENT from an adapter without a verified declaration is not evidence: MANUAL_RECONCILIATION, never a resend; the check is audited with its criteria', async () => {
    const s = await approvedScenario();
    await faults(['TIMEOUT_BEFORE_CREATE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'TIMEOUT' });
    const adapter = sim();
    const declared = adapter.capabilities;
    Object.defineProperty(adapter, 'capabilities', { value: { ...declared, absenceProof: null }, configurable: true });
    try {
      const before = calls();
      expect(await submit(s.paid.id)).toMatchObject({ outcome: 'MANUAL_RECONCILIATION', errorCode: 'ABSENT_NOT_VERIFIED' });
      expect(calls().create).toBe(before.create);
      expect(await submit(s.paid.id)).toMatchObject({ outcome: 'MANUAL_RECONCILIATION', alreadyDone: true }); // nothing more, ever
    } finally {
      Object.defineProperty(adapter, 'capabilities', { value: declared, configurable: true });
    }
    const id = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0]!.id;
    const check = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.absence_checked' AND entity_id = $2", [world.a.id, id])).rows;
    expect(check).toEqual([{ data: expect.objectContaining({ outcome: 'ABSENT_NOT_VERIFIED', criteria: { e1: true, e2: true, e3: true, e4: false, e5: true } }) }]);
    expect((await admin.query('SELECT uncertain_at, absence_verified_at FROM carrier_batch_results WHERE id = $1', [id])).rows[0]).toEqual({ uncertain_at: expect.any(Date), absence_verified_at: null });
  });

  it('11.B.8a E-3 / E-4 / Y-2: an ABSENT after the carrier said it holds our code is no evidence; a declaration with a visibility delay is not accepted yet; a lookup that throws keeps UNKNOWN', async () => {
    const s = await approvedScenario();
    // The carrier already holds the code (as after a lost answer), so the send is refused as a duplicate.
    const code = clientOrderCode(world.a.id, s.paid.exportItemId);
    await admin.query("INSERT INTO carrier_sim_orders (tenant_id, shipping_account_id, client_order_code, waybill, cod_amount, draft_hash) VALUES ($1, $2, $3, $4, 0, repeat('0', 64))", [world.a.id, account.id, code, `SIMX${randomUUID().slice(0, 8)}`]);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'DUPLICATE_CLIENT_ORDER_CODE' });
    await admin.query('DELETE FROM carrier_sim_orders WHERE client_order_code = $1', [code]); // the lookup now answers ABSENT
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'MANUAL_RECONCILIATION', errorCode: 'ABSENT_NOT_VERIFIED' });
    const id = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0]!.id;
    expect((await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.absence_checked' AND entity_id = $2", [world.a.id, id])).rows[0].data.criteria).toMatchObject({ e3: false, e4: true });
    await expect(admin.query('UPDATE carrier_batch_results SET duplicate_code_seen_at = NULL WHERE id = $1', [id])).rejects.toMatchObject({ code: '23000' });

    // A verified declaration with a visibility delay: the time of the last send is not recorded yet (8b), so no ABSENT.
    await faults(['TIMEOUT_BEFORE_CREATE']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const adapter = sim();
    const declared = adapter.capabilities;
    const lookup = adapter.findByClientCode.bind(adapter);
    try {
      // Y-2: a lookup that throws is a lookup error: still UNKNOWN, nothing sent.
      Object.defineProperty(adapter, 'findByClientCode', { value: () => Promise.reject(new Error('socket hang up')), configurable: true });
      expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'LOOKUP_UNAVAILABLE' });
      Object.defineProperty(adapter, 'findByClientCode', { value: lookup, configurable: true });
      Object.defineProperty(adapter, 'capabilities', { value: { ...declared, absenceProof: { visibilityDelayMs: 60_000 } }, configurable: true });
      expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'MANUAL_RECONCILIATION', errorCode: 'ABSENT_NOT_VERIFIED' });
    } finally {
      Object.defineProperty(adapter, 'findByClientCode', { value: lookup, configurable: true });
      Object.defineProperty(adapter, 'capabilities', { value: declared, configurable: true });
    }
  });

  it('11.B.8a Q4: a second uncertain send after a verified ABSENT cannot record new evidence: its ABSENT goes to MANUAL_RECONCILIATION, never FAILED_FINAL or a third send', async () => {
    const s = await approvedScenario();
    await faults(['TIMEOUT_BEFORE_CREATE', 'TIMEOUT_BEFORE_CREATE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'TIMEOUT' }); // the resend, lost again
    const before = calls();
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'MANUAL_RECONCILIATION', errorCode: 'ABSENCE_ALREADY_RECORDED' });
    expect(calls().create).toBe(before.create);
  });

  const marks = async (approvalItemId: string) =>
    (await admin.query<{ id: string; attempts: number; status: string; uncertain_at: Date | null; absence_verified_at: Date | null; duplicate_code_seen_at: Date | null }>('SELECT id, attempts, status, uncertain_at, absence_verified_at, duplicate_code_seen_at FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows[0]!;

  it('ONE-11 (R-12) a final rejection on a retried row comes only after the lookup verified the absence of the first attempt; before that the row is only looked up and nothing is sent', async () => {
    const s = await approvedScenario();
    // The first send answers 5xx (it may have created the order): only a lookup follows; with the lookup down nothing is sent.
    await faults(['HTTP_5XX']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'HTTP_503' });
    await faults(['LOOKUP_UNAVAILABLE', 'REJECT']);
    const before = calls();
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'LOOKUP_UNAVAILABLE' });
    expect(calls().create).toBe(before.create); // the rejection is queued, but no send reaches it
    expect(await marks(s.paid.id)).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', attempts: 1, absence_verified_at: null });
    // The lookup verifies the absence (E-1 … E-5): FAILED_RETRYABLE, then the resend is rejected: final, with the evidence on the row.
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'FAILED_FINAL', errorCode: 'SIM_REJECTED' });
    const row = await marks(s.paid.id);
    expect(row).toMatchObject({ status: 'FAILED_FINAL', attempts: 2, uncertain_at: expect.any(Date), absence_verified_at: expect.any(Date) });
    const after = calls();
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'FAILED_FINAL', alreadyDone: true });
    expect(calls()).toEqual(after);
    expect(await simOrders(clientOrderCode(world.a.id, s.paid.exportItemId))).toBe(0); // never a carrier order
    // The database refuses the same end for a marked row without the verified absence.
    const t = await approvedScenario();
    await faults(['HTTP_5XX']);
    expect(await submit(t.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const id = (await marks(t.paid.id)).id;
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'FAILED_FINAL' WHERE id = $1", [id])).rejects.toMatchObject({ code: '23514', constraint: 'carrier_batch_results_r12_backstop' }); // the check constraint of R-12
  });

  it('ONE-14 (R-12) every uncertain outcome marks the row at its first attempt (a timeout, a 5xx, a garbled answer, a duplicate code, an expired lease) and the mark is never cleared', async () => {
    const s = await approvedScenario();
    // attempts = 1 is not proof of a certain failure: each of these is marked on the first attempt.
    await faults(['MALFORMED']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'MALFORMED' });
    expect(await marks(s.paid.id)).toMatchObject({ attempts: 1, uncertain_at: expect.any(Date), absence_verified_at: null });
    const code = clientOrderCode(world.a.id, s.deposit.exportItemId);
    await admin.query("INSERT INTO carrier_sim_orders (tenant_id, shipping_account_id, client_order_code, waybill, cod_amount, draft_hash) VALUES ($1, $2, $3, $4, 0, repeat('0', 64))", [world.a.id, account.id, code, `SIMX${randomUUID().slice(0, 8)}`]);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'DUPLICATE_CLIENT_ORDER_CODE' });
    expect(await marks(s.deposit.id)).toMatchObject({ attempts: 1, uncertain_at: expect.any(Date), duplicate_code_seen_at: expect.any(Date) });
    // Never cleared: the mark survives the lookup, the resend and the success, unchanged.
    const t = await approvedScenario();
    await faults(['TIMEOUT_BEFORE_CREATE']);
    expect(await submit(t.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const first = (await marks(t.paid.id)).uncertain_at!;
    expect(await submit(t.paid.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    expect((await marks(t.paid.id)).uncertain_at).toEqual(first);
    expect(await submit(t.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    expect(await marks(t.paid.id)).toMatchObject({ status: 'SUCCEEDED', attempts: 2, uncertain_at: first });
    await expect(admin.query('UPDATE carrier_batch_results SET uncertain_at = NULL WHERE approval_item_id = $1', [t.paid.id])).rejects.toMatchObject({ code: '23000', message: expect.stringContaining('uncertain_at is never cleared') });
    // A create call that throws (a network error) is uncertain too: marked at its first attempt.
    const u = await approvedScenario();
    const adapter = sim();
    const createOrder = adapter.createOrder.bind(adapter);
    try {
      Object.defineProperty(adapter, 'createOrder', { value: () => Promise.reject(new Error('socket hang up')), configurable: true });
      expect(await submit(u.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'NETWORK' });
    } finally {
      Object.defineProperty(adapter, 'createOrder', { value: createOrder, configurable: true });
    }
    expect(await marks(u.paid.id)).toMatchObject({ attempts: 1, uncertain_at: expect.any(Date), absence_verified_at: null });
  });

  it('11.B.8a R-12: a lease that expired while REQUESTING is an uncertain outcome: the row is marked and only looked up', async () => {
    const s = await approvedScenario();
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    // A crash after the REQUESTING commit: the row of the deposit item, written directly, with an expired lease.
    const id = (
      await admin.query<{ id: string }>(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, lease_until, is_simulated)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, a.carrier_code, $3, 'REQUESTING', e.final_cod, now() - interval '1 minute', true
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id JOIN shipping_accounts a ON a.id = $2 WHERE ai.id = $1 RETURNING id`,
        [s.deposit.id, account.id, `LSC-${world.a.id.replace(/-/g, '').slice(0, 8)}-${randomUUID().replace(/-/g, '').slice(0, 12)}`.toUpperCase()],
      )
    ).rows[0]!.id;
    const before = calls();
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    expect([calls().create - before.create, calls().lookup - before.lookup]).toEqual([0, 1]);
    expect((await admin.query('SELECT uncertain_at, absence_verified_at FROM carrier_batch_results WHERE id = $1', [id])).rows[0]).toEqual({ uncertain_at: expect.any(Date), absence_verified_at: expect.any(Date) });
  });

  it('ONE-18 (R-10 S1) while a submission holds its order, a refund, an order edit and a new payment on that order wait for the REQUESTING row; the money is not lost, the edit is then refused (LCK-06); no deadlock', async () => {
    const s = await approvedScenario();
    const order = s.depositOrder;
    const paid = (await admin.query<{ id: string }>("SELECT id FROM payment_transactions WHERE order_id = $1 AND status = 'VERIFIED' LIMIT 1", [order])).rows[0]!.id;
    const version = ((await h.http().get(`/orders/${order}`).set(bearer(owner))).body as { version: number }).version;
    const gate = h.app.get(SubmissionGate);
    const original = gate.lockOrderShared.bind(gate);
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let reached!: (pid: number) => void;
    const pid = new Promise<number>((r) => (reached = r));
    gate.lockOrderShared = async (tx, orderId) => {
      await original(tx, orderId);
      reached((await queryOne(tx, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid);
      await hold;
    };
    try {
      const submitting = submit(s.deposit.id);
      const holder = await pid;
      const refunding = h.http().post(`/payments/${paid}/refunds`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ amount: '10000', method: 'BANK_TRANSFER', occurredAt: new Date().toISOString(), reason: 'Thiếu size' }).then((r) => r);
      const editing = h.http().patch(`/orders/${order}`).set(bearer(owner)).set('If-Match', `"${version}"`).send({ notes: 'đổi trong lúc gửi' }).then((r) => r);
      const paying = h.http().post(`/orders/${order}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount: '20000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() }).then((r) => r);
      // A waiter queued behind another waiter is blocked by that one, so the waiters of the holder are followed transitively;
      // only backends that wait, directly or not, for the submission's transaction count.
      const deadline = Date.now() + 20_000;
      for (;;) {
        const n = (
          await admin.query<{ n: number }>(
            'WITH RECURSIVE w AS (SELECT pid FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid)) UNION SELECT a.pid FROM pg_stat_activity a JOIN w ON w.pid = ANY (pg_blocking_pids(a.pid))) SELECT count(*)::int AS n FROM w',
            [holder],
          )
        ).rows[0]!.n;
        if (n >= 3) break;
        if (Date.now() > deadline) throw new Error(`only ${n} waiters on the submission`);
        await new Promise((r) => setImmediate(r));
      }
      expect((await admin.query('SELECT count(*)::int AS n FROM payment_transactions WHERE order_id = $1', [order])).rows[0].n, 'neither the refund nor the new payment is written yet').toBe(1);
      expect((await admin.query('SELECT notes FROM orders WHERE id = $1', [order])).rows[0].notes ?? '').not.toContain('đổi trong lúc gửi');
      release();
      const [out, rf, edit, pay] = await Promise.all([submitting, refunding, editing, paying]);
      expect(out, JSON.stringify(out)).toMatchObject({ outcome: 'SUCCEEDED' });
      for (const r of [rf, pay]) expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
      expect([edit.status, (edit.body as { code: string }).code]).toEqual([409, 'ORDER_LOCKED_AFTER_SUBMISSION']);
    } finally {
      release();
      gate.lockOrderShared = original;
    }
    // The submission was computed before any of the three: the COD sent is the one that was approved.
    const sent = (await admin.query('SELECT cod_sent FROM carrier_batch_results WHERE approval_item_id = $1', [s.deposit.id])).rows[0].cod_sent;
    expect(String(sent)).toBe(String((await admin.query('SELECT final_cod FROM order_export_items WHERE id = $1', [s.deposit.exportItemId])).rows[0].final_cod));
  });

  it('ONE-18 (R-10 S1, statement import) an auto-verifying statement import locks the order before the payment row: it waits for a held order and holds no payment lock meanwhile', async () => {
    const proposed = await h.http().post('/policies/reconciliation/versions').set(bearer(await adminToken())).send({ value: { autoMatchExactReference: true, autoVerifyExactMatch: true }, reason: 'Theo quyết định của chủ shop' });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    expect((await h.http().post(`/policy-versions/${(proposed.body as { id: string }).id}/approve`).set(bearer(owner))).status).toBe(200);
    const sfx = randomBytes(3).toString('hex');
    const fin = { email: `fin.${sfx}@example.test`, password: `Pw-${randomBytes(9).toString('base64url')}`, displayName: `fin ${sfx}` } as const;
    const finId = await createUser(admin, fin);
    const finUser = { id: finId, ...fin, membershipId: await addMember(admin, { tenantId: world.a.id, userId: finId, roleCodes: ['order_staff', 'finance_reviewer'] }) };
    const finToken = (await login(h, finUser, world.a.slug)).accessToken;
    const customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Chị Ngọc' })).body as { id: string }).id;
    const product = (await h.http().post('/products').set(bearer(owner)).send({ name: `Áo ${sfx}`, variants: [{ sku: `AO-${sfx}`, price: '500000', sellableQty: 5 }] })).body as { variants: { id: string }[] };
    const order = ((await h.http().post('/orders').set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ customerId, items: [{ variantId: product.variants[0]!.id, quantity: 1 }] })).body as { id: string }).id;
    const rec = await h.http().post(`/orders/${order}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount: '70000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
    expect(rec.status, JSON.stringify(rec.body)).toBe(201);
    const txId = (rec.body as { transaction: { id: string } }).transaction.id;
    const vn = new Date(Date.now() + 7 * 3_600_000);
    const stamp = `${vn.getUTCDate()}/${vn.getUTCMonth() + 1}/${vn.getUTCFullYear()} ${String(vn.getUTCHours()).padStart(2, '0')}:${String(vn.getUTCMinutes()).padStart(2, '0')}`;
    // Another transaction holds the order row (what a submission does), then the import runs.
    const held = await admin.connect();
    try {
      await held.query('BEGIN');
      await held.query('SELECT 1 FROM orders WHERE id = $1 FOR SHARE', [order]);
      const holderPid = ((await held.query('SELECT pg_backend_pid() AS pid')).rows[0] as { pid: number }).pid;
      const importing = h.http().post('/reconciliation/statements').set(bearer(finToken)).set('Idempotency-Key', randomUUID()).send({ format: 'GENERIC_CSV', filename: 'sao-ke.csv', content: `date,amount,description,reference\n${stamp},70000,CK LSC ${orderRef(order)} NGOC,FT${randomUUID().slice(0, 10)}` }).then((r) => r);
      const deadline = Date.now() + 20_000;
      while (!(await admin.query('SELECT 1 FROM pg_locks l WHERE NOT l.granted AND $1 = ANY (pg_blocking_pids(l.pid))', [holderPid])).rowCount) {
        if (Date.now() > deadline) throw new Error('the import did not wait for the order');
        await new Promise((r) => setImmediate(r));
      }
      // The payment row is not locked by the waiting import: order first, then payment.
      const probe = await admin.connect();
      try {
        await probe.query('BEGIN');
        await expect(probe.query('SELECT 1 FROM payment_transactions WHERE id = $1 FOR UPDATE NOWAIT', [txId])).resolves.toBeDefined();
        await probe.query('ROLLBACK');
      } finally {
        probe.release();
      }
      await held.query('COMMIT');
      const imp = await importing;
      expect(imp.status, JSON.stringify(imp.body)).toBe(201);
      expect((imp.body as { items: { status: string }[] }).items[0]).toMatchObject({ status: 'CONFIRMED' });
    } finally {
      await held.query('ROLLBACK').catch(() => undefined);
      held.release();
    }
  });

  /** Auto-verifying statements (policy approved once) and a finance reviewer who imports them. */
  let finTokenCache: string | undefined;
  const autoVerifyImporter = async (): Promise<string> => {
    if (finTokenCache) return finTokenCache;
    const proposed = await h.http().post('/policies/reconciliation/versions').set(bearer(await adminToken())).send({ value: { autoMatchExactReference: true, autoVerifyExactMatch: true }, reason: 'Theo quyết định của chủ shop' });
    expect(proposed.status, JSON.stringify(proposed.body)).toBe(201);
    expect((await h.http().post(`/policy-versions/${(proposed.body as { id: string }).id}/approve`).set(bearer(owner))).status).toBe(200);
    const sfx = randomBytes(3).toString('hex');
    const fin = { email: `fin2.${sfx}@example.test`, password: `Pw-${randomBytes(9).toString('base64url')}`, displayName: `fin2 ${sfx}` } as const;
    const finId = await createUser(admin, fin);
    const finUser = { id: finId, ...fin, membershipId: await addMember(admin, { tenantId: world.a.id, userId: finId, roleCodes: ['order_staff', 'finance_reviewer'] }) };
    finTokenCache = (await login(h, finUser, world.a.slug)).accessToken;
    return finTokenCache;
  };
  const vnStamp = () => {
    const vn = new Date(Date.now() + 7 * 3_600_000);
    return `${vn.getUTCDate()}/${vn.getUTCMonth() + 1}/${vn.getUTCFullYear()} ${String(vn.getUTCHours()).padStart(2, '0')}:${String(vn.getUTCMinutes()).padStart(2, '0')}`;
  };
  const statementLine = (orderId: string, amount: string) => `${vnStamp()},${amount},CK LSC ${orderRef(orderId)} KHACH,FT${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const importStatement = (token: string, lines: string[]) =>
    h.http().post('/reconciliation/statements').set(bearer(token)).set('Idempotency-Key', randomUUID()).send({ format: 'GENERIC_CSV', filename: 'sao-ke.csv', content: `date,amount,description,reference\n${lines.join('\n')}` }).then((r) => r);
  const pendingPayment = async (orderId: string, amount: string) => {
    const r = await h.http().post(`/orders/${orderId}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount, method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return (r.body as { transaction: { id: string } }).transaction.id;
  };

  it('ONE-18 (R-10 S1, statement import against a real submission) an auto-verifying import of a line for an order that a submission holds waits for it, holds no payment lock meanwhile, and both finish: the submission is refused STALE_ITEM with zero carrier calls, the line verifies the payment', async () => {
    const finToken = await autoVerifyImporter();
    const s = await approvedScenario();
    const txId = await pendingPayment(s.depositOrder, '70000'); // pending after the approval: the item is stale for the submission
    const gate = h.app.get(SubmissionGate);
    const original = gate.lockOrderShared.bind(gate);
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let reached!: (pid: number) => void;
    const pid = new Promise<number>((r) => (reached = r));
    gate.lockOrderShared = async (tx, orderId) => {
      await original(tx, orderId);
      reached((await queryOne(tx, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid);
      await hold;
    };
    const before = calls();
    try {
      const submitting = submit(s.deposit.id);
      const holder = await pid;
      const importing = importStatement(finToken, [statementLine(s.depositOrder, '70000')]);
      const deadline = Date.now() + 20_000;
      while (!(await admin.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [holder])).rowCount) {
        if (Date.now() > deadline) throw new Error('the import did not wait for the submission');
        await new Promise((r) => setImmediate(r));
      }
      const probe = await admin.connect();
      try {
        await probe.query('BEGIN');
        await expect(probe.query('SELECT 1 FROM payment_transactions WHERE id = $1 FOR UPDATE NOWAIT', [txId])).resolves.toBeDefined();
        await probe.query('ROLLBACK');
      } finally {
        probe.release();
      }
      expect((await admin.query('SELECT status FROM payment_transactions WHERE id = $1', [txId])).rows[0].status).toBe('PENDING');
      release();
      const [out, imp] = await Promise.all([submitting, importing]);
      expect(out).toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
      expect(imp.status, JSON.stringify(imp.body)).toBe(201);
      expect((imp.body as { items: { status: string }[] }).items[0]).toMatchObject({ status: 'CONFIRMED' });
    } finally {
      release();
      gate.lockOrderShared = original;
    }
    expect(calls()).toEqual(before);
    expect((await admin.query('SELECT status FROM payment_transactions WHERE id = $1', [txId])).rows[0].status).toBe('VERIFIED');
  });

  it('ONE-18 (R-10, two imports) two auto-verifying statements naming the same two orders in opposite line order, run together five times: no deadlock, both answer, each payment is verified once and no payment is created twice; the same with different transfers for the same orders', async () => {
    const finToken = await autoVerifyImporter();
    const customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Anh Hùng' })).body as { id: string }).id;
    const sfx = randomBytes(3).toString('hex');
    const product = (await h.http().post('/products').set(bearer(owner)).send({ name: `Quần ${sfx}`, variants: [{ sku: `QN-${sfx}`, price: '400000', sellableQty: 50 }] })).body as { variants: { id: string }[] };
    const newOrder = async () => ((await h.http().post('/orders').set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ customerId, items: [{ variantId: product.variants[0]!.id, quantity: 1 }] })).body as { id: string }).id;
    for (let round = 0; round < 5; round++) {
      const a = await newOrder();
      const b = await newOrder();
      const ta = await pendingPayment(a, '50000');
      const tb = await pendingPayment(b, '60000');
      // The same two bank transfers (same references) in both statements, in opposite order.
      const la = statementLine(a, '50000');
      const lb = statementLine(b, '60000');
      const [one, two] = await Promise.all([importStatement(finToken, [la, lb]), importStatement(finToken, [lb, la])]);
      for (const r of [one, two]) expect(r.status, `round ${round}: ${JSON.stringify(r.body)}`).toBeLessThan(300);
      const rows = (await admin.query<{ id: string; status: string }>('SELECT id, status FROM payment_transactions WHERE order_id = ANY ($1::uuid[]) ORDER BY id', [[a, b]])).rows;
      expect(rows.map((r) => r.status), `round ${round}`).toEqual(['VERIFIED', 'VERIFIED']);
      expect(rows.map((r) => r.id).sort()).toEqual([ta, tb].sort());
      // Different transfers for the same two orders, in opposite order: no shared line key, so only the order locks can collide.
      const [three, four] = await Promise.all([
        importStatement(finToken, [statementLine(a, '11000'), statementLine(b, '12000')]),
        importStatement(finToken, [statementLine(b, '13000'), statementLine(a, '14000')]),
      ]);
      for (const r of [three, four]) expect(r.status, `round ${round}, distinct transfers: ${JSON.stringify(r.body)}`).toBeLessThan(300);
      expect((await admin.query('SELECT count(*)::int AS n FROM payment_transactions WHERE order_id = ANY ($1::uuid[])', [[a, b]])).rows[0].n, `round ${round}`).toBe(6);
    }
  });

  // The import locks the orders of its matches before it touches any payment (`ImportBankStatement.match`), also for a line that
  // names no order; the payment is not touched while the import waits. This test guards that.
  it('ONE-18 (R-10, amount and time) a line without an order reference waits for its candidate order before it touches the payment: a writer holding the order and then asking for the payment does not deadlock with the import', async () => {
    const finToken = await autoVerifyImporter();
    const customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Cô Lan' })).body as { id: string }).id;
    const sfx = randomBytes(3).toString('hex');
    const product = (await h.http().post('/products').set(bearer(owner)).send({ name: `Váy ${sfx}`, variants: [{ sku: `VY-${sfx}`, price: '400000', sellableQty: 5 }] })).body as { variants: { id: string }[] };
    const order = ((await h.http().post('/orders').set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ customerId, items: [{ variantId: product.variants[0]!.id, quantity: 1 }] })).body as { id: string }).id;
    const amount = String(70_007 + Math.floor(Math.random() * 9_000)); // an amount no other open payment has
    const txId = await pendingPayment(order, amount);
    const line = `${vnStamp()},${amount},CK chuyen khoan khong ghi ma,FT${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    // A payment writer: it holds the order, and asks for the payment only once the import is waiting.
    const writer = await admin.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [order]);
      const writerPid = ((await writer.query('SELECT pg_backend_pid() AS pid')).rows[0] as { pid: number }).pid;
      const importing = importStatement(finToken, [line]);
      const deadline = Date.now() + 20_000;
      while (!(await admin.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [writerPid])).rowCount) {
        if (Date.now() > deadline) throw new Error('the import did not wait for the order');
        await new Promise((r) => setImmediate(r));
      }
      await writer.query("SET LOCAL lock_timeout = '5s'");
      await expect(writer.query('SELECT 1 FROM payment_transactions WHERE id = $1 FOR UPDATE', [txId])).resolves.toBeDefined(); // no key share of the import is in the way
      await writer.query('COMMIT');
      const imp = await importing;
      expect(imp.status, JSON.stringify(imp.body)).toBe(201);
      expect((imp.body as { items: { status: string; matchRule: string | null; transactionId: string | null }[] }).items[0]).toMatchObject({ status: 'PROPOSED', matchRule: 'AMOUNT_TIME', transactionId: txId });
    } finally {
      await writer.query('ROLLBACK').catch(() => undefined);
      writer.release();
    }
  });

  const closedAudits = async (resultId: string) => (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.retry_closed_stale' AND entity_id = $2", [world.a.id, resultId])).rows;
  const liveRows = async (orderId: string) => (await admin.query("SELECT count(*)::int AS n FROM carrier_batch_results WHERE order_id = $1 AND status <> 'FAILED_FINAL'", [orderId])).rows[0].n as number;

  it('ONE-13 (R-10, O-08) a payment verified after a retryable end refuses the retry STALE_ITEM: no second carrier order, and the row (absence verified, no later send) is closed FAILED_FINAL STALE_AFTER_FAILURE, audited once, the order is free', async () => {
    const s = await approvedScenario();
    await faults(['HTTP_5XX']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    await pay(s.depositOrder, '30000', 'DEPOSIT'); // the COD of the order changes after the REQUESTING row
    const id = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.deposit.id])).rows[0]!.id;
    const before = calls();
    expect(await submit(s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
    expect(calls()).toEqual(before);
    expect((await admin.query('SELECT status, last_error_code FROM carrier_batch_results WHERE id = $1', [id])).rows).toEqual([{ status: 'FAILED_FINAL', last_error_code: 'STALE_AFTER_FAILURE' }]);
    expect(await liveRows(s.depositOrder)).toBe(0);
    expect(await closedAudits(id)).toEqual([{ data: expect.objectContaining({ reason: 'STALE_ITEM', basis: 'ABSENCE_VERIFIED_NO_LATER_SEND', approvalItemId: s.deposit.id }) }]);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_FINAL', alreadyDone: true }); // a second retry changes nothing
    expect(calls()).toEqual(before);
    expect(await closedAudits(id)).toHaveLength(1);
  });

  it('ONE-13 / O-08 after the recheck marked the version STALE the retry is refused APPROVAL_INVALIDATED (the common case) and the row is closed the same way; a row whose send after its verification may have reached the carrier is not closed', async () => {
    const s = await approvedScenario();
    await faults(['HTTP_5XX']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    const id = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.deposit.id])).rows[0]!.id;

    // A send after the verification (made here by moving last_sent_at): the evidence no longer covers the row, it stays live.
    await admin.query("UPDATE carrier_batch_results SET last_sent_at = absence_verified_at + interval '1 minute' WHERE id = $1", [id]);
    await pay(s.depositOrder, '30000', 'DEPOSIT');
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.depositOrder }, 'payment verified');
    const before = calls();
    const refused = await submit(s.deposit.id);
    expect(refused).toMatchObject({ outcome: 'REFUSED' });
    expect(refused).toEqual({ outcome: 'REFUSED', reason: 'APPROVAL_INVALIDATED' });
    expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [id])).rows[0].status).toBe('FAILED_RETRYABLE');
    expect(await closedAudits(id)).toHaveLength(0);

    // The evidence covers the row again (no send after the verification): the same refusal now closes it.
    await admin.query("UPDATE carrier_batch_results SET last_sent_at = absence_verified_at - interval '1 minute' WHERE id = $1", [id]);
    expect(await submit(s.deposit.id)).toEqual(refused);
    expect(calls()).toEqual(before);
    expect((await admin.query('SELECT status, last_error_code FROM carrier_batch_results WHERE id = $1', [id])).rows).toEqual([{ status: 'FAILED_FINAL', last_error_code: 'STALE_AFTER_FAILURE' }]);
    expect(await liveRows(s.depositOrder)).toBe(0);
    expect(await closedAudits(id)).toEqual([{ data: expect.objectContaining({ reason: (refused as { reason: string }).reason }) }]);
  });

  it('ONE-13 / O-08 pre-send failures (W-1): a row that only ever failed before reaching the carrier is closed (NEVER_UNCERTAIN); a verified row whose later send failed pre-send is closed too (ABSENCE_VERIFIED_LATER_SEND_PRE_SEND)', async () => {
    const adapter = sim();
    const declared = adapter.capabilities;
    Object.defineProperty(adapter, 'capabilities', { value: { ...declared, preSendErrors: ['HTTP_503'] }, configurable: true });
    try {
      const s = await approvedScenario();
      // Never uncertain: the only send failed with a declared pre-send error.
      await faults(['HTTP_5XX']);
      expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'HTTP_503' });
      const a = (await admin.query('SELECT id, uncertain_at FROM carrier_batch_results WHERE approval_item_id = $1', [s.deposit.id])).rows[0];
      expect(a.uncertain_at).toBeNull();
      await pay(s.depositOrder, '30000', 'DEPOSIT');
      const before = calls();
      expect(await submit(s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
      expect(calls()).toEqual(before);
      expect((await admin.query('SELECT status, last_error_code FROM carrier_batch_results WHERE id = $1', [a.id])).rows).toEqual([{ status: 'FAILED_FINAL', last_error_code: 'STALE_AFTER_FAILURE' }]);
      expect(await closedAudits(a.id)).toEqual([{ data: expect.objectContaining({ basis: 'NEVER_UNCERTAIN' }) }]);

      // Verified absent, then resent, and that send failed pre-send: closed.
      const t2 = await approvedScenario();
      await faults(['TIMEOUT_BEFORE_CREATE']);
      expect(await submit(t2.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
      expect(await submit(t2.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
      h.clock.advance(60_000); // the test clock is fixed: the resend must come after the verification
      await faults(['HTTP_5XX']);
      expect(await submit(t2.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'HTTP_503' }); // the resend, failed before the carrier
      const b = (await admin.query('SELECT id, last_sent_at > absence_verified_at AS later FROM carrier_batch_results WHERE approval_item_id = $1', [t2.deposit.id])).rows[0];
      expect(b.later).toBe(true);
      await pay(t2.depositOrder, '30000', 'DEPOSIT');
      expect(await submit(t2.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
      expect(await closedAudits(b.id)).toEqual([{ data: expect.objectContaining({ basis: 'ABSENCE_VERIFIED_LATER_SEND_PRE_SEND' }) }]);
      expect(await liveRows(t2.depositOrder)).toBe(0);
    } finally {
      Object.defineProperty(adapter, 'capabilities', { value: declared, configurable: true });
    }
  });

  it('ONE-13 / O-08 an OPEN hold decides first: the retry is refused ORDER_HOLD_OPEN (in the window) or APPROVAL_INVALIDATED (after the recheck) and the failed row is not closed', async () => {
    const s = await approvedScenario();
    await faults(['HTTP_5XX']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    const id = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.deposit.id])).rows[0]!.id;
    const reported = await h.http().post(`/orders/${s.depositOrder}/hold-reports`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'GHN', waybill: `GHN-LATE-${randomUUID().slice(0, 6)}`, reason: 'khách báo có vận đơn khác' });
    expect(reported.status, JSON.stringify(reported.body)).toBe(201);
    await pay(s.depositOrder, '30000', 'DEPOSIT');
    const before = calls();
    expect(await submit(s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'ORDER_HOLD_OPEN' });
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.depositOrder }, 'payment verified');
    expect(await submit(s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'APPROVAL_INVALIDATED' });
    expect(calls()).toEqual(before);
    expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [id])).rows[0].status).toBe('FAILED_RETRYABLE');
    expect(await closedAudits(id)).toHaveLength(0);
  });

  it('ONE-13 / O-08 after the closure the order is free: the regenerated version is approved and its item for the same order reaches the carrier once', async () => {
    const s = await approvedScenario();
    await faults(['HTTP_5XX']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    await pay(s.depositOrder, '30000', 'DEPOSIT');
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.depositOrder }, 'payment verified');
    expect(await submit(s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'APPROVAL_INVALIDATED' });
    expect(await liveRows(s.depositOrder)).toBe(0);
    // The version regenerated while the row was live listed the order as already submitted (ALREADY_SUBMITTED); the closure rechecks
    // it after the commit, so a fresh version exists without any manual step.
    expect(await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.depositOrder }, 'nothing left to change')).toEqual({ stale: 0, regenerated: 0 });

    const v3 = ((await admin.query('SELECT current_version_id FROM order_export_batches WHERE id = $1', [s.batchId])).rows[0].current_version_id) as string;
    expect(v3).not.toBe(s.versionId); // v2 was regenerated while the row was live, v3 after the closure
    await h.app.get(GenerateExportFiles).execute(actor(), v3);
    await h.app.get(OpenApprovalRequest).execute(actor(), v3);
    const hash = ((await h.http().get(`/export-versions/${v3}`).set(bearer(owner))).body as { contentHash: string }).contentHash;
    const d = await h.http().post(`/export-versions/${v3}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_ALL', contentHashSeen: hash });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    const item = (d.body.items as { id: string; orderId: string; outcome: string }[]).find((i) => i.orderId === s.depositOrder)!;
    expect(item.outcome).toBe('APPROVED');
    const before = calls();
    expect(await submit(item.id)).toMatchObject({ outcome: 'SUCCEEDED', codAccepted: '270000' }); // 500 000 − 200 000 − 30 000
    expect(calls().create - before.create).toBe(1);
    expect(await liveRows(s.depositOrder)).toBe(1);
  });

  it('ONE-13 (R-10, O-07) a payment verified while the carrier call is in flight: the row ends SUCCEEDED with the COD sent, exactly one carrier order, and the post-submission check opens one exception on the row', async () => {
    const s = await approvedScenario();
    const adapter = sim();
    const original = adapter.createOrder.bind(adapter);
    let paidDuringCall = false;
    // The REQUESTING row is committed before the call, so the payment (FOR UPDATE on the order) is not blocked any more.
    const wrapped: typeof adapter.createOrder = async (ctx, draft) => {
      await pay(s.depositOrder, '30000', 'DEPOSIT');
      paidDuringCall = true;
      return original(ctx, draft);
    };
    Object.defineProperty(adapter, 'createOrder', { value: wrapped, configurable: true, writable: true });
    const before = calls();
    try {
      expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'SUCCEEDED', codAccepted: '300000' });
    } finally {
      Reflect.deleteProperty(adapter, 'createOrder'); // back to the class method
    }
    expect(paidDuringCall).toBe(true);
    expect(calls().create - before.create).toBe(1);
    const row = (await admin.query<{ id: string; status: string; cod_sent: string }>('SELECT id, status, cod_sent FROM carrier_batch_results WHERE approval_item_id = $1', [s.deposit.id])).rows[0]!;
    expect(row).toMatchObject({ status: 'SUCCEEDED', cod_sent: '300000' });
    expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.depositOrder)).toEqual({ opened: 1 });
    const ex = (await admin.query('SELECT result_id, kind, status FROM carrier_result_exceptions WHERE order_id = $1', [s.depositOrder])).rows;
    expect(ex).toEqual([{ result_id: row.id, kind: 'POST_SUBMISSION_FINANCIAL_CHANGE', status: 'OPEN' }]);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'SUCCEEDED', alreadyDone: true }); // never a second carrier order
    expect(calls().create - before.create).toBe(1);
  });

  it('O-08 C-4 db:preflight-o08 counts a legacy FAILED_RETRYABLE row (no uncertain marker, created before migration 0048) as blocking, reads only, and stops counting it once the row is no longer such a row', async () => {
    const url = inject('adminUrl');
    const o1 = async () => (await preflightO08(url)).checks.find((c) => c.id === 'O1')!.count;
    const s = await approvedScenario();
    await faults(['HTTP_5XX']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    const id = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.deposit.id])).rows[0]!.id;
    const before = await o1();
    // A row as the old rules wrote it: no marker, created before migration 0046 (made here by a superuser with the triggers off).
    const force = async (sql: string) => {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query("SET LOCAL session_replication_role = 'replica'");
        await c.query(sql, [id]);
        await c.query('COMMIT');
      } finally {
        c.release();
      }
    };
    await force("UPDATE carrier_batch_results SET uncertain_at = NULL, absence_verified_at = NULL, created_at = '2000-01-01' WHERE id = $1");
    try {
      const r = await preflightO08(url);
      expect(r.checks.find((c) => c.id === 'O1')!.count).toBe(before + 1);
      expect(r.passes).toBe(false);
      expect(r.checks.map((c) => [c.id, c.blocking])).toEqual([['O1', true], ['O2', false]]);
      // The cutoff is migration 0048 (the application writes the marker only since its grant), not 0046 (the columns). A disposable
      // database applies every migration in one transaction, so no row can be dated between the two here; the query is checked instead.
      expect(PREFLIGHT_O08_CHECKS.find((x) => x.id === 'O1')!.sql).toContain("'0048_r12_marker_grant.sql'");
    } finally {
      await force("UPDATE carrier_batch_results SET uncertain_at = now(), absence_verified_at = now(), created_at = now() WHERE id = $1");
    }
    expect(await o1()).toBe(before);
    expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [id])).rows[0].status).toBe('FAILED_RETRYABLE'); // read only: nothing else changed
  });

  it('every submission step is audited and the chain verifies', async () => {
    const acts = (await admin.query("SELECT DISTINCT action FROM audit_logs WHERE tenant_id = $1 AND action LIKE 'shipping.submission%' ORDER BY 1", [world.a.id])).rows.map((r) => r.action);
    expect(acts).toEqual(['shipping.submission_refused', 'shipping.submission_requested', 'shipping.submission_result']);
    expect((await admin.query('SELECT * FROM audit_verify_chain($1)', [world.a.id])).rows[0].ok).toBe(true);
  });

  it('ONE-22 / 11.B.8 E-1, E-2, E-5: an uncertain row is never looked up through another account; the verified ABSENT is audited with the row\'s own account, carrier and client code; the code is built from one export item and is unique per shop', async () => {
    const s = await approvedScenario();
    await faults(['TIMEOUT_BEFORE_CREATE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });

    // E-1: another account of the same carrier is refused before any call; the row is untouched. (This creates a second GHN account in the shared world; this is the last test of the file.)
    const other = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHN', displayName: 'GHN khác', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
    const otherSim = h.app.get(CarrierAdapters).for(other) as SimulatedCarrier;
    const mine = calls();
    const theirs = { ...otherSim.calls };
    expect(await h.app.get(SubmitApprovedItem).execute(actor(), { approvalItemId: s.paid.id, shippingAccountId: other.id })).toEqual({ outcome: 'REFUSED', reason: 'SHIPPING_ACCOUNT_MISMATCH' });
    expect(calls()).toEqual(mine);
    expect({ ...otherSim.calls }).toEqual(theirs);
    const row = (await admin.query('SELECT id, status, absence_verified_at, shipping_account_id, client_order_code FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0];
    expect(row).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', absence_verified_at: null, shipping_account_id: account.id });

    // E-1, E-2, E-5 on the verified ABSENT of the row's own account: the audit names the account, the carrier and the exact code of the row.
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    const check = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.absence_checked' AND entity_id = $2", [world.a.id, row.id])).rows;
    expect(check).toHaveLength(1);
    expect(check[0].data).toMatchObject({ outcome: 'ABSENT_VERIFIED', criteria: { e1: true, e2: true, e3: true, e4: true, e5: true }, shippingAccountId: account.id, carrier: 'GHN', clientOrderCode: row.client_order_code });
    expect(row.client_order_code).toBe(clientOrderCode(world.a.id, s.paid.exportItemId));

    // E-5: one code per export item (stable), and the database refuses a second row with a code already used in the shop.
    expect(clientOrderCode(world.a.id, s.paid.exportItemId)).not.toBe(clientOrderCode(world.a.id, s.deposit.exportItemId));
    await expect(
      admin.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, 'GHN', $3, 'REQUESTING', e.final_cod, true
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [s.deposit.id, account.id, row.client_order_code],
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: expect.stringContaining('client_order_code') });
  });

  // ------------------------------------------------------------------------------------ step 13.F

  it('ONE-51 no evidence of absence: an answer that is neither found nor absent keeps the row UNKNOWN, and another account is not even asked; nothing is sent', async () => {
    const s = await approvedScenario();
    await faults(['TIMEOUT_BEFORE_CREATE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const adapter = sim();
    const before = calls();
    try {
      for (const answer of [{ kind: 'UNAVAILABLE' }, { kind: 'AMBIGUOUS' }, {}]) {
        Object.defineProperty(adapter, 'findByClientCode', { value: () => Promise.resolve(answer), configurable: true });
        expect(await submit(s.paid.id), JSON.stringify(answer)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'LOOKUP_UNAVAILABLE' });
      }
    } finally {
      Reflect.deleteProperty(adapter, 'findByClientCode'); // the method of the class shows again
    }
    const other = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHN', displayName: `GHN ${randomUUID().slice(0, 6)}`, simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
    const theirs = h.app.get(CarrierAdapters).for(other) as SimulatedCarrier;
    const asked = { ...theirs.calls };
    expect(await h.app.get(SubmitApprovedItem).execute(actor(), { approvalItemId: s.paid.id, shippingAccountId: other.id })).toEqual({ outcome: 'REFUSED', reason: 'SHIPPING_ACCOUNT_MISMATCH' });
    expect(theirs.calls).toEqual(asked);
    expect(calls()).toEqual(before);
    const row = await marks(s.paid.id);
    expect(row).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', attempts: 1, absence_verified_at: null });
    expect((await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.absence_checked' AND entity_id = $2", [world.a.id, row.id])).rowCount).toBe(0);
  });

  it('ONE-53 before a final failure the lookup follows the same rules: any number of failed lookups keeps UNKNOWN with a next slot and the order locked; only a verified ABSENT opens the way', async () => {
    const s = await approvedScenario();
    await faults(['HTTP_5XX', ...Array<string>(6).fill('LOOKUP_UNAVAILABLE')]);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'HTTP_503' });
    const before = calls();
    for (let n = 1; n <= 6; n++) expect(await submit(s.deposit.id), `lookup ${n}`).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'LOOKUP_UNAVAILABLE' });
    expect([calls().create - before.create, calls().lookup - before.lookup]).toEqual([0, 6]);
    const { id } = await marks(s.deposit.id);
    expect((await admin.query('SELECT attempts, lookups_since_send, next_lookup_at, absence_verified_at FROM carrier_batch_results WHERE id = $1', [id])).rows[0]).toEqual({ attempts: 1, lookups_since_send: 6, next_lookup_at: expect.any(Date), absence_verified_at: null });
    expect(await liveRows(s.depositOrder)).toBe(1);
    // The count is no evidence for the database either.
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'FAILED_FINAL' WHERE id = $1", [id])).rejects.toMatchObject({ constraint: 'carrier_batch_results_r12_backstop' });
    // An ABSENT that meets E-1 … E-5: now, and only now, a rejected sending is final and frees the order.
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED' });
    await faults(['REJECT']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_FINAL', errorCode: 'SIM_REJECTED' });
    expect(await liveRows(s.depositOrder)).toBe(0);
  });

  it('ONE-54 / ONE-57 a listed pre-send error may be sent again; once a later sending is uncertain the row is only looked up, whatever the list says', async () => {
    const adapter = sim();
    const declared = adapter.capabilities;
    Object.defineProperty(adapter, 'capabilities', { value: { ...declared, preSendErrors: ['HTTP_503'] }, configurable: true }); // no real adapter declares one
    try {
      const s = await approvedScenario();
      await faults(['HTTP_5XX', 'TIMEOUT_BEFORE_CREATE', 'LOOKUP_UNAVAILABLE', 'LOOKUP_UNAVAILABLE']);
      expect(await submit(s.paid.id)).toMatchObject({ outcome: 'FAILED_RETRYABLE', errorCode: 'HTTP_503' });
      expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'TIMEOUT' });
      const before = calls();
      for (let n = 0; n < 2; n++) expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'LOOKUP_UNAVAILABLE' });
      expect([calls().create - before.create, calls().lookup - before.lookup]).toEqual([0, 2]);
    } finally {
      Object.defineProperty(adapter, 'capabilities', { value: declared, configurable: true });
    }
  });

  it('ONE-55 every sending and every lookup of one item carries the same code, its own; the code of a row cannot change, and no second row can have it', async () => {
    const s = await approvedScenario();
    const adapter = sim();
    const used: string[] = [];
    const [create, find] = [adapter.createOrder.bind(adapter), adapter.findByClientCode.bind(adapter)];
    Object.defineProperty(adapter, 'createOrder', { value: (ctx: Parameters<typeof create>[0], draft: Parameters<typeof create>[1]) => (used.push(draft.clientOrderCode), create(ctx, draft)), configurable: true });
    Object.defineProperty(adapter, 'findByClientCode', { value: (ctx: Parameters<typeof find>[0], code: string) => (used.push(code), find(ctx, code)), configurable: true });
    try {
      await faults(['TIMEOUT_BEFORE_CREATE']);
      for (const outcome of ['UNKNOWN_NEEDS_RECONCILIATION', 'FAILED_RETRYABLE', 'SUCCEEDED']) expect(await submit(s.paid.id)).toMatchObject({ outcome }); // sent, looked up, sent again
      expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    } finally {
      for (const m of ['createOrder', 'findByClientCode']) Reflect.deleteProperty(adapter, m);
    }
    const [own, others] = [clientOrderCode(world.a.id, s.paid.exportItemId), clientOrderCode(world.a.id, s.deposit.exportItemId)];
    expect(own).not.toBe(others);
    expect(used).toEqual([own, own, own, others]);
    expect((await admin.query('SELECT client_order_code AS c FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows).toEqual([{ c: own }]);
    await expect(admin.query("UPDATE carrier_batch_results SET client_order_code = client_order_code || 'X' WHERE approval_item_id = $1", [s.paid.id])).rejects.toMatchObject({ code: '23000' });
    const t = await approvedScenario();
    await expect(
      admin.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, 'GHN', $3, 'REQUESTING', e.final_cod, true
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [t.paid.id, account.id, own],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });
});
