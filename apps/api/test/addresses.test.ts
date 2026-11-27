import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { judgeAddress } from '../src/modules/orders/domain/address-judgement';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/** Real codes from the bundled dataset vnpd-v5.2.0: 01 Hà Nội / 00004 Phường Ba Đình; 79 Hồ Chí Minh / 25747 Phường Thủ Dầu Một. */
const HN = { provinceCode: '01', wardCode: '00004' };
const HCM_WARD = '25747';

describe('address judgement rules (pure)', () => {
  const ok = { datasetVersion: 'v', provinceKnown: true, wardProvinceCode: '01' };
  const a = { provinceCode: '01', districtCode: null, wardCode: '00004', line: '5 Hàng Bài' };

  it('ADDR-01 a known ward in its province with a real street line is VALID', () => {
    expect(judgeAddress(a, ok)).toEqual({ result: 'VALID', reasons: [] });
    expect(judgeAddress(a, { ...ok, carrierMapped: true })).toEqual({ result: 'VALID', reasons: [] });
  });

  it('ADDR-02 needs review: no dataset, a legacy district code, a too-short street line', () => {
    expect(judgeAddress(a, { datasetVersion: null, provinceKnown: false, wardProvinceCode: null })).toEqual({ result: 'NEEDS_REVIEW', reasons: ['DATASET_UNAVAILABLE'] });
    expect(judgeAddress({ ...a, districtCode: '001' }, ok)).toEqual({ result: 'NEEDS_REVIEW', reasons: ['LEGACY_DISTRICT_CODE'] });
    expect(judgeAddress({ ...a, line: ' 12  ' }, ok)).toEqual({ result: 'NEEDS_REVIEW', reasons: ['ADDRESS_LINE_TOO_SHORT'] });
    expect(judgeAddress({ ...a, line: '12 Lê' }, ok).result).toBe('NEEDS_REVIEW');
    expect(judgeAddress({ ...a, line: '12 Lê L' }, ok).result).toBe('VALID');
  });

  it('ADDR-03 invalid: missing address, unknown province or ward, ward outside its province (invalid wins over review)', () => {
    expect(judgeAddress(null, ok)).toEqual({ result: 'INVALID', reasons: ['ADDRESS_MISSING'] });
    expect(judgeAddress(a, { ...ok, provinceKnown: false })).toEqual({ result: 'INVALID', reasons: ['PROVINCE_UNKNOWN'] });
    expect(judgeAddress(a, { ...ok, wardProvinceCode: null })).toEqual({ result: 'INVALID', reasons: ['WARD_UNKNOWN'] });
    expect(judgeAddress(a, { ...ok, wardProvinceCode: '79' })).toEqual({ result: 'INVALID', reasons: ['WARD_NOT_IN_PROVINCE'] });
    expect(judgeAddress({ ...a, line: '12' }, { ...ok, wardProvinceCode: '79' })).toEqual({ result: 'INVALID', reasons: ['WARD_NOT_IN_PROVINCE', 'ADDRESS_LINE_TOO_SHORT'] });
  });

  it('ADDR-04 a carrier without a mapping for the ward needs review (only when a carrier is asked for)', () => {
    expect(judgeAddress(a, { ...ok, carrierMapped: false })).toEqual({ result: 'NEEDS_REVIEW', reasons: ['CARRIER_MAPPING_MISSING'] });
    expect(judgeAddress(a, { ...ok, wardProvinceCode: null, carrierMapped: false }).reasons).toEqual(['WARD_UNKNOWN']);
  });
});

