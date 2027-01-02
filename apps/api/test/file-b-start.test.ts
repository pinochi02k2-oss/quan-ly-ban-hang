import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { R13Switch } from '../src/modules/exports/application/r13-switch';
import { CreateBatchForRun } from '../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { AuditLog } from '../src/modules/audit/application/audit-log.port';
import { IdentityRepository, MembersRepository, StepUpRepository } from '../src/modules/identity/application/ports';
import { ExportRepository } from '../src/modules/exports/application/ports';
import { SubmissionGate } from '../src/modules/exports/application/submission-gate';
import { PolicyReader, PolicyRepository } from '../src/modules/policies/application/policies';
import { POLICY_DEFAULTS, type PolicyKey } from '../src/modules/policies/domain/policies';
import { FileBStartRepository } from '../src/modules/shipping/application/file-b-start-ports';
import { CarrierAdapters, CarrierResultRepository, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { starterRoleRefusal } from '../src/modules/shipping/domain/file-b-start';
import { addMember, createUser } from '../src/modules/tenancy/infrastructure/provisioning';
import type { Tx } from '../src/shared/application/transaction';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import { totp } from '../src/shared/infrastructure/security/totp';
import { FROM_REQUEST } from './support/audit-trace';
import { insertRequestWithoutParcel } from './support/change-request-rows';
import { approvedScenario, shippingFeeOnEveryOrder } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { holdNext, lockProbe } from './support/locks';
import { createWorld, type TestUser, type World } from './support/world';

/**
 * Phase 11 step 11.B.6b (ADR-016 §3.3 O-11, §3.4 O-18, O-21, O-37, O-41, O-43 … O-45, NR-5; founder decisions 11.B.6
 * Q3–Q6 and 11.B.6b Q1–Q5): `POST /export-versions/:id/file-b-start`. The R-13 switch is turned on for this file only.
 * ONE-20, 21, 32, 33, 34, 36, 37, 38, 42, 46, 48; STP-01, STP-05.
 */
describe('StartFileBSubmission (11.B.6b)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;
  /** The File B starter: order_staff + carrier_file_submitter, TOTP enrolled; never decides. */
  let starter: TestUser;
  let starterToken: string;
  /** A second shop_owner, who grants and revokes the dedicated role of the first owner and of the starter. */
  let owner2: string;

  const makeMember = async (name: string, roleCodes: string[]): Promise<TestUser> => {
    const sfx = randomBytes(3).toString('hex');
    const password = `Pw-${randomBytes(9).toString('base64url')}`;
    const email = `${name}.${sfx}@example.test`;
    const id = await createUser(admin, { email, displayName: `${name} ${sfx}`, password });
    return { id, email, password, membershipId: await addMember(admin, { tenantId: world.a.id, userId: id, roleCodes }) };
  };
  const grantRole = async (membershipId: string, token = owner) => {
    const g = await h.http().post(`/members/${membershipId}/dedicated-roles/grant`).set(bearer(token)).send({ role: 'carrier_file_submitter', reason: 'nộp File B' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
  };
  const revokeRole = (membershipId: string, token = owner2) =>
    h.http().post(`/members/${membershipId}/dedicated-roles/revoke`).set(bearer(token)).send({ role: 'carrier_file_submitter', reason: 'đổi người' }).then((r) => r);

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'fbs');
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
    starter = await makeMember('starter', ['order_staff']);
    await grantRole(starter.membershipId);
    starterToken = (await login(h, starter, world.a.slug)).accessToken; // enrols TOTP (batches.submit_file_b is privileged)
    const o2 = await makeMember('owner2', ['shop_owner']);
    owner2 = (await login(h, o2, world.a.slug)).accessToken;
    h.app.get(R13Switch).on = true;
  });
  afterAll(async () => {
    if (h) h.app.get(R13Switch).on = false;
    await h?.close();
    await admin?.end();
  });

  const scenario = () => approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  /** Past every 15-minute step-up window and into a fresh 30-second step. */
  const fresh = () => h.clock.advance(16 * 60_000);
  const challenge = async (token: string, versionId: string) => {
    const r = await h.http().post('/step-up/challenges').set(bearer(token)).send({ action: 'file_b_start', targetType: 'export_version', targetId: versionId });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.challengeId as string;
  };
  const start = (token: string, versionId: string, body: Record<string, unknown>, key: string = randomUUID()) =>
    h.http().post(`/export-versions/${versionId}/file-b-start`).set(bearer(token)).set('Idempotency-Key', key).send(body).then((r) => r); // sent now
  /** A full start: a new challenge and the user's current code. */
  const go = async (user: TestUser, token: string, versionId: string, over: Record<string, unknown> = {}, key?: string) => {
    fresh();
    const challengeId = await challenge(token, versionId);
    return start(token, versionId, { challengeId, code: totp(user.totpSecret!, h.clock.now()), shippingAccountId: account.id, ...over }, key);
  };
  const version = async (id: string) => (await admin.query('SELECT status, submission_channel FROM order_export_versions WHERE id = $1', [id])).rows[0];
  const placeholders = async (versionId: string) =>
    (await admin.query('SELECT status, source, created_by, uncertain_at, waybill, carrier_code FROM carrier_batch_results WHERE version_id = $1 ORDER BY id', [versionId])).rows;
  const approvedCount = async (decisionId: string) => (await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM approval_items WHERE decision_id = $1 AND outcome = 'APPROVED'", [decisionId])).rows[0]!.n;
  const refusals = async (versionId: string) =>
    (await admin.query<{ actor_user_id: string; data: Record<string, unknown> }>("SELECT actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.file_b_start_refused' AND entity_id = $2 ORDER BY seq", [world.a.id, versionId])).rows;
  const lastStep = async (userId: string) => (await admin.query<{ s: string | null }>('SELECT totp_last_used_step::text AS s FROM users WHERE id = $1', [userId])).rows[0]!.s;
  const unchanged = async (versionId: string) => {
    expect(await version(versionId)).toEqual({ status: 'PARTIALLY_APPROVED', submission_channel: null });
    expect(await placeholders(versionId)).toEqual([]);
  };

  it('is refused while the R-13 switch is off (O-30): nothing is written; a version that does not exist here is 404 first', async () => {
    const s = await scenario();
    h.app.get(R13Switch).on = false;
    try {
      const r = await start(starterToken, s.versionId, { challengeId: randomUUID(), code: '000000', shippingAccountId: account.id });
      expect([r.status, r.body.code]).toEqual([409, 'FILE_B_START_NOT_ENABLED']);
      expect((await start(starterToken, randomUUID(), { challengeId: randomUUID(), code: '000000', shippingAccountId: account.id })).status).toBe(404);
    } finally {
      h.app.get(R13Switch).on = true;
    }
    await unchanged(s.versionId);
  });

  it('ONE-20 / ONE-21 / STP-01 / STP-05 the start: step-up, version SUBMITTING with channel FILE_B, one placeholder per approved item, audited with the step; a replay returns the first answer and does nothing', async () => {
    const s = await scenario();
    const key = randomUUID();
    fresh();
    const body = { challengeId: await challenge(starterToken, s.versionId), code: totp(starter.totpSecret!, h.clock.now()), shippingAccountId: account.id };
    const r = await start(starterToken, s.versionId, body, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const n = await approvedCount(s.decisionId);
    expect(r.body).toEqual({ versionId: s.versionId, submissionChannel: 'FILE_B', status: 'SUBMITTING', carrierCode: 'GHN', placeholders: n });
    expect(await version(s.versionId)).toEqual({ status: 'SUBMITTING', submission_channel: 'FILE_B' });
    const rows = await placeholders(s.versionId);
    expect(rows).toHaveLength(n);
    for (const row of rows) expect(row).toMatchObject({ status: 'MANUAL_SUBMITTING', source: 'MANUAL_IMPORT', created_by: starter.id, uncertain_at: expect.any(Date), waybill: null, carrier_code: 'GHN' });
    const audit = (await admin.query("SELECT actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.file_b_started' AND entity_id = $2", [world.a.id, s.versionId])).rows;
    expect(audit).toEqual([{ actor_user_id: starter.id, data: expect.objectContaining({ placeholders: n, carrierCode: 'GHN', shippingAccountId: account.id, stepUp: { method: 'totp', step: expect.any(Number) } }) }]);
    // STP-05: the same request with the same Idempotency-Key, later (the challenge is consumed and the code's step is
    // past), returns the first answer; no new challenge or code is needed, nothing is written.
    fresh();
    const again = await start(starterToken, s.versionId, body, key);
    expect([again.status, again.body]).toEqual([201, r.body]);
    expect(await placeholders(s.versionId)).toHaveLength(n);
    // A new key is a new start: the version is no longer startable (and an API dispatch is refused too).
    expect((await go(starter, starterToken, s.versionId)).body.code).toBe('VERSION_NOT_DISPATCHABLE');
    const d = await h.http().post(`/export-versions/${s.versionId}/dispatch`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: account.id });
    expect(d.status).toBe(409);
  });

  it('STP-01 a wrong code: 401 STEP_UP_REQUIRED, the failure is committed, nothing else is written', async () => {
    const s = await scenario();
    fresh();
    const challengeId = await challenge(starterToken, s.versionId);
    const r = await start(starterToken, s.versionId, { challengeId, code: '000000', shippingAccountId: account.id });
    expect([r.status, r.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);
    expect((await admin.query('SELECT count(*)::int AS n FROM step_up_failed_verifications WHERE challenge_id = $1', [challengeId])).rows[0].n).toBe(1);
    await unchanged(s.versionId);
  });

  it('ONE-20 / ONE-33 no dedicated role: the permission is missing and the route refuses before anything', async () => {
    const s = await scenario();
    const r = await start(staff, s.versionId, { challengeId: randomUUID(), code: '000000', shippingAccountId: account.id });
    expect(r.status).toBe(403);
    await unchanged(s.versionId);
  });

  it('ONE-32 base role lost: FILE_B_NOT_ELIGIBLE, audited in its own transaction, the step and the challenge not consumed, the dedicated role kept, nothing written', async () => {
    const s = await scenario();
    const orderStaff = (await admin.query<{ id: string }>("SELECT id FROM roles WHERE tenant_id = $1 AND code = 'order_staff'", [world.a.id])).rows[0]!.id;
    await admin.query('DELETE FROM tenant_member_roles WHERE membership_id = $1 AND role_id = $2', [starter.membershipId, orderStaff]);
    try {
      const before = await lastStep(starter.id);
      fresh();
      const challengeId = await challenge(starterToken, s.versionId);
      const r = await start(starterToken, s.versionId, { challengeId, code: totp(starter.totpSecret!, h.clock.now()), shippingAccountId: account.id });
      expect([r.status, r.body.code]).toEqual([403, 'FILE_B_NOT_ELIGIBLE']);
      expect(await refusals(s.versionId)).toEqual([{ actor_user_id: starter.id, data: { reason: 'FILE_B_NOT_ELIGIBLE', actorKind: 'user', ...FROM_REQUEST } }]);
      expect(await lastStep(starter.id)).toBe(before);
      expect((await admin.query('SELECT consumed_at FROM step_up_challenges WHERE id = $1', [challengeId])).rows[0].consumed_at).toBeNull();
      expect((await admin.query("SELECT 1 FROM tenant_member_roles mr JOIN roles r ON r.id = mr.role_id WHERE mr.membership_id = $1 AND r.code = 'carrier_file_submitter'", [starter.membershipId])).rowCount).toBe(1);
      await unchanged(s.versionId);
    } finally {
      await admin.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)', [world.a.id, starter.membershipId, orderStaff]);
    }
  });

  it('ONE-37 the role conditions in order: the File B role, then no other carrier role (ROLE_CONFLICT), then a base role', () => {
    expect(starterRoleRefusal(['order_staff'])).toBe('FILE_B_NOT_ELIGIBLE');
    expect(starterRoleRefusal(['carrier_file_submitter', 'order_staff', 'carrier_reconciliation_resolver'])).toBe('ROLE_CONFLICT');
    expect(starterRoleRefusal(['carrier_file_submitter', 'shop_manager', 'carrier_outcome_resolver'])).toBe('ROLE_CONFLICT');
    expect(starterRoleRefusal(['carrier_file_submitter', 'shop_owner'])).toBe('FILE_B_NOT_ELIGIBLE');
    expect(starterRoleRefusal(['carrier_file_submitter', 'shop_manager'])).toBeNull();
  });

  it('HOLD-13 (12c) an order whose hold is OPEN refuses the whole start (ORDER_HOLD_OPEN, not a database error); nothing is written', async () => {
    const s = await scenario();
    const reported = await h.http().post(`/orders/${s.orders.paid}/hold-reports`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'GHN', waybill: 'GHN-LATE-FB', reason: 'khách báo có hai vận đơn' });
    expect(reported.status, JSON.stringify(reported.body)).toBe(201);
    const r = await go(starter, starterToken, s.versionId);
    expect([r.status, r.body.code]).toEqual([409, 'ORDER_HOLD_OPEN']);
    expect(await version(s.versionId)).toEqual({ status: 'PARTIALLY_APPROVED', submission_channel: null });
    expect(await placeholders(s.versionId)).toEqual([]);
  });

  it('B-8 (11.E) an open request about an order refuses the whole start (CHANGE_REQUEST_OPEN, not a database error); nothing is written', async () => {
    const s = await scenario();
    await insertRequestWithoutParcel(admin, { exportItemId: s.paid.exportItemId, requestedBy: world.a.staff.id });
    const r = await go(starter, starterToken, s.versionId);
    expect([r.status, r.body.code, r.body.meta]).toEqual([409, 'CHANGE_REQUEST_OPEN', { orderId: s.orders.paid }]);
    expect(await version(s.versionId)).toEqual({ status: 'PARTIALLY_APPROVED', submission_channel: null });
    expect(await placeholders(s.versionId)).toEqual([]);
  });

  it('ONE-21 / Q5 an order with a live carrier row refuses the whole start (ORDER_ALREADY_SUBMITTED); nothing is written', async () => {
    const s = await scenario();
    await admin.query(
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
       SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, 'GHN', $3, 'REQUESTING', e.final_cod, true
         FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
      [s.paid.id, account.id, `LSC-API-${randomUUID().slice(0, 8)}`],
    );
    const r = await go(starter, starterToken, s.versionId);
    expect([r.status, r.body.code]).toEqual([409, 'ORDER_ALREADY_SUBMITTED']);
    expect(await version(s.versionId)).toEqual({ status: 'PARTIALLY_APPROVED', submission_channel: null });
    expect((await placeholders(s.versionId)).map((p) => p.status)).toEqual(['REQUESTING']);
  });

  it('ONE-21 after a File B start, an API submission of the same order through another batch is refused ORDER_ALREADY_SUBMITTED with zero carrier calls', async () => {
    const s = await scenario();
    // A second batch of the same livestream, approved before the start (as ONE-03 does for an API row).
    const actor = { tenantId: world.a.id, userId: null };
    const run = await h.app.get(ConsolidateLivestream).execute(actor, s.live, 'MANUAL');
    const { batch } = await h.app.get(CreateBatchForRun).execute(actor, { runId: run.id, livestreamId: s.live });
    const v2 = batch.currentVersionId!;
    await h.app.get(GenerateExportFiles).execute(actor, v2);
    await h.app.get(OpenApprovalRequest).execute(actor, v2);
    const view = (await h.http().get(`/export-versions/${v2}`).set(bearer(owner))).body as { contentHash: string };
    const d = await h.http().post(`/export-versions/${v2}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_ALL', contentHashSeen: view.contentHash });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    const items = d.body.items as { id: string; orderId: string; outcome: string }[];
    const other = items.find((i) => i.orderId === s.orders.paid)!;
    expect(other.outcome).toBe('APPROVED');
    // The File B start of version 1 writes MANUAL_SUBMITTING placeholders for its orders.
    expect((await go(starter, starterToken, s.versionId)).status).toBe(201);
    const sim = h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
    const before = { ...sim.calls };
    const out = await h.app.get(SubmitApprovedItem).execute(actor, { approvalItemId: other.id, shippingAccountId: account.id });
    expect(out).toEqual({ outcome: 'REFUSED', reason: 'ORDER_ALREADY_SUBMITTED' });
    expect({ ...sim.calls }).toEqual(before);
    // The refusal is the live File B placeholder of the order, not a stale or unapproved item.
    const refusal = (await admin.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.submission_refused' AND entity_id = $2", [world.a.id, other.id])).rows;
    expect(refusal).toEqual([{ data: expect.objectContaining({ reason: 'ORDER_ALREADY_SUBMITTED', detectedBy: 'PRECHECK', liveSource: 'MANUAL_IMPORT', liveStatus: 'MANUAL_SUBMITTING', orderId: s.orders.paid }) }]);
    // No row for the other version: the live placeholder of version 1 is the only live row of the order.
    const live = (await admin.query("SELECT version_id, status FROM carrier_batch_results WHERE tenant_id = $1 AND order_id = $2 AND status <> 'FAILED_FINAL'", [world.a.id, s.orders.paid])).rows;
    expect(live).toEqual([{ version_id: s.versionId, status: 'MANUAL_SUBMITTING' }]);
  });

  it('STP-05 a new Idempotency-Key needs a new challenge and a new code: the consumed challenge, and a new challenge with the used code, are both refused 401 STEP_UP_REQUIRED, nothing is written', async () => {
    const s = await scenario();
    fresh();
    const body = { challengeId: await challenge(starterToken, s.versionId), code: totp(starter.totpSecret!, h.clock.now()), shippingAccountId: account.id };
    expect((await start(starterToken, s.versionId, body, randomUUID())).status).toBe(201);
    const rows = await placeholders(s.versionId);
    // No time passes, so neither the challenge nor the code's step has expired: only consumption can refuse these.
    // (1) The same challenge and code under a new key: the challenge is consumed (checked first).
    const sameChallenge = await start(starterToken, s.versionId, body, randomUUID());
    expect([sameChallenge.status, sameChallenge.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);
    // (2) A new challenge with the used code: the step is already used, and the failure is recorded as such.
    const c2 = await challenge(starterToken, s.versionId);
    const sameCode = await start(starterToken, s.versionId, { ...body, challengeId: c2 }, randomUUID());
    expect([sameCode.status, sameCode.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);
    const failure = await admin.query('SELECT reason_code FROM step_up_failed_verifications WHERE challenge_id = $1', [c2]);
    expect(failure.rows).toEqual([{ reason_code: 'STEP_ALREADY_USED' }]);
    expect(await placeholders(s.versionId)).toEqual(rows);
    // (3) A new challenge and a new code (the next step) are a new request, which proceeds to the version state.
    expect((await go(starter, starterToken, s.versionId)).body.code).toBe('VERSION_NOT_DISPATCHABLE');
  });

  it('ONE-36 / ONE-38 / ONE-42 / ONE-46 a decider of the batch is refused SEPARATION_OF_DUTIES while someone else could start, NO_ELIGIBLE_SUBMITTER when nobody could; a non-decider proceeds', async () => {
    // The owner approved every scenario; give the owner a base role and the File B role (granted by the second owner).
    const manager = (await admin.query<{ id: string }>("SELECT id FROM roles WHERE tenant_id = $1 AND code = 'shop_manager'", [world.a.id])).rows[0]!.id;
    await admin.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [world.a.id, world.a.owner.membershipId, manager]);
    await grantRole(world.a.owner.membershipId, owner2);
    try {
      const s = await scenario();
      const r1 = await go(world.a.owner, owner, s.versionId);
      expect([r1.status, r1.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
      // Nobody else can: the only other holder of the File B role gives it back.
      expect((await revokeRole(starter.membershipId)).status).toBe(200);
      try {
        const r2 = await go(world.a.owner, owner, s.versionId);
        expect([r2.status, r2.body.code]).toEqual([409, 'NO_ELIGIBLE_SUBMITTER']);
      } finally {
        await grantRole(starter.membershipId, owner2);
      }
      expect((await refusals(s.versionId)).map((x) => x.data.reason)).toEqual(['SEPARATION_OF_DUTIES', 'NO_ELIGIBLE_SUBMITTER']);
      await unchanged(s.versionId);
      // ONE-39 / ONE-42: the version has no creator (generated by the system, O-43) and the starter decided on nothing:
      // the start proceeds, and no creator is written.
      expect((await admin.query('SELECT generated_by FROM order_export_versions WHERE id = $1', [s.versionId])).rows[0].generated_by).toBeNull();
      expect((await go(starter, starterToken, s.versionId)).status).toBe(201);
      expect((await admin.query('SELECT generated_by FROM order_export_versions WHERE id = $1', [s.versionId])).rows[0].generated_by).toBeNull();
    } finally {
      await revokeRole(world.a.owner.membershipId);
    }
  });

  it('founder decision 11.B.6 Q4: no start while the shop has an effective shipments.dispatch delegation (IDENTITY_UNVERIFIED)', async () => {
    const s = await scenario();
    const g = await h.http().post('/service-authorizations').set(bearer(owner)).send({ scopes: ['shipments.dispatch'], validUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(), termsVersion: 'mo-2026-12', reason: 'thuê vận hành' });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    try {
      const r = await go(starter, starterToken, s.versionId);
      expect([r.status, r.body.code]).toEqual([403, 'IDENTITY_UNVERIFIED']);
      await unchanged(s.versionId);
    } finally {
      await h.http().post(`/service-authorizations/${g.body.id}/revoke`).set(bearer(owner)).send({ reason: 'xong' });
    }
  });

  it('NR-5 / OD-6 a change of an order since the version was generated refuses the start STALE_VERSION', async () => {
    const s = await scenario();
    await admin.query("UPDATE orders SET notes = coalesce(notes, '') || ' đổi', version = version + 1 WHERE id = $1", [s.orders.paid]);
    const r = await go(starter, starterToken, s.versionId);
    expect([r.status, r.body.code]).toEqual([409, 'STALE_VERSION']);
    await unchanged(s.versionId);
  });

  // ------------------------------------------------------------------------------------ forced concurrency (ONE-34, ONE-48)

  const pidOf = async (tx: Tx) => (await queryOne(tx, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid;
  /** Polls until some backend waits on a lock that `pid` holds: the forced order is shown, not assumed. */
  const waitBlockedBy = async (pid: number) => {
    const deadline = Date.now() + 20_000;
    for (;;) {
      if ((await admin.query('SELECT 1 FROM pg_locks l WHERE NOT l.granted AND $1 = ANY (pg_blocking_pids(l.pid))', [pid])).rowCount) return;
      if (Date.now() > deadline) throw new Error(`nothing waited on backend ${pid}`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const holdAfter = <T extends object>(obj: T, key: keyof T) => {
    const original = (obj[key] as (...a: unknown[]) => Promise<unknown>).bind(obj);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached!: (pid: number) => void;
    const pid = new Promise<number>((resolve) => (reached = resolve));
    (obj as Record<string, unknown>)[key as string] = async (tx: Tx, ...rest: unknown[]) => {
      const out = await original(tx, ...rest);
      reached(await pidOf(tx));
      await gate;
      return out;
    };
    return { pid, release, restore: () => ((obj as Record<string, unknown>)[key as string] = original) };
  };

  it('ONE-34 a revocation of the File B role during a start waits for it (the role lock, shared then exclusive): the start commits, then the role is revoked', async () => {
    const s = await scenario();
    const held = holdAfter(h.app.get(FileBStartRepository), 'lockRolesShared');
    try {
      const first = go(starter, starterToken, s.versionId);
      const pid = await held.pid;
      const second = revokeRole(starter.membershipId);
      await waitBlockedBy(pid);
      held.release();
      const [st, rv] = await Promise.all([first, second]);
      expect([st.status, rv.status]).toEqual([201, 200]);
    } finally {
      held.restore();
      await grantRole(starter.membershipId, owner2);
    }
  });

  const selfRevoke = (token: string) => h.http().post('/me/dedicated-roles/revoke').set(bearer(token)).send({ role: 'carrier_file_submitter', reason: 'không còn phụ trách' }).then((r) => r);

  it('ROL-20 the starter gives up their own role during their own start: the revocation waits for the start, which commits; the next call by that member is refused, nothing written', async () => {
    const s = await scenario();
    const held = holdAfter(h.app.get(FileBStartRepository), 'lockRolesShared');
    try {
      const first = go(starter, starterToken, s.versionId);
      const pid = await held.pid;
      const second = selfRevoke(starterToken);
      await waitBlockedBy(pid);
      held.release();
      const [st, rv] = await Promise.all([first, second]);
      expect([st.status, rv.status]).toEqual([201, 200]);
      expect(rv.body).toMatchObject({ changed: true, member: { id: starter.membershipId } });
      // The next call by that member is refused already at the challenge (the permission is gone), and a second version is untouched.
      const s2 = await scenario();
      fresh();
      const again = await h.http().post('/step-up/challenges').set(bearer(starterToken)).send({ action: 'file_b_start', targetType: 'export_version', targetId: s2.versionId });
      expect([again.status, again.body.code]).toEqual([403, 'FORBIDDEN']);
      const direct = await start(starterToken, s2.versionId, { challengeId: randomUUID(), code: '000000', shippingAccountId: account.id });
      expect(direct.status, JSON.stringify(direct.body)).toBe(403);
      await unchanged(s2.versionId);
    } finally {
      held.restore();
      await grantRole(starter.membershipId, owner2);
    }
  });

  it('ROL-28 a member with the restricted token gives up their own role while a start holds the role lock: the revocation waits until the start ends', async () => {
    const s = await scenario();
    // No privileged role yet, so the login needs no TOTP; the grant below makes this same token restricted (ROL-26).
    const restricted = await makeMember('restricted', ['order_staff']);
    const restrictedToken = (await login(h, restricted, world.a.slug)).accessToken;
    await grantRole(restricted.membershipId);
    expect((await h.http().get('/orders').set(bearer(restrictedToken))).body.code).toBe('MFA_ENROLLMENT_REQUIRED');
    const held = holdAfter(h.app.get(FileBStartRepository), 'lockRolesShared');
    try {
      const first = go(starter, starterToken, s.versionId);
      const pid = await held.pid;
      const second = selfRevoke(restrictedToken);
      await waitBlockedBy(pid);
      held.release();
      const [st, rv] = await Promise.all([first, second]);
      expect([st.status, rv.status]).toEqual([201, 200]);
      expect(rv.body).toMatchObject({ changed: true, member: { id: restricted.membershipId } });
    } finally {
      held.restore();
    }
    // The token is no longer restricted: the role is gone.
    expect((await h.http().get('/orders').set(bearer(restrictedToken))).status).toBe(200);
  });

  it('ONE-17 / ONE-20 downloading File B changes nothing: no channel, no row, no status change, only the download is audited; the version can still be started afterwards', async () => {
    const s = await scenario();
    const files = (await h.http().get(`/export-versions/${s.versionId}/files`).set(bearer(owner))).body.items as { id: string; kind: string }[];
    const fileB = files.filter((f) => f.kind === 'CARRIER_IMPORT');
    expect(fileB.length).toBeGreaterThan(0);
    const audits = async (action: string) => (await admin.query('SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = $2', [world.a.id, action])).rows[0].n as number;
    const before = { downloaded: await audits('export.file_downloaded'), requested: await audits('shipping.submission_requested'), started: await audits('carrier.file_b_started') };
    for (const f of fileB) {
      const d = await h.http().get(`/export-files/${f.id}/download`).set(bearer(owner)).buffer(true);
      expect(d.status).toBe(200);
    }
    await unchanged(s.versionId); // PARTIALLY_APPROVED, no channel, no carrier row
    expect(await audits('export.file_downloaded')).toBe(before.downloaded + fileB.length);
    expect([await audits('shipping.submission_requested'), await audits('carrier.file_b_started')]).toEqual([before.requested, before.started]);
    // The download claimed nothing: the start still sets FILE_B.
    expect((await go(starter, starterToken, s.versionId)).status).toBe(201);
    expect(await version(s.versionId)).toEqual({ status: 'SUBMITTING', submission_channel: 'FILE_B' });
  });

  it('STP-08 the acquisition order of a File B start: challenge row, users row (TOTP step), role lock (shared), batch and version, SoD, policy heads, orders, carrier rows, audit last; no audit record before the step-up', async () => {
    const s = await scenario();
    const seen: string[] = [];
    const restores: (() => void)[] = [];
    const spy = <T extends object>(obj: T, key: keyof T, name: string) => {
      const original = (obj[key] as (...a: unknown[]) => Promise<unknown>).bind(obj);
      (obj as Record<string, unknown>)[key as string] = async (...args: unknown[]) => {
        seen.push(name);
        return original(...args);
      };
      restores.push(() => ((obj as Record<string, unknown>)[key as string] = original));
    };
    // The challenge is issued first (its own request: it locks the `users` row only); the order below is that of the start.
    fresh();
    const challengeId = await challenge(starterToken, s.versionId);
    spy(h.app.get(StepUpRepository), 'getForUpdate', 'challenge');
    spy(h.app.get(StepUpRepository), 'lockActor', 'users');
    spy(h.app.get(IdentityRepository), 'consumeTotpStep', 'totp-step');
    spy(h.app.get(FileBStartRepository), 'lockRolesShared', 'role-lock');
    spy(h.app.get(SubmissionGate), 'lockFileBTarget', 'batch-version');
    spy(h.app.get(FileBStartRepository), 'starterRefusal', 'sod');
    spy(h.app.get(PolicyReader), 'lock', 'policy-heads');
    spy(h.app.get(ExportRepository), 'lockOrders', 'orders');
    spy(h.app.get(FileBStartRepository), 'liveRowsOfOrders', 'live-rows');
    spy(h.app.get(CarrierResultRepository), 'insertPlaceholder', 'carrier-rows');
    spy(h.app.get(AuditLog), 'record', 'audit');
    try {
      const r = await start(starterToken, s.versionId, { challengeId, code: totp(starter.totpSecret!, h.clock.now()), shippingAccountId: account.id });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    } finally {
      for (const r of restores) r();
    }
    const first = (name: string) => seen.indexOf(name);
    const order = ['challenge', 'users', 'totp-step', 'role-lock', 'batch-version', 'sod', 'policy-heads', 'orders', 'live-rows', 'carrier-rows', 'audit'];
    for (const name of order) expect(first(name), `${name} was reached`).toBeGreaterThanOrEqual(0);
    // Each layer is reached for the first time after the one before it; the audit record comes after the step-up and the carrier rows.
    expect(order.map(first)).toEqual([...order.map(first)].sort((a, b) => a - b));
    // No audit record is written before the step-up consumed the TOTP step, and the first one follows the carrier rows.
    expect(first('audit')).toBeGreaterThan(first('totp-step'));
    expect(seen.lastIndexOf('carrier-rows')).toBeLessThan(seen.lastIndexOf('audit'));
  });

  it('ONE-34 a start during a revocation of its File B role waits for it and then sees it: FILE_B_NOT_ELIGIBLE, nothing written', async () => {
    const s = await scenario();
    const held = holdAfter(h.app.get(MembersRepository), 'lockRoleChanges');
    try {
      const first = revokeRole(starter.membershipId);
      const pid = await held.pid;
      const second = go(starter, starterToken, s.versionId); // authenticated now, while the role is still held
      await waitBlockedBy(pid);
      held.release();
      const [rv, st] = await Promise.all([first, second]);
      expect([rv.status, st.status, st.body.code]).toEqual([200, 403, 'FILE_B_NOT_ELIGIBLE']);
      await unchanged(s.versionId);
    } finally {
      held.restore();
      await grantRole(starter.membershipId, owner2);
    }
  });

  it('ONE-48 a decision on the batch during a start waits for the batch lock and then sees the started version', async () => {
    const s = await scenario();
    const held = holdAfter(h.app.get(FileBStartRepository), 'starterRefusal'); // runs right after the batch and version locks
    try {
      const first = go(starter, starterToken, s.versionId);
      const pid = await held.pid;
      const hash = ((await h.http().get(`/export-versions/${s.versionId}`).set(bearer(owner))).body as { contentHash: string }).contentHash;
      const second = h.http().post(`/export-versions/${s.versionId}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_ALL', contentHashSeen: hash }).then((r) => r);
      await waitBlockedBy(pid);
      held.release();
      const [st, dc] = await Promise.all([first, second]);
      expect(st.status, JSON.stringify(st.body)).toBe(201);
      expect([dc.status, dc.body.code]).toEqual([409, 'VERSION_NOT_CURRENT']);
    } finally {
      held.restore();
    }
  });

  // ------------------------------------------------------------------------------------ the policy heads (11.D step 1)

  const propose = async (key: PolicyKey, value: object) => {
    const r = await h.http().post(`/policies/${key}/versions`).set(bearer(owner)).send({ value, reason: 'Theo quyết định của chủ shop' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return (r.body as { id: string }).id;
  };
  const decidePolicy = (id: string, decision: 'approve' | 'reject') => h.http().post(`/policy-versions/${id}/${decision}`).set(bearer(owner)).then((r) => r); // sent now

  it('CNF-27 / OD-6 a policy that is proposed and approved while a File B starts waits for the start, also when the key was never approved before (the gap of 11.B.6b)', async () => {
    const s = await scenario();
    const held = holdNext(h.app.get(SubmissionGate), 'checkFileBFresh');
    const starting = go(starter, starterToken, s.versionId);
    let approving!: ReturnType<typeof decidePolicy>;
    try {
      const pid = await held.pid;
      approving = decidePolicy(await propose('payment_rules', POLICY_DEFAULTS.payment_rules), 'approve');
      await waitBlockedBy(pid);
    } finally {
      held.release();
    }
    expect([(await starting).status, (await approving).status]).toEqual([201, 200]);
  });

  it('CNF-27 / OD-6 a start that comes during the approval of a policy waits for it, sees the new COD and is refused: STALE_VERSION, nothing written', async () => {
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId, beforeEnd: shippingFeeOnEveryOrder(h, admin, owner) });
    const next = await propose('shipping_fee', { collectFromRecipient: true, appliesTo: 'UNPAID_AND_PARTIAL' });
    const held = holdNext(h.app.get(PolicyRepository), 'activate');
    const approving = decidePolicy(next, 'approve');
    let starting!: ReturnType<typeof go>;
    try {
      const pid = await held.pid;
      starting = go(starter, starterToken, s.versionId);
      await waitBlockedBy(pid);
    } finally {
      held.release();
    }
    const [approved, started] = [await approving, await starting];
    expect([approved.status, started.status, started.body.code]).toEqual([200, 409, 'STALE_VERSION']);
    await unchanged(s.versionId);
  });

  it('LOR-07 (its second half, 11.D-A7) the approval of a policy and a start, forced against each other, both finish: the start no longer locks the policy versions', async () => {
    const value = POLICY_DEFAULTS.shipping_fee;
    const active = await propose('shipping_fee', value);
    expect((await decidePolicy(active, 'approve')).status).toBe(200);
    // The start used to lock the active version and the proposal by id, the approval first the proposal: with the ids in this order they ended in a deadlock.
    let next = await propose('shipping_fee', value);
    while (next < active) {
      expect((await decidePolicy(next, 'reject')).status).toBe(200);
      next = await propose('shipping_fee', value);
    }
    const s = await scenario();
    const held = holdNext(h.app.get(PolicyRepository), 'get', (args) => args[2] === true); // the proposal is locked, the active version not yet
    const approving = decidePolicy(next, 'approve');
    let starting!: ReturnType<typeof go>;
    try {
      const pid = await held.pid;
      starting = go(starter, starterToken, s.versionId);
      await waitBlockedBy(pid);
    } finally {
      held.release();
    }
    expect([(await approving).status, (await starting).status]).toEqual([200, 201]);
  });

  // ------------------------------------------------------------------------------------ step 13.F

  it('ONE-70 a payment that comes while a File B starts waits for the start, which goes by what was approved', async () => {
    const s = await scenario();
    const held = holdNext(h.app.get(SubmissionGate), 'checkFileBFresh'); // the policies and the orders are locked and compared
    const starting = go(starter, starterToken, s.versionId);
    const pid = await held.pid;
    const paying = h.http().post(`/orders/${s.orders.deposit}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount: '100000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() }).then((r) => r);
    await lockProbe(admin).waitsFor(pid);
    expect((await admin.query('SELECT 1 FROM payment_transactions WHERE order_id = $1', [s.orders.deposit])).rowCount).toBe(1); // the deposit only
    held.release();
    expect([(await starting).status, (await paying).status]).toEqual([201, 201]);
    expect(await version(s.versionId)).toEqual({ status: 'SUBMITTING', submission_channel: 'FILE_B' });
    const cod = (await admin.query('SELECT r.cod_sent, e.final_cod FROM carrier_batch_results r JOIN order_export_items e ON e.id = r.export_item_id WHERE r.version_id = $1 AND r.order_id = $2', [s.versionId, s.orders.deposit])).rows;
    expect(cod).toHaveLength(1);
    expect(cod[0].cod_sent).toBe(cod[0].final_cod); // the COD of the approved snapshot, not that after the payment
  });

  it('ONE-70 a start that comes during a change of an order waits for it and is refused: STALE_VERSION, no channel, no row, and no lock is left', async () => {
    const s = await scenario();
    let starting!: ReturnType<typeof go>;
    const locks = lockProbe(admin);
    await locks.holding('SELECT 1 FROM orders WHERE id', s.orders.paid, async (holder, tx) => {
      await tx.query("UPDATE orders SET notes = coalesce(notes, '') || ' đổi', version = version + 1 WHERE id = $1", [s.orders.paid]);
      starting = go(starter, starterToken, s.versionId);
      await locks.waitsFor(holder);
    });
    const r = await starting;
    expect([r.status, r.body.code]).toEqual([409, 'STALE_VERSION']);
    await unchanged(s.versionId);
    for (const id of [s.orders.paid, s.orders.deposit]) expect(await locks.isFree('orders', id)).toBe(true);
  });
});
