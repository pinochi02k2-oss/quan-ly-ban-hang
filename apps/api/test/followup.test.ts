import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotifyFollowUpHandedToStaff } from '../src/modules/notifications/application/notifications';
import { RunFollowUps, StopFollowUps } from '../src/modules/shipping/application/followup';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { CreateShipment } from '../src/modules/shipping/application/tracking';
import { followUpMessage, nextStep, shouldStart, type FollowUpPolicy } from '../src/modules/shipping/domain/followup';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { approvedScenario, shippedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 28, 1, 0);
const at = (hours: number) => new Date(T0 + hours * H);
const POLICY: FollowUpPolicy = { enabled: true, triggerStatuses: ['AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY'], idleHours: 12, levelWaitsHours: [4, 6, 6] };

describe('shipper follow-up (pure, AUTOMATION_WORKFLOWS §5)', () => {
  const ok = { shipmentStatus: 'AT_DELIVERY_HUB' as const, accountActive: true, channelAvailable: true };
  it('FUP-01 starts after idleHours at a trigger status; levels 1 → 2 → 3 with their waits, then staff', () => {
    expect(shouldStart({ status: 'AT_DELIVERY_HUB', lastEventAt: at(0), createdAt: at(0) }, POLICY, at(11.9))).toBe(false);
    expect(shouldStart({ status: 'AT_DELIVERY_HUB', lastEventAt: at(0), createdAt: at(0) }, POLICY, at(12))).toBe(true);
    expect(shouldStart({ status: 'IN_TRANSIT', lastEventAt: at(0), createdAt: at(0) }, POLICY, at(48))).toBe(false);
    expect(shouldStart({ status: 'AT_DELIVERY_HUB', lastEventAt: at(0), createdAt: at(0) }, { ...POLICY, enabled: false }, at(48))).toBe(false);
    expect(nextStep({ level: 0, nextDueAt: at(12) }, ok, POLICY, at(12))).toEqual({ kind: 'MESSAGE', level: 1, nextDueAt: at(16) });
    expect(nextStep({ level: 1, nextDueAt: at(16) }, ok, POLICY, at(15))).toEqual({ kind: 'WAIT' });
    expect(nextStep({ level: 1, nextDueAt: at(16) }, ok, POLICY, at(16))).toEqual({ kind: 'MESSAGE', level: 2, nextDueAt: at(22) });
    expect(nextStep({ level: 2, nextDueAt: at(22) }, ok, POLICY, at(22))).toEqual({ kind: 'MESSAGE', level: 3, nextDueAt: at(28) });
    expect(nextStep({ level: 3, nextDueAt: at(28) }, ok, POLICY, at(28))).toEqual({ kind: 'HANDED_TO_STAFF', level: 4 });
    expect(nextStep({ level: 1, nextDueAt: at(16) }, ok, { ...POLICY, levelWaitsHours: [4] }, at(16))).toEqual({ kind: 'HANDED_TO_STAFF', level: 2 });
  });
  it('FUP-02 a final status or a withdrawn account stops before anything else, even when not yet due', () => {
    for (const s of ['DELIVERED', 'CANCELLED', 'RETURNED'] as const)
      expect(nextStep({ level: 1, nextDueAt: at(99) }, { ...ok, shipmentStatus: s }, POLICY, at(13))).toEqual({ kind: 'STOP', reason: s });
    expect(nextStep({ level: 1, nextDueAt: at(99) }, { ...ok, accountActive: false }, POLICY, at(13))).toEqual({ kind: 'STOP', reason: 'AUTHORIZATION_WITHDRAWN' });
  });
  it('FUP-04 without a carrier channel the first step is a staff task; the text speaks for the shop, never as carrier staff', () => {
    expect(nextStep({ level: 0, nextDueAt: at(12) }, { ...ok, channelAvailable: false }, POLICY, at(12))).toEqual({ kind: 'STAFF_TASK', level: 1 });
    const m = followUpMessage({ shopName: 'Shop Hoa', waybill: 'GHN123', level: 2 });
    expect(m).toContain('[Shop Hoa]');
    expect(m).toContain('GHN123');
    expect(m).toContain('không phải nhân viên nhà vận chuyển');
  });
  it('every topic the application enqueues has a worker handler (an unhandled topic fails in the relay)', () => {
    const src = path.join(__dirname, '../src');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(src);
    const topics = new Set<string>();
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/enqueue\([a-z]+, [^,]+, '([a-z_.]+)'/g)) topics.add(m[1]!);
    expect(topics.size).toBeGreaterThan(15);
    const worker = readFileSync(path.join(src, 'worker-handlers.ts'), 'utf8');
    for (const t of topics) expect(worker, t).toContain(`'${t}':`);
  });
});

