import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_TRIES, ProcessDispatchItem, RetryLaterError } from '../src/modules/shipping/application/dispatch';
import type { ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { CheckPostSubmissionChange, CreateShipment } from '../src/modules/shipping/application/tracking';
import { canTransition, classifyEvent, SHIPMENT_STATUSES } from '../src/modules/shipping/domain/tracking';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

const at = (min: number) => new Date(Date.UTC(2026, 10, 28, 1, min));

describe('shipment state machine (pure, AUTOMATION_WORKFLOWS §4)', () => {
  it('TRK-01 valid edges apply; terminal states have none', () => {
    expect(canTransition('CREATED', 'PICKED_UP')).toBe(true);
    expect(canTransition('OUT_FOR_DELIVERY', 'DELIVERED')).toBe(true);
    expect(canTransition('DELIVERY_FAILED', 'OUT_FOR_DELIVERY')).toBe(true);
    for (const s of ['DELIVERED', 'RETURNED', 'CANCELLED'] as const) expect(canTransition(s, 'IN_TRANSIT')).toBe(false);
    expect(classifyEvent('CREATED', null, 'PICKED_UP', at(1))).toBe('APPLIED');
  });
  it('TRK-02 a newer event on a missing edge is INVALID_TRANSITION; an unmapped status is UNKNOWN_STATUS; a repeat is NO_CHANGE', () => {
    expect(classifyEvent('CREATED', at(1), 'DELIVERED', at(2))).toBe('INVALID_TRANSITION');
    expect(classifyEvent('CREATED', at(1), null, at(2))).toBe('UNKNOWN_STATUS');
    expect(classifyEvent('IN_TRANSIT', at(1), 'IN_TRANSIT', at(2))).toBe('NO_CHANGE');
  });
  it('TRK-03 an older event never moves the status back, even on an allowed edge', () => {
    expect(classifyEvent('OUT_FOR_DELIVERY', at(5), 'AT_DELIVERY_HUB', at(3))).toBe('OUT_OF_ORDER');
    expect(classifyEvent('DELIVERY_FAILED', at(5), 'OUT_FOR_DELIVERY', at(4))).toBe('OUT_OF_ORDER'); // allowed edge, but older
    expect(classifyEvent('DELIVERY_FAILED', at(5), 'OUT_FOR_DELIVERY', at(6))).toBe('APPLIED');
  });
  it('CHG-10 a cancellation that a person recorded gives way to every state from the pickup on, whatever the time of the report; one that the carrier reported is final', () => {
    const [before, recorded, after] = [at(1), at(5), at(9)];
    const outcomes = (when: Date, by: Date | null) => Object.fromEntries(SHIPMENT_STATUSES.map((s) => [s, classifyEvent('CANCELLED', by ? null : recorded, s, when, by)]));
    const moves = Object.fromEntries(['PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED'].map((s) => [s, 'APPLIED']));
    expect(outcomes(before, recorded)).toEqual({ CREATED: 'OUT_OF_ORDER', PICKUP_PENDING: 'OUT_OF_ORDER', CANCELLED: 'NO_CHANGE', ...moves });
    expect(outcomes(after, recorded)).toEqual({ CREATED: 'INVALID_TRANSITION', PICKUP_PENDING: 'INVALID_TRANSITION', CANCELLED: 'NO_CHANGE', ...moves });
    const stays = (outcome: string) => ({ ...Object.fromEntries(SHIPMENT_STATUSES.map((s) => [s, outcome])), CANCELLED: 'NO_CHANGE' });
    expect(outcomes(before, null)).toEqual(stays('OUT_OF_ORDER'));
    expect(outcomes(after, null)).toEqual(stays('INVALID_TRANSITION'));
    expect(classifyEvent('CANCELLED', null, null, after, recorded)).toBe('UNKNOWN_STATUS');
    expect(classifyEvent('RETURNED', null, 'IN_TRANSIT', after, recorded)).toBe('INVALID_TRANSITION');
  });
});

interface ShipmentView {
  id: string;
  status: string;
  waybill: string;
  codAmount: string;
  events: { carrierStatusRaw: string; outcome: string; source: string }[];
  exceptions: { id: string; kind: string; status: string; detail: Record<string, unknown> }[];
}

describe('shipments and tracking (8.4: FR-TRK-1/2, TRK-01..03, post-submission changes)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'trk');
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

  const actor = () => ({ tenantId: world.a.id, userId: null });
  const faults = (list: string[]) => h.http().post(`/shipping-accounts/${account.id}/simulator/faults`).set(bearer(owner)).send({ faults: list });
  /** Approve, dispatch, run the jobs and the shipment consumer: returns the two shipments (paid, deposit). */
  const shipped = async (preFaults: string[] = []) => {
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    if (preFaults.length > 0) await faults(preFaults);
    const d = await h.http().post(`/export-versions/${s.versionId}/dispatch`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: account.id });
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
    const results = (await admin.query<{ id: string; approval_item_id: string }>('SELECT id, approval_item_id FROM carrier_batch_results WHERE version_id = $1', [s.versionId])).rows;
    for (const r of results) await h.app.get(CreateShipment).execute(actor(), r.id);
    const byItem = async (approvalItemId: string) => {
      const rid = results.find((r) => r.approval_item_id === approvalItemId)!.id;
      return (await admin.query<{ id: string }>('SELECT id FROM shipments WHERE result_id = $1', [rid])).rows[0]!.id;
    };
    return { s, paid: await byItem(s.paid.id), deposit: await byItem(s.deposit.id) };
  };
  const view = async (id: string) => (await h.http().get(`/shipments/${id}`).set(bearer(staff))).body as ShipmentView;
  const push = async (id: string, raw: string, minute: number) => {
    const w = (await view(id)).waybill;
    const r = await h.http().post(`/shipping-accounts/${account.id}/simulator/tracking`).set(bearer(owner)).send({ waybill: w, rawStatus: raw, occurredAt: at(minute).toISOString() });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const refresh = (id: string) => h.http().post(`/shipments/${id}/refresh`).set(bearer(staff));

  it('every successful submission becomes one shipment (CREATED, COD as accepted); the consumer is idempotent', async () => {
    const { s, paid, deposit } = await shipped();
    expect((await view(paid)).status).toBe('CREATED');
    expect((await view(deposit)).codAmount).toBe('300000');
    const rid = (await admin.query('SELECT result_id FROM shipments WHERE id = $1', [paid])).rows[0].result_id as string;
    expect((await h.app.get(CreateShipment).execute(actor(), rid))!.id).toBe(paid);
    expect((await admin.query('SELECT count(*)::int AS n FROM shipments WHERE version_id = $1', [s.versionId])).rows[0].n).toBe(2);
    const list = (await h.http().get('/shipments?status=CREATED').set(bearer(staff))).body.items as { id: string }[];
    expect(list.map((x) => x.id)).toEqual(expect.arrayContaining([paid, deposit]));
  });

  it('TRK-01 polling applies events in time order; a re-poll stores nothing twice', async () => {
    const { paid } = await shipped();
    for (const [raw, m] of [['sim.picked_up', 1], ['sim.in_transit', 2], ['sim.out_for_delivery', 3], ['sim.delivered', 4]] as const) await push(paid, raw, m);
    const r = await refresh(paid);
    expect(r.body).toMatchObject({ received: 4, duplicates: 0, status: 'DELIVERED', outcomes: { APPLIED: 4 } });
    expect((await refresh(paid)).body).toMatchObject({ received: 4, duplicates: 4, status: 'DELIVERED' });
    const v = await view(paid);
    expect(v.events.map((e) => [e.carrierStatusRaw, e.outcome, e.source])).toEqual([
      ['sim.picked_up', 'APPLIED', 'POLL'],
      ['sim.in_transit', 'APPLIED', 'POLL'],
      ['sim.out_for_delivery', 'APPLIED', 'POLL'],
      ['sim.delivered', 'APPLIED', 'POLL'],
    ]);
    expect((await admin.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'shipment.status_changed' AND entity_id = $2", [world.a.id, paid])).rows[0].n).toBe(4);
  });

  it('TRK-03 an event that arrives late is kept as history and never moves the status back', async () => {
    const { paid } = await shipped();
    for (const [raw, m] of [['sim.picked_up', 1], ['sim.in_transit', 2], ['sim.out_for_delivery', 4]] as const) await push(paid, raw, m);
    expect((await refresh(paid)).body.status).toBe('OUT_FOR_DELIVERY');
    await push(paid, 'sim.at_hub', 3); // happened before "out for delivery", reported after it
    const r = await refresh(paid);
    expect(r.body).toMatchObject({ status: 'OUT_FOR_DELIVERY', outcomes: { OUT_OF_ORDER: 1 } });
    expect((await view(paid)).exceptions).toEqual([]);
    await push(paid, 'sim.delivered', 5);
    expect((await refresh(paid)).body.status).toBe('DELIVERED');
  });

  it('TRK-02 an impossible jump and an unknown status go to review; the shipment is not corrupted; a person resolves them', async () => {
    const { paid } = await shipped();
    await push(paid, 'sim.delivered', 5); // CREATED → DELIVERED does not exist
    await push(paid, 'sim.teleported', 6);
    const r = await refresh(paid);
    expect(r.body).toMatchObject({ status: 'CREATED', outcomes: { INVALID_TRANSITION: 1, UNKNOWN_STATUS: 1 } });
    const v = await view(paid);
    expect(v.exceptions.map((x) => [x.kind, x.status]).sort()).toEqual([
      ['INVALID_TRANSITION', 'OPEN'],
      ['UNKNOWN_CARRIER_STATUS', 'OPEN'],
    ]);
    await expect(admin.query("UPDATE shipments SET status = 'DELIVERED' WHERE id = $1", [paid])).rejects.toMatchObject({ code: '23000' }); // the database refuses it too
    const x = v.exceptions.find((e) => e.kind === 'UNKNOWN_CARRIER_STATUS')!;
    expect((await h.http().post(`/shipment-exceptions/${x.id}/resolve`).set(bearer(staff)).send({ resolution: 'x' })).status).toBe(403);
    const ok = await h.http().post(`/shipment-exceptions/${x.id}/resolve`).set(bearer(owner)).send({ resolution: 'đã hỏi hãng: trạng thái thử nghiệm' });
    expect(ok.body).toMatchObject({ status: 'RESOLVED', resolution: 'đã hỏi hãng: trạng thái thử nghiệm' });
    expect((await h.http().post(`/shipment-exceptions/${x.id}/resolve`).set(bearer(owner)).send({ resolution: 'again' })).body.code).toBe('EXCEPTION_ALREADY_RESOLVED');
    const open = (await h.http().get('/shipment-exceptions?status=OPEN').set(bearer(staff))).body.items as { id: string }[];
    expect(open.some((e) => e.id === x.id)).toBe(false);
  });

  it('SHP-04 a COD mismatch at the carrier opens an exception on the shipment', async () => {
    const { paid, deposit } = await shipped(['COD_MISMATCH']);
    const both = [await view(paid), await view(deposit)];
    const flagged = both.filter((v) => v.exceptions.some((e) => e.kind === 'CARRIER_COD_MISMATCH'));
    expect(flagged).toHaveLength(1);
  });

  it('ORDER_APPROVAL §6 a payment verified after shipping opens POST_SUBMISSION_FINANCIAL_CHANGE once (no re-approval, no silent change)', async () => {
    const { s, deposit } = await shipped();
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT');
    expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit)).toEqual({ opened: 1 });
    expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit)).toEqual({ opened: 0 });
    const x = (await view(deposit)).exceptions.find((e) => e.kind === 'POST_SUBMISSION_FINANCIAL_CHANGE')!;
    expect(x.detail).toMatchObject({ carrierCod: '300000', liveFinalCod: '200000' });
    expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.paid)).toEqual({ opened: 0 }); // unchanged order
  });
});
