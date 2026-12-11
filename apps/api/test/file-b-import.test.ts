import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { R13Switch } from '../src/modules/exports/application/r13-switch';
import type { ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { CheckPostSubmissionChange, CreateShipment } from '../src/modules/shipping/application/tracking';
import { addMember, createUser } from '../src/modules/tenancy/infrastructure/provisioning';
import { totp } from '../src/shared/infrastructure/security/totp';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type TestUser, type World } from './support/world';

/**
 * Phase 11 step 11.B.7 (ADR-016 §3.3 O-11, V-1, W-2, MT-1; OD-7 option A; founder decisions 11.B.7 Q1–Q3; migration
 * 0047): with the R-13 switch on, the File B result import completes the MANUAL_SUBMITTING placeholders of a FILE_B
 * version, also late. The switch is turned on for this file only. ONE-22, ONE-15 (database part), TRN-01 stays with
 * the switch off (the existing import suites).
 */
describe('File B result import completes placeholders (11.B.7)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;
  let starter: TestUser;
  let starterToken: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'fbi');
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
    const sfx = randomBytes(3).toString('hex');
    const password = `Pw-${randomBytes(9).toString('base64url')}`;
    const email = `starter.${sfx}@example.test`;
    const id = await createUser(admin, { email, displayName: `starter ${sfx}`, password });
    starter = { id, email, password, membershipId: await addMember(admin, { tenantId: world.a.id, userId: id, roleCodes: ['order_staff'] }) };
    const g = await h.http().post(`/members/${starter.membershipId}/dedicated-roles/grant`).set(bearer(owner)).send({ role: 'carrier_file_submitter', reason: 'nộp File B' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    starterToken = (await login(h, starter, world.a.slug)).accessToken;
    h.app.get(R13Switch).on = true;
  });
  afterAll(async () => {
    if (h) h.app.get(R13Switch).on = false;
    await h?.close();
    await admin?.end();
  });

  const scenario = () => approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  const startFileB = async (versionId: string) => {
    h.clock.advance(16 * 60_000);
    const c = await h.http().post('/step-up/challenges').set(bearer(starterToken)).send({ action: 'file_b_start', targetType: 'export_version', targetId: versionId });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const r = await h
      .http()
      .post(`/export-versions/${versionId}/file-b-start`)
      .set(bearer(starterToken))
      .set('Idempotency-Key', randomUUID())
      .send({ challengeId: c.body.challengeId, code: totp(starter.totpSecret!, h.clock.now()), shippingAccountId: account.id });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  };
  const refOf = async (versionId: string, orderId: string) => (await admin.query<{ order_ref: string }>('SELECT order_ref FROM order_export_items WHERE version_id = $1 AND order_id = $2', [versionId, orderId])).rows[0]!.order_ref;
  const waybill = () => `GHN${randomBytes(5).toString('hex').toUpperCase()}`;
  const csv = (lines: [string, string, string?][]) => ['Ma don hang,Ma van don,Tien thu ho (COD)', ...lines.map(([r, w, c]) => `${r},${w},${c ?? ''}`)].join('\n');
  const importFile = (versionId: string, body: string, carrierCode = 'GHN') =>
    h.http().post(`/export-versions/${versionId}/carrier-results/import`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ carrierCode, filename: 'kq.csv', csv: body }).then((r) => r);
  const rowOf = async (versionId: string, orderId: string) =>
    (await admin.query('SELECT id, status, waybill, cod_sent::text AS cod_sent, cod_accepted::text AS cod_accepted, exception_code, completed_import_id FROM carrier_batch_results WHERE version_id = $1 AND order_id = $2', [versionId, orderId])).rows[0];
  const versionStatus = async (id: string) => (await admin.query<{ status: string }>('SELECT status FROM order_export_versions WHERE id = $1', [id])).rows[0]!.status;
  const succeededEvents = async (versionId: string) =>
    (await admin.query<{ payload: Record<string, unknown> }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.item_succeeded' AND payload->>'versionId' = $2 ORDER BY created_at", [world.a.id, versionId])).rows.map((r) => r.payload);

  it('ONE-22 a file completes the placeholders it names, once; the others stay MANUAL_SUBMITTING and a later file completes them; the version is SUBMITTED when none is left', async () => {
    const s = await scenario();
    await startFileB(s.versionId);
    const [paidRef, depositRef, unpaidRef] = [await refOf(s.versionId, s.orders.paid), await refOf(s.versionId, s.orders.deposit), await refOf(s.versionId, s.orders.unpaid)];
    const w1 = waybill();
    const marksOf = async () => (await admin.query('SELECT uncertain_at, absence_verified_at FROM carrier_batch_results WHERE id = $1', [(await rowOf(s.versionId, s.orders.deposit)).id])).rows[0];
    const marksBefore = await marksOf(); // a placeholder is marked uncertain by the start (R-12); never verified absent
    expect(marksBefore).toEqual({ uncertain_at: expect.any(Date), absence_verified_at: null });
    const first = csv([[paidRef, w1], [unpaidRef, waybill()], ['ZZ-UNKNOWN', waybill()], [paidRef, waybill()]]);
    const r1 = await importFile(s.versionId, first);
    expect(r1.status, JSON.stringify(r1.body)).toBe(201);
    expect(r1.body.rows.map((r: { outcome: string }) => r.outcome)).toEqual(['MATCHED', 'NOT_APPROVED', 'UNKNOWN_ORDER_REF', 'DUPLICATE_IN_FILE']);
    const paid = await rowOf(s.versionId, s.orders.paid);
    expect(paid).toMatchObject({ status: 'SUCCEEDED', waybill: w1, completed_import_id: r1.body.id, exception_code: null });
    expect(paid.cod_accepted).toBe(paid.cod_sent);
    expect((await rowOf(s.versionId, s.orders.deposit)).status).toBe('MANUAL_SUBMITTING'); // absence is never ABSENT (W-2)
    // Absence from a file records nothing: the marks are exactly what the start left, no verified absence.
    expect(await marksOf()).toEqual(marksBefore);
    expect(await rowOf(s.versionId, s.orders.unpaid)).toBeUndefined(); // no row is ever created (OD-7 (1), (3))
    expect(await versionStatus(s.versionId)).toBe('SUBMITTING');
    expect(await succeededEvents(s.versionId)).toEqual([expect.objectContaining({ resultId: paid.id, orderId: s.orders.paid, late: false })]);
    // The same file again; then the paid line again with a new waybill; then a waybill already used.
    expect((await importFile(s.versionId, first)).body.code).toBe('FILE_ALREADY_IMPORTED');
    const r2 = await importFile(s.versionId, csv([[paidRef, waybill()], [depositRef, w1]]));
    expect(r2.body.rows.map((r: { outcome: string }) => r.outcome)).toEqual(['ALREADY_SUBMITTED', 'WAYBILL_IN_USE']);
    expect((await rowOf(s.versionId, s.orders.deposit)).status).toBe('MANUAL_SUBMITTING');
    // V-1: a later file completes the last placeholder, with a COD the carrier reports differently.
    const r3 = await importFile(s.versionId, csv([[depositRef, waybill(), '1']]));
    expect(r3.body.rows.map((r: { outcome: string }) => r.outcome)).toEqual(['MATCHED']);
    expect(await rowOf(s.versionId, s.orders.deposit)).toMatchObject({ status: 'SUCCEEDED', cod_accepted: '1', exception_code: 'CARRIER_COD_MISMATCH', completed_import_id: r3.body.id });
    expect(await versionStatus(s.versionId)).toBe('SUBMITTED');
    const audit = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.results_imported' AND entity_id = $2", [world.a.id, r3.body.id])).rows[0].data;
    expect(audit).toMatchObject({ path: 'FILE_B_COMPLETION', matched: 1, stillWaiting: 0, approvalEffective: true });
  });

  it('founder decision 11.B.7 Q1: with R-13 on, a version with no channel refuses the import (start File B first); a carrier other than the start’s is refused', async () => {
    const s = await scenario();
    const ref = await refOf(s.versionId, s.orders.paid);
    const r = await importFile(s.versionId, csv([[ref, waybill()]]));
    expect([r.status, r.body.code]).toEqual([409, 'VERSION_CHANNEL_NOT_FILE_B']);
    expect((await admin.query('SELECT count(*)::int AS n FROM carrier_result_imports WHERE version_id = $1', [s.versionId])).rows[0].n).toBe(0);
    await startFileB(s.versionId);
    const m = await importFile(s.versionId, csv([[ref, waybill()]]), 'VTP');
    expect([m.status, m.body.code]).toEqual([409, 'CARRIER_CODE_MISMATCH']);
    expect(JSON.stringify(m.body)).toContain('"expected":"GHN"');
    expect((await rowOf(s.versionId, s.orders.paid)).status).toBe('MANUAL_SUBMITTING');
  });

  it('OD-7 a late result: the version is no longer current; the placeholder is still completed, the version keeps its status, the audit says the approval is not effective, and the post-submission COD check runs', async () => {
    const s = await scenario();
    await startFileB(s.versionId);
    // After the start, the deposit order receives another payment (its COD falls), then the batch gets v2.
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT');
    const v2 = await h.http().post(`/export-batches/${s.batchId}/regenerate`).set(bearer(owner));
    expect(v2.status, JSON.stringify(v2.body)).toBeLessThan(300);
    const r = await importFile(s.versionId, csv([[await refOf(s.versionId, s.orders.deposit), waybill()]]));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const row = await rowOf(s.versionId, s.orders.deposit);
    expect(row).toMatchObject({ status: 'SUCCEEDED', completed_import_id: r.body.id });
    expect(await versionStatus(s.versionId)).toBe('SUBMITTING'); // not current: no status change (OD-7 (4))
    const audit = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.results_imported' AND entity_id = $2", [world.a.id, r.body.id])).rows[0].data;
    expect(audit).toMatchObject({ path: 'FILE_B_COMPLETION', approvalEffective: false });
    expect(await succeededEvents(s.versionId)).toEqual([expect.objectContaining({ resultId: row.id, orderId: s.orders.deposit, late: true })]);
    // What the worker's carrier.item_succeeded consumer does for a late result (worker.ts): the shipment, then O-07.
    const actor = { tenantId: world.a.id, userId: null };
    await h.app.get(CreateShipment).execute(actor, row.id);
    expect(await h.app.get(CheckPostSubmissionChange).execute(actor, s.orders.deposit)).toEqual({ opened: 1 });
  });

  it('ONE-15 (database part, 0047) a placeholder leaves MANUAL_SUBMITTING only with an import of its own version; completed_import_id is never changed', async () => {
    const s1 = await scenario();
    const s2 = await scenario();
    await startFileB(s1.versionId);
    await startFileB(s2.versionId);
    const r2 = await importFile(s2.versionId, csv([[await refOf(s2.versionId, s2.orders.paid), waybill()]]));
    const id = (await rowOf(s1.versionId, s1.orders.paid)).id as string;
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = $2, cod_accepted = cod_sent WHERE id = $1", [id, waybill()])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'SUCCEEDED', waybill = $2, cod_accepted = cod_sent, completed_import_id = $3 WHERE id = $1", [id, waybill(), r2.body.id])).rejects.toMatchObject({
      code: '23000',
      message: expect.stringMatching(/own version/),
    });
    const done = (await rowOf(s2.versionId, s2.orders.paid)).id as string;
    const r1 = await importFile(s1.versionId, csv([[await refOf(s1.versionId, s1.orders.deposit), waybill()]]));
    await expect(admin.query('UPDATE carrier_batch_results SET completed_import_id = $2 WHERE id = $1', [done, r1.body.id])).rejects.toMatchObject({ code: '23000' });
  });

  it('MT-1 an effective shipments.dispatch delegation blocks the completion; the placeholders stay; after the revocation the same file completes them', async () => {
    const s = await scenario();
    await startFileB(s.versionId);
    const body = csv([[await refOf(s.versionId, s.orders.paid), waybill()]]);
    const g = await h.http().post('/service-authorizations').set(bearer(owner)).send({ scopes: ['shipments.dispatch'], validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(), termsVersion: 'mo-2026-12', reason: 'thuê vận hành' });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    try {
      const r = await importFile(s.versionId, body);
      expect([r.status, r.body.code]).toEqual([403, 'IDENTITY_UNVERIFIED']);
      expect((await rowOf(s.versionId, s.orders.paid)).status).toBe('MANUAL_SUBMITTING');
    } finally {
      await h.http().post(`/service-authorizations/${g.body.id}/revoke`).set(bearer(owner)).send({ reason: 'xong' });
    }
    expect((await importFile(s.versionId, body)).status).toBe(201);
    expect((await rowOf(s.versionId, s.orders.paid)).status).toBe('SUCCEEDED');
  });
});
