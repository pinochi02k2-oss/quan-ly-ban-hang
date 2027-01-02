import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildHandlers } from '../src/worker-handlers';
import { R13Switch } from '../src/modules/exports/application/r13-switch';
import type { ImportWarningView } from '../src/modules/operations/application/import-warning';
import { totp } from '../src/shared/infrastructure/security/totp';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { platformTenant, platformUser } from './support/operator';
import { addShopMember, createWorld, type TestUser, type World } from './support/world';

/**
 * Step 13.F (ADR-016 MT-1, OD-8; ONE-72; migration 0071): the warning that rows of a File B wait while nobody may import the result file. The
 * R-13 switch is on for this file only. One shop, whose rows pile up from test to test, so every test begins with what it needs.
 */
describe('ONE-72 rows of a File B that wait because the import is blocked', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let manager: TestUser;
  let managerToken: string;
  let starter: TestUser;
  let starterToken: string;
  let socialId: string;
  let accountId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'warn');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    manager = await addShopMember(admin, world.a.id, 'manager', ['shop_manager']);
    managerToken = (await login(h, manager, world.a.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    const pickup = { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' };
    accountId = ((await h.http().post('/shipping-accounts').set(bearer(owner)).send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup })).body as { id: string }).id;
    starter = await addShopMember(admin, world.a.id, 'starter', ['order_staff']);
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

  /** A version whose File B has been started: two rows wait. */
  const started = async () => {
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    h.clock.advance(16 * 60_000);
    const c = await h.http().post('/step-up/challenges').set(bearer(starterToken)).send({ action: 'file_b_start', targetType: 'export_version', targetId: s.versionId });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const r = await h
      .http()
      .post(`/export-versions/${s.versionId}/file-b-start`)
      .set(bearer(starterToken))
      .set('Idempotency-Key', randomUUID())
      .send({ challengeId: (c.body as { challengeId: string }).challengeId, code: totp(starter.totpSecret!, h.clock.now()), shippingAccountId: accountId });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return s;
  };
  type Started = Awaited<ReturnType<typeof started>>;
  const refOf = async (s: Started, orderId: string) => (await admin.query<{ r: string }>('SELECT order_ref AS r FROM order_export_items WHERE version_id = $1 AND order_id = $2', [s.versionId, orderId])).rows[0]!.r;
  const importFor = async (s: Started, orders: string[], token = owner) => {
    const lines = await Promise.all(orders.map(async (id) => `${await refOf(s, id)},GHN${randomBytes(5).toString('hex').toUpperCase()},`));
    const csv = ['Ma don hang,Ma van don,Tien thu ho (COD)', ...lines].join('\n');
    return h.http().post(`/export-versions/${s.versionId}/carrier-results/import`).set(bearer(token)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'GHN', filename: 'kq.csv', csv });
  };
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const grant = async (days = 30, scopes = ['shipments.dispatch', 'shipments.read']) => {
    const g = await h.http().post('/service-authorizations').set(bearer(owner)).send({ scopes, validUntil: inDays(days), termsVersion: 'mo-2026-12', reason: 'thuê vận hành' });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    return g.body as { id: string; validUntil: string };
  };
  const revoke = async (id: string) => expect((await h.http().post(`/service-authorizations/${id}/revoke`).set(bearer(owner)).send({ reason: 'kết thúc' })).status).toBe(200);
  const warningFor = async (token = owner) => {
    const r = await h.http().get('/import-warning').set(bearer(token));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return (r.body as { warning: (Omit<ImportWarningView, 'blockedUntil' | 'oldestStart'> & { blockedUntil: string | null; oldestStart: string }) | null }).warning;
  };
  const records = async () => (await admin.query<{ id: string; cause: string; end_reason: string | null }>('SELECT id, cause, end_reason FROM import_block_warnings WHERE tenant_id = $1 ORDER BY opened_at, id', [world.a.id])).rows;
  const waitingRows = async () => (await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM carrier_batch_results WHERE tenant_id = $1 AND status = 'MANUAL_SUBMITTING'", [world.a.id])).rows[0]!.n;
  /** The worker for the two events about this warning. Twice: an event can be delivered again. */
  const deliver = async (warningId: string) => {
    const handlers = buildHandlers(h.app);
    const { rows } = await admin.query<{ id: string; topic: string; payload: Record<string, unknown> }>("SELECT id, topic, payload FROM outbox_events WHERE tenant_id = $1 AND payload->>'warningId' = $2 ORDER BY created_at, id", [world.a.id, warningId]);
    for (const e of [...rows, ...rows]) await handlers[e.topic]!({ id: e.id, tenantId: world.a.id, topic: e.topic, payload: e.payload } as never);
    return rows.map((r) => r.topic);
  };
  const told = async (warningId: string) => (await admin.query<{ kind: string; to: string; body: string; link: string }>('SELECT kind, recipient_user_id AS to, body, link FROM notifications WHERE tenant_id = $1 AND entity_id = $2 ORDER BY kind, recipient_user_id', [world.a.id, warningId])).rows;
  /** Brings every row that waits to its end, so that the next test begins without one. */
  const finish = async (s: Started) => expect((await importFor(s, [s.orders.paid, s.orders.deposit])).status).toBe(201);

  it('without a row that waits there is none: neither a grant nor a refused import opens one', async () => {
    const g = await grant();
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const r = await importFor(s, [s.orders.paid]);
    expect([r.status, (r.body as { code: string }).code]).toEqual([403, 'IDENTITY_UNVERIFIED']);
    expect(await records()).toEqual([]);
    expect(await warningFor()).toBeNull();
    await revoke(g.id);
  });

  it('a grant while rows wait opens it, with the figures of OD-8 and nothing about a buyer; owners and managers are told, once; the revocation ends it and says that the import is possible', async () => {
    const before = await records();
    const s = await started();
    await grant(10, ['shipments.read']).then((other) => revoke(other.id));
    expect(await records(), 'another scope blocks nothing').toEqual(before);
    const short = await grant(5);
    const long = await grant(30);
    const [w, ...more] = (await records()).slice(before.length);
    expect([w!.cause, w!.end_reason, more]).toEqual(['AUTHORIZATION_GRANTED', null, []]);

    const shown = (await warningFor())!;
    expect(shown).toMatchObject({ id: w!.id, waiting: 2, versionCount: 1, versions: [{ versionId: s.versionId, batchId: s.batchId, versionNo: 1, waiting: 2 }], blockedUntil: long.validUntil });
    expect(shown.oldestStart).toBe((shown.versions[0] as unknown as { startedAt: string }).startedAt);
    expect(Object.keys(shown).sort()).toEqual(['blockedUntil', 'cause', 'id', 'oldestStart', 'openedAt', 'versionCount', 'versions', 'waiting']);
    expect(await warningFor(managerToken)).toEqual(shown);
    expect((await h.http().get('/import-warning').set(bearer(staff))).status, 'the staff cannot lift the block').toBe(403);

    expect(await deliver(w!.id)).toEqual(['shipping.import_blocked']);
    const both = [world.a.owner.id, manager.id].sort();
    const blocked = await told(w!.id);
    expect(blocked.map((n) => n.to)).toEqual(both);
    expect(blocked[0]).toMatchObject({ kind: 'IMPORT_BLOCKED', link: `/app/batches/${s.batchId}`, body: expect.stringContaining('2 đơn') });

    await revoke(short.id);
    expect((await records()).at(-1)!.end_reason, 'the other authorization still blocks').toBeNull();
    await revoke(long.id);
    expect((await records()).at(-1)).toMatchObject({ id: w!.id, end_reason: 'NOT_BLOCKED' });
    expect(await warningFor()).toBeNull();
    expect(await deliver(w!.id)).toEqual(['shipping.import_blocked', 'shipping.import_possible']);
    expect((await told(w!.id)).map((n) => [n.kind, n.to])).toEqual([...both.map((u) => ['IMPORT_BLOCKED', u]), ...both.map((u) => ['IMPORT_POSSIBLE', u])]);
    const audit = await admin.query<{ action: string }>("SELECT action FROM audit_logs WHERE tenant_id = $1 AND entity_type = 'import_block_warning' AND entity_id = $2 ORDER BY seq", [world.a.id, w!.id]);
    expect(audit.rows.map((a) => a.action)).toEqual(['import_warning.opened', 'import_warning.ended']);
    expect(await waitingRows(), 'the rows themselves are left alone (MT-1)').toBe(2);
    await finish(s);
  });

  it('a refused import opens one when the shop has none, and a second refusal opens no second', async () => {
    const s = await started();
    const g = await grant();
    // As if the authorization had been granted by a release that had no warnings yet.
    await admin.query('DELETE FROM import_block_warnings WHERE tenant_id = $1 AND ended_at IS NULL', [world.a.id]);
    const before = (await records()).length;
    expect((await Promise.all([importFor(s, [s.orders.paid]), importFor(s, [s.orders.deposit])])).map((r) => r.status)).toEqual([403, 403]);
    expect((await records()).slice(before)).toEqual([expect.objectContaining({ cause: 'IMPORT_REFUSED', end_reason: null })]);
    await revoke(g.id);
    await finish(s);
  });

  it('an authorization that expires: the page says at once that the import is possible; the daily check ends the record, and so does an import', async () => {
    const s = await started();
    const expire = async () => {
      const g = await grant();
      await admin.query("UPDATE service_authorizations SET valid_until = clock_timestamp() - interval '1 second', valid_from = valid_from - interval '1 day' WHERE id = $1", [g.id]);
    };
    await expire();
    expect(await warningFor()).toMatchObject({ waiting: 2, blockedUntil: null });
    await buildHandlers(h.app)['shipping.cod_sweep']!({ id: randomUUID(), tenantId: world.a.id, topic: 'shipping.cod_sweep', payload: {} } as never);
    expect((await records()).at(-1)!.end_reason).toBe('NOT_BLOCKED');
    expect(await warningFor()).toBeNull();

    await expire();
    expect((await importFor(s, [s.orders.paid])).status).toBe(201);
    expect((await records()).at(-1)!.end_reason, 'one row still waits').toBe('NOT_BLOCKED');
    await expire();
    expect((await importFor(s, [s.orders.deposit])).status).toBe(201);
    const last = (await records()).at(-1)!;
    expect(last.end_reason).toBe('NOTHING_WAITS');
    expect(await deliver(last.id), 'nothing waits, so nobody has to be told that the import is possible').toEqual(['shipping.import_blocked']);
    expect(await told(last.id), 'nor, by now, that it was not').toEqual([]);
  });

  it('a new authorization after one that expired: the old warning ends, and the owners and managers are told again', async () => {
    const s = await started();
    const g = await grant();
    const old = (await records()).at(-1)!;
    await deliver(old.id);
    await admin.query("UPDATE service_authorizations SET valid_until = clock_timestamp() - interval '1 second', valid_from = valid_from - interval '1 day' WHERE id = $1", [g.id]);
    const again = await grant();
    const [ended, opened] = (await records()).slice(-2);
    expect([ended, opened]).toEqual([{ ...old, end_reason: 'NOT_BLOCKED' }, expect.objectContaining({ cause: 'AUTHORIZATION_GRANTED', end_reason: null })]);
    await deliver(old.id);
    expect((await told(old.id)).map((n) => n.kind), 'nobody is told that it is possible: by now it is not').toEqual(['IMPORT_BLOCKED', 'IMPORT_BLOCKED']);
    await deliver(opened!.id);
    expect((await told(opened!.id)).map((n) => n.kind)).toEqual(['IMPORT_BLOCKED', 'IMPORT_BLOCKED']);
    await revoke(again.id);
    await finish(s);
  });

  it('the last row is decided by a person while the import is blocked: that ends it', async () => {
    const s = await started();
    const resolver = await addShopMember(admin, world.a.id, 'resolver', ['shop_manager']);
    const role = await h.http().post(`/members/${resolver.membershipId}/dedicated-roles/grant`).set(bearer(owner)).send({ role: 'carrier_outcome_resolver', reason: 'đối soát' });
    expect(role.status, JSON.stringify(role.body)).toBe(200);
    const resolverToken = (await login(h, resolver, world.a.slug)).accessToken;
    const g = await grant();
    const { rows } = await admin.query<{ id: string }>("SELECT id FROM carrier_batch_results WHERE version_id = $1 AND status = 'MANUAL_SUBMITTING' ORDER BY id", [s.versionId]);
    for (const [n, { id }] of rows.entries()) {
      expect((await records()).at(-1)!.end_reason).toBeNull();
      const request = await h.http().post(`/carrier-results/${id}/reconciliation-requests`).set(bearer(managerToken)).set('Idempotency-Key', randomUUID()).send({ reason: 'hãng đã nhận, tra trên cổng' });
      expect(request.status, JSON.stringify(request.body)).toBe(201);
      h.clock.advance(60_000);
      const c = await h.http().post('/step-up/challenges').set(bearer(resolverToken)).send({ action: 'carrier_outcome_resolve', targetType: 'carrier_result', targetId: id });
      expect(c.status, JSON.stringify(c.body)).toBe(201);
      const r = await h
        .http()
        .post(`/carrier-results/${id}/resolution`)
        .set(bearer(resolverToken))
        .set('Idempotency-Key', randomUUID())
        .send({
          requestId: (request.body as { requestId: string }).requestId,
          challengeId: (c.body as { challengeId: string }).challengeId,
          code: totp(resolver.totpSecret!, h.clock.now()),
          outcome: 'FOUND',
          waybill: `GHN${randomBytes(5).toString('hex').toUpperCase()}`,
          codAccepted: '0',
          reason: `thấy trên cổng ${n}`,
          evidence: { contentType: 'application/pdf', base64: Buffer.from('%PDF-1.4\n').toString('base64') },
        });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    expect((await records()).at(-1)!.end_reason).toBe('NOTHING_WAITS');
    await revoke(g.id);
  });

  it('an operator is refused, whatever was delegated to it, and is told nothing', async () => {
    const platform = await platformTenant(admin);
    const operator = await platformUser(admin, platform.id, 'warn-operator', { operator: true, opsAdmin: false });
    const opsAdmin = await platformUser(admin, platform.id, 'warn-admin', { operator: true, opsAdmin: true });
    const s = await started();
    const g = await grant(30, ['shipments.dispatch', 'shipments.read', 'batches.read']);
    const assigned = await h
      .http()
      .post('/ops/assignments')
      .set(bearer((await login(h, opsAdmin, platform.slug)).accessToken))
      .send({ tenantId: world.a.id, operatorUserId: operator.id, operatorRole: 'ops_shop_manager', serviceAuthorizationId: g.id });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(201);
    const token = (await login(h, operator, platform.slug)).accessToken;
    const r = await h.http().get('/import-warning').set(bearer(token)).set('X-Tenant-Id', world.a.id);
    expect([r.status, (r.body as { code: string }).code]).toEqual([403, 'OPERATOR_NOT_ALLOWED']);
    const w = (await records()).at(-1)!;
    await deliver(w.id);
    expect((await told(w.id)).map((n) => n.to)).not.toContain(operator.id);
    await revoke(g.id);
    await finish(s);
  });

  it('0071: a shop has one open at most, and one that has ended never changes', async () => {
    const insert = () => admin.query<{ id: string }>("INSERT INTO import_block_warnings (tenant_id, cause) VALUES ($1, 'IMPORT_REFUSED') RETURNING id", [world.b.id]);
    const { id } = (await insert()).rows[0]!;
    await expect(insert()).rejects.toMatchObject({ code: '23505' });
    await expect(admin.query("UPDATE import_block_warnings SET cause = 'AUTHORIZATION_GRANTED' WHERE id = $1", [id])).rejects.toMatchObject({ code: '23000' });
    await admin.query("UPDATE import_block_warnings SET ended_at = now(), end_reason = 'NOTHING_WAITS' WHERE id = $1", [id]);
    await expect(admin.query("UPDATE import_block_warnings SET end_reason = 'NOT_BLOCKED' WHERE id = $1", [id])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query('UPDATE import_block_warnings SET ended_at = NULL, end_reason = NULL WHERE id = $1', [id])).rejects.toMatchObject({ code: '23000' });
  });
});
