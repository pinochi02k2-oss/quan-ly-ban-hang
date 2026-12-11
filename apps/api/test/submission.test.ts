import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { CreateBatchForRun } from '../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { clientOrderCode } from '../src/modules/shipping/domain/carrier';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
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

  it('every submission step is audited and the chain verifies', async () => {
    const acts = (await admin.query("SELECT DISTINCT action FROM audit_logs WHERE tenant_id = $1 AND action LIKE 'shipping.submission%' ORDER BY 1", [world.a.id])).rows.map((r) => r.action);
    expect(acts).toEqual(['shipping.submission_refused', 'shipping.submission_requested', 'shipping.submission_result']);
    expect((await admin.query('SELECT * FROM audit_verify_chain($1)', [world.a.id])).rows[0].ok).toBe(true);
  });
});