describe('shipper follow-up: tick, stops, races and staff hand-off (9.5)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  const newAccount = async () =>
    (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({
          carrierCode: 'GHN',
          displayName: `GHN mô phỏng ${randomUUID().slice(0, 4)}`,
          simulated: true,
          pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' },
        })
    ).body as ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'fup');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    socialId = (
      (
        await h
          .http()
          .post('/social-accounts')
          .set(bearer(owner))
          .send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })
      ).body as { id: string }
    ).id;
    account = await newAccount();
    const p = await h.http().post('/policies/followup/versions').set(bearer(owner)).send({ value: POLICY, reason: 'ba lần nhắc' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect(
      (
        await h
          .http()
          .post(`/policy-versions/${(p.body as { id: string }).id}/approve`)
          .set(bearer(owner))
      ).status,
    ).toBe(200);
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const tick = (hours: number) => h.app.get(RunFollowUps).execute({ tenantId: world.a.id }, at(hours));
  const sim = () => h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
  const push = async (acc: ShippingAccountRow, s: { id: string; waybill: string }, raws: string[], fromHours: number) => {
    for (const [i, raw] of raws.entries()) {
      const r = await h
        .http()
        .post(`/shipping-accounts/${acc.id}/simulator/tracking`)
        .set(bearer(owner))
        .send({ waybill: s.waybill, rawStatus: raw, occurredAt: new Date(at(fromHours).getTime() + i * 60_000).toISOString() });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    return (await h.http().post(`/shipments/${s.id}/refresh`).set(bearer(owner))).body.status as string;
  };
  /** A fresh scenario whose fully paid shipment reaches the hub at T0 and then stalls. */
  const stalled = async (acc = account) => {
    const r = await shippedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId, shippingAccountId: acc.id });
    expect(await push(acc, r.paid, ['sim.picked_up', 'sim.in_transit', 'sim.at_hub'], -0.1)).toBe('AT_DELIVERY_HUB');
    return r;
  };
  const followUpOf = async (shipmentId: string) =>
    (await admin.query('SELECT id, status, level, stop_reason, closed_at FROM shipment_followups WHERE shipment_id = $1 ORDER BY started_at DESC', [shipmentId])).rows[0];
  const attemptsOf = async (followupId: string) =>
    (await admin.query('SELECT level, kind, message, created_at FROM followup_attempts WHERE followup_id = $1 ORDER BY level', [followupId])).rows;

  it('FUP-01 escalation 1 → 2 → 3 → staff: one request per level through the carrier channel, then the managers are told', async () => {
    const { paid } = await stalled();
    await tick(11);
    expect(await followUpOf(paid.id)).toBeUndefined(); // not idle long enough
    await tick(12.5);
    const f = await followUpOf(paid.id);
    expect(f).toMatchObject({ status: 'ACTIVE', level: 1 });
    await tick(15); // waiting (level 1 waits 4 h)
    expect((await followUpOf(paid.id)).level).toBe(1);
    await tick(16.6);
    await tick(22.7);
    expect((await followUpOf(paid.id)).level).toBe(3);
    await tick(28.8);
    expect(await followUpOf(paid.id)).toMatchObject({ status: 'HANDED_TO_STAFF', level: 3 });
    await tick(60);
    const attempts = await attemptsOf(f.id);
    expect(attempts.map((a: { level: number; kind: string }) => [a.level, a.kind])).toEqual([
      [1, 'MESSAGE'],
      [2, 'MESSAGE'],
      [3, 'MESSAGE'],
      [4, 'HANDED_TO_STAFF'],
    ]);
    const sent = sim().followUps.filter((x) => x.waybill === paid.waybill);
    expect(sent.map((x) => x.message)).toEqual(attempts.slice(0, 3).map((a: { message: string }) => a.message));
    expect(sent[0]!.message).toContain('không phải nhân viên nhà vận chuyển');
    // The hand-off reaches shop managers in-app (FR-NTF-1 "follow-up intervention").
    const ev = (
      await admin.query("SELECT id, payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'followup.handed_to_staff' AND payload->>'followupId' = $2", [world.a.id, f.id])
    ).rows[0];
    expect(ev.payload).toMatchObject({ reason: 'LEVELS_EXHAUSTED', waybill: paid.waybill, level: 4 });
    expect((await h.app.get(NotifyFollowUpHandedToStaff).execute(world.a.id, { id: ev.id, payload: ev.payload })).created).toBeGreaterThan(0);
    const inbox = (await h.http().get('/notifications').set(bearer(owner))).body.items as { kind: string; body: string }[];
    expect(inbox.find((n) => n.kind === 'FOLLOWUP_HANDED_TO_STAFF')?.body).toContain(paid.waybill);
    const list = (await h.http().get(`/shipment-followups?shipmentId=${paid.id}`).set(bearer(staff))).body.items as { status: string; attempts: unknown[] }[];
    expect(list[0]).toMatchObject({ status: 'HANDED_TO_STAFF' });
    expect(list[0]!.attempts).toHaveLength(4);
  });

  it('FUP-02 stop on delivered, on staff resolution and on a withdrawn shipping account — and nothing is sent afterwards', async () => {
    const a = await stalled();
    await tick(12.5);
    const fa = await followUpOf(a.paid.id);
    expect(await push(account, a.paid, ['sim.out_for_delivery', 'sim.delivered'], 13)).toBe('DELIVERED');
    expect(await h.app.get(StopFollowUps).execute(world.a.id, { shipmentId: a.paid.id, to: 'DELIVERED' })).toEqual({ stopped: 1 });
    expect(await followUpOf(a.paid.id)).toMatchObject({ status: 'STOPPED', stop_reason: 'DELIVERED' });
    // Resolved by staff.
    const b = await stalled();
    await tick(12.5);
    const fb = await followUpOf(b.paid.id);
    expect((await h.http().post(`/shipment-followups/${fb.id}/resolve`).set(bearer(staff)).send({ note: 'x' })).status).toBe(403); // order staff only read
    const done = await h.http().post(`/shipment-followups/${fb.id}/resolve`).set(bearer(owner)).send({ note: 'Đã gọi bưu cục, hẹn giao chiều nay' });
    expect(done.body).toMatchObject({ status: 'STOPPED', stopReason: 'RESOLVED_BY_STAFF', resolvedBy: world.a.owner.id });
    expect((await h.http().post(`/shipment-followups/${fb.id}/resolve`).set(bearer(owner)).send({ note: 'again' })).body.code).toBe('FOLLOWUP_ALREADY_STOPPED');
    // Account withdrawn (its own account, so the other tests keep theirs).
    const own = await newAccount();
    const c = await stalled(own);
    await tick(12.5);
    const fc = await followUpOf(c.paid.id);
    expect((await h.http().post(`/shipping-accounts/${own.id}/disable`).set(bearer(owner))).status).toBe(200);
    await tick(17);
    expect(await followUpOf(c.paid.id)).toMatchObject({ status: 'STOPPED', stop_reason: 'AUTHORIZATION_WITHDRAWN' });
    await tick(40);
    await tick(80);
    // A resolved or withdrawn shipment is not picked up again without new carrier activity.
    for (const s of [b.paid.id, c.paid.id]) expect((await admin.query('SELECT count(*)::int AS n FROM shipment_followups WHERE shipment_id = $1', [s])).rows[0].n).toBe(1);
    for (const f of [fa, fb, fc]) expect((await attemptsOf(f.id)).map((x: { level: number }) => x.level)).toEqual([1]);
  });

  it('FUP-03 no send after a stop: the run re-checks the shipment under lock, the database refuses a late attempt, and a concurrent stop wins cleanly', async () => {
    const a = await stalled();
    await tick(12.5);
    const f = await followUpOf(a.paid.id);
    // Delivered, but the status consumer has not run yet: the run itself sees it and stops.
    expect(await push(account, a.paid, ['sim.out_for_delivery', 'sim.delivered'], 13)).toBe('DELIVERED');
    expect(await h.app.get(RunFollowUps).runOne(world.a.id, f.id, at(17))).toBe('STOPPED');
    expect(await attemptsOf(f.id)).toHaveLength(1);
    await expect(admin.query("INSERT INTO followup_attempts (tenant_id, followup_id, level, kind) VALUES ($1, $2, 2, 'STAFF_TASK')", [world.a.id, f.id])).rejects.toMatchObject({
      code: '23000',
    });
    // Race: a person resolves while the tick runs the next level. Whatever the order, no attempt is newer than the stop.
    const b = await stalled();
    await tick(12.5);
    const fb = await followUpOf(b.paid.id);
    const before = sim().followUps.length;
    const [run, resolved] = await Promise.all([
      h.app.get(RunFollowUps).runOne(world.a.id, fb.id, at(17)),
      h.http().post(`/shipment-followups/${fb.id}/resolve`).set(bearer(owner)).send({ note: 'đã xử lý' }),
    ]);
    expect(resolved.status).toBe(200);
    const after = await followUpOf(b.paid.id);
    expect(after).toMatchObject({ status: 'STOPPED', stop_reason: 'RESOLVED_BY_STAFF' });
    const attempts = await attemptsOf(fb.id);
    for (const x of attempts as { created_at: Date }[]) expect(x.created_at.getTime()).toBeLessThanOrEqual((after.closed_at as Date).getTime());
    expect(sim().followUps.length - before).toBe(run === 'SENT' ? 1 : 0);
    expect(attempts).toHaveLength(run === 'SENT' ? 2 : 1);
  });

  it('FUP-04 a shipment with no carrier channel (recorded from the carrier portal) becomes a staff task at once', async () => {
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const items = ((await h.http().get(`/export-versions/${s.versionId}`).set(bearer(owner))).body as { items: { orderId: string; orderRef: string }[] }).items;
    const ref = items.find((i) => i.orderId === s.orders.paid)!.orderRef;
    const waybill = `VTP${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const imp = await h
      .http()
      .post(`/export-versions/${s.versionId}/carrier-results/import`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ carrierCode: 'VTP', filename: 'portal.csv', csv: `Ma don hang,Ma van don,Tien thu ho (COD)\n${ref},${waybill},0` });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    const resultId = (imp.body as { rows: { resultId: string | null }[] }).rows.find((r) => r.resultId)!.resultId!;
    const shipment = (await h.app.get(CreateShipment).execute({ tenantId: world.a.id, userId: null }, resultId))!;
    // The portal shipment has no feed here; staff moved it on by hand (recorded as the carrier reported).
    await admin.query("UPDATE shipments SET status = 'PICKED_UP' WHERE id = $1", [shipment.id]);
    await admin.query("UPDATE shipments SET status = 'AT_DELIVERY_HUB', last_event_at = $2 WHERE id = $1", [shipment.id, at(0)]);
    const sentBefore = sim().followUps.length;
    await tick(12.5);
    const f = await followUpOf(shipment.id);
    expect(f).toMatchObject({ status: 'HANDED_TO_STAFF', level: 0 });
    expect((await attemptsOf(f.id)).map((x: { level: number; kind: string; message: string | null }) => [x.level, x.kind, x.message])).toEqual([[1, 'STAFF_TASK', null]]);
    expect(sim().followUps.length).toBe(sentBefore); // nothing automated was sent
    const ev = (
      await admin.query("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'followup.handed_to_staff' AND payload->>'followupId' = $2", [world.a.id, f.id])
    ).rows[0];
    expect(ev.payload).toMatchObject({ reason: 'NO_CHANNEL', waybill });
  });
});
