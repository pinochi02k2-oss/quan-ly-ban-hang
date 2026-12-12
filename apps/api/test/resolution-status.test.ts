import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { addMember, createUser } from '../src/modules/tenancy/infrastructure/provisioning';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type TestUser, type World } from './support/world';

const PDF = Buffer.from('%PDF-1.4\n% evidence\n').toString('base64');

/**
 * Phase 11 step 13a (ADR-016 §3.5 O-25, O-19; TEST_STRATEGY ONE-30): the state of a manual carrier row's resolution and the
 * `AWAITING_INDEPENDENT_RESOLVER` view. Nothing here resolves a row.
 */
describe('GET /carrier-results/:id/resolution-status (13a, ONE-30)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let ownerB: string;
  let socialId: string;
  let account: ShippingAccountRow;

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

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'ons');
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
    return (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows[0]!.id;
  };
  const view = (token: string, id: string) => h.http().get(`/carrier-results/${id}/resolution-status`).set(bearer(token)).then((r) => r);
  const snapshot = async (id: string) => ({
    row: (await admin.query('SELECT status, attempts, waybill, last_sent_at FROM carrier_batch_results WHERE id = $1', [id])).rows[0],
    rows: (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM carrier_batch_results WHERE tenant_id = $1', [world.a.id])).rows[0]!.n,
    calls: { ...sim().calls },
  });

  it('ONE-30 no independent resolver: the view says AWAITING_INDEPENDENT_RESOLVER; nothing is retried, resent or unlocked; a holder without TOTP does not count; once an enrolled resolver exists the flag is false', async () => {
    const s = await scenario();
    const id = await manualRow(s.deposit.id);
    const before = await snapshot(id);
    const none = await view(owner, id);
    expect(none.status, JSON.stringify(none.body)).toBe(200);
    expect(none.body).toMatchObject({ resultId: id, status: 'MANUAL_RECONCILIATION', awaitingIndependentResolver: true });
    expect(none.body.openRequest).toMatchObject({ id: expect.any(String), reason: expect.any(String) }); // the system request
    expect(JSON.stringify(none.body)).not.toMatch(/storage|evidence/i);
    expect(await snapshot(id)).toEqual(before); // reading changes and sends nothing
    // A holder who never enrolled TOTP cannot resolve: still waiting.
    const unenrolled = await makeMember('unenrolled', ['shop_manager']);
    await grant(unenrolled.membershipId, 'carrier_outcome_resolver');
    expect((await view(owner, id)).body.awaitingIndependentResolver).toBe(true);
    // An enrolled one (the first login enrolls) makes it resolvable.
    const resolver = await makeMember('resolver', ['shop_manager']);
    await grant(resolver.membershipId, 'carrier_outcome_resolver');
    await login(h, resolver, world.a.slug);
    expect((await view(owner, id)).body).toMatchObject({ status: 'MANUAL_RECONCILIATION', awaitingIndependentResolver: false });
    expect(await snapshot(id)).toEqual(before);
  });

  it('ONE-30 a submitter and a person without the resolver permission are refused 403 (a permission refusal, not the separation of duties: ONE-23 / ONE-24); the row stays MANUAL_RECONCILIATION', async () => {
    const s = await scenario();
    const id = await manualRow(s.deposit.id);
    const submitter = await makeMember('submitter', ['order_staff']);
    await grant(submitter.membershipId, 'carrier_file_submitter');
    const submitterToken = (await login(h, submitter, world.a.slug)).accessToken;
    const body = { requestId: randomUUID(), challengeId: randomUUID(), code: '123456', outcome: 'CONFIRMED_ABSENT', reason: 'x', evidence: { contentType: 'application/pdf', base64: PDF } };
    for (const token of [submitterToken, staff, owner]) {
      const r = await h.http().post(`/carrier-results/${id}/resolution`).set(bearer(token)).set('Idempotency-Key', randomUUID()).send(body);
      expect([r.status, r.body.code]).toEqual([403, 'FORBIDDEN']);
    }
    expect((await snapshot(id)).row).toMatchObject({ status: 'MANUAL_RECONCILIATION' });
  });

  it('ONE-30 the only enrolled resolver is excluded by the separation of duties (they created the row): the view is still AWAITING_INDEPENDENT_RESOLVER; a second independent resolver ends it', async () => {
    const s = await scenario();
    const id = await manualRow(s.deposit.id);
    // Earlier tests of this file left resolvers in the shop: take the role from all of them, so `lone` is the only holder.
    const holders = (await admin.query<{ id: string }>("SELECT mr.membership_id AS id FROM tenant_member_roles mr JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id WHERE mr.tenant_id = $1 AND r.code = 'carrier_outcome_resolver'", [world.a.id])).rows;
    for (const m of holders) {
      const r = await h.http().post(`/members/${m.id}/dedicated-roles/revoke`).set(bearer(owner)).send({ role: 'carrier_outcome_resolver', reason: 'dọn' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const lone = await makeMember('lone', ['shop_manager']);
    await grant(lone.membershipId, 'carrier_outcome_resolver');
    await login(h, lone, world.a.slug);
    expect((await view(owner, id)).body.awaitingIndependentResolver).toBe(false); // nobody excludes them yet
    await admin.query('ALTER TABLE carrier_batch_results DISABLE TRIGGER USER');
    try {
      await admin.query('UPDATE carrier_batch_results SET created_by = $2 WHERE id = $1', [id, lone.id]);
    } finally {
      await admin.query('ALTER TABLE carrier_batch_results ENABLE TRIGGER USER');
    }
    expect((await view(owner, id)).body).toMatchObject({ status: 'MANUAL_RECONCILIATION', awaitingIndependentResolver: true });
    const other = await makeMember('other', ['shop_manager']);
    await grant(other.membershipId, 'carrier_outcome_resolver');
    await login(h, other, world.a.slug);
    expect((await view(owner, id)).body.awaitingIndependentResolver).toBe(false);
  });

  it('the view is read only and tenant-bound: another shop 404, an unknown id 404, no permission 403 after the row is found, an unsettled row is never awaiting', async () => {
    const s = await scenario();
    const id = await manualRow(s.deposit.id);
    expect((await view(ownerB, id)).status).toBe(404);
    expect((await view(owner, randomUUID())).status).toBe(404);
    // A system role of this shop without shipments.dispatch (found, not assumed): refused 403, after the row is found.
    const lacking = (await admin.query<{ code: string }>("SELECT r.code FROM roles r WHERE r.tenant_id = $1 AND r.is_system AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.tenant_id = r.tenant_id AND rp.role_id = r.id AND rp.permission_code = 'shipments.dispatch') AND r.code IN ('order_staff', 'shop_admin') ORDER BY r.code LIMIT 1", [world.a.id])).rows[0];
    expect(lacking, 'a role without shipments.dispatch').toBeDefined();
    const viewer = await makeMember('viewer', [lacking!.code]);
    expect((await view((await login(h, viewer, world.a.slug)).accessToken, id)).status).toBe(403);
    // A row that is not manual is not waiting for anyone: a settled one is false.
    const paid = await scenario();
    await faults([]);
    expect(await submit(paid.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    const settled = (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [paid.paid.id])).rows[0]!.id;
    expect((await view(owner, settled)).body).toMatchObject({ status: 'SUCCEEDED', openRequest: null, awaitingIndependentResolver: false });
  });
});
