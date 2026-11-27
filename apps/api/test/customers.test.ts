import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { maskPhone, normalizeVnPhone } from '../src/modules/customers/domain/phone';
import { NodePiiCipher } from '../src/shared/infrastructure/security/pii-cipher';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('customer PII primitives (SECURITY_AND_PRIVACY §2)', () => {
  const k = (n: number) => Buffer.alloc(32, n).toString('base64');
  const cipher = new NodePiiCipher(k(1), k(2));
  const t1 = '00000000-0000-4000-8000-000000000001';
  const t2 = '00000000-0000-4000-8000-000000000002';

  it('CUS-01 phone numbers normalize from every common spelling, and junk is rejected', () => {
    for (const s of ['0912345678', '0912 345 678', '091.234.5678', '+84 912 345 678', '84912345678', '(091) 234-5678']) expect(normalizeVnPhone(s), s).toBe('0912345678');
    for (const s of ['912345678', '0112345678', '091234567', '09123456789', '+1 912345678', 'abc', '']) expect(normalizeVnPhone(s), s).toBeNull();
    expect(maskPhone('0912345678')).toBe('091****678');
  });

  it('CUS-02 ciphertext is bound to the tenant and the field; tampering is detected', () => {
    const sealed = cipher.seal(t1, 'customer.phone', '0912345678');
    expect(sealed).not.toContain('0912345678');
    expect(cipher.open(t1, 'customer.phone', sealed)).toBe('0912345678');
    expect(() => cipher.open(t2, 'customer.phone', sealed)).toThrow();
    expect(() => cipher.open(t1, 'address.phone', sealed)).toThrow();
    const parts = sealed.split('.');
    parts[3] = Buffer.from('0000000000').toString('base64url');
    expect(() => cipher.open(t1, 'customer.phone', parts.join('.'))).toThrow();
    expect(cipher.seal(t1, 'customer.phone', '0912345678')).not.toBe(sealed); // random IV
  });

  it('CUS-03 lookup hashes are deterministic within a shop and differ across shops', () => {
    expect(cipher.lookupHash(t1, 'phone', '0912345678')).toBe(cipher.lookupHash(t1, 'phone', '0912345678'));
    expect(cipher.lookupHash(t1, 'phone', '0912345678')).not.toBe(cipher.lookupHash(t2, 'phone', '0912345678'));
    expect(() => new NodePiiCipher(k(3), k(3))).toThrow(/differ/);
  });
});

