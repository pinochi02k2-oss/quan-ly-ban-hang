import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { TransactionRunner } from '../src/shared/application/transaction';
import { execute } from '../src/shared/infrastructure/db/sql';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/**
 * Phase 11 step 11.B.9a (ADR-016 §3.5 R-13 MR2, O-13, X-6, W-2; amendment of 2026-12-07 A-5; founder decisions 11.B.9
 * Q1–Q7; migration 0050): the database of ResolveCarrierOutcome. Rows are written directly here; the use case is 9b.
 * Database side of ONE-15, ONE-24, ONE-49, ONE-58 (placeholder never ABSENT).
 */
describe('reconciliation requests and resolutions: the database (11.B.9a)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rsl');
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

  const scenario = () => approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  const sim = () => h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
  const faults = (list: string[]) => h.http().post(`/shipping-accounts/${account.id}/simulator/faults`).set(bearer(owner)).send({ faults: list });
  const submit = (approvalItemId: string) => h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId, shippingAccountId: account.id });
  /** A row in MANUAL_RECONCILIATION: a lost answer, then an ABSENT from an adapter without a verified declaration. */
  const manualRow = async (approvalItemId: string) => {
    await faults(['TIMEOUT_BEFORE_CREATE']);
    expect(await submit(approvalItemId)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const adapter = sim();
    const declared = adapter.capabilities;
    Object.defineProperty(adapter, 'capabilities', { value: { ...declared, absenceProof: null }, configurable: true });
    try {
      expect(await submit(approvalItemId)).toMatchObject({ outcome: 'MANUAL_RECONCILIATION' });
    } finally {
      Object.defineProperty(adapter, 'capabilities', { value: declared, configurable: true });
    }
    return (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows[0]!.id;
  };
  const requests = async (resultId: string) => (await admin.query('SELECT id, requested_by, reason, status FROM carrier_reconciliation_requests WHERE result_id = $1 ORDER BY created_at', [resultId])).rows;
  /** Runs `sql` as `actor` (app.user_id), committed; returns the error instead of throwing. */
  const asUser = async (actor: string, sql: string, params: unknown[]): Promise<{ ok: true; rows: Record<string, unknown>[] } | { ok: false; message: string; code?: string }> => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [world.a.id, actor]);
      const r = await c.query(sql, params);
      await c.query('COMMIT');
      return { ok: true, rows: r.rows };
    } catch (e) {
      await c.query('ROLLBACK');
      const err = e as { message: string; code?: string };
      return { ok: false, message: err.message, code: err.code };
    } finally {
      c.release();
    }
  };
  const idOf = (r: Awaited<ReturnType<typeof asUser>>): string => {
    if (!r.ok) throw new Error(r.message);
    return String(r.rows[0]!.id);
  };
  const evidence = async () => {
    const sha = randomBytes(32).toString('hex');
    const key = `t/${world.a.id}/carrier-resolutions/${sha}.pdf`;
    await admin.query("INSERT INTO stored_files (tenant_id, storage_key, content, sha256, byte_size) VALUES ($1, $2, '\\x25504446'::bytea, $3, 4)", [world.a.id, key, sha]);
    return { key, sha };
  };
  const resolve = async (actor: string, p: { resultId: string; requestId: string; outcome: 'FOUND' | 'CONFIRMED_ABSENT'; waybill?: string | null; cod?: string | null }) => {
    const e = await evidence();
    return asUser(
      actor,
      `INSERT INTO carrier_result_resolutions (tenant_id, result_id, request_id, outcome, waybill, cod_accepted, reason, evidence_storage_key, evidence_sha256, resolved_by, step_up_step)
       VALUES ($1, $2, $3, $4, $5, $6::numeric, 'đã xác minh trên cổng hãng', $7, $8, $9, 1) RETURNING id`,
      [world.a.id, p.resultId, p.requestId, p.outcome, p.waybill ?? null, p.cod ?? null, e.key, e.sha, actor],
    );
  };

  it('Q6 a row entering MANUAL_RECONCILIATION gets one system request (no requester), audited; never a second open one', async () => {
    const s = await scenario();
    const id = await manualRow(s.paid.id);
    expect(await requests(id)).toEqual([{ id: expect.any(String), requested_by: null, reason: 'ABSENT_NOT_VERIFIED', status: 'OPEN' }]);
    const audit = (await admin.query("SELECT actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.reconciliation_requested' AND entity_id = $2", [world.a.id, id])).rows;
    expect(audit).toEqual([{ actor_user_id: null, data: { by: 'SYSTEM', reason: 'ABSENT_NOT_VERIFIED' } }]);
    // A second open request (by a person, as themselves) is refused by the one-open index.
    expect(await asUser(world.a.staff.id, "INSERT INTO carrier_reconciliation_requests (tenant_id, result_id, requested_by, reason) VALUES ($1, $2, $3, 'lại')", [world.a.id, id, world.a.staff.id])).toMatchObject({ ok: false, code: '23505' });
    // Nobody opens an anonymous request later: without a requester, only in the transaction of the row's move.
    expect(await asUser(world.a.staff.id, "INSERT INTO carrier_reconciliation_requests (tenant_id, result_id, requested_by, reason) VALUES ($1, $2, NULL, 'lại')", [world.a.id, id])).toMatchObject({ ok: false, message: expect.stringMatching(/only by the system/) });
    // Nor in another person's name.
    expect(await asUser(world.a.staff.id, "INSERT INTO carrier_reconciliation_requests (tenant_id, result_id, requested_by, reason) VALUES ($1, $2, $3, 'lại')", [world.a.id, id, world.a.admin.id])).toMatchObject({ ok: false, message: expect.stringMatching(/acting user/) });
  });

  it('ONE-15 (database) a row leaves MANUAL_RECONCILIATION only with a matching resolution; resolution_id is set once', async () => {
    const s = await scenario();
    const id = await manualRow(s.paid.id);
    const requestId = (await requests(id))[0]!.id as string;
    const waybill = `GHN${randomBytes(5).toString('hex').toUpperCase()}`;
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = $2, cod_accepted = cod_sent WHERE id = $1", [id, waybill])).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/ResolveCarrierOutcome/) });
    const cod = (await admin.query<{ c: string }>('SELECT cod_sent::text AS c FROM carrier_batch_results WHERE id = $1', [id])).rows[0]!.c;
    const r = await resolve(world.a.admin.id, { resultId: id, requestId, outcome: 'FOUND', waybill, cod });
    expect(r).toMatchObject({ ok: true });
    const resolutionId = idOf(r);
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = 'OTHER', cod_accepted = cod_sent, resolution_id = $2 WHERE id = $1", [id, resolutionId])).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/does not match/) });
    await admin.query("UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = $2, cod_accepted = cod_sent, resolution_id = $3 WHERE id = $1", [id, waybill, resolutionId]);
    await expect(admin.query('UPDATE carrier_batch_results SET resolution_id = NULL WHERE id = $1', [id])).rejects.toMatchObject({ code: '23000' });
    // The request is resolved once, by the acting user who wrote its resolution; then final.
    const close = (actor: string, resolvedBy: string) =>
      asUser(actor, "UPDATE carrier_reconciliation_requests SET status = 'RESOLVED', resolved_at = now(), resolved_by = $2, resolution_id = $3 WHERE id = $1", [requestId, resolvedBy, resolutionId]);
    expect(await close(world.a.staff.id, world.a.admin.id)).toMatchObject({ ok: false, message: expect.stringMatching(/acting user who wrote/) });
    expect(await close(world.a.staff.id, world.a.staff.id)).toMatchObject({ ok: false, message: expect.stringMatching(/acting user who wrote/) });
    expect(await close(world.a.admin.id, world.a.admin.id)).toMatchObject({ ok: true });
    await expect(admin.query("UPDATE carrier_reconciliation_requests SET reason = 'khác' WHERE id = $1", [requestId])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query('UPDATE carrier_reconciliation_requests SET resolved_by = $2 WHERE id = $1', [requestId, world.a.owner.id])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query('DELETE FROM carrier_reconciliation_requests WHERE id = $1', [requestId])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query("UPDATE carrier_result_resolutions SET reason = 'khác' WHERE id = $1", [resolutionId])).rejects.toThrow(/append-only/);
    await expect(admin.query('DELETE FROM carrier_result_resolutions WHERE id = $1', [resolutionId])).rejects.toThrow(/append-only/);
  });

  it('ONE-24 (database) the resolver is the acting user and is neither the requester, the row’s creator, nor a dispatch requester; ONE-49 only manual rows', async () => {
    const s = await scenario();
    // A dispatch by the owner: the owner requested it, so the owner may never resolve its rows.
    await faults(['TIMEOUT_BEFORE_CREATE']);
    const d = await h.http().post(`/export-versions/${s.versionId}/dispatch`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: account.id });
    expect(d.status, JSON.stringify(d.body)).toBe(202);
    const { ProcessDispatchItem } = await import('../src/modules/shipping/application/dispatch');
    const jobs = (await admin.query<{ payload: { dispatchItemId: string } }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.submit_item' AND payload->>'dispatchId' = $2", [world.a.id, d.body.dispatchId])).rows;
    for (const j of jobs) await h.app.get(ProcessDispatchItem).execute(world.a.id, j.payload.dispatchItemId);
    const unknown = (await admin.query<{ id: string; approval_item_id: string }>("SELECT id, approval_item_id FROM carrier_batch_results WHERE version_id = $1 AND status = 'UNKNOWN_NEEDS_RECONCILIATION'", [s.versionId])).rows[0]!;
    // ONE-49: no request for an UNKNOWN row, so no resolution of it either (X-6).
    expect(await asUser(world.a.staff.id, "INSERT INTO carrier_reconciliation_requests (tenant_id, result_id, requested_by, reason) VALUES ($1, $2, $3, 'xem')", [world.a.id, unknown.id, world.a.staff.id])).toMatchObject({
      ok: false,
      message: expect.stringMatching(/X-6/),
    });
    // Make it manual (a lookup without a verified declaration): the system opens its request.
    const adapter = sim();
    const declared = adapter.capabilities;
    Object.defineProperty(adapter, 'capabilities', { value: { ...declared, absenceProof: null }, configurable: true });
    try {
      expect(await submit(unknown.approval_item_id)).toMatchObject({ outcome: 'MANUAL_RECONCILIATION' });
    } finally {
      Object.defineProperty(adapter, 'capabilities', { value: declared, configurable: true });
    }
    const [systemRequest] = await requests(unknown.id);
    expect(systemRequest).toMatchObject({ requested_by: null, status: 'OPEN' });
    const userRequest = systemRequest!.id as string;
    const found = { resultId: unknown.id, requestId: userRequest, outcome: 'FOUND' as const, waybill: 'GHNX2', cod: '0' };
    // The owner requested the dispatch, and its job wrote the row as the owner too: refused (creator first, then the
    // dispatch requester rule, which this flow cannot isolate since both are the same person).
    expect(await resolve(world.a.owner.id, found)).toMatchObject({ ok: false, message: expect.stringMatching(/creator|dispatch/) });
    const e = await evidence();
    expect(
      await asUser(
        world.a.admin.id,
        `INSERT INTO carrier_result_resolutions (tenant_id, result_id, request_id, outcome, waybill, cod_accepted, reason, evidence_storage_key, evidence_sha256, resolved_by, step_up_step)
         VALUES ($1, $2, $3, 'FOUND', 'GHNX3', 0, 'x', $4, $5, $6, 1)`,
        [world.a.id, unknown.id, userRequest, e.key, e.sha, world.a.owner.id],
      ),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/acting user/) });
    expect(await resolve(world.a.admin.id, found)).toMatchObject({ ok: true }); // someone independent
  });

  it('ONE-24 (database) a requester of any dispatch containing the item may not resolve it, also when someone else wrote the row', async () => {
    const s = await scenario();
    const id = await manualRow(s.paid.id); // written by the system (created_by NULL)
    const requestId = (await requests(id))[0]!.id as string;
    // A dispatch of this item requested by the admin (a later round, for instance).
    const dispatchId = (
      await admin.query<{ id: string }>(
        `INSERT INTO carrier_dispatches (tenant_id, version_id, decision_id, shipping_account_id, kind, item_count, requested_by)
         SELECT ai.tenant_id, ai.version_id, ai.decision_id, $2, 'RETRY_FAILED', 1, $3 FROM approval_items ai WHERE ai.id = $1 RETURNING id`,
        [s.paid.id, account.id, world.a.admin.id],
      )
    ).rows[0]!.id;
    await admin.query('INSERT INTO carrier_dispatch_items (tenant_id, dispatch_id, approval_item_id) VALUES ($1, $2, $3)', [world.a.id, dispatchId, s.paid.id]);
    expect(await resolve(world.a.admin.id, { resultId: id, requestId, outcome: 'CONFIRMED_ABSENT' })).toMatchObject({ ok: false, message: expect.stringMatching(/dispatch/) });
    expect(await resolve(world.a.staff.id, { resultId: id, requestId, outcome: 'CONFIRMED_ABSENT' })).toMatchObject({ ok: true }); // an API row may be ABSENT (9b requires the evidence of Q3)
  });

  it('as the application role (lsc_app): no change to a request’s facts, no other column of a carrier row; CONFIRMED_ABSENT needs absence_verified_at', async () => {
    const s = await scenario();
    const id = await manualRow(s.paid.id);
    const requestId = (await requests(id))[0]!.id as string;
    const asApp = (userId: string, sql: string, params: unknown[]) => h.app.get(TransactionRunner).inTenant({ tenantId: world.a.id, userId }, (t) => execute(t, sql, params));
    await expect(asApp(world.a.admin.id, "UPDATE carrier_reconciliation_requests SET reason = 'khác' WHERE id = $1", [requestId])).rejects.toMatchObject({ code: '42501' });
    await expect(asApp(world.a.admin.id, 'UPDATE carrier_reconciliation_requests SET requested_by = $2 WHERE id = $1', [requestId, world.a.staff.id])).rejects.toMatchObject({ code: '42501' });
    await expect(asApp(world.a.admin.id, 'DELETE FROM carrier_reconciliation_requests WHERE id = $1', [requestId])).rejects.toMatchObject({ code: '42501' });
    // CONFIRMED_ABSENT of an API row: the move to FAILED_FINAL must carry absence_verified_at (ADR-016 §3.5).
    const r = await resolve(world.a.admin.id, { resultId: id, requestId, outcome: 'CONFIRMED_ABSENT' });
    expect(r).toMatchObject({ ok: true });
    const resolutionId = idOf(r);
    await expect(asApp(world.a.admin.id, "UPDATE carrier_batch_results SET status = 'FAILED_FINAL', resolution_id = $2 WHERE id = $1", [id, resolutionId])).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/does not match/) });
    await asApp(world.a.admin.id, "UPDATE carrier_batch_results SET status = 'FAILED_FINAL', resolution_id = $2, absence_verified_at = now() WHERE id = $1", [id, resolutionId]);
    expect((await admin.query('SELECT status, absence_verified_at FROM carrier_batch_results WHERE id = $1', [id])).rows[0]).toEqual({ status: 'FAILED_FINAL', absence_verified_at: expect.any(Date) });
  });

  it('W-2 a File B placeholder is never recorded ABSENT; it leaves MANUAL_SUBMITTING with a FOUND resolution', async () => {
    const s = await scenario();
    // A FILE_B version and a placeholder written directly (the File B start is tested in file-b-start.test.ts).
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.user_id', $1, true)", [world.a.staff.id]);
      await c.query("UPDATE order_export_versions SET submission_channel = 'FILE_B' WHERE id = $1", [s.versionId]);
      await c.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, carrier_code, client_order_code, status, cod_sent, source, is_simulated, created_by, uncertain_at)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, 'GHN', $2, 'MANUAL_SUBMITTING', e.final_cod, 'MANUAL_IMPORT', true, $3, now()
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [s.paid.id, `LSC-FB-${randomUUID().slice(0, 8)}`, world.a.staff.id],
      );
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const id = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0]!.id;
    const requestId = idOf(await asUser(world.a.owner.id, "INSERT INTO carrier_reconciliation_requests (tenant_id, result_id, requested_by, reason) VALUES ($1, $2, $3, 'không có trong file') RETURNING id", [world.a.id, id, world.a.owner.id]));
    expect(await resolve(world.a.admin.id, { resultId: id, requestId, outcome: 'CONFIRMED_ABSENT' })).toMatchObject({ ok: false, message: expect.stringMatching(/W-2/) });
    expect(await resolve(world.a.owner.id, { resultId: id, requestId, outcome: 'FOUND', waybill: 'GHNY0', cod: '0' })).toMatchObject({ ok: false, message: expect.stringMatching(/requester/) }); // the request's requester
    expect(await resolve(world.a.staff.id, { resultId: id, requestId, outcome: 'FOUND', waybill: 'GHNY1', cod: '0' })).toMatchObject({ ok: false, message: expect.stringMatching(/creator/) }); // the File B starter
    const cod = (await admin.query<{ c: string }>('SELECT cod_sent::text AS c FROM carrier_batch_results WHERE id = $1', [id])).rows[0]!.c;
    const r = await resolve(world.a.admin.id, { resultId: id, requestId, outcome: 'FOUND', waybill: 'GHNY2', cod });
    expect(r).toMatchObject({ ok: true });
    await admin.query("UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = 'GHNY2', cod_accepted = cod_sent, resolution_id = $2 WHERE id = $1", [id, idOf(r)]);
    expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [id])).rows[0].status).toBe('SUCCEEDED');
  });
});