describe('address validation through the API, against the bundled dataset (7.2)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'addr');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** An order whose frozen delivery address is `addr` (or none). */
  const orderWith = async (addr: Record<string, unknown> | null): Promise<string> => {
    const c = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: `Addr ${randomUUID().slice(0, 4)}` })).body as { id: string }).id;
    if (addr) {
      const r = await h.http().post(`/customers/${c}/addresses`).set(bearer(owner)).send({ recipientName: 'Người nhận', phone: '0912345678', line: '5 Hàng Bài', ...addr });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    const o = await h.http().post('/orders').set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ customerId: c, items: [] });
    return (o.body as { id: string }).id;
  };
  const validate = async (orderId: string, carrierCode: string | null = null) =>
    (await h.http().post(`/orders/${orderId}/validate-address`).set(bearer(owner)).send({ carrierCode })).body as { result: string; reasons: string[]; datasetVersion: string };

  it('ADDR-05 the active dataset is the bundled post-2025 one: 34 provinces, Hà Nội has 126 wards, not yet verified', async () => {
    const p = await h.http().get('/admin-units/provinces').set(bearer(owner));
    expect(p.status).toBe(200);
    expect(p.body.dataset).toMatchObject({ version: 'vnpd-v5.2.0', readiness: 'NOT_VERIFIED', provinceCount: 34, wardCount: 3321 });
    expect(p.body.items).toHaveLength(34);
    expect(p.body.items[0]).toEqual({ code: '01', fullName: 'Thành phố Hà Nội' });
    const w = await h.http().get('/admin-units/provinces/01/wards').set(bearer(owner));
    expect(w.body.items).toHaveLength(126);
    expect(w.body.items[0]).toEqual({ code: '00004', fullName: 'Phường Ba Đình' });
    expect((await h.http().get('/admin-units/provinces/1/wards').set(bearer(owner))).status).toBe(400);
  });

  it('ADDR-06 real orders: valid, ward of another province, unknown ward, legacy district, missing address — each logged', async () => {
    const valid = await orderWith(HN);
    expect(await validate(valid)).toMatchObject({ result: 'VALID', reasons: [], datasetVersion: 'vnpd-v5.2.0' });
    expect(await validate(await orderWith({ provinceCode: '01', wardCode: HCM_WARD }))).toMatchObject({ result: 'INVALID', reasons: ['WARD_NOT_IN_PROVINCE'] });
    expect(await validate(await orderWith({ provinceCode: '01', wardCode: '99999' }))).toMatchObject({ result: 'INVALID', reasons: ['WARD_UNKNOWN'] });
    expect(await validate(await orderWith({ ...HN, districtCode: '001' }))).toMatchObject({ result: 'NEEDS_REVIEW', reasons: ['LEGACY_DISTRICT_CODE'] });
    expect(await validate(await orderWith(null))).toMatchObject({ result: 'INVALID', reasons: ['ADDRESS_MISSING'] });
    const latest = await h.http().get(`/orders/${valid}/address-validation`).set(bearer(owner));
    expect(latest.body.validation).toMatchObject({ orderId: valid, result: 'VALID' });
    expect((await admin.query('SELECT 1 FROM address_validation_logs WHERE order_id = $1', [valid])).rowCount).toBe(1);
  });

  it('ADDR-07 per carrier: no mapping → NEEDS_REVIEW; with a platform mapping → VALID', async () => {
    const o = await orderWith(HN);
    expect(await validate(o, 'GHN')).toMatchObject({ result: 'NEEDS_REVIEW', reasons: ['CARRIER_MAPPING_MISSING'] });
    await admin.query("INSERT INTO carrier_area_mappings (carrier_code, dataset_version, ward_code, carrier_ward_id) VALUES ('GHNTEST', 'vnpd-v5.2.0', '00004', 'ghn-test-1') ON CONFLICT DO NOTHING");
    expect(await validate(o, 'GHNTEST')).toMatchObject({ result: 'VALID', reasons: [] });
  });

  it('ADDR-08 the runtime role can read but not change reference data; validation logs are append-only', async () => {
    const grants = await admin.query(
      "SELECT has_table_privilege('lsc_app', 'admin_wards', 'SELECT') AS r, has_table_privilege('lsc_app', 'admin_wards', 'INSERT') AS w, has_table_privilege('lsc_app', 'address_validation_logs', 'UPDATE') AS u",
    );
    expect(grants.rows[0]).toEqual({ r: true, w: false, u: false });
  });
});
