import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLog } from '../src/modules/audit/application/audit-log.port';
import { ExportRepository } from '../src/modules/exports/application/ports';
import { SubmissionGate } from '../src/modules/exports/application/submission-gate';
import { IdentityRepository, MembersRepository, StepUpRepository } from '../src/modules/identity/application/ports';
import { PolicyReader } from '../src/modules/policies/application/policies';
import { FileBStartRepository } from '../src/modules/shipping/application/file-b-start-ports';
import { CarrierAdapters, CarrierResultRepository, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { ResolutionRepository } from '../src/modules/shipping/application/resolution-ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { resolverRoleRefusal } from '../src/modules/shipping/domain/resolution';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { addMember, createUser } from '../src/modules/tenancy/infrastructure/provisioning';
import type { Tx } from '../src/shared/application/transaction';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import { totp } from '../src/shared/infrastructure/security/totp';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { recordCalls } from './support/call-order';
import { expectNotInAuditLog } from './support/typed-texts';
import { createWorld, type TestUser, type World } from './support/world';

const PDF = Buffer.from('%PDF-1.4\n% evidence\n').toString('base64');

/**
 * Phase 11 step 11.B.9b (ADR-016 §3.5 R-13 MR2, O-13, O-17, O-21, O-25, X-6, W-2; amendment of 2026-12-07 A-5;
 * founder decisions 11.B.9 Q3–Q6, evidence 2 MB): the reconciliation request route and ResolveCarrierOutcome.
 * ONE-15, 23, 24, 26, 27, 28, 29, 49, 58; STP-01 (second action).
 */
describe('ResolveCarrierOutcome and reconciliation requests (11.B.9b)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;
  /** The resolver: shop_manager + carrier_outcome_resolver, TOTP enrolled. */
  let resolver: TestUser;
  let resolverToken: string;

  const makeMember = async (name: string, roleCodes: string[]): Promise<TestUser> => {
    const sfx = randomBytes(3).toString('hex');
    const password = `Pw-${randomBytes(9).toString('base64url')}`;
    const email = `${name}.${sfx}@example.test`;
    const id = await createUser(admin, { email, displayName: `${name} ${sfx}`, password });
    return { id, email, password, membershipId: await addMember(admin, { tenantId: world.a.id, userId: id, roleCodes }) };
  };
  const grant = async (membershipId: string, role: string) => {
    const g = await h.http().post(`/members/${membershipId}/dedicated-roles/grant`).set(bearer(owner)).send({ role, reason: 'đối soát' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
  };
  const revoke = (membershipId: string, role: string) => h.http().post(`/members/${membershipId}/dedicated-roles/revoke`).set(bearer(owner)).send({ role, reason: 'đổi' }).then((r) => r);

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rsv');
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
    resolver = await makeMember('resolver', ['shop_manager']);
    await grant(resolver.membershipId, 'carrier_outcome_resolver');
    resolverToken = (await login(h, resolver, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const scenario = () => approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  const sim = () => h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
  const faults = (list: string[]) => h.http().post(`/shipping-accounts/${account.id}/simulator/faults`).set(bearer(owner)).send({ faults: list });
  const submit = (approvalItemId: string) => h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId, shippingAccountId: account.id });
  const withProof = async <T>(proof: { visibilityDelayMs: number } | null, work: () => Promise<T>): Promise<T> => {
    const adapter = sim();
    const declared = adapter.capabilities;
    Object.defineProperty(adapter, 'capabilities', { value: { ...declared, absenceProof: proof }, configurable: true });
    try {
      return await work();
    } finally {
      Object.defineProperty(adapter, 'capabilities', { value: declared, configurable: true });
    }
  };
  /** A row in MANUAL_RECONCILIATION with its system request (a lost answer, then an unverifiable ABSENT). */
  const manualRow = async (approvalItemId: string) => {
    await faults(['TIMEOUT_BEFORE_CREATE']);
    expect(await submit(approvalItemId)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    expect(await withProof(null, () => submit(approvalItemId))).toMatchObject({ outcome: 'MANUAL_RECONCILIATION' });
    const id = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows[0]!.id;
    const requestId = (await admin.query<{ id: string }>("SELECT id FROM carrier_reconciliation_requests WHERE result_id = $1 AND status = 'OPEN'", [id])).rows[0]!.id;
    return { id, requestId };
  };
  const challenge = async (token: string, resultId: string) => {
    h.clock.advance(16 * 60_000);
    const r = await h.http().post('/step-up/challenges').set(bearer(token)).send({ action: 'carrier_outcome_resolve', targetType: 'carrier_result', targetId: resultId });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.challengeId as string;
  };
  const resolve = (token: string, resultId: string, body: Record<string, unknown>, key: string = randomUUID()) =>
    h.http().post(`/carrier-results/${resultId}/resolution`).set(bearer(token)).set('Idempotency-Key', key).send(body).then((r) => r);
  const fullResolve = async (user: TestUser, token: string, resultId: string, requestId: string, over: Record<string, unknown> = {}) => {
    const challengeId = await challenge(token, resultId);
    return resolve(token, resultId, { requestId, challengeId, code: totp(user.totpSecret!, h.clock.now()), outcome: 'FOUND', waybill: `GHN${randomBytes(5).toString('hex').toUpperCase()}`, codAccepted: '300000', reason: 'thấy trên cổng hãng', evidence: { contentType: 'application/pdf', base64: PDF }, ...over });
  };
  const rowOf = async (id: string) => (await admin.query('SELECT status, waybill, cod_accepted::text AS cod, resolution_id, absence_verified_at FROM carrier_batch_results WHERE id = $1', [id])).rows[0];
  const refusals = async (id: string) => (await admin.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.resolution_refused' AND entity_id = $2 ORDER BY seq", [world.a.id, id])).rows.map((r) => r.data.reason);

  it('ONE-15 / STP-01 FOUND: step-up, SUCCEEDED with the waybill, the request resolved, audited with the step, a shipment queued; a replay changes nothing', async () => {
    const s = await scenario();
    const { id, requestId } = await manualRow(s.deposit.id);
    const challengeId = await challenge(resolverToken, id);
    const body = { requestId, challengeId, code: totp(resolver.totpSecret!, h.clock.now()), outcome: 'FOUND', waybill: 'GHNFOUND0001', codAccepted: '1', reason: 'thấy trên cổng hãng', evidence: { contentType: 'application/pdf', base64: PDF } };
    const key = randomUUID();
    const r = await resolve(resolverToken, id, body, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ resultId: id, requestId, outcome: 'FOUND', status: 'SUCCEEDED' });
    expect(await rowOf(id)).toMatchObject({ status: 'SUCCEEDED', waybill: 'GHNFOUND0001', cod: '1', resolution_id: r.body.resolutionId });
    expect((await admin.query('SELECT status, resolved_by FROM carrier_reconciliation_requests WHERE id = $1', [requestId])).rows[0]).toEqual({ status: 'RESOLVED', resolved_by: resolver.id });
    const audit = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.outcome_resolved' AND entity_id = $2", [world.a.id, id])).rows;
    expect(audit).toEqual([{ data: expect.objectContaining({ outcome: 'FOUND', from: 'MANUAL_RECONCILIATION', stepUp: { method: 'totp', step: expect.any(Number) } }) }]);
    expect((await admin.query("SELECT count(*)::int AS n FROM outbox_events WHERE tenant_id = $1 AND topic IN ('carrier.item_succeeded', 'carrier.cod_mismatch') AND payload->>'resultId' = $2", [world.a.id, id])).rows[0].n).toBe(2); // COD 1 ≠ 300000
    const queued = (await admin.query("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.item_succeeded' AND payload->>'resultId' = $2", [world.a.id, id])).rows[0].payload;
    expect(queued).toMatchObject({ orderId: s.orders.deposit, late: false }); // current and effective: no post-submission check
    h.clock.advance(60_000);
    const again = await resolve(resolverToken, id, body, key);
    expect([again.status, again.body]).toEqual([201, r.body]);
  });

  it('STP-05 a replay with the same Idempotency-Key returns the first answer and writes nothing; a new key with the same challenge and code is refused 401 STEP_UP_REQUIRED', async () => {
    const s = await scenario();
    const { id, requestId } = await manualRow(s.deposit.id);
    const challengeId = await challenge(resolverToken, id);
    const body = { requestId, challengeId, code: totp(resolver.totpSecret!, h.clock.now()), outcome: 'FOUND', waybill: `GHN${randomBytes(5).toString('hex').toUpperCase()}`, codAccepted: '300000', reason: 'thấy trên cổng hãng', evidence: { contentType: 'application/pdf', base64: Buffer.from('%PDF-1.4 stp05').toString('base64') } };
    const key = randomUUID();
    const first = await resolve(resolverToken, id, body, key);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const counts = async () =>
      (
        await admin.query(
          `SELECT (SELECT count(*)::int FROM carrier_result_resolutions WHERE tenant_id = $1 AND result_id = $2) AS resolutions,
                  (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2::text) AS audits,
                  (SELECT count(*)::int FROM outbox_events WHERE tenant_id = $1 AND payload->>'resultId' = $2::text) AS events`,
          [world.a.id, id],
        )
      ).rows[0];
    const before = await counts();
    const replay = await resolve(resolverToken, id, body, key);
    expect([replay.status, replay.body]).toEqual([201, first.body]);
    expect(await counts()).toEqual(before);
    // A new key needs a new challenge and a new code. No time passes, so only consumption can refuse these:
    // (1) the same challenge and code under a new key (the challenge is consumed, checked first);
    const again = await resolve(resolverToken, id, body, randomUUID());
    expect([again.status, again.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);
    // (2) a new challenge with the used code (the step is already used, recorded as such).
    // (the `challenge` helper moves the clock, so the challenge is issued directly)
    const issued = await h.http().post('/step-up/challenges').set(bearer(resolverToken)).send({ action: 'carrier_outcome_resolve', targetType: 'carrier_result', targetId: id });
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    const c2 = issued.body.challengeId as string;
    const sameCode = await resolve(resolverToken, id, { ...body, challengeId: c2 }, randomUUID());
    expect([sameCode.status, sameCode.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);
    expect((await admin.query('SELECT reason_code FROM step_up_failed_verifications WHERE challenge_id = $1', [c2])).rows).toEqual([{ reason_code: 'STEP_ALREADY_USED' }]);
    expect((await counts()).resolutions).toBe(before.resolutions);
  });

  it('STP-01 a wrong code: 401, the failure committed, nothing else; the evidence is checked first (type and size)', async () => {
    const s = await scenario();
    const { id, requestId } = await manualRow(s.deposit.id);
    const challengeId = await challenge(resolverToken, id);
    const base = { requestId, challengeId, outcome: 'FOUND', waybill: 'GHNX', codAccepted: '0', reason: 'x' };
    expect((await resolve(resolverToken, id, { ...base, code: '000000', evidence: { contentType: 'image/png', base64: PDF } })).body.code).toBe('EVIDENCE_TYPE_MISMATCH');
    const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(2 * 1024 * 1024)]).toString('base64');
    expect((await resolve(resolverToken, id, { ...base, code: '000000', evidence: { contentType: 'application/pdf', base64: big } })).status).toBe(400);
    const r = await resolve(resolverToken, id, { ...base, code: '000000', evidence: { contentType: 'application/pdf', base64: PDF } });
    expect([r.status, r.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);
    expect((await rowOf(id)).status).toBe('MANUAL_RECONCILIATION');
  });

  it('Q3 / W-2 CONFIRMED_ABSENT: refused without a verified E-4 declaration; with one, FAILED_FINAL with absence_verified_at', async () => {
    const s = await scenario();
    const { id, requestId } = await manualRow(s.deposit.id);
    const absent = { outcome: 'CONFIRMED_ABSENT', waybill: undefined, codAccepted: undefined };
    const r1 = await withProof(null, () => fullResolve(resolver, resolverToken, id, requestId, absent));
    expect([r1.status, r1.body.code]).toEqual([409, 'ABSENCE_EVIDENCE_INSUFFICIENT']);
    const r2 = await fullResolve(resolver, resolverToken, id, requestId, absent); // the simulator declares E-4
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    expect(await rowOf(id)).toMatchObject({ status: 'FAILED_FINAL', absence_verified_at: expect.any(Date), waybill: null });
  });

  const refusalData = async (id: string) => (await admin.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.resolution_refused' AND entity_id = $2 ORDER BY seq", [world.a.id, id])).rows.map((x) => x.data);
  /** Changes a submission fact of a row as a superuser with the triggers off (they keep the facts immutable): a scenario no code path produces. */
  const forceFact = async (id: string, set: string, values: unknown[]) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SET LOCAL session_replication_role = 'replica'");
      await c.query(`UPDATE carrier_batch_results SET ${set} WHERE id = $1`, [id, ...values]);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  };

  it('ONE-22 / W-2 E-1, E-2, E-5 for a person: CONFIRMED_ABSENT is audited with all five criteria, the row\'s account, carrier and client code; a row whose account is no longer of its carrier (E-1) or whose code is not its item\'s (E-2) is refused, audited with the criteria, and stays manual; the database index refuses a duplicate code (E-5)', async () => {
    const absent = { outcome: 'CONFIRMED_ABSENT', waybill: undefined, codAccepted: undefined };
    // Accepted: the audit carries the criteria.
    const s = await scenario();
    const ok = await manualRow(s.deposit.id);
    const facts = (await admin.query<{ shipping_account_id: string; carrier_code: string; client_order_code: string }>('SELECT shipping_account_id, carrier_code, client_order_code FROM carrier_batch_results WHERE id = $1', [ok.id])).rows[0]!;
    expect((await fullResolve(resolver, resolverToken, ok.id, ok.requestId, absent)).status).toBe(201);
    const audit = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.outcome_resolved' AND entity_id = $2", [world.a.id, ok.id])).rows;
    expect(audit).toEqual([
      { data: expect.objectContaining({ outcome: 'CONFIRMED_ABSENT', absence: { criteria: { e1: true, e2: true, e3: true, e4: true, e5: true }, shippingAccountId: facts.shipping_account_id, carrier: facts.carrier_code, clientOrderCode: facts.client_order_code } }) },
    ]);

    // E-1: the row names a carrier its account is not of.
    const t1 = await scenario();
    const e1 = await manualRow(t1.deposit.id);
    await forceFact(e1.id, 'carrier_code = $2', ['GHTK']);
    const r1 = await fullResolve(resolver, resolverToken, e1.id, e1.requestId, absent);
    expect([r1.status, r1.body.code]).toEqual([409, 'ABSENCE_EVIDENCE_INSUFFICIENT']);
    expect(r1.body.meta.criteria).toMatchObject({ e1: false, e2: true });
    expect((await refusalData(e1.id)).at(-1)).toMatchObject({ reason: 'ABSENCE_EVIDENCE_INSUFFICIENT', criteria: { e1: false } });
    expect((await rowOf(e1.id)).status).toBe('MANUAL_RECONCILIATION');

    // E-2: the row's client order code is not the one built from its export item.
    const t2 = await scenario();
    const e2 = await manualRow(t2.deposit.id);
    await forceFact(e2.id, 'client_order_code = $2', [`LSC-FORGED-${randomUUID().slice(0, 8)}`]);
    const r2 = await fullResolve(resolver, resolverToken, e2.id, e2.requestId, absent);
    expect([r2.status, r2.body.code]).toEqual([409, 'ABSENCE_EVIDENCE_INSUFFICIENT']);
    expect(r2.body.meta.criteria).toMatchObject({ e1: true, e2: false });
    expect((await refusalData(e2.id)).at(-1)).toMatchObject({ reason: 'ABSENCE_EVIDENCE_INSUFFICIENT', criteria: { e2: false } });
    expect((await rowOf(e2.id)).status).toBe('MANUAL_RECONCILIATION');

    // E-5 is the database's unique index (the use case records it as true): a second row with a code already used in the shop is refused.
    await expect(forceFact(e2.id, 'client_order_code = $2', [facts.client_order_code])).rejects.toMatchObject({ code: '23505' });
  });

  it('E-3 / E-4 a person records no ABSENT after the carrier said it holds the code, nor inside the visibility delay; a waybill already in use is refused', async () => {
    const s = await scenario();
    const { id, requestId } = await manualRow(s.deposit.id);
    const absent = { outcome: 'CONFIRMED_ABSENT', waybill: undefined, codAccepted: undefined };
    // The delay of a verified declaration has not passed since the last send.
    expect((await withProof({ visibilityDelayMs: 24 * 3_600_000 }, () => fullResolve(resolver, resolverToken, id, requestId, absent))).body.code).toBe('ABSENCE_EVIDENCE_INSUFFICIENT');
    // E-3: the carrier answered DUPLICATE_CLIENT_ORDER_CODE once for this row (recorded by 0048).
    await admin.query('UPDATE carrier_batch_results SET duplicate_code_seen_at = now() WHERE id = $1', [id]);
    expect((await fullResolve(resolver, resolverToken, id, requestId, absent)).body.code).toBe('ABSENCE_EVIDENCE_INSUFFICIENT');
    // FOUND with a waybill another row already has.
    const used = (await admin.query<{ w: string }>("SELECT waybill AS w FROM carrier_batch_results WHERE tenant_id = $1 AND carrier_code = 'GHN' AND waybill IS NOT NULL LIMIT 1", [world.a.id])).rows[0]!.w;
    expect((await fullResolve(resolver, resolverToken, id, requestId, { waybill: used })).body.code).toBe('WAYBILL_IN_USE');
    expect((await rowOf(id)).status).toBe('MANUAL_RECONCILIATION');
  });

  it('ONE-49 / X-6 only a manual row is resolved and requested; one open request per row', async () => {
    const s = await scenario();
    await faults(['TIMEOUT_BEFORE_CREATE']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const id = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.deposit.id])).rows[0]!.id;
    const open = (resultId: string) => h.http().post(`/carrier-results/${resultId}/reconciliation-requests`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ reason: 'xem lại' }).then((r) => r);
    expect((await open(id)).body.code).toBe('RESULT_NOT_RESOLVABLE');
    expect((await fullResolve(resolver, resolverToken, id, randomUUID())).body.code).toBe('RESULT_NOT_RESOLVABLE');
    const m = await manualRow(s.paid.id);
    expect((await open(m.id)).body).toMatchObject({ code: 'REQUEST_ALREADY_OPEN' });
    expect((await h.http().post(`/carrier-results/${randomUUID()}/reconciliation-requests`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ reason: 'x' })).status).toBe(404);
  });

  it('ONE-27 / ONE-28 the resolver who lost shop_manager is refused RESOLVER_NOT_ELIGIBLE, audited; the role is kept; the step not consumed', async () => {
    const s = await scenario();
    const { id, requestId } = await manualRow(s.deposit.id);
    const manager = (await admin.query<{ id: string }>("SELECT id FROM roles WHERE tenant_id = $1 AND code = 'shop_manager'", [world.a.id])).rows[0]!.id;
    await admin.query('DELETE FROM tenant_member_roles WHERE membership_id = $1 AND role_id = $2', [resolver.membershipId, manager]);
    try {
      const r = await fullResolve(resolver, resolverToken, id, requestId);
      expect([r.status, r.body.code]).toEqual([403, 'RESOLVER_NOT_ELIGIBLE']);
      expect(await refusals(id)).toEqual(['RESOLVER_NOT_ELIGIBLE']);
      expect((await rowOf(id)).status).toBe('MANUAL_RECONCILIATION');
      expect((await admin.query("SELECT 1 FROM tenant_member_roles mr JOIN roles r ON r.id = mr.role_id WHERE mr.membership_id = $1 AND r.code = 'carrier_outcome_resolver'", [resolver.membershipId])).rowCount).toBe(1);
    } finally {
      await admin.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)', [world.a.id, resolver.membershipId, manager]);
    }
  });

  it('ONE-23 / ONE-24 / ONE-26 a requester may not resolve: NO_ELIGIBLE_RESOLVER when nobody else could, SEPARATION_OF_DUTIES once someone could; another resolver proceeds', async () => {
    const s = await scenario();
    const { id } = await manualRow(s.deposit.id); // stays MANUAL_RECONCILIATION throughout: nothing here touches it
    const v2 = await scenario();
    const c = await admin.connect();
    let requestId: string;
    try {
      // A FILE_B placeholder (written directly; the File B start is tested elsewhere), whose request the resolver opens:
      // the resolver is then the requester and may not resolve it (O-13).
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.user_id', $1, true)", [world.a.staff.id]);
      await c.query("UPDATE order_export_versions SET submission_channel = 'FILE_B' WHERE id = $1", [v2.versionId]);
      await c.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, carrier_code, client_order_code, status, cod_sent, source, is_simulated, created_by, uncertain_at)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, 'GHN', $2, 'MANUAL_SUBMITTING', e.final_cod, 'MANUAL_IMPORT', true, $3, now()
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [v2.paid.id, `LSC-FB-${randomUUID().slice(0, 8)}`, world.a.staff.id],
      );
      await c.query('COMMIT');
      const placeholder = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [v2.paid.id])).rows[0]!.id;
      const opened = await h.http().post(`/carrier-results/${placeholder}/reconciliation-requests`).set(bearer(resolverToken)).set('Idempotency-Key', randomUUID()).send({ reason: 'không có trong file' });
      expect(opened.status, JSON.stringify(opened.body)).toBe(201);
      requestId = opened.body.requestId as string;
      const r1 = await fullResolve(resolver, resolverToken, placeholder, requestId, { codAccepted: '0' });
      expect([r1.status, r1.body.code]).toEqual([409, 'NO_ELIGIBLE_RESOLVER']); // ONE-26: nobody independent
      const second = await (async () => {
        const u = await makeMember('resolver2', ['shop_manager']);
        await grant(u.membershipId, 'carrier_outcome_resolver');
        return { u, token: (await login(h, u, world.a.slug)).accessToken };
      })();
      const r2 = await fullResolve(resolver, resolverToken, placeholder, requestId, { codAccepted: '0' });
      expect([r2.status, r2.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
      expect(await refusals(placeholder)).toEqual(['NO_ELIGIBLE_RESOLVER', 'SEPARATION_OF_DUTIES']);
      expect(await ruleOf(placeholder)).toMatchObject({ rule: 'REQUESTER' });
      // W-2: the placeholder is never ABSENT; FOUND by the independent resolver completes it.
      const cod = (await admin.query<{ c: string }>('SELECT cod_sent::text AS c FROM carrier_batch_results WHERE id = $1', [placeholder])).rows[0]!.c;
      expect((await fullResolve(second.u, second.token, placeholder, requestId, { outcome: 'CONFIRMED_ABSENT', waybill: undefined, codAccepted: undefined })).body.code).toBe('ABSENCE_EVIDENCE_INSUFFICIENT');
      const r3 = await fullResolve(second.u, second.token, placeholder, requestId, { codAccepted: cod });
      expect(r3.status, JSON.stringify(r3.body)).toBe(201);
      expect((await rowOf(placeholder)).status).toBe('SUCCEEDED');
      expect(await revoke(second.u.membershipId, 'carrier_outcome_resolver')).toMatchObject({ status: 200 });
    } finally {
      c.release();
    }
    expect((await rowOf(id)).status).toBe('MANUAL_RECONCILIATION');
  });

  it('STP-08 the acquisition order of ResolveCarrierOutcome (Round 27, BP): challenge row, users row, TOTP step, role lock (shared), version, result row, request, SoD, audit last; no exclusive role lock, no tenant_members row lock, no order lock, no policy head', async () => {
    const s = await scenario();
    const { id, requestId } = await manualRow(s.deposit.id);
    const challengeId = await challenge(resolverToken, id);
    const { seen, spy, restore } = recordCalls();
    spy(h.app.get(StepUpRepository), 'getForUpdate', 'challenge');
    spy(h.app.get(StepUpRepository), 'lockActor', 'users');
    spy(h.app.get(IdentityRepository), 'consumeTotpStep', 'totp-step');
    spy(h.app.get(FileBStartRepository), 'lockRolesShared', 'role-lock-shared');
    spy(h.app.get(MembersRepository), 'lockRoleChanges', 'role-lock-exclusive');
    spy(h.app.get(MembersRepository), 'lockMembership', 'tenant-members-row');
    spy(h.app.get(SubmissionGate), 'lockOrderExclusive', 'order-exclusive');
    spy(h.app.get(ExportRepository), 'lockOrderShared', 'order-shared');
    spy(h.app.get(PolicyReader), 'lock', 'policy-heads');
    spy(h.app.get(ExportRepository), 'lockOrders', 'orders');
    spy(h.app.get(SubmissionGate), 'versionState', 'version', (a) => a[2] === true);
    spy(h.app.get(CarrierResultRepository), 'get', 'result-row', (a) => a[2] === true);
    spy(h.app.get(ResolutionRepository), 'getRequest', 'request', (a) => a[2] === true);
    spy(h.app.get(ResolutionRepository), 'sodRefusal', 'sod');
    spy(h.app.get(AuditLog), 'record', 'audit');
    try {
      const r = await resolve(resolverToken, id, { requestId, challengeId, code: totp(resolver.totpSecret!, h.clock.now()), outcome: 'FOUND', waybill: 'GHNSTP080001', codAccepted: '300000', reason: 'thấy trên cổng hãng', evidence: { contentType: 'application/pdf', base64: PDF } });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    } finally {
      restore();
    }
    const order = ['challenge', 'users', 'totp-step', 'role-lock-shared', 'version', 'result-row', 'request', 'sod', 'audit'];
    const first = (name: string) => seen.indexOf(name);
    for (const name of order) expect(first(name), `${name} was reached (saw ${seen.join(', ')})`).toBeGreaterThanOrEqual(0);
    expect(order.map(first)).toEqual([...order.map(first)].sort((a, b) => a - b));
    // The shared role lock is taken once and never followed by an exclusive one (no upgrade); the ranks this action does not use are not taken.
    expect(seen.filter((n) => n === 'role-lock-shared')).toHaveLength(1);
    expect(seen).not.toContain('role-lock-exclusive');
    expect(seen).not.toContain('tenant-members-row');
    expect(seen).not.toContain('order-exclusive'); // BP rank 7 is skipped by this action, not violated
    expect(seen).not.toContain('order-shared');
    expect(seen).not.toContain('policy-heads');
    expect(seen).not.toContain('orders');
    // The first audit record follows the step-up and every row lock.
    expect(first('audit')).toBeGreaterThan(first('totp-step'));
    expect(first('audit')).toBeGreaterThan(seen.lastIndexOf('request'));
    expect(first('audit')).toBeGreaterThan(seen.lastIndexOf('result-row'));
  });

  it('ONE-29 a revocation of the resolver role during a resolution waits for it (the role lock): the resolution commits, then the role is revoked', async () => {
    const s = await scenario();
    const { id, requestId } = await manualRow(s.deposit.id);
    const repo = h.app.get(FileBStartRepository);
    const original = repo.lockRolesShared.bind(repo);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: (pid: number) => void;
    const pid = new Promise<number>((r) => (reached = r));
    Object.defineProperty(repo, 'lockRolesShared', {
      value: async (tx: Tx, tenantId: string) => {
        await original(tx, tenantId);
        reached((await queryOne(tx, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid);
        await gate;
      },
      configurable: true,
    });
    try {
      const first = fullResolve(resolver, resolverToken, id, requestId, { codAccepted: '300000' });
      const p = await pid;
      const second = revoke(resolver.membershipId, 'carrier_outcome_resolver');
      const deadline = Date.now() + 20_000;
      while (!(await admin.query('SELECT 1 FROM pg_locks l WHERE NOT l.granted AND $1 = ANY (pg_blocking_pids(l.pid))', [p])).rowCount) {
        if (Date.now() > deadline) throw new Error('the revocation did not wait');
        await new Promise((r) => setImmediate(r));
      }
      release();
      const [a, b] = await Promise.all([first, second]);
      expect([a.status, b.status]).toEqual([201, 200]);
    } finally {
      Object.defineProperty(repo, 'lockRolesShared', { value: original, configurable: true });
      await grant(resolver.membershipId, 'carrier_outcome_resolver');
    }
  });

  /** Holds a running resolution right after it took the shared role lock; `release` lets it go on, `restore` removes the hook. */
  const holdAtRoleLock = () => {
    const repo = h.app.get(FileBStartRepository);
    const original = repo.lockRolesShared.bind(repo);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: (pid: number) => void;
    const pid = new Promise<number>((r) => (reached = r));
    Object.defineProperty(repo, 'lockRolesShared', {
      value: async (tx: Tx, tenantId: string) => {
        await original(tx, tenantId);
        reached((await queryOne(tx, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid);
        await gate;
      },
      configurable: true,
    });
    return { pid, release, restore: () => Object.defineProperty(repo, 'lockRolesShared', { value: original, configurable: true }) };
  };
  const waitBlockedBy = async (pid: number) => {
    const deadline = Date.now() + 20_000;
    while (!(await admin.query('SELECT 1 FROM pg_locks l WHERE NOT l.granted AND $1 = ANY (pg_blocking_pids(l.pid))', [pid])).rowCount) {
      if (Date.now() > deadline) throw new Error('nothing waited on the resolution');
      await new Promise((r) => setImmediate(r));
    }
  };
  const selfRevoke = (token: string) => h.http().post('/me/dedicated-roles/revoke').set(bearer(token)).send({ role: 'carrier_outcome_resolver', reason: 'không còn phụ trách' }).then((r) => r);

  /** The members that hold the resolver role now. */
  const holders = async () =>
    (await admin.query<{ user_id: string; membership_id: string }>("SELECT m.user_id, m.id AS membership_id FROM tenant_members m JOIN tenant_member_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id WHERE m.tenant_id = $1 AND r.code = 'carrier_outcome_resolver'", [world.a.id])).rows;
  const ruleOf = async (resultId: string) => (await admin.query<{ data: { rule?: string; reason?: string } }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.resolution_refused' AND entity_id = $2 ORDER BY seq DESC LIMIT 1", [world.a.id, resultId])).rows[0]?.data;
  /** A File B placeholder written directly, created by `creator`, with an open request of `requester`. */
  const placeholder = async (creator: string, requester: string) => {
    const s = await scenario();
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.user_id', $1, true)", [creator]);
      await c.query("UPDATE order_export_versions SET submission_channel = 'FILE_B' WHERE id = $1", [s.versionId]);
      await c.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, carrier_code, client_order_code, status, cod_sent, source, is_simulated, created_by, uncertain_at)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, 'GHN', $2, 'MANUAL_SUBMITTING', e.final_cod, 'MANUAL_IMPORT', true, $3, now()
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [s.paid.id, `LSC-FB-${randomUUID().slice(0, 8)}`, creator],
      );
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const id = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0]!.id;
    const rc = await admin.connect();
    let requestId: string;
    try {
      await rc.query('BEGIN');
      await rc.query("SELECT set_config('app.user_id', $1, true)", [requester]); // O-13: the request is opened by the acting user
      requestId = ((await rc.query('INSERT INTO carrier_reconciliation_requests (tenant_id, result_id, requested_by, reason) VALUES ($1, $2, $3, $4) RETURNING id', [world.a.id, id, requester, 'không có trong file'])).rows[0] as { id: string }).id;
      await rc.query('COMMIT');
    } finally {
      rc.release();
    }
    return { id, requestId, scenario: s };
  };

  it('ONE-24 / ONE-26 the creator of the row (the File B starter) and a requester of a dispatch of the item may not resolve it: NO_ELIGIBLE_RESOLVER while nobody else could, SEPARATION_OF_DUTIES once someone could; each audited with its rule', async () => {
    // The resolver is the only holder of the role: every other holder is revoked first.
    for (const other of (await holders()).filter((m) => m.user_id !== resolver.id)) expect((await revoke(other.membership_id, 'carrier_outcome_resolver')).status).toBe(200);
    expect((await holders()).map((m) => m.user_id)).toEqual([resolver.id]);
    // (1) the starter of File B: created_by of the placeholder (the request is someone else's).
    const created = await placeholder(resolver.id, world.a.staff.id);
    const r1 = await fullResolve(resolver, resolverToken, created.id, created.requestId, { codAccepted: '0' });
    expect([r1.status, r1.body.code]).toEqual([409, 'NO_ELIGIBLE_RESOLVER']);
    expect(await ruleOf(created.id)).toMatchObject({ rule: 'CREATOR' });
    // (2) a requester of a dispatch of the item: the row is the system's (created_by NULL) with a system request.
    const s = await scenario();
    const manual = await manualRow(s.deposit.id);
    const dispatchId = (
      await admin.query<{ id: string }>(
        `INSERT INTO carrier_dispatches (tenant_id, version_id, decision_id, shipping_account_id, kind, item_count, requested_by)
         SELECT ai.tenant_id, ai.version_id, ai.decision_id, $2, 'RETRY_FAILED', 1, $3 FROM approval_items ai WHERE ai.id = $1 RETURNING id`,
        [s.deposit.id, account.id, resolver.id],
      )
    ).rows[0]!.id;
    await admin.query('INSERT INTO carrier_dispatch_items (tenant_id, dispatch_id, approval_item_id) VALUES ($1, $2, $3)', [world.a.id, dispatchId, s.deposit.id]);
    const r2 = await fullResolve(resolver, resolverToken, manual.id, manual.requestId, { codAccepted: '300000' });
    expect([r2.status, r2.body.code]).toEqual([409, 'NO_ELIGIBLE_RESOLVER']);
    expect(await ruleOf(manual.id)).toMatchObject({ rule: 'DISPATCH_REQUESTER' });
    // Someone independent now holds the role: the same two refusals are SEPARATION_OF_DUTIES (403), and nothing was written.
    const second = await makeMember('resolver3', ['shop_manager']);
    await grant(second.membershipId, 'carrier_outcome_resolver');
    await login(h, second, world.a.slug); // enrols TOTP: only an enrolled holder counts as eligible
    try {
      const r3 = await fullResolve(resolver, resolverToken, created.id, created.requestId, { codAccepted: '0' });
      const r4 = await fullResolve(resolver, resolverToken, manual.id, manual.requestId, { codAccepted: '300000' });
      expect([[r3.status, r3.body.code], [r4.status, r4.body.code]]).toEqual([[403, 'SEPARATION_OF_DUTIES'], [403, 'SEPARATION_OF_DUTIES']]);
    } finally {
      expect((await revoke(second.membershipId, 'carrier_outcome_resolver')).status).toBe(200);
    }
    // The order stays locked: the live row blocks another submission of the item and nothing is sent.
    const callsBefore = { ...sim().calls };
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'MANUAL_RECONCILIATION' });
    expect({ ...sim().calls }).toEqual(callsBefore);
    for (const id of [created.id, manual.id]) {
      expect((await rowOf(id)).resolution_id).toBeNull();
      expect(['MANUAL_SUBMITTING', 'MANUAL_RECONCILIATION']).toContain((await rowOf(id)).status);
    }
  });

  it('ONE-29 / ONE-28 a resolution that starts while the revocation of its resolver role holds the role lock waits for it, then sees the loss: RESOLVER_ROLE_MISSING, nothing written', async () => {
    const s = await scenario();
    const { id, requestId } = await manualRow(s.deposit.id);
    const victim = await makeMember('resolver4', ['shop_manager']);
    await grant(victim.membershipId, 'carrier_outcome_resolver');
    const victimToken = (await login(h, victim, world.a.slug)).accessToken;
    const challengeId = await challenge(victimToken, id); // issued while the role is still held
    const code = totp(victim.totpSecret!, h.clock.now());
    const repo = h.app.get(MembersRepository);
    const original = repo.lockRoleChanges.bind(repo);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: (pid: number) => void;
    const pid = new Promise<number>((r) => (reached = r));
    Object.defineProperty(repo, 'lockRoleChanges', {
      value: async (tx: Tx, ...rest: unknown[]) => {
        await (original as (...a: unknown[]) => Promise<unknown>)(tx, ...rest);
        reached((await queryOne(tx, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid);
        await gate;
      },
      configurable: true,
    });
    try {
      const revoking = revoke(victim.membershipId, 'carrier_outcome_resolver');
      const holder = await Promise.race([pid, revoking.then((r) => Promise.reject(new Error(`the revocation ended before the hook: ${JSON.stringify(r.body)}`)))]);
      // The member is authenticated now (the role is still held), then the use case waits for the shared role lock.
      const resolving = resolve(victimToken, id, { requestId, challengeId, code, outcome: 'FOUND', waybill: `GHN${randomBytes(5).toString('hex').toUpperCase()}`, codAccepted: '300000', reason: 'thấy trên cổng hãng', evidence: { contentType: 'application/pdf', base64: PDF } });
      await waitBlockedBy(holder);
      release();
      const [rv, res] = await Promise.all([revoking, resolving]);
      expect(rv.status, JSON.stringify(rv.body)).toBe(200);
      expect([res.status, res.body.code], JSON.stringify(res.body)).toEqual([403, 'RESOLVER_ROLE_MISSING']);
      expect(await refusals(id)).toEqual(['RESOLVER_ROLE_MISSING']); // audited in its own transaction
      expect((await rowOf(id)).status).toBe('MANUAL_RECONCILIATION');
      expect((await rowOf(id)).resolution_id).toBeNull();
    } finally {
      Object.defineProperty(repo, 'lockRoleChanges', { value: original, configurable: true });
      release();
    }
  });

  it('ROL-20 the only independent resolver gives up their role during a resolution: the revocation waits, the resolution commits; the next call is refused and the other row stays MANUAL_RECONCILIATION', async () => {
    const s = await scenario();
    const first = await manualRow(s.deposit.id);
    const other = await manualRow(s.paid.id);
    const held = holdAtRoleLock();
    try {
      const holders = async () => (await admin.query("SELECT count(*)::int AS n FROM tenant_member_roles m JOIN roles r ON r.id = m.role_id WHERE m.tenant_id = $1 AND r.code = 'carrier_outcome_resolver'", [world.a.id])).rows[0].n;
      expect(await holders(), 'the resolver is the only holder of the role in the shop').toBe(1);
      const running = fullResolve(resolver, resolverToken, first.id, first.requestId, { codAccepted: '300000' });
      const pid = await held.pid;
      const revoking = selfRevoke(resolverToken);
      await waitBlockedBy(pid);
      held.release();
      const [res, rev] = await Promise.all([running, revoking]);
      expect([res.status, rev.status], JSON.stringify([res.body, rev.body])).toEqual([201, 200]);
      expect((await rowOf(first.id)).status).toBe('SUCCEEDED');
      // The next call by that member is refused already at the challenge (the permission is gone), and nobody eligible is
      // left: the other row is untouched.
      const again = await h.http().post('/step-up/challenges').set(bearer(resolverToken)).send({ action: 'carrier_outcome_resolve', targetType: 'carrier_result', targetId: other.id });
      expect([again.status, again.body.code]).toEqual([403, 'FORBIDDEN']);
      const direct = await resolve(resolverToken, other.id, { requestId: other.requestId, challengeId: randomUUID(), code: '000000', outcome: 'FOUND', waybill: 'GHN0000', codAccepted: '300000', reason: 'x', evidence: { contentType: 'application/pdf', base64: Buffer.from('%PDF-1.4 x').toString('base64') } });
      expect(direct.status, JSON.stringify(direct.body)).toBe(403);
      expect(await holders(), 'nobody eligible is left').toBe(0);
      expect((await rowOf(other.id)).status).toBe('MANUAL_RECONCILIATION');
      expect((await admin.query('SELECT status FROM carrier_reconciliation_requests WHERE id = $1', [other.requestId])).rows[0].status).toBe('OPEN');
    } finally {
      held.restore();
      await grant(resolver.membershipId, 'carrier_outcome_resolver');
    }
  });

  it('ROL-28 a member with the restricted token gives up their own role while a resolution holds the role lock: the revocation waits until it ends', async () => {
    const s = await scenario();
    const { id, requestId } = await manualRow(s.deposit.id);
    // A shop_manager has privileged permissions, so a member without TOTP logs in with the restricted (enrolment) token.
    const restricted = await makeMember('restricted', ['shop_manager']);
    const first = await h.http().post('/auth/login').send({ email: restricted.email, password: restricted.password, tenant: world.a.slug });
    expect(first.body.status, JSON.stringify(first.body)).toBe('mfa_enrollment_required');
    const restrictedToken = first.body.accessToken as string;
    await grant(restricted.membershipId, 'carrier_outcome_resolver');
    expect((await h.http().get('/orders').set(bearer(restrictedToken))).body.code).toBe('MFA_ENROLLMENT_REQUIRED');
    const held = holdAtRoleLock();
    try {
      const running = fullResolve(resolver, resolverToken, id, requestId, { codAccepted: '300000' });
      const pid = await held.pid;
      const revoking = selfRevoke(restrictedToken);
      await waitBlockedBy(pid);
      held.release();
      const [res, rev] = await Promise.all([running, revoking]);
      expect([res.status, rev.status], JSON.stringify([res.body, rev.body])).toEqual([201, 200]);
      expect(rev.body).toMatchObject({ changed: true, member: { id: restricted.membershipId } });
    } finally {
      held.restore();
    }
    // Still restricted (no TOTP), but the dedicated role is gone.
    expect((await admin.query("SELECT count(*)::int AS n FROM tenant_member_roles m JOIN roles r ON r.id = m.role_id WHERE m.membership_id = $1 AND r.code = 'carrier_outcome_resolver'", [restricted.membershipId])).rows[0].n).toBe(0);
  });

  it('SR-07 the reasons typed above are not in the audit log', () => expectNotInAuditLog(admin, world.a.id, 'carrier_result_resolutions.reason'));

  it('the role conditions in order (O-21, A-3)', () => {
    expect(resolverRoleRefusal(['shop_manager'])).toBe('RESOLVER_ROLE_MISSING');
    expect(resolverRoleRefusal(['carrier_outcome_resolver', 'shop_manager', 'carrier_file_submitter'])).toBe('ROLE_CONFLICT');
    expect(resolverRoleRefusal(['carrier_outcome_resolver', 'order_staff'])).toBe('RESOLVER_NOT_ELIGIBLE');
    expect(resolverRoleRefusal(['carrier_outcome_resolver', 'shop_owner'])).toBeNull();
  });
});
