import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { baseDraftIssues, clientOrderCode, type CarrierOrderDraft } from '../src/modules/shipping/domain/carrier';
import { BoundCarrierAdapters } from '../src/modules/shipping/infrastructure/carrier-adapters';
import type { TransactionRunner } from '../src/shared/application/transaction';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { ruleFor } from './support/simulator-rule';
import { createWorld, type World } from './support/world';

const pickup = { name: 'Kho Shop', phone: '0901234567', addressLine: '12 Lê Lợi, kho số 2', provinceCode: '01', wardCode: '00004' };
const draft = (code: string, cod = '300000'): CarrierOrderDraft => ({
  clientOrderCode: code,
  recipient: { name: 'Người nhận', phone: '0912345678', addressLine: '5 Hàng Bài', wardCode: '00004', wardName: 'Phường Ba Đình', provinceCode: '01', provinceName: 'Thành phố Hà Nội' },
  items: [{ name: 'Áo thun', quantity: 2 }],
  codAmount: cod,
  merchandiseValue: '500000',
  note: '',
  service: 'STANDARD',
});

describe('carrier domain rules (pure)', () => {
  it('the client order code is stable, per shop and per export item', () => {
    const t = 'a1b2c3d4-0000-4000-8000-000000000000';
    const i = '9f8e7d6c-5b4a-4000-8000-000000000001';
    expect(clientOrderCode(t, i)).toBe('LSC-A1B2C3D4-9F8E7D6C5B4A');
    expect(clientOrderCode(t, i)).toBe(clientOrderCode(t, i));
  });
  it('base draft checks: phone, required fields, items, amounts, COD limit', () => {
    expect(baseDraftIssues(draft('X'), 100_000_000n)).toEqual([]);
    const bad = { ...draft('X', '200000000'), recipient: { ...draft('X').recipient, phone: '+84912', name: ' ' }, items: [] };
    expect(baseDraftIssues(bad, 100_000_000n).map((i) => i.code).sort()).toEqual(['COD_ABOVE_CARRIER_MAX', 'ITEMS_INVALID', 'PHONE_INVALID', 'REQUIRED']);
  });
  it('SIM-01 no simulator is bound in production; no real adapter is bound anywhere yet (honesty rule)', async () => {
    const tx = {} as TransactionRunner;
    expect(new BoundCarrierAdapters(await ruleFor('production'), tx).bound()).toEqual([]);
    const dev = new BoundCarrierAdapters(await ruleFor('development'), tx);
    expect(dev.bound().map((a) => [a.carrier, a.simulated])).toEqual([
      ['GHN', true],
      ['GHTK', true],
    ]);
    expect(dev.for({ carrierCode: 'GHN', isSimulated: false })).toBeUndefined();
  });
});

