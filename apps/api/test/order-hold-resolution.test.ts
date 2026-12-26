import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLog } from '../src/modules/audit/application/audit-log.port';
import { ExportRepository, FileStore } from '../src/modules/exports/application/ports';
import { SubmissionGate } from '../src/modules/exports/application/submission-gate';
import { IdentityRepository, MembersRepository, StepUpRepository } from '../src/modules/identity/application/ports';
import { PolicyReader } from '../src/modules/policies/application/policies';
import { FileBStartRepository } from '../src/modules/shipping/application/file-b-start-ports';
import { OrderHoldRepository } from '../src/modules/shipping/application/order-hold-ports';
import { type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { MAX_TRIES, ProcessDispatchItem, RetryLaterError } from '../src/modules/shipping/application/dispatch';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { holdResolverRoleRefusal } from '../src/modules/shipping/domain/hold-resolution';
import { addMember, createUser } from '../src/modules/tenancy/infrastructure/provisioning';
import type { Tx } from '../src/shared/application/transaction';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import { totp } from '../src/shared/infrastructure/security/totp';
import { FROM_REQUEST } from './support/audit-trace';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { recordCalls } from './support/call-order';
import { expectNotInAuditLog } from './support/typed-texts';
import { createWorld, type TestUser, type World } from './support/world';

const PDF = Buffer.from('%PDF-1.4\n% evidence\n').toString('base64');
const ACTION = 'shipment_hold_resolve';

/**
 * Phase 11 step 12d (ADR-016 amendment of 2026-12-12, H-3, H-6; docs/phase-11/HOLD_DESIGN_12A.md §6): ResolveHold and the read of a
 * hold. HOLD-15 … HOLD-20; STP-01 and STP-05 for the third protected action (`shipment_hold_resolve`).
 */
describe('POST /orders/:id/hold-resolution and GET /orders/:id/hold (12d)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let ownerB: string;
  let socialId: string;
  let account: ShippingAccountRow;
  /** shop_manager + carrier_reconciliation_resolver, TOTP enrolled by the first login. */
  let resolver: TestUser;
  let resolverToken: string;

  const makeMember = async (name: string, roleCodes: string[]): Promise<TestUser> => {
    const sfx = randomBytes(3).toString('hex');
    const password = `Pw-${randomBytes(9).toString('base64url')}`;
    const id = await createUser(admin, { email: `${name}.${sfx}@example.test`, displayName: `${name} ${sfx}`, password });
    return { id, email: `${name}.${sfx}@example.test`, password, membershipId: await addMember(admin, { tenantId: world.a.id, userId: id, roleCodes }) };
  };
  const grant = async (membershipId: string, role: string) => {
    const g = await h.http().post(`/members/${membershipId}/dedicated-roles/grant`).set(bearer(owner)).send({ role, reason: 'đối soát' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
  };
  const revoke = (membershipId: string, role: string) => h.http().post(`/members/${membershipId}/dedicated-roles/revoke`).set(bearer(owner)).send({ role, reason: 'đổi' }).then((r) => r);
  const secondResolver = async () => {
    const u = await makeMember('resolver2', ['shop_manager']);
    await grant(u.membershipId, 'carrier_reconciliation_resolver');
    return { u, token: (await login(h, u, world.a.slug)).accessToken };
  };

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'hrs');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    ownerB = (await login(h, world.b.owner, world.b.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
    resolver = await makeMember('resolver', ['shop_manager']);
    await grant(resolver.membershipId, 'carrier_reconciliation_resolver');
    resolverToken = (await login(h, resolver, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const scenario = () => approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  const submit = (approvalItemId: string) => h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId, shippingAccountId: account.id });
  const report = async (orderId: string, token = owner, waybill = `GHN-LATE-${randomUUID().slice(0, 6)}`) => {
    const r = await h.http().post(`/orders/${orderId}/hold-reports`).set(bearer(token)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'GHN', waybill, reason: 'khách báo có hai vận đơn' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r;
  };
  /** A fresh 15-minute window, so no earlier challenge or code counts. */
  const challenge = async (token: string, orderId: string) => {
    h.clock.advance(16 * 60_000);
    const r = await h.http().post('/step-up/challenges').set(bearer(token)).send({ action: ACTION, targetType: 'order', targetId: orderId });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.challengeId as string;
  };
  const resolve = (token: string, orderId: string, body: Record<string, unknown>, key: string = randomUUID()) =>
    h.http().post(`/orders/${orderId}/hold-resolution`).set(bearer(token)).set('Idempotency-Key', key).send(body).then((r) => r);
  const fullResolve = async (user: TestUser, token: string, orderId: string, over: Record<string, unknown> = {}) => {
    const challengeId = await challenge(token, orderId);
    return resolve(token, orderId, { challengeId, code: totp(user.totpSecret!, h.clock.now()), decision: 'EXTRA_WAYBILL_CANCELLED', reason: 'đã huỷ vận đơn thừa ở hãng', evidence: { contentType: 'application/pdf', base64: PDF }, ...over });
  };
  const holdOf = async (orderId: string) => (await admin.query<{ state: string; case_no: number; resolved_by: string | null }>('SELECT state, case_no, resolved_by FROM order_holds WHERE order_id = $1', [orderId])).rows[0];
  const count = async (sql: string, args: unknown[]) => (await admin.query<{ n: number }>(sql, args)).rows[0]!.n;
  const refusals = async (orderId: string) =>
    (await admin.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'order.hold_resolution_refused' AND entity_id = $2::text ORDER BY seq", [world.a.id, orderId])).rows.map((r) => r.data);
  const dispatchAs = async (token: string, s: Awaited<ReturnType<typeof scenario>>) => {
    const d = await h.http().post(`/export-versions/${s.versionId}/dispatch`).set(bearer(token)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: account.id });
    expect(d.status, JSON.stringify(d.body)).toBe(202);
    const jobs = (await admin.query<{ payload: { dispatchItemId: string } }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.submit_item' AND payload->>'dispatchId' = $2", [world.a.id, d.body.dispatchId])).rows;
    for (const j of jobs) {
      for (let i = 0; i <= MAX_TRIES; i++) {
        try {
          await h.app.get(ProcessDispatchItem).execute(world.a.id, j.payload.dispatchItemId);
          break;
        } catch (e) {
          if (!(e instanceof RetryLaterError)) throw e;
        }
      }
    }
  };

  it('HOLD-15 / STP-01 the resolver releases an OPEN hold with a step-up: 201, the RESOLVED event with the reason and stored evidence, audit with the step, outbox; the order can be submitted again; a replay changes nothing', async () => {
    const s = await scenario();
    await report(s.orders.deposit);
    expect(await submit(s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'ORDER_HOLD_OPEN' });
    const challengeId = await challenge(resolverToken, s.orders.deposit);
    const body = { challengeId, code: totp(resolver.totpSecret!, h.clock.now()), decision: 'EXTRA_WAYBILL_CANCELLED', reason: 'đã huỷ vận đơn thừa ở hãng', evidence: { contentType: 'application/pdf', base64: PDF } };
    const key = randomUUID();
    const r = await resolve(resolverToken, s.orders.deposit, body, key);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ orderId: s.orders.deposit, caseNo: 1, decision: 'EXTRA_WAYBILL_CANCELLED', state: 'RESOLVED' });
    expect(await holdOf(s.orders.deposit)).toEqual({ state: 'RESOLVED', case_no: 1, resolved_by: resolver.id });
    const ev = (await admin.query<{ kind: string; actor_user_id: string; reason: string; evidence_storage_key: string; detail: Record<string, unknown> }>(
      "SELECT e.kind, e.actor_user_id, e.reason, e.evidence_storage_key, e.detail FROM order_hold_events e JOIN order_holds o ON o.id = e.hold_id WHERE o.order_id = $1 AND e.kind = 'RESOLVED'",
      [s.orders.deposit],
    )).rows;
    expect(ev).toEqual([{ kind: 'RESOLVED', actor_user_id: resolver.id, reason: 'đã huỷ vận đơn thừa ở hãng', evidence_storage_key: expect.stringMatching(/^t\/.+\/order-holds\/.+\/1-[0-9a-f]{64}\.pdf$/), detail: expect.objectContaining({ decision: 'EXTRA_WAYBILL_CANCELLED' }) }]);
    expect(await count('SELECT count(*)::int AS n FROM stored_files WHERE tenant_id = $1 AND storage_key = $2', [world.a.id, ev[0]!.evidence_storage_key])).toBe(1);
    const audit = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'order.hold_resolved' AND entity_id = $2::text", [world.a.id, s.orders.deposit])).rows;
    expect(audit).toEqual([{ data: expect.objectContaining({ decision: 'EXTRA_WAYBILL_CANCELLED', caseNo: 1, stepUp: { method: 'totp', step: expect.any(Number) } }) }]);
    expect(await count("SELECT count(*)::int AS n FROM outbox_events WHERE tenant_id = $1 AND topic = 'order.hold_resolved' AND payload->>'orderId' = $2", [world.a.id, s.orders.deposit])).toBe(1);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'SUCCEEDED' }); // the gate is open again
    h.clock.advance(60_000);
    const before = await count('SELECT count(*)::int AS n FROM order_hold_events e JOIN order_holds o ON o.id = e.hold_id WHERE o.order_id = $1', [s.orders.deposit]);
    const again = await resolve(resolverToken, s.orders.deposit, body, key);
    expect([again.status, again.body]).toEqual([201, r.body]);
    expect(await count('SELECT count(*)::int AS n FROM order_hold_events e JOIN order_holds o ON o.id = e.hold_id WHERE o.order_id = $1', [s.orders.deposit])).toBe(before);
  });

  it('HOLD-16 / STP-01 / STP-05 no challenge, a wrong code, a challenge of another order, an expired and a consumed challenge are refused 401 STEP_UP_REQUIRED, nothing written; a missing code is 400; a new key needs a new challenge and code', async () => {
    const s = await scenario();
    const other = await scenario();
    await report(s.orders.deposit);
    const state = () => holdOf(s.orders.deposit);
    const open = { state: 'OPEN', case_no: 1, resolved_by: null };
    const stepUp = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
    const base = { decision: 'NO_DUPLICATE', reason: 'báo nhầm', evidence: { contentType: 'application/pdf', base64: PDF } };
    // No challenge at all (an id that was never issued).
    expect(stepUp(await resolve(resolverToken, s.orders.deposit, { ...base, challengeId: randomUUID(), code: totp(resolver.totpSecret!, h.clock.now()) }))).toEqual([401, 'STEP_UP_REQUIRED']);
    // A wrong code.
    const c1 = await challenge(resolverToken, s.orders.deposit);
    expect(stepUp(await resolve(resolverToken, s.orders.deposit, { ...base, challengeId: c1, code: '000000' }))).toEqual([401, 'STEP_UP_REQUIRED']);
    // A challenge issued for another order.
    const cOther = await challenge(resolverToken, other.orders.deposit);
    expect(stepUp(await resolve(resolverToken, s.orders.deposit, { ...base, challengeId: cOther, code: totp(resolver.totpSecret!, h.clock.now()) }))).toEqual([401, 'STEP_UP_REQUIRED']);
    // An expired challenge.
    const cOld = await challenge(resolverToken, s.orders.deposit);
    h.clock.advance(6 * 60_000);
    expect(stepUp(await resolve(resolverToken, s.orders.deposit, { ...base, challengeId: cOld, code: totp(resolver.totpSecret!, h.clock.now()) }))).toEqual([401, 'STEP_UP_REQUIRED']);
    // No code at all: the body is invalid.
    expect((await resolve(resolverToken, s.orders.deposit, { ...base, challengeId: c1 })).status).toBe(400);
    expect(await state()).toEqual(open);
    expect(await count("SELECT count(*)::int AS n FROM order_hold_events e JOIN order_holds o ON o.id = e.hold_id WHERE o.order_id = $1 AND e.kind = 'RESOLVED'", [s.orders.deposit])).toBe(0);
    // A good resolution, then the STP-05 rules on the next case.
    const ok = await fullResolve(resolver, resolverToken, s.orders.deposit, { decision: 'NO_DUPLICATE' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    await report(s.orders.deposit); // case 2
    const consumed = await h.http().post(`/orders/${s.orders.deposit}/hold-resolution`).set(bearer(resolverToken)).set('Idempotency-Key', randomUUID()).send({ ...base, challengeId: (await admin.query<{ id: string }>('SELECT id FROM step_up_challenges WHERE target_id = $1 AND consumed_at IS NOT NULL', [s.orders.deposit])).rows[0]!.id, code: totp(resolver.totpSecret!, h.clock.now()) });
    expect(stepUp(consumed)).toEqual([401, 'STEP_UP_REQUIRED']);
    // A new challenge with the used code (no time has passed, so only the step already used can refuse it).
    const issued = await h.http().post('/step-up/challenges').set(bearer(resolverToken)).send({ action: ACTION, targetType: 'order', targetId: s.orders.deposit });
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    const sameCode = await resolve(resolverToken, s.orders.deposit, { ...base, challengeId: issued.body.challengeId, code: totp(resolver.totpSecret!, h.clock.now()) });
    expect(stepUp(sameCode)).toEqual([401, 'STEP_UP_REQUIRED']);
    expect((await admin.query('SELECT reason_code FROM step_up_failed_verifications WHERE challenge_id = $1', [issued.body.challengeId])).rows).toEqual([{ reason_code: 'STEP_ALREADY_USED' }]);
    expect(await state()).toEqual({ state: 'OPEN', case_no: 2, resolved_by: null });
  });

  it('HOLD-17 refusals: no permission 403, another shop or unknown order 404, no hold or an already resolved hold 409 HOLD_NOT_OPEN, bad evidence 400, an unknown decision 400', async () => {
    const s = await scenario();
    const body = { challengeId: randomUUID(), code: '123456', decision: 'NO_DUPLICATE', reason: 'x', evidence: { contentType: 'application/pdf', base64: PDF } };
    expect((await resolve(owner, s.orders.deposit, body)).status).toBe(403); // shop_owner holds no shipments.reconciliation.resolve
    expect((await resolve(staff, s.orders.deposit, body)).status).toBe(403);
    expect((await resolve(ownerB, s.orders.deposit, body)).status).toBe(404);
    expect((await resolve(resolverToken, randomUUID(), body)).status).toBe(404);
    const clear = await fullResolve(resolver, resolverToken, s.orders.deposit);
    expect([clear.status, clear.body.code]).toEqual([409, 'HOLD_NOT_OPEN']);
    await report(s.orders.deposit);
    expect((await fullResolve(resolver, resolverToken, s.orders.deposit, { evidence: { contentType: 'image/png', base64: PDF } })).body.code).toBe('EVIDENCE_TYPE_MISMATCH');
    expect((await fullResolve(resolver, resolverToken, s.orders.deposit, { decision: 'KEEP_LATE_WAYBILL' })).status).toBe(400);
    expect((await fullResolve(resolver, resolverToken, s.orders.deposit, { reason: ' ' })).status).toBe(400);
    expect((await holdOf(s.orders.deposit))!.state).toBe('OPEN');
    expect((await fullResolve(resolver, resolverToken, s.orders.deposit)).status).toBe(201);
    const done = await fullResolve(resolver, resolverToken, s.orders.deposit);
    expect([done.status, done.body.code]).toEqual([409, 'HOLD_NOT_OPEN']);
  });

  it('HOLD-18 H-3 / A-5 the reporter and a dispatch requester may not resolve: NO_ELIGIBLE_RESOLVER while nobody else could, SEPARATION_OF_DUTIES once someone could; the other resolver proceeds', async () => {
    const s = await scenario();
    const mgr = await makeMember('reporter-mgr', ['shop_manager']); // reports (shop_manager) and also holds the resolver role below
    await grant(mgr.membershipId, 'carrier_reconciliation_resolver');
    const mgrToken = (await login(h, mgr, world.a.slug)).accessToken;
    await report(s.orders.deposit, mgrToken);
    // `resolver` (set up in beforeAll) is independent, so the reporter's own attempt is SEPARATION_OF_DUTIES, not NO_ELIGIBLE_RESOLVER.
    const ch1 = await challenge(mgrToken, s.orders.deposit);
    const r1 = await resolve(mgrToken, s.orders.deposit, { challengeId: ch1, code: totp(mgr.totpSecret!, h.clock.now()), decision: 'EXTRA_WAYBILL_CANCELLED', reason: 'x', evidence: { contentType: 'application/pdf', base64: PDF } });
    expect([r1.status, r1.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
    expect((await admin.query('SELECT consumed_at FROM step_up_challenges WHERE id = $1', [ch1])).rows).toEqual([{ consumed_at: null }]); // the refusal rolled the step-up back
    expect((await refusals(s.orders.deposit))[0]).toMatchObject({ reason: 'SEPARATION_OF_DUTIES', rule: 'HOLD_REPORTER' });
    expect((await holdOf(s.orders.deposit))!.state).toBe('OPEN');
    // Only the reporter holds the role: nobody independent (the shared resolver role of the shop is revoked for the moment).
    expect((await revoke(resolver.membershipId, 'carrier_reconciliation_resolver')).status).toBe(200);
    try {
      const r2 = await fullResolve(mgr, mgrToken, s.orders.deposit);
      expect([r2.status, r2.body.code]).toEqual([409, 'NO_ELIGIBLE_RESOLVER']);
      expect((await refusals(s.orders.deposit)).map((d) => d.reason)).toEqual(['SEPARATION_OF_DUTIES', 'NO_ELIGIBLE_RESOLVER']);
      expect((await holdOf(s.orders.deposit))!.state).toBe('OPEN');
    } finally {
      await grant(resolver.membershipId, 'carrier_reconciliation_resolver');
    }
    // The independent resolver proceeds; the reporter's grant is removed afterwards so the other tests keep a single resolver.
    expect((await fullResolve(resolver, resolverToken, s.orders.deposit)).status).toBe(201);
    expect((await holdOf(s.orders.deposit))!.resolved_by).toBe(resolver.id);
    expect((await revoke(mgr.membershipId, 'carrier_reconciliation_resolver')).status).toBe(200);

    // A person who dispatched the order: excluded by A-5 (DISPATCH_REQUESTER), even without reporting.
    const d = await scenario();
    await dispatchAs(resolverToken, d);
    await report(d.orders.deposit, owner);
    const other = await secondResolver();
    try {
      const r3 = await fullResolve(resolver, resolverToken, d.orders.deposit);
      expect([r3.status, r3.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
      expect((await refusals(d.orders.deposit))[0]).toMatchObject({ rule: 'CREATOR' }) // a dispatched row is created by the dispatcher, so the creator rule answers first;
      expect((await fullResolve(other.u, other.token, d.orders.deposit)).status).toBe(201); // the independent holder proceeds
    } finally {
      expect((await revoke(other.u.membershipId, 'carrier_reconciliation_resolver')).status).toBe(200);
    }
    // Both holders excluded: one dispatched the order, the other reported it. Nobody independent is left: NO_ELIGIBLE_RESOLVER for each, the hold stays OPEN.
    const e = await scenario();
    const dispatcher = await makeMember('dispatcher2', ['shop_manager']);
    await grant(dispatcher.membershipId, 'carrier_reconciliation_resolver');
    const dispatcherToken = (await login(h, dispatcher, world.a.slug)).accessToken;
    try {
      await dispatchAs(dispatcherToken, e);
      await report(e.orders.deposit, resolverToken); // the other holder reports
      const r4 = await fullResolve(dispatcher, dispatcherToken, e.orders.deposit);
      expect([r4.status, r4.body.code]).toEqual([409, 'NO_ELIGIBLE_RESOLVER']);
      const r5 = await fullResolve(resolver, resolverToken, e.orders.deposit);
      expect([r5.status, r5.body.code]).toEqual([409, 'NO_ELIGIBLE_RESOLVER']);
      expect((await refusals(e.orders.deposit)).map((x) => x.rule)).toEqual(['CREATOR', 'HOLD_REPORTER']);
      expect((await holdOf(e.orders.deposit))!.state).toBe('OPEN');
    } finally {
      expect((await revoke(dispatcher.membershipId, 'carrier_reconciliation_resolver')).status).toBe(200);
    }
  });

  it('HOLD-19 GET /orders/:id/hold: the events with the reporter, the reason and the decision, without any file bytes; shop_owner lacks read_evidence (403); another shop, an unknown and a hold-less order are 404', async () => {
    const s = await scenario();
    expect((await h.http().get(`/orders/${s.orders.deposit}/hold`).set(bearer(resolverToken))).status).toBe(404); // no hold yet
    await report(s.orders.deposit, owner, 'GHN-READ-1');
    expect((await h.http().get(`/orders/${s.orders.deposit}/hold`).set(bearer(owner))).status).toBe(403);
    expect((await h.http().get(`/orders/${s.orders.deposit}/hold`).set(bearer(ownerB))).status).toBe(404); // another shop's order: 404 for anyone, before the permission
    expect((await h.http().get(`/orders/${randomUUID()}/hold`).set(bearer(resolverToken))).status).toBe(404);
    expect((await fullResolve(resolver, resolverToken, s.orders.deposit)).status).toBe(201);
    const r = await h.http().get(`/orders/${s.orders.deposit}/hold`).set(bearer(resolverToken));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ orderId: s.orders.deposit, state: 'RESOLVED', caseNo: 1, resolvedBy: resolver.id });
    expect(r.body.events.map((e: { kind: string; actorUserId: string; hasEvidence: boolean }) => [e.kind, e.actorUserId, e.hasEvidence])).toEqual([
      ['OPENED', world.a.owner.id, false],
      ['RESOLVED', resolver.id, true],
    ]);
    expect(r.body.events[0].detail).toMatchObject({ evidence: { waybill: 'GHN-READ-1' } });
    expect(JSON.stringify(r.body)).not.toMatch(/order-holds\/|storage/i);
  });

  it('HOLD-22 GET /orders/:id/hold/events/:eventId/evidence: the stored file with its digest, attachment and no-store, every read audited; read_evidence needed; an event without a file, another shop, another order and an unknown event are 404; a damaged stored file is a 500, never served', async () => {
    const s = await scenario();
    await report(s.orders.deposit, owner, 'GHN-EVID-1');
    expect((await fullResolve(resolver, resolverToken, s.orders.deposit)).status).toBe(201);
    const view = await h.http().get(`/orders/${s.orders.deposit}/hold`).set(bearer(resolverToken));
    const events = view.body.events as { id: string; kind: string; hasEvidence: boolean }[];
    const opened = events.find((e) => e.kind === 'OPENED')!;
    const resolved = events.find((e) => e.kind === 'RESOLVED')!;
    const url = (order: string, ev: string) => `/orders/${order}/hold/events/${ev}/evidence`;
    const ok = await h.http().get(url(s.orders.deposit, resolved.id)).set(bearer(resolverToken)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toMatch(/^application\/pdf/);
    expect(ok.headers['content-disposition']).toMatch(/^attachment; filename="hold-1-[0-9a-f]{12}\.pdf"$/);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.headers['x-content-sha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.isBuffer(ok.body) && ok.body.equals(Buffer.from(PDF, 'base64'))).toBe(true);
    const audit = (await admin.query("SELECT actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND action = 'order.hold_evidence_read' AND entity_id = $2::text", [world.a.id, s.orders.deposit])).rows;
    expect(audit).toEqual([{ actor_user_id: resolver.id, data: { eventId: resolved.id, caseNo: 1, evidenceSha256: ok.headers['x-content-sha256'], ...FROM_REQUEST } }]);

    expect((await h.http().get(url(s.orders.deposit, resolved.id)).set(bearer(owner))).status).toBe(403); // shop_owner lacks read_evidence
    expect((await h.http().get(url(s.orders.deposit, opened.id)).set(bearer(resolverToken))).status).toBe(404); // no file on this event
    expect((await h.http().get(url(s.orders.deposit, resolved.id)).set(bearer(ownerB))).status).toBe(404);
    expect((await h.http().get(url(s.orders.deposit, randomUUID())).set(bearer(resolverToken))).status).toBe(404);
    const holdless = await scenario();
    expect((await h.http().get(url(holdless.orders.deposit, resolved.id)).set(bearer(resolverToken))).status).toBe(404); // an order without a hold
    const other = await scenario();
    await report(other.orders.deposit, owner, 'GHN-EVID-2');
    expect((await h.http().get(url(other.orders.deposit, resolved.id)).set(bearer(resolverToken))).status).toBe(404); // an event of another order's hold
    expect(await count("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'order.hold_evidence_read'", [world.a.id])).toBe(1); // refusals are not reads

    // The file store answers other bytes than the digest in the key (a damaged store): never served.
    const store = h.app.get(FileStore);
    const real = store.get.bind(store);
    store.get = async () => Buffer.from('%PDF-1.4 tampered');
    try {
      expect((await h.http().get(url(s.orders.deposit, resolved.id)).set(bearer(resolverToken))).status).toBe(500);
    } finally {
      store.get = real;
    }
    expect((await h.http().get(url(s.orders.deposit, resolved.id)).set(bearer(resolverToken))).status).toBe(200);
  });

  it('HOLD-21 the resolution takes the order lock FOR UPDATE (Round 27): while another transaction holds the order row it waits, then commits', async () => {
    const s = await scenario();
    await report(s.orders.deposit);
    const challengeId = await challenge(resolverToken, s.orders.deposit);
    const body = { challengeId, code: totp(resolver.totpSecret!, h.clock.now()), decision: 'NO_DUPLICATE', reason: 'báo nhầm', evidence: { contentType: 'application/pdf', base64: PDF } };
    const holder = await admin.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM orders WHERE id = $1 FOR SHARE', [s.orders.deposit]); // what a submission holds
      const pending = resolve(resolverToken, s.orders.deposit, body);
      let waiting = 0;
      for (let i = 0; i < 100 && waiting === 0; i++) {
        waiting = await count("SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%FROM orders%FOR UPDATE%'", []);
        if (waiting === 0) await new Promise((r) => setTimeout(r, 50));
      }
      expect(waiting).toBeGreaterThan(0);
      expect((await holdOf(s.orders.deposit))!.state).toBe('OPEN'); // nothing committed while it waits
      await holder.query('COMMIT');
      const r = await pending;
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
    expect((await holdOf(s.orders.deposit))!.state).toBe('RESOLVED');
  });

  it('STP-08 the acquisition order of ResolveHold (Round 27, BP): challenge row, users row, TOTP step, role lock (shared), order (exclusive), hold row, SoD, audit last; no exclusive role lock, no tenant_members row lock, no policy head', async () => {
    const s = await scenario();
    await report(s.orders.deposit);
    const challengeId = await challenge(resolverToken, s.orders.deposit);
    const { seen, spy, restore } = recordCalls();
    spy(h.app.get(StepUpRepository), 'getForUpdate', 'challenge');
    spy(h.app.get(StepUpRepository), 'lockActor', 'users');
    spy(h.app.get(IdentityRepository), 'consumeTotpStep', 'totp-step');
    spy(h.app.get(FileBStartRepository), 'lockRolesShared', 'role-lock-shared');
    spy(h.app.get(MembersRepository), 'lockRoleChanges', 'role-lock-exclusive');
    spy(h.app.get(MembersRepository), 'lockMembership', 'tenant-members-row');
    spy(h.app.get(PolicyReader), 'lock', 'policy-heads');
    spy(h.app.get(ExportRepository), 'lockOrders', 'orders');
    spy(h.app.get(SubmissionGate), 'lockOrderExclusive', 'order');
    spy(h.app.get(OrderHoldRepository), 'get', 'hold-row', (a) => a[2] === 'UPDATE');
    spy(h.app.get(OrderHoldRepository), 'sodRefusal', 'sod');
    spy(h.app.get(AuditLog), 'record', 'audit');
    try {
      const r = await resolve(resolverToken, s.orders.deposit, { challengeId, code: totp(resolver.totpSecret!, h.clock.now()), decision: 'NO_DUPLICATE', reason: 'báo nhầm', evidence: { contentType: 'application/pdf', base64: PDF } });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    } finally {
      restore();
    }
    const order = ['challenge', 'users', 'totp-step', 'role-lock-shared', 'order', 'hold-row', 'sod', 'audit'];
    const first = (name: string) => seen.indexOf(name);
    for (const name of order) expect(first(name), `${name} was reached (saw ${seen.join(', ')})`).toBeGreaterThanOrEqual(0);
    expect(order.map(first)).toEqual([...order.map(first)].sort((a, b) => a - b));
    expect(seen.filter((n) => n === 'role-lock-shared')).toHaveLength(1);
    expect(seen).not.toContain('role-lock-exclusive'); // no upgrade of the shared role lock
    expect(seen).not.toContain('tenant-members-row'); // BP rank 4 (role changes only)
    expect(seen).not.toContain('policy-heads'); // for who computes with a policy: the decision, the submission and the File B start
    expect(seen).not.toContain('orders');
    expect(first('audit')).toBeGreaterThan(first('totp-step'));
    expect(first('audit')).toBeGreaterThan(seen.lastIndexOf('hold-row'));
  });

  it('STP-08 a revocation of the hold resolver role while a hold resolution holds the shared role lock waits for it, no deadlock; the resolution commits, then the role is gone and the next call is refused', async () => {
    const s = await scenario();
    await report(s.orders.deposit);
    const second = await secondResolver();
    const challengeId = await challenge(second.token, s.orders.deposit);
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
      writable: true,
    });
    try {
      const resolving = resolve(second.token, s.orders.deposit, { challengeId, code: totp(second.u.totpSecret!, h.clock.now()), decision: 'NO_DUPLICATE', reason: 'báo nhầm', evidence: { contentType: 'application/pdf', base64: PDF } });
      const p = await Promise.race([pid, resolving.then((r) => Promise.reject(new Error(`the resolution ended before the role lock: ${r.status} ${JSON.stringify(r.body)}`)))]);
      const revoking = revoke(second.u.membershipId, 'carrier_reconciliation_resolver');
      const deadline = Date.now() + 20_000;
      while (!(await admin.query('SELECT 1 FROM pg_locks l WHERE NOT l.granted AND $1 = ANY (pg_blocking_pids(l.pid))', [p])).rowCount) {
        if (Date.now() > deadline) throw new Error('the revocation did not wait for the resolution');
        await new Promise((r) => setImmediate(r));
      }
      expect((await holdOf(s.orders.deposit))!.state).toBe('OPEN'); // nothing committed while both wait
      release();
      const [a, b] = await Promise.all([resolving, revoking]);
      expect([a.status, b.status], JSON.stringify([a.body, b.body])).toEqual([201, 200]);
    } finally {
      release(); // never leave the transaction parked on the gate if an assertion threw
      Object.defineProperty(repo, 'lockRolesShared', { value: original, configurable: true, writable: true });
    }
    expect((await holdOf(s.orders.deposit))!.state).toBe('RESOLVED');
    // The role is gone: the member can no longer even ask for a step-up challenge for another hold (403 FORBIDDEN).
    const s2 = await scenario();
    await report(s2.orders.deposit);
    const again = await h.http().post('/step-up/challenges').set(bearer(second.token)).send({ action: ACTION, targetType: 'order', targetId: s2.orders.deposit });
    expect([again.status, again.body.code]).toEqual([403, 'FORBIDDEN']);
  });

  it('SR-07 the reasons typed above (reports and resolutions) are not in the audit log', () => expectNotInAuditLog(admin, world.a.id, 'order_hold_events.reason', 2));

  it('HOLD-20 the pure rules: the role conditions in order (O-21, A-3)', () => {
    expect(holdResolverRoleRefusal(['shop_manager'])).toBe('RESOLVER_ROLE_MISSING');
    expect(holdResolverRoleRefusal(['shop_manager', 'carrier_reconciliation_resolver', 'carrier_outcome_resolver'])).toBe('ROLE_CONFLICT');
    expect(holdResolverRoleRefusal(['carrier_reconciliation_resolver'])).toBe('RESOLVER_NOT_ELIGIBLE');
    expect(holdResolverRoleRefusal(['shop_owner', 'carrier_reconciliation_resolver'])).toBeNull();
    expect(holdResolverRoleRefusal(['shop_manager', 'carrier_reconciliation_resolver'])).toBeNull();
  });
});
