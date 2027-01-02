import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { R13_SWITCHED_ON, R13Switch } from '../src/modules/exports/application/r13-switch';
import type { ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/**
 * Phase 11 step 11.B.4 (ADR-016 §3.4 "Channel", R-13 MP1/MP2, O-30, PC-5, O-44/O-45; migration 0044): the submission
 * channel of an export version, the R-13 switch and the immutable decision history.
 * TRN-02, TRN-06, ONE-16 (the API half: the File B start that sets FILE_B is 11.B.6).
 * The channel rules are exercised with the switch turned on for one test through the `R13Switch` provider (founder
 * decision 11.B.4 Q2); that is not switching R-13 on (the constant stays false, TRN-06).
 */
describe('submission channel and the R-13 switch (11.B.4: TRN-02, TRN-06, ONE-16)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'chn');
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
  const dispatch = (versionId: string) => h.http().post(`/export-versions/${versionId}/dispatch`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: account.id });
  const retry = (versionId: string) => h.http().post(`/export-versions/${versionId}/dispatch/retry-failed`).set(bearer(owner)).set('Idempotency-Key', randomUUID());
  const importCsv = (versionId: string, csv: string) =>
    h.http().post(`/export-versions/${versionId}/carrier-results/import`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'VTP', filename: 'kq.csv', csv });
  const version = async (id: string) => (await admin.query<{ status: string; submission_channel: string | null }>('SELECT status, submission_channel FROM order_export_versions WHERE id = $1', [id])).rows[0]!;
  const refOf = async (versionId: string, orderId: string) => (await admin.query<{ order_ref: string }>('SELECT order_ref FROM order_export_items WHERE version_id = $1 AND order_id = $2', [versionId, orderId])).rows[0]!.order_ref;
  const waybill = () => `VTP${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  /**
   * Sets FILE_B directly (the File B start is 11.B.6b). Since 0046 the channel FILE_B needs an acting user who neither
   * created the version nor decided on its batch (O-41, O-45): the staff member, who never decided.
   */
  const setFileB = async (id: string) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.user_id', $1, true)", [world.a.staff.id]);
      await c.query("UPDATE order_export_versions SET submission_channel = 'FILE_B' WHERE id = $1", [id]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
  };
  /** Runs `work` with the R-13 switch on for this test only, and always turns it back off. */
  const withR13 = async (work: () => Promise<void>) => {
    const sw = h.app.get(R13Switch);
    sw.on = true;
    try {
      await work();
    } finally {
      sw.on = false;
    }
  };

  it('TRN-06 R-13 is switched off by a code constant; it may only be turned on once every gate test of docs/TEST_STRATEGY.md is ✅', () => {
    // The provider starts from the constant; the gate check below decides whether the constant may be true.
    expect(h.app.get(R13Switch).on).toBe(R13_SWITCHED_ON);
    // The gate list of PC-5 (ADR-016, amendment of 2026-12-11): ONE-01 … ONE-30, every STP row and every ROL row except
    // the eight rows of the two X-1 roles, which are the acceptance of those roles and not a condition of switching R-13
    // on. The check runs whatever the constant says, and it fails a commit that turns the switch on while any gate row
    // is not ✅.
    const doc = readFileSync(path.join(__dirname, '../../../docs/TEST_STRATEGY.md'), 'utf8');
    const rows = [...doc.matchAll(/^\| (ONE-\d{2}|ROL-\d{2}|STP-\d{2}) \|.*\| ([^|]*) \|$/gm)].map((m) => ({ id: m[1]!, status: m[2]!.trim() }));
    const X1_ROWS_OUT_OF_GATE = ['ROL-30', 'ROL-31', 'ROL-32', 'ROL-33', 'ROL-34', 'ROL-37', 'ROL-38', 'ROL-39'];
    const scoped = rows.filter((r) => r.id.startsWith('ROL-') || r.id.startsWith('STP-') || Number(r.id.slice(4)) <= 30);
    // Exactly these eight rows are left out; any other narrowing needs its own decision and edits this list.
    expect(scoped.filter((r) => X1_ROWS_OUT_OF_GATE.includes(r.id)).map((r) => r.id)).toEqual(X1_ROWS_OUT_OF_GATE);
    const gate = scoped.filter((r) => !X1_ROWS_OUT_OF_GATE.includes(r.id));
    expect(gate.length).toBeGreaterThanOrEqual(71);
    const open = gate.filter((r) => !r.status.startsWith('✅')).map((r) => r.id);
    if (R13_SWITCHED_ON) expect(open, 'gate tests not yet ✅').toEqual([]);
    // With the switch off nothing more is required. Since 2026-12-18 every gate row is ✅ (several with limits), but a
    // met gate does not turn the switch on: that is the founder's decision (FOUNDER_DECISIONS_NON_CODE D1).
  });

  it('TRN-02 with R-13 off, a dispatch and an import change no version channel, and the transition import still works', async () => {
    const s = await scenario();
    const d = await dispatch(s.versionId);
    expect(d.status, JSON.stringify(d.body)).toBe(202);
    expect((await version(s.versionId)).submission_channel).toBeNull();
    const t = await scenario();
    const r = await importCsv(t.versionId, `Ma don hang,Ma van don\n${await refOf(t.versionId, t.orders.paid)},${waybill()}`);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await version(t.versionId)).submission_channel).toBeNull();
    expect((await h.http().get(`/export-versions/${t.versionId}`).set(bearer(owner))).body.submissionChannel).toBeNull();
  });

  it('ONE-16 with R-13 on: the first API dispatch sets API; an API version refuses a result import; a version with imported rows or FILE_B refuses API dispatch', async () => {
    await withR13(async () => {
      const s = await scenario();
      expect((await dispatch(s.versionId)).status).toBe(202);
      expect(await version(s.versionId)).toMatchObject({ status: 'SUBMITTING', submission_channel: 'API' });
      const imp = await importCsv(s.versionId, `Ma don hang,Ma van don\n${await refOf(s.versionId, s.orders.paid)},${waybill()}`);
      // Since 11.B.7 (founder decision Q1) the channel is checked first while R-13 is on: an API version is refused for its
      // channel, whatever its status (it was VERSION_NOT_IMPORTABLE for this SUBMITTING version before).
      expect([imp.status, imp.body.code]).toEqual([409, 'VERSION_CHANNEL_API']);
      await admin.query("UPDATE order_export_versions SET status = 'PARTIALLY_SUBMITTED' WHERE id = $1", [s.versionId]);
      const imp2 = await importCsv(s.versionId, `Ma don hang,Ma van don\n${await refOf(s.versionId, s.orders.paid)},${waybill()}`);
      expect([imp2.status, imp2.body.code]).toEqual([409, 'VERSION_CHANNEL_API']);

      // A version that received portal results while its channel was NULL (before the switch: since 11.B.7 Q1 an import
      // into a NULL-channel version is refused while R-13 is on): an API dispatch would mix the channels.
      const t = await scenario();
      h.app.get(R13Switch).on = false;
      try {
        expect((await importCsv(t.versionId, `Ma don hang,Ma van don\n${await refOf(t.versionId, t.orders.paid)},${waybill()}`)).status).toBe(201);
      } finally {
        h.app.get(R13Switch).on = true;
      }
      expect((await version(t.versionId)).status).toBe('PARTIALLY_SUBMITTED');
      const mixed = await retry(t.versionId);
      expect([mixed.status, mixed.body.code]).toEqual([409, 'VERSION_CHANNEL_FILE_B']);
      expect(await version(t.versionId)).toEqual({ status: 'PARTIALLY_SUBMITTED', submission_channel: null }); // rolled back

      // A FILE_B version (set directly: the File B start is 11.B.6) refuses an API dispatch.
      const u = await scenario();
      await setFileB(u.versionId);
      const before = await version(u.versionId);
      const refused = await dispatch(u.versionId);
      expect([refused.status, refused.body.code]).toEqual([409, 'VERSION_CHANNEL_FILE_B']);
      expect(await version(u.versionId)).toEqual(before); // the move to SUBMITTING was rolled back
    });
    expect(h.app.get(R13Switch).on).toBe(false);
  });

  it('the database: a channel is set once and never changes, a version is born without one, rows match the channel, a mixed version gets none', async () => {
    const s = await scenario();
    await admin.query("UPDATE order_export_versions SET submission_channel = 'API' WHERE id = $1", [s.versionId]);
    await expect(admin.query("UPDATE order_export_versions SET submission_channel = 'FILE_B' WHERE id = $1", [s.versionId])).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/never changes/) });
    await expect(admin.query('UPDATE order_export_versions SET submission_channel = NULL WHERE id = $1', [s.versionId])).rejects.toMatchObject({ code: '23000' });
    // A MANUAL_IMPORT row in an API version is refused by the trigger on carrier_batch_results.
    await expect(
      admin.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, carrier_code, client_order_code, status, cod_sent, cod_accepted, waybill, source, is_simulated)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, 'VTP', $2, 'SUCCEEDED', e.final_cod, e.final_cod, $3, 'MANUAL_IMPORT', true
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [s.paid.id, `LSC-CH-${randomUUID().slice(0, 8)}`, waybill()],
      ),
    ).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/R-13/) });
    // A version holding imported rows cannot become API.
    const t = await scenario();
    expect((await importCsv(t.versionId, `Ma don hang,Ma van don\n${await refOf(t.versionId, t.orders.paid)},${waybill()}`)).status).toBe(201);
    await expect(admin.query("UPDATE order_export_versions SET submission_channel = 'API' WHERE id = $1", [t.versionId])).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/other channel/) });
    // Born without a channel.
    await expect(
      admin.query(
        `INSERT INTO order_export_versions (tenant_id, batch_id, version_no, content_hash, calc_version, order_count, order_ids, submission_channel)
         SELECT tenant_id, batch_id, 99, repeat('a', 64), 'FIN-1', 0, '{}', 'API' FROM order_export_versions WHERE id = $1`,
        [t.versionId],
      ),
    ).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/born without/) });
  });

  it('O-44 / O-45 the decision history is immutable: no update or delete of decisions, items or invalidations, for the owner too', async () => {
    const s = await scenario();
    await expect(admin.query("UPDATE approval_decisions SET reason = 'changed' WHERE id = $1", [s.decisionId])).rejects.toBeDefined();
    await expect(admin.query('DELETE FROM approval_decisions WHERE id = $1', [s.decisionId])).rejects.toBeDefined();
    await expect(admin.query("UPDATE approval_items SET reason = 'changed' WHERE decision_id = $1", [s.decisionId])).rejects.toBeDefined();
    await expect(admin.query('DELETE FROM approval_items WHERE decision_id = $1', [s.decisionId])).rejects.toBeDefined();
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT');
    const { MarkStaleVersions } = await import('../src/modules/exports/application/versions');
    await h.app.get(MarkStaleVersions).execute({ tenantId: world.a.id, userId: null }, { orderId: s.orders.deposit }, 'payment verified');
    const inv = (await admin.query<{ id: string }>('SELECT id FROM approval_invalidations WHERE decision_id = $1', [s.decisionId])).rows;
    expect(inv).toHaveLength(1); // the normal paths still write history
    await expect(admin.query("UPDATE approval_invalidations SET cause = 'changed' WHERE id = $1", [inv[0]!.id])).rejects.toBeDefined();
    await expect(admin.query('DELETE FROM approval_invalidations WHERE id = $1', [inv[0]!.id])).rejects.toBeDefined();
  });

  it('TRN-01 with R-13 off the import of an APPROVED version works with no step-up, takes no proof of one, and claims none in its audit entry', async () => {
    const s = await scenario();
    const csv = `Ma don hang,Ma van don\n${await refOf(s.versionId, s.orders.paid)},${waybill()}\n${await refOf(s.versionId, s.orders.deposit)},${waybill()}`;
    const body = { carrierCode: 'VTP', filename: 'kq.csv', csv };
    const url = `/export-versions/${s.versionId}/carrier-results/import`;
    const withProof = await h.http().post(url).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ ...body, challengeId: randomUUID(), code: '000000' });
    expect(withProof.status).toBe(400); // the route knows no such fields, so nobody can think they were checked
    const r = await h.http().post(url).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send(body);
    expect([r.status, r.body.matchedCount], JSON.stringify(r.body)).toEqual([201, 2]);
    expect((await version(s.versionId)).status).toBe('SUBMITTED');
    const audit = (await admin.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.results_imported' AND entity_id = $2", [world.a.id, r.body.id])).rows[0]!.data;
    expect(JSON.stringify(audit)).not.toMatch(/step|totp|challenge|proof/i);
    expect((await admin.query('SELECT 1 FROM step_up_challenges WHERE tenant_id = $1', [world.a.id])).rowCount).toBe(0);
  });
});