describe('customers, identities and addresses (FR-CUS)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let ownerB: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'cus');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    ownerB = (await login(h, world.b.owner, world.b.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const create = (token: string, body: object) => h.http().post('/customers').set(bearer(token)).send(body);
  const address = { recipientName: 'Nguyễn Văn A', phone: '0987 654 321', provinceCode: '79', wardCode: '26734', line: '12 Lê Lợi, khu phố 3' };

  it('CUS-04 the database holds no clear-text phone or address line; the audit log holds no PII', async () => {
    const res = await create(owner, { displayName: 'Chị Lan', phone: '+84 912 000 111', identities: [{ platform: 'FACEBOOK_PAGE', platformUserId: 'fb-psid-1', displayName: 'Lan Nguyen' }] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ displayName: 'Chị Lan', phone: '0912000111', phoneMasked: '091****111', version: 1 });
    expect(res.body.identities).toHaveLength(1);
    const addr = await h.http().post(`/customers/${res.body.id}/addresses`).set(bearer(owner)).send(address);
    expect(addr.status, JSON.stringify(addr.body)).toBe(201);
    expect(addr.body).toMatchObject({ phone: '0987654321', line: '12 Lê Lợi, khu phố 3', isDefault: true, validationStatus: 'unverified' });

    const rows = await admin.query('SELECT c.*, a.* FROM customers c JOIN customer_addresses a ON a.customer_id = c.id WHERE c.id = $1', [res.body.id]);
    const dump = JSON.stringify(rows.rows);
    for (const secret of ['0912000111', '912000111', '0987654321', 'Lê Lợi']) expect(dump).not.toContain(secret);
    const audit = await admin.query('SELECT data::text AS d FROM audit_logs WHERE tenant_id = $1 AND entity_id IN ($2, $3)', [world.a.id, res.body.id, addr.body.id]);
    expect(audit.rowCount).toBeGreaterThanOrEqual(2);
    for (const r of audit.rows as { d: string }[]) for (const secret of ['912000111', '987654321', 'Lê Lợi']) expect(r.d).not.toContain(secret);
  });

  it('CUS-05 invalid phones and address codes are rejected (400)', async () => {
    expect((await create(owner, { displayName: 'X', phone: '12345' })).status).toBe(400);
    const bad = await create(owner, { displayName: 'X', phone: '0112345678' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('INVALID_PHONE');
    const c = (await create(owner, { displayName: 'Codes' })).body as { id: string };
    for (const patch of [{ provinceCode: '7' }, { wardCode: '2673' }, { districtCode: '76' }, { phone: '0112345678' }]) {
      const r = await h.http().post(`/customers/${c.id}/addresses`).set(bearer(owner)).send({ ...address, ...patch });
      expect(r.status, JSON.stringify(patch)).toBe(400);
    }
  });

  it('CUS-06 find by phone in any spelling; lists mask phones; another shop with the same phone never matches', async () => {
    await create(owner, { displayName: 'Anh Tùng', phone: '0933 111 222' });
    await create(ownerB, { displayName: 'B same phone', phone: '0933111222' });
    for (const q of ['0933111222', '+84933111222', '093.311.1222']) {
      const r = await h.http().get('/customers').query({ phone: q }).set(bearer(owner));
      expect(r.status).toBe(200);
      expect(r.body.items.map((i: { displayName: string }) => i.displayName)).toEqual(['Anh Tùng']);
      expect(r.body.items[0].phoneMasked).toBe('093****222');
      expect(JSON.stringify(r.body)).not.toContain('0933111222');
    }
    const byName = await h.http().get('/customers').query({ q: 'tùng' }).set(bearer(owner));
    expect(byName.body.items.some((i: { displayName: string }) => i.displayName === 'Anh Tùng')).toBe(true);
    const wildcard = await h.http().get('/customers').query({ q: '%' }).set(bearer(owner));
    expect(wildcard.body.items).toHaveLength(0);
    const hashes = await admin.query<{ phone_hmac: string }>("SELECT phone_hmac FROM customers WHERE display_name IN ('Anh Tùng', 'B same phone')");
    expect(new Set(hashes.rows.map((r) => r.phone_hmac)).size).toBe(2);
  });

  it('CUS-07 a platform account links to one customer per shop (409), but the same id is fine in another shop', async () => {
    const c1 = (await create(owner, { displayName: 'P1' })).body as { id: string };
    const c2 = (await create(owner, { displayName: 'P2' })).body as { id: string };
    const ident = { platform: 'TIKTOK', platformUserId: 'tt-777' };
    expect((await h.http().post(`/customers/${c1.id}/identities`).set(bearer(owner)).send(ident)).status).toBe(201);
    const dup = await h.http().post(`/customers/${c2.id}/identities`).set(bearer(owner)).send(ident);
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('IDENTITY_ALREADY_LINKED');
    expect((await create(ownerB, { displayName: 'B tiktok', identities: [ident] })).status).toBe(201);
  });

  it('CUS-08 exactly one default address; archiving clears it; updates need If-Match and reset validation', async () => {
    const c = (await create(owner, { displayName: 'Defaults' })).body as { id: string };
    const first = (await h.http().post(`/customers/${c.id}/addresses`).set(bearer(owner)).send(address)).body as { id: string; isDefault: boolean };
    expect(first.isDefault).toBe(true);
    const second = (await h.http().post(`/customers/${c.id}/addresses`).set(bearer(owner)).send({ ...address, line: 'Số 2', isDefault: true })).body as { id: string };
    const detail = await h.http().get(`/customers/${c.id}`).set(bearer(owner));
    expect(detail.body.addresses.filter((a: { isDefault: boolean }) => a.isDefault).map((a: { id: string }) => a.id)).toEqual([second.id]);

    expect((await h.http().patch(`/addresses/${second.id}`).set(bearer(owner)).send({ line: 'x' })).status).toBe(428);
    await admin.query("UPDATE customer_addresses SET validation_status = 'valid' WHERE id = $1", [second.id]);
    const moved = await h.http().patch(`/addresses/${second.id}`).set(bearer(owner)).set('If-Match', '"1"').send({ line: 'Số 2B' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({ line: 'Số 2B', validationStatus: 'unverified', version: 2 });
    const archived = await h.http().patch(`/addresses/${second.id}`).set(bearer(owner)).set('If-Match', '"2"').send({ status: 'archived' });
    expect(archived.body).toMatchObject({ status: 'archived', isDefault: false });
    const refused = await h.http().patch(`/addresses/${second.id}`).set(bearer(owner)).set('If-Match', '"3"').send({ isDefault: true });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('ARCHIVED_ADDRESS_CANNOT_BE_DEFAULT');
    // The first address lost its default flag (and got a new version) when the second became default.
    const firstNow = await admin.query<{ is_default: boolean; version: number }>('SELECT is_default, version FROM customer_addresses WHERE id = $1', [first.id]);
    expect(firstNow.rows[0]).toEqual({ is_default: false, version: 2 });
  });

  it('CUS-09 viewing the clear-text detail is audited; updating the phone re-encrypts it; stale versions get 412', async () => {
    const c = (await create(owner, { displayName: 'Audit me', phone: '0901234567' })).body as { id: string };
    expect((await h.http().get(`/customers/${c.id}`).set(bearer(owner))).status).toBe(200);
    const viewed = await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'customer.viewed' AND entity_id = $2", [world.a.id, c.id]);
    expect(viewed.rowCount).toBe(1);
    const before = (await admin.query<{ phone_enc: string }>('SELECT phone_enc FROM customers WHERE id = $1', [c.id])).rows[0]!.phone_enc;
    const upd = await h.http().patch(`/customers/${c.id}`).set(bearer(owner)).set('If-Match', '"1"').send({ phone: '0907 654 321' });
    expect(upd.status).toBe(200);
    expect(upd.body).toMatchObject({ phone: '0907654321', version: 2 });
    const after = (await admin.query<{ phone_enc: string }>('SELECT phone_enc FROM customers WHERE id = $1', [c.id])).rows[0]!.phone_enc;
    expect(after).not.toBe(before);
    expect((await h.http().patch(`/customers/${c.id}`).set(bearer(owner)).set('If-Match', '"1"').send({ note: 'x' })).status).toBe(412);
    const cleared = await h.http().patch(`/customers/${c.id}`).set(bearer(owner)).set('If-Match', '"2"').send({ phone: null });
    expect(cleared.body).toMatchObject({ phone: null, phoneMasked: null });
  });

  it('CUS-10 ciphertext copied into another shop does not decrypt there (tenant-bound AAD)', async () => {
    const a = (await create(owner, { displayName: 'Copy source', phone: '0977000111' })).body as { id: string };
    const b = (await create(ownerB, { displayName: 'Copy target', phone: '0977000999' })).body as { id: string };
    await admin.query('UPDATE customers SET phone_enc = (SELECT phone_enc FROM customers WHERE id = $1) WHERE id = $2', [a.id, b.id]);
    const res = await h.http().get(`/customers/${b.id}`).set(bearer(ownerB));
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('0977000111');
  });
});
