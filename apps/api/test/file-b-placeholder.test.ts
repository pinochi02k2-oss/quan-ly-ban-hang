import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/**
 * Phase 11 step 11.B.6a (ADR-016 §3.3 O-11, V-1, W-2; R-12 marker; §3.4 O-41, O-43, O-45; migration 0046): the database
 * foundation of the File B start. Rows are written directly here; the start itself is 11.B.6b.
 * Database side of ONE-21 (a placeholder counts in the per-order index), ONE-14 (R-12 backstop and marker), ONE-35,
 * ONE-36, ONE-45 (the starter backstop).
 */
describe('File B placeholder rows and the starter backstop (11.B.6a)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'fbp');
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
  /** Runs `sql` with `actor` as the acting user (app.user_id), committed; the error is returned, not thrown. */
  const asUser = async (actor: string | null, sql: string, params: unknown[]): Promise<{ ok: true } | { ok: false; message: string; code?: string; constraint?: string }> => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [world.a.id, actor ?? '']);
      await c.query(sql, params);
      await c.query('COMMIT');
      return { ok: true };
    } catch (e) {
      await c.query('ROLLBACK');
      const err = e as { message: string; code?: string; constraint?: string };
      return { ok: false, message: err.message, code: err.code, constraint: err.constraint };
    } finally {
      c.release();
    }
  };
  const setFileB = (versionId: string, actor: string | null) => asUser(actor, "UPDATE order_export_versions SET submission_channel = 'FILE_B' WHERE id = $1", [versionId]);
  const placeholder = (approvalItemId: string, actor: string | null, over: { createdBy?: string | null; source?: string; uncertain?: boolean } = {}) =>
    asUser(
      actor,
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, source, is_simulated, created_by, uncertain_at)
       SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, CASE WHEN $3 = 'API' THEN $5::uuid END, 'GHN', $2, 'MANUAL_SUBMITTING', e.final_cod, $3, true, $4, CASE WHEN $6 THEN now() END
         FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
      [approvalItemId, `LSC-FB-${randomUUID().slice(0, 8)}`, over.source ?? 'MANUAL_IMPORT', over.createdBy === undefined ? actor : over.createdBy, account.id, over.uncertain ?? true],
    );
  const row = async (approvalItemId: string) => (await admin.query('SELECT id, status, source, uncertain_at, created_by FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows[0];

  it('a placeholder: MANUAL_SUBMITTING, MANUAL_IMPORT, marked uncertain, created by the acting user in a FILE_B version; it counts in the per-order index (ONE-21, database side)', async () => {
    const s = await scenario();
    const staffId = world.a.staff.id;
    expect(await placeholder(s.paid.id, staffId)).toMatchObject({ ok: false, message: expect.stringMatching(/only to a FILE_B version/) }); // channel still NULL
    expect(await setFileB(s.versionId, staffId)).toEqual({ ok: true });
    expect(await placeholder(s.paid.id, staffId, { uncertain: false })).toMatchObject({ ok: false, constraint: 'carrier_batch_results_placeholder_marked' });
    expect(await placeholder(s.paid.id, staffId, { source: 'API' })).toMatchObject({ ok: false });
    expect(await placeholder(s.paid.id, staffId, { createdBy: world.a.admin.id })).toMatchObject({ ok: false, message: expect.stringMatching(/acting user as created_by/) });
    expect(await placeholder(s.paid.id, staffId)).toEqual({ ok: true });
    expect(await row(s.paid.id)).toMatchObject({ status: 'MANUAL_SUBMITTING', source: 'MANUAL_IMPORT', created_by: staffId, uncertain_at: expect.any(Date) });
    // A second batch of the same livestream: an API row of the same order is refused by the index of 0041.
    const sim = h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
    const before = { ...sim.calls };
    // The API path on the placeholder's own item reports it and calls nothing.
    expect(await h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId: s.paid.id, shippingAccountId: account.id })).toMatchObject({ outcome: 'MANUAL_SUBMITTING', alreadyDone: true });
    expect(sim.calls).toEqual(before);
    const live = await admin.query("SELECT count(*)::int AS n FROM carrier_batch_results WHERE order_id = $1 AND status <> 'FAILED_FINAL'", [s.orders.paid]);
    expect(live.rows[0].n).toBe(1);
    await expect(
      admin.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, 'GHN', $3, 'REQUESTING', e.final_cod, true
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [s.deposit.id, account.id, `LSC-API-${randomUUID().slice(0, 8)}`],
      ),
    ).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/R-13/) }); // FILE_B version: no API row at all
  });

  it('a placeholder leaves MANUAL_SUBMITTING only for SUCCEEDED; never FAILED_FINAL, never back; uncertain_at is never cleared (V-1, W-2, R-12)', async () => {
    const s = await scenario();
    await setFileB(s.versionId, world.a.staff.id);
    expect(await placeholder(s.paid.id, world.a.staff.id)).toEqual({ ok: true });
    const id = (await row(s.paid.id)).id as string;
    for (const status of ['FAILED_FINAL', 'MANUAL_RECONCILIATION', 'FAILED_RETRYABLE', 'UNKNOWN_NEEDS_RECONCILIATION']) {
      await expect(admin.query(`UPDATE carrier_batch_results SET status = '${status}' WHERE id = $1`, [id]), status).rejects.toMatchObject({ code: expect.stringMatching(/^23/) });
    }
    await expect(admin.query('UPDATE carrier_batch_results SET uncertain_at = NULL WHERE id = $1', [id])).rejects.toMatchObject({ code: expect.stringMatching(/^23/) });
    const waybill = `VTP${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    // Since 0047 (11.B.7) only an import of the same version moves a placeholder out (completed_import_id).
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = $2, cod_accepted = cod_sent WHERE id = $1", [id, waybill])).rejects.toMatchObject({ code: '23000' });
    const sha = randomUUID().replace(/-/g, '').padEnd(64, '0');
    const key = `t/${world.a.id}/carrier-results/${s.versionId}/${sha}.csv`;
    await admin.query("INSERT INTO stored_files (tenant_id, storage_key, content, sha256, byte_size) VALUES ($1, $2, '\\x61'::bytea, $3, 1)", [world.a.id, key, sha]);
    const importId = (
      await admin.query<{ id: string }>(
        "INSERT INTO carrier_result_imports (tenant_id, version_id, carrier_code, format, filename, file_sha256, storage_key, row_count, matched_count, review_count, uploaded_by) VALUES ($1, $2, 'GHN', 'GENERIC_CSV', 'kq.csv', $3, $4, 1, 1, 0, $5) RETURNING id",
        [world.a.id, s.versionId, sha, key, world.a.staff.id],
      )
    ).rows[0]!.id;
    await admin.query("INSERT INTO carrier_result_import_rows (tenant_id, import_id, line_no, order_ref, waybill, outcome, approval_item_id, result_id) VALUES ($1, $2, 2, 'REF', $3, 'MATCHED', $4, $5)", [world.a.id, importId, waybill, s.paid.id, id]);
    // 0047: the import must hold a MATCHED line for this row with the same waybill.
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = 'OTHER', cod_accepted = cod_sent, completed_import_id = $2 WHERE id = $1", [id, importId])).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/MATCHED line/) });
    await admin.query("UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = $2, cod_accepted = cod_sent, completed_import_id = $3 WHERE id = $1", [id, waybill, importId]);
    expect((await row(s.paid.id)).status).toBe('SUCCEEDED');
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'MANUAL_SUBMITTING', waybill = NULL, cod_accepted = NULL WHERE id = $1", [id])).rejects.toMatchObject({ code: expect.stringMatching(/^23/) });
  });

  it('ONE-14 (database side) a row marked uncertain reaches FAILED_FINAL only with absence_verified_at; the marker is never cleared', async () => {
    const s = await scenario();
    const insert = (approvalItemId: string, code: string) =>
      admin.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated, uncertain_at)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, 'GHN', $3, 'REQUESTING', e.final_cod, true, now()
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1 RETURNING id`,
        [approvalItemId, account.id, code],
      );
    const id = (await insert(s.paid.id, `LSC-U-${randomUUID().slice(0, 8)}`)).rows[0].id as string;
    await admin.query("UPDATE carrier_batch_results SET status = 'UNKNOWN_NEEDS_RECONCILIATION' WHERE id = $1", [id]);
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'FAILED_FINAL' WHERE id = $1", [id])).rejects.toMatchObject({ constraint: 'carrier_batch_results_r12_backstop' });
    await expect(admin.query('UPDATE carrier_batch_results SET uncertain_at = now() + interval \'1 hour\' WHERE id = $1', [id])).rejects.toMatchObject({ code: '23000' });
    await admin.query("UPDATE carrier_batch_results SET status = 'FAILED_FINAL', absence_verified_at = now() WHERE id = $1", [id]);
    expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [id])).rows[0].status).toBe('FAILED_FINAL');
    await expect(admin.query('UPDATE carrier_batch_results SET absence_verified_at = NULL WHERE id = $1', [id])).rejects.toMatchObject({ code: expect.stringMatching(/^23/) });
  });

  it('ONE-35 / ONE-36 / ONE-45 the starter backstop: no FILE_B channel and no placeholder by the version creator or by anyone who decided on any version of the batch', async () => {
    const s = await scenario(); // the owner approved v1
    expect(await setFileB(s.versionId, world.a.owner.id)).toMatchObject({ ok: false, message: expect.stringMatching(/O-45/) });
    expect(await setFileB(s.versionId, null)).toMatchObject({ ok: false, message: expect.stringMatching(/not known/) });
    expect(await setFileB(s.versionId, world.a.staff.id)).toEqual({ ok: true });
    expect(await placeholder(s.paid.id, world.a.owner.id)).toMatchObject({ ok: false, message: expect.stringMatching(/O-45/) });
    // The creator rule and the whole-batch rule, on the function itself (ONE-35, ONE-45): a decision on v1 still
    // refuses its decider for v2 of the same batch.
    const v2 = (
      await admin.query<{ id: string }>(
        "INSERT INTO order_export_versions (tenant_id, batch_id, version_no, content_hash, calc_version, order_count, order_ids, generated_by) SELECT tenant_id, batch_id, 99, repeat('b', 64), 'FIN-1', 0, '{}', $2 FROM order_export_versions WHERE id = $1 RETURNING id",
        [s.versionId, world.a.staff.id],
      )
    ).rows[0]!.id;
    const refusal = async (version: string, actor: string) => (await admin.query<{ r: string | null }>('SELECT file_b_starter_refusal($1, $2, $3) AS r', [world.a.id, version, actor])).rows[0]!.r;
    expect(await refusal(v2, world.a.staff.id)).toMatch(/O-41/); // the creator of v2
    expect(await refusal(v2, world.a.owner.id)).toMatch(/O-45/); // decided on v1 of the same batch
    expect(await refusal(s.versionId, world.a.staff.id)).toBeNull();
  });
});
