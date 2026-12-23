import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { lookupsThenHealth } from '../src/cli/lookups-loop';
import { AuditLog } from '../src/modules/audit/application/audit-log.port';
import type { OutboxHandlers } from '../src/modules/outbox/application/outbox-dispatcher.port';
import { OutboxOperations } from '../src/modules/outbox/application/outbox-operations.port';
import { InlineDispatcher, OutboxRelay } from '../src/modules/outbox/infrastructure/outbox-relay';
import { OutboxStore } from '../src/modules/outbox/infrastructure/outbox-store';
import { DispatchRepository } from '../src/modules/shipping/application/dispatch-ports';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { addMember, createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { ListDeadEvents, ReadWorkerHealth, ReplayDeadEvent } from '../src/modules/worker-operations/application/use-cases';
import { Db } from '../src/shared/infrastructure/db/db';
import { startHealthReports } from '../src/worker-health';
import { buildHandlers } from '../src/worker-handlers';
import { approvedScenario } from './support/flows';
import { bearer, createHarness, login, type Harness } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { captureJobLogs, expectFields, HEALTH_LINE } from './support/worker-logs';
import { createWorld, type World } from './support/world';

/** WRK-19 to 22 and 25 of ADR-022 (11.H.2b). A database of its own: outbox_claim() and worker_health() read every shop. */
describe('replay, list of dead events and health report', () => {
  let isolated: IsolatedDatabase | undefined;
  let admin: pg.Pool;
  let h: Harness;
  let db: Db;
  let world: World;
  let owner: string;
  let replay: ReplayDeadEvent;

  interface Row {
    status: string;
    attempts: number;
    replay_count: number;
    last_error: string | null;
  }
  const row = async (id: string) => (await admin.query<Row>('SELECT status, attempts, replay_count, last_error FROM outbox_events WHERE id = $1', [id])).rows[0]!;
  const event = async (tenantId: string, topic: string, over: { status?: string; error?: string | null; payload?: object; createdAt?: Date } = {}) =>
    (
      await admin.query<{ id: string }>(
        "INSERT INTO outbox_events (tenant_id, topic, payload, status, attempts, last_error, created_at) VALUES ($1, $2, $3, $4, 8, $5, coalesce($6, now())) RETURNING id",
        [tenantId, topic, JSON.stringify(over.payload ?? {}), over.status ?? 'dead', over.error === undefined ? '[AppError:SOME_CODE] x' : over.error, over.createdAt ?? null],
      )
    ).rows[0]!.id;
  const audits = async (eventId: string) =>
    (await admin.query<{ actor_user_id: string; data: Record<string, unknown> }>("SELECT actor_user_id, data FROM audit_logs WHERE action = 'queue.dead_letter_replayed' AND entity_id = $1 ORDER BY seq", [eventId])).rows;
  const ask = (eventId: string, over: { tenantId?: string; actorUserId?: string; reason?: string } = {}) =>
    replay.execute({ tenantId: world.a.id, actorUserId: world.a.owner.id, reason: 'đã sửa nguyên nhân', eventId, ...over });
  const inline = (handlers: OutboxHandlers, maxAttempts: number) => new OutboxRelay(db, new InlineDispatcher(db, handlers, { maxAttempts, backoffSeconds: 0 }));
  const drain = async (relay: OutboxRelay) => {
    while ((await relay.runOnce()).claimed > 0);
  };
  const post = (path: string, body: object = {}) => h.http().post(path).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send(body);

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('workerops');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 4 });
    world = await createWorld(admin, 'wop');
    h = await createHarness({ databaseUrl: isolated.appUrl });
    db = h.app.get(Db);
    replay = h.app.get(ReplayDeadEvent);
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
    await isolated?.drop();
  });

  it('WRK-20 (inline) an event that died on its last attempt is replayed and gets its full number of attempts again', async () => {
    const id = await event(world.a.id, 'order.created', { status: 'pending' });
    await admin.query('UPDATE outbox_events SET attempts = 0 WHERE id = $1', [id]);
    let runs = 0;
    let fail = true;
    const relay = inline({ 'order.created': () => (runs++, fail ? Promise.reject(new Error('down')) : Promise.resolve()) }, 3);
    await drain(relay);
    expect([runs, await row(id)]).toEqual([3, { status: 'dead', attempts: 3, replay_count: 0, last_error: '[Error:UNCLASSIFIED] down' }]);
    expect(await ask(id)).toEqual({ eventId: id, topic: 'order.created', replay: 1 });
    expect(await row(id)).toMatchObject({ status: 'pending', attempts: 0, replay_count: 1 });
    await drain(relay);
    expect([runs, (await row(id)).status]).toEqual([6, 'dead']); // three more attempts, not one
    fail = false;
    expect((await ask(id)).replay).toBe(2);
    await drain(relay);
    expect([runs, await row(id)]).toMatchObject([7, { status: 'done', attempts: 1, replay_count: 2 }]);
    expect((await audits(id)).map((a) => [a.actor_user_id, a.data])).toEqual(
      [1, 2].map((n) => [world.a.owner.id, { topic: 'order.created', replay: n, previousErrorClass: 'Error', previousErrorCode: 'UNCLASSIFIED', actorKind: 'user', assignmentId: null, reason: 'đã sửa nguyên nhân' }]),
    );
  });

  it('WRK-21 an audit insert that fails leaves the event dead; two replays at once: one succeeds; the reason is masked', async () => {
    const id = await event(world.a.id, 'order.created');
    const before = await row(id);
    const spy = vi.spyOn(h.app.get(AuditLog), 'record').mockRejectedValueOnce(new Error('audit down'));
    try {
      await expect(ask(id)).rejects.toThrow('audit down');
    } finally {
      spy.mockRestore();
    }
    expect(await row(id)).toEqual(before);
    const both = await Promise.allSettled([ask(id, { reason: 'gọi 0987123654 xong' }), ask(id, { reason: 'gọi 0987123654 xong' })]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(both.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'EVENT_NOT_DEAD' } });
    expect(await row(id)).toMatchObject({ status: 'pending', replay_count: 1 });
    expect((await audits(id)).map((a) => a.data.reason)).toEqual(['gọi [SĐT] xong']);
    await admin.query("UPDATE outbox_events SET status = 'done' WHERE id = $1", [id]);
  });

  it('WRK-21 every refusal has its code and changes nothing; an operator needs assignment, authorization and scope', async () => {
    const [own, verified, approval, unknownTopic, ofB, pending] = [
      await event(world.a.id, 'order.created'),
      await event(world.a.id, 'payment.verified'),
      await event(world.a.id, 'approval.granted'),
      await event(world.a.id, 'test.unknown'),
      await event(world.b.id, 'order.created'),
      await event(world.a.id, 'order.created', { status: 'done' }),
    ];
    const all = [own, verified, approval, unknownTopic, ofB, pending];
    const before = await Promise.all(all.map(row));
    const refused = async (work: Promise<unknown>, code: string, label = code) => {
      await expect(work, label).rejects.toMatchObject({ code });
      expect(await Promise.all(all.map(row)), label).toEqual(before);
      for (const id of all) expect(await audits(id), label).toEqual([]);
    };
    await refused(ask(randomUUID()), 'EVENT_NOT_FOUND');
    await refused(ask(ofB), 'EVENT_NOT_FOUND', "another shop's event");
    await refused(ask(pending), 'EVENT_NOT_DEAD');
    await refused(ask(unknownTopic), 'TOPIC_NOT_REPLAYABLE');
    await refused(ask(own, { actorUserId: randomUUID() }), 'ACTOR_NOT_AUTHORIZED', 'unknown actor');
    await refused(ask(own, { actorUserId: world.b.owner.id }), 'ACTOR_NOT_AUTHORIZED', "another shop's owner");
    await refused(ask(verified, { actorUserId: world.a.staff.id }), 'FORBIDDEN', 'a member without the permission');
    await refused(ask(ofB, { tenantId: world.b.id, actorUserId: world.b.owner.id }), 'MFA_ENROLLMENT_REQUIRED', 'D-6: owner without two-factor');
    for (const [off, on] of [
      ["UPDATE tenant_members SET status = 'disabled' WHERE user_id = $1", "UPDATE tenant_members SET status = 'active' WHERE user_id = $1"],
      ["UPDATE users SET status = 'disabled' WHERE id = $1", "UPDATE users SET status = 'active' WHERE id = $1"],
      [
        "UPDATE tenants SET status = 'suspended' WHERE id = (SELECT tenant_id FROM tenant_members WHERE user_id = $1)",
        "UPDATE tenants SET status = 'active' WHERE id = (SELECT tenant_id FROM tenant_members WHERE user_id = $1)",
      ],
    ] as const) {
      await admin.query(off, [world.a.staff.id]);
      await refused(ask(own, { actorUserId: world.a.staff.id }), 'ACTOR_NOT_AUTHORIZED', off);
      await admin.query(on, [world.a.staff.id]);
    }

    // The platform tenant with one operations admin and one operator.
    const sfx = randomBytes(3).toString('hex');
    const person = (name: string) => createUser(admin, { email: `${name}.${sfx}@example.test`, displayName: name, password: `Pw-${randomBytes(9).toString('base64url')}` });
    const platform = await provisionTenant(admin, { slug: `platform-${sfx}`, name: 'LSC Operations Center', ownerUserId: await person('platform-owner') });
    await admin.query('SELECT platform_mark_platform_tenant($1)', [platform]);
    const operator = await person('operator');
    await addMember(admin, { tenantId: platform, userId: operator, roleCodes: ['auditor'] });
    await admin.query('SELECT platform_register_operator($1, false)', [operator]);
    const asOperator = { actorUserId: operator };
    await refused(ask(own, asOperator), 'ACTOR_NOT_AUTHORIZED', 'an operator without assignment');
    const grant = await post('/service-authorizations', { scopes: ['orders.manage', 'orders.read'], validUntil: new Date(Date.now() + 86_400_000).toISOString(), termsVersion: 'mo-2026-11', reason: 'thuê vận hành' });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    const authorization = (grant.body as { id: string }).id;
    const assignment = (
      await admin.query<{ id: string }>("INSERT INTO operator_assignments (tenant_id, operator_user_id, operator_role, service_authorization_id, assigned_by) VALUES ($1, $2, 'ops_shop_manager', $3, $2) RETURNING id", [world.a.id, operator, authorization])
    ).rows[0]!.id;
    await refused(ask(own, asOperator), 'MFA_ENROLLMENT_REQUIRED', 'an operator without two-factor');
    await admin.query("UPDATE users SET totp_secret_enc = 'test', totp_enabled = true WHERE id = $1", [operator]);
    await refused(ask(approval, asOperator), 'FORBIDDEN', 'the role has batches.approve, the shop did not authorize it');
    await admin.query("UPDATE users SET status = 'disabled' WHERE id = $1", [operator]);
    await refused(ask(own, asOperator), 'ACTOR_NOT_AUTHORIZED', 'a disabled operator');
    await admin.query("UPDATE users SET status = 'active' WHERE id = $1", [operator]);

    // From here on the operator may replay. That gives nothing to anybody else.
    await refused(ask(own, { actorUserId: world.b.owner.id }), 'ACTOR_NOT_AUTHORIZED', "another shop's owner, beside a valid operator");
    const second = await event(world.a.id, 'order.changed');
    expect(await ask(second, asOperator)).toMatchObject({ replay: 1 });
    expect((await audits(second))[0]).toMatchObject({ actor_user_id: operator, data: { actorKind: 'operator', assignmentId: assignment } });
    // A member with exactly the right it needs.
    const third = await event(world.a.id, 'order.changed');
    expect(await ask(third, { actorUserId: world.a.staff.id })).toMatchObject({ replay: 1 });
    expect((await post(`/service-authorizations/${authorization}/revoke`, { reason: 'hết hợp đồng' })).status).toBeLessThan(300);
    await refused(ask(own, asOperator), 'ACTOR_NOT_AUTHORIZED', 'the shop revoked its authorization');
    await admin.query("UPDATE outbox_events SET status = 'done' WHERE id = ANY($1)", [[second, third]]);
  });

  it('WRK-25 the list shows one shop only, newest first, without message or payload; an older row prints UNKNOWN', async () => {
    await admin.query("UPDATE outbox_events SET status = 'done' WHERE status = 'dead'");
    const at = (min: number) => new Date(Date.now() - min * 60_000);
    const secret = 'khách 12 Lê Lợi';
    const old = await event(world.a.id, 'order.created', { error: secret, payload: { secret }, createdAt: at(30) });
    const recent = await event(world.a.id, 'carrier.submit_item', { error: `[DatabaseError:40P01] ${secret}`, payload: { secret }, createdAt: at(10) });
    const ofB = await event(world.b.id, 'order.created', { createdAt: at(5) });
    const list = await h.app.get(ListDeadEvents).execute(world.a.id);
    expect(list).toEqual({
      count: 2,
      events: [
        { id: recent, topic: 'carrier.submit_item', createdAt: expect.any(Date), errorClass: 'DatabaseError', errorCode: '40P01' },
        { id: old, topic: 'order.created', createdAt: expect.any(Date), errorClass: 'UNKNOWN', errorCode: 'UNKNOWN' },
      ],
    });
    expect(JSON.stringify(list)).not.toContain('Lê Lợi');
    // The limit cuts the list, not the count.
    const newest = await db.inTenant({ tenantId: world.a.id }, (t) => h.app.get(OutboxOperations).listDead(t, 1));
    expect([newest.count, newest.events.map((e) => e.id)]).toEqual([2, [recent]]);
    const keysOfB = async () => (await admin.query('SELECT 1 FROM tenant_data_keys WHERE tenant_id = $1', [world.b.id])).rowCount;
    const keysBefore = await keysOfB();
    expect((await h.app.get(ListDeadEvents).execute(world.b.id)).events.map((e) => e.id)).toEqual([ofB]);
    expect(await keysOfB()).toBe(keysBefore); // a list writes nothing, not even a missing data key
    // A mistyped shop: a refusal of our own, not a foreign-key error of the key ring.
    const nowhere = randomUUID();
    await expect(h.app.get(ListDeadEvents).execute(nowhere)).rejects.toMatchObject({ code: 'SHOP_NOT_FOUND' });
    await expect(ask(old, { tenantId: nowhere })).rejects.toMatchObject({ code: 'EVENT_NOT_FOUND' });
  });

  it('WRK-22 each case of the health report is counted; the worker and the lookup command both print it, without a shop id', async () => {
    const read = () => h.app.get(ReadWorkerHealth).execute();
    const store = new OutboxStore(db);
    await admin.query("UPDATE outbox_events SET status = 'done' WHERE status <> 'done'");
    const base = await read();
    expect(base).toMatchObject({ deadEvents: 0, stuckEvents: 0, reclaimedEvents: 0, oldestWaitingSeconds: 0 });

    // It failed to publish twice, so it is due later than now; its age still counts from its creation.
    const failing = await event(world.a.id, 'order.created', { status: 'pending', createdAt: new Date(Date.now() - 7_200_000) });
    await admin.query('UPDATE outbox_events SET attempts = 0, available_at = created_at WHERE id = $1', [failing]);
    for (const backoff of [0, 600]) {
      expect((await store.claim(50, 600)).map((e) => e.id)).toEqual([failing]);
      await store.fail(failing, new Error('publish'), 8, backoff);
    }
    expect((await row(failing)).attempts).toBe(2);
    const age = (await read()).oldestWaitingSeconds;
    expect(age).toBeGreaterThanOrEqual(7_200);
    expect(age).toBeLessThan(7_400);
    await admin.query("UPDATE outbox_events SET status = 'done' WHERE id = $1", [failing]);
    // A replayed event is old by nature: it counts from its replay.
    const replayed = await event(world.a.id, 'order.created', { createdAt: new Date(Date.now() - 7_200_000) });
    await ask(replayed);
    expect((await read()).oldestWaitingSeconds).toBeLessThan(200);
    await admin.query("UPDATE outbox_events SET status = 'done' WHERE id = $1", [replayed]);

    await event(world.b.id, 'order.created');
    const stuck = await event(world.a.id, 'order.created', { status: 'processing' });
    await admin.query("UPDATE outbox_events SET attempts = 1, locked_until = now() - interval '1 minute' WHERE id = $1", [stuck]);

    // Rows of the carrier results, copied from shop B's with other ids. Triggers and foreign keys are off for these inserts only.
    const result = async (status: string, times: { uncertain?: string; next?: string; lease?: string }) => {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query("SET LOCAL session_replication_role = 'replica'");
        const r = await c.query(
          `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code,
                                              client_order_code, status, cod_sent, is_simulated, uncertain_at, next_lookup_at, lease_until)
           SELECT tenant_id, gen_random_uuid(), decision_id, version_id, gen_random_uuid(), gen_random_uuid(), shipping_account_id, carrier_code,
                  'WRK22-' || gen_random_uuid(), $1, 0, true, now() + $2::interval, now() + $3::interval, now() + $4::interval
             FROM carrier_batch_results WHERE tenant_id = $5 AND status = 'SUCCEEDED' LIMIT 1`,
          [status, times.uncertain ?? null, times.next ?? null, times.lease ?? null, world.b.id],
        );
        expect(r.rowCount).toBe(1);
        await c.query('COMMIT');
      } catch (err) {
        await c.query('ROLLBACK');
        throw err;
      } finally {
        c.release();
      }
    };
    const UNKNOWN = 'UNKNOWN_NEEDS_RECONCILIATION';
    await result(UNKNOWN, { uncertain: '-20 minutes', next: '-10 minutes' }); // late
    await result(UNKNOWN, { uncertain: '-1 minute' }); // no lookup time yet
    await result(UNKNOWN, { uncertain: '-26 hours', next: '50 minutes' }); // moved an hour ahead every time: never late
    await result(UNKNOWN, { uncertain: '-2 hours', next: '-1 minute' }); // due, not late
    await result('REQUESTING', { lease: '-1 minute' });
    await result('REQUESTING', { lease: '2 minutes' });

    const carrier = { lookupsLate: base.lookupsLate + 2, unknownOver1h: base.unknownOver1h + 2, unknownOver25h: base.unknownOver25h + 1, requestingExpired: base.requestingExpired + 1 };
    expect(await read()).toEqual({ deadEvents: 1, stuckEvents: 1, reclaimedEvents: 0, oldestWaitingSeconds: 0, ...carrier });
    expect((await store.claim(50, 600)).map((e) => e.id)).toEqual([stuck]); // what a running relay does within a second
    const now = { deadEvents: 1, stuckEvents: 0, reclaimedEvents: 1, oldestWaitingSeconds: 0, ...carrier };
    expect(await read()).toEqual(now);

    const logs = await captureJobLogs();
    const stop = startHealthReports(read, logs.log, 60_000);
    for (let i = 0; i < 200 && logs.lines().length === 0; i++) await new Promise((r) => setTimeout(r, 25));
    await stop();
    expectFields(logs.lines()[0], HEALTH_LINE);
    expect(logs.lines()[0]).toMatchObject({ event: 'worker.health', ...now });
    const out: string[] = [];
    expect(await lookupsThenHealth([], { execute: () => Promise.reject(new Error('no shop')) }, read, { log: (l) => out.push(l), error: (l) => out.push(l) })).toBe(0);
    expect(out.map((l) => JSON.parse(l) as unknown)).toEqual([{ event: 'worker.health', ...now }]);
    for (const id of [world.a.id, world.b.id]) expect(logs.text() + out.join()).not.toContain(id);
    await admin.query("UPDATE outbox_events SET status = 'done' WHERE status <> 'done'");
  });

  it('WRK-19 a replayed carrier.submit_item looks up first: the carrier accepted, the answer was lost, and no second order is created', async () => {
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const social = (await post('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string };
    const account = (
      await post('/shipping-accounts', { carrierCode: 'GHTK', displayName: 'GHTK mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: social.id });
    expect((await post(`/shipping-accounts/${account.id}/simulator/faults`, { faults: ['TIMEOUT_AFTER_CREATE'] })).status).toBeLessThan(300);
    const dispatched = await post(`/export-versions/${s.versionId}/dispatch`, { shippingAccountId: account.id });
    expect(dispatched.status, JSON.stringify(dispatched.body)).toBe(202);
    const sim = h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
    const relay = inline(buildHandlers(h.app), 1);

    // The database fails when the first item is recorded as handled, so its event dies after the carrier call.
    const spy = vi.spyOn(h.app.get(DispatchRepository), 'markDone').mockRejectedValueOnce(new Error('connection lost'));
    try {
      await drain(relay);
    } finally {
      spy.mockRestore();
    }
    const dead = (await admin.query<{ id: string; topic: string; payload: { dispatchItemId: string } }>("SELECT id, topic, payload FROM outbox_events WHERE tenant_id = $1 AND status = 'dead'", [world.a.id])).rows;
    expect(dead.map((d) => d.topic)).toEqual(['carrier.submit_item']);
    const results = async () => (await admin.query<{ status: string }>('SELECT status FROM carrier_batch_results WHERE version_id = $1 ORDER BY status', [s.versionId])).rows.map((r) => r.status);
    expect(await results()).toEqual(['SUCCEEDED', 'UNKNOWN_NEEDS_RECONCILIATION']);
    expect(sim.calls).toEqual({ create: 2, lookup: 0 }); // one per order, one answer lost

    expect(await ask(dead[0]!.id)).toMatchObject({ topic: 'carrier.submit_item', replay: 1 });
    await drain(relay);
    expect((await row(dead[0]!.id)).status).toBe('done');
    expect(sim.calls).toEqual({ create: 2, lookup: 1 });
    expect(await results()).toEqual(['SUCCEEDED', 'SUCCEEDED']);
    expect((await admin.query('SELECT status FROM order_export_versions WHERE id = $1', [s.versionId])).rows).toEqual([{ status: 'SUBMITTED' }]);
  }, 120_000);
});