describe('shipping accounts and the carrier simulator (8.1, FR-SHP-1, ADR-010)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'shp');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const connect = (body: Record<string, unknown>, token = owner) => h.http().post('/shipping-accounts').set(bearer(token)).send(body);
  const simAccount = async (carrierCode = 'GHN') => {
    const r = await connect({ carrierCode, displayName: `Sim ${randomUUID().slice(0, 6)}`, simulated: true, pickup });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as ShippingAccountRow;
  };
  const faults = (id: string, list: string[]) => h.http().post(`/shipping-accounts/${id}/simulator/faults`).set(bearer(owner)).send({ faults: list });
  const ctx = (account: ShippingAccountRow) => ({ tenantId: world.a.id, account });
  const sim = (account: ShippingAccountRow) => h.app.get(CarrierAdapters).for(account)!;

  it('a real carrier account is refused until the carrier is SANDBOX_VERIFIED; a simulated one is accepted, its pickup contact sealed', async () => {
    const real = await connect({ carrierCode: 'GHN', displayName: 'GHN that', pickup });
    expect([real.status, real.body.code, real.body.meta]).toEqual([409, 'INTEGRATION_NOT_VERIFIED', { provider: 'ghn', level: 'DOCUMENTED' }]);
    const a = await simAccount();
    expect(a).toMatchObject({ carrierCode: 'GHN', isSimulated: true, status: 'active', pickupProvince: '01', defaultService: 'STANDARD' });
    const row = (await admin.query('SELECT * FROM shipping_accounts WHERE id = $1', [a.id])).rows[0];
    expect(JSON.stringify(row)).not.toMatch(/0901234567|Lê Lợi|Kho Shop/);
    const dup = await connect({ carrierCode: 'GHN', displayName: a.displayName, simulated: true, pickup });
    expect(dup.body.code).toBe('SHIPPING_ACCOUNT_EXISTS');
    expect((await connect({ carrierCode: 'GHN', displayName: 'x', simulated: true, pickup }, staff)).status).toBe(403);
    expect((await h.http().get('/shipping-accounts').set(bearer(staff))).body.items.some((x: { id: string }) => x.id === a.id)).toBe(true);
    const off = await h.http().post(`/shipping-accounts/${a.id}/disable`).set(bearer(owner));
    expect(off.body.status).toBe('disabled');
  });

  it('simulator contract: creates once per client code, refuses a resend as a duplicate, and finds the order by our code', async () => {
    const a = await simAccount();
    const code = `LSC-TEST-${randomUUID().slice(0, 8)}`;
    const r = await sim(a).createOrder(ctx(a), draft(code));
    expect(r).toMatchObject({ kind: 'SUCCEEDED', codAccepted: '300000', ref: { clientOrderCode: code } });
    if (r.kind !== 'SUCCEEDED') return;
    expect(r.ref.waybill).toMatch(/^SIMGHN\d{10}$/);
    expect(await sim(a).createOrder(ctx(a), draft(code))).toMatchObject({ kind: 'REJECTED', code: 'DUPLICATE_CLIENT_ORDER_CODE' });
    expect(await sim(a).findByClientCode(ctx(a), code)).toEqual({ kind: 'FOUND', ref: r.ref, codAccepted: '300000' });
    expect(await sim(a).findByClientCode(ctx(a), 'LSC-NOPE')).toEqual({ kind: 'ABSENT' });
    expect(await sim(a).createOrder(ctx(a), { ...draft(`${code}-b`), recipient: { ...draft(code).recipient, phone: '123' } })).toMatchObject({ kind: 'REJECTED', code: 'VALIDATION' });
  });

  it('simulator faults are consumed in order and reproduce: lost answer after create, timeout before create, 5xx, rejection, garbled answer, COD mismatch, lookup outage', async () => {
    const a = await simAccount('GHTK');
    expect((await faults(a.id, ['TIMEOUT_AFTER_CREATE', 'TIMEOUT_BEFORE_CREATE', 'HTTP_5XX', 'REJECT', 'MALFORMED', 'COD_MISMATCH', 'LOOKUP_UNAVAILABLE'])).body).toEqual({ queued: 7 });
    const c = (n: number) => `LSC-F${n}-${randomUUID().slice(0, 6)}`;
    const codes = [1, 2, 3, 4, 5, 6].map(c);
    expect(await sim(a).createOrder(ctx(a), draft(codes[0]!))).toEqual({ kind: 'UNKNOWN', reason: 'TIMEOUT' });
    expect(await sim(a).findByClientCode(ctx(a), codes[0]!)).toEqual({ kind: 'UNAVAILABLE' }); // the lookup outage fault
    expect((await sim(a).findByClientCode(ctx(a), codes[0]!)).kind).toBe('FOUND'); // created despite the lost answer
    expect(await sim(a).createOrder(ctx(a), draft(codes[1]!))).toEqual({ kind: 'UNKNOWN', reason: 'TIMEOUT' });
    expect(await sim(a).findByClientCode(ctx(a), codes[1]!)).toEqual({ kind: 'ABSENT' }); // never created
    expect(await sim(a).createOrder(ctx(a), draft(codes[2]!))).toEqual({ kind: 'FAILED', code: 'HTTP_503', retryable: true });
    expect(await sim(a).createOrder(ctx(a), draft(codes[3]!))).toMatchObject({ kind: 'REJECTED', code: 'SIM_REJECTED' });
    expect(await sim(a).createOrder(ctx(a), draft(codes[4]!))).toEqual({ kind: 'UNKNOWN', reason: 'MALFORMED' });
    expect(await sim(a).createOrder(ctx(a), draft(codes[5]!))).toMatchObject({ kind: 'SUCCEEDED', codAccepted: '301000' });
    expect((await admin.query('SELECT count(*)::int AS n FROM carrier_sim_faults WHERE shipping_account_id = $1 AND consumed_at IS NULL', [a.id])).rows[0].n).toBe(0);
  });

  it('the simulator refuses a real account; faults cannot be queued for an account of another shop (404)', async () => {
    const a = await simAccount();
    await expect(sim(a).createOrder({ tenantId: world.a.id, account: { ...a, isSimulated: false } }, draft('X'))).rejects.toThrow(/only serves simulated/);
    expect((await h.http().post(`/shipping-accounts/${world.bEntities.shipping_account[0]}/simulator/faults`).set(bearer(owner)).send({ faults: ['HTTP_5XX'] })).status).toBe(404);
  });
});
