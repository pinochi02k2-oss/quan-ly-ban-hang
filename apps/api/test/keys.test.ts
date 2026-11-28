import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReencryptTenant } from '../src/modules/keys/application/reencrypt';
import { loadConfig } from '../src/config';
import { KeyManagement, KeyProvider } from '../src/shared/application/keys';
import { PiiCipher } from '../src/shared/application/pii';
import { TransactionRunner } from '../src/shared/application/transaction';
import type { SimulatedKms } from '../src/shared/infrastructure/security/key-providers';
import { LocalKeyProvider } from '../src/shared/infrastructure/security/key-providers';
import { NodePiiCipher } from '../src/shared/infrastructure/security/pii-cipher';
import { adminPool, bearer, createHarness, login, testConfig, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('envelope encryption with per-tenant data keys (10.6, ADR-014)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'kms');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const newCustomer = async (phone: string) => ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Chị Mai', phone })).body as { id: string }).id;
  const phoneEnc = async (id: string) => (await admin.query<{ p: string }>('SELECT phone_enc AS p FROM customers WHERE id = $1', [id])).rows[0]!.p;
  const phoneShown = async (id: string) => ((await h.http().get(`/customers/${id}`).set(bearer(owner))).body as { phone: string }).phone;
  const keys = () => h.app.get(KeyManagement);
  const keyRows = async () =>
    (
      await admin.query<{ id: string; version: number; status: string; kek_id: string; wrapped_key: string }>(
        'SELECT id, version, status, kek_id, wrapped_key FROM tenant_data_keys WHERE tenant_id = $1 ORDER BY version',
        [world.a.id],
      )
    ).rows;

  it('KMS-01 new personal data is sealed with the shop’s own data key (v2), stored only wrapped; legacy v1 still opens; another shop cannot open it', async () => {
    const id = await newCustomer('0912345678');
    const sealed = await phoneEnc(id);
    const rows = await keyRows();
    expect(rows).toHaveLength(1);
    expect(sealed).toMatch(new RegExp(`^v2\\.${rows[0]!.id}\\.`));
    expect(rows[0]!.wrapped_key).not.toContain(sealed.split('.')[2]!);
    expect(await phoneShown(id)).toBe('0912345678');
    // Legacy ciphertext (the static key) is still readable through the same API.
    const legacy = new NodePiiCipher(testConfig().PII_ENCRYPTION_KEY, testConfig().PII_HMAC_KEY).seal(world.a.id, 'customer.phone', '0987654321');
    expect(legacy).toMatch(/^v1\./);
    const old = await newCustomer('0900000001');
    await admin.query('UPDATE customers SET phone_enc = $2 WHERE id = $1', [old, legacy]);
    expect(await phoneShown(old)).toContain('0987');
    // The same ciphertext in another shop does not open (its data key and the AAD differ).
    const pii = h.app.get(PiiCipher);
    await h.app.get(TransactionRunner).inTenant({ tenantId: world.b.id }, () => Promise.resolve()); // load B's keys
    expect(() => pii.open(world.b.id, 'customer.phone', sealed)).toThrow();
    expect(() => pii.open(world.a.id, 'address.phone', sealed)).toThrow(); // and not as another field
  });

  it('KMS-02 KEK rotation re-wraps the data keys without touching data; after re-wrap the old master key can be destroyed', async () => {
    const id = await newCustomer('0911111111');
    const before = await phoneEnc(id);
    const kms = h.app.get(KeyProvider) as SimulatedKms;
    const oldKek = kms.activeKekId();
    const newKek = kms.rotate();
    expect(await keys().rewrapDataKeys(world.a.id)).toBe(1);
    expect((await keyRows()).every((r) => r.kek_id === newKek)).toBe(true);
    expect(await phoneEnc(id)).toBe(before); // the data was not rewritten
    kms.destroy(oldKek);
    keys().forget(world.a.id); // as a restart: keys are unwrapped again, now with the new master key only
    expect(await phoneShown(id)).toContain('0911');
    expect(await keys().rewrapDataKeys(world.a.id)).toBe(0); // idempotent
  });

  it('KMS-03 data-key rotation: new writes use the new key, old data still opens, re-encryption moves current data (and legacy v1) to it; evidence is left as sealed', async () => {
    const oldId = await newCustomer('0922222222');
    const { version, keyId } = await keys().rotateDataKey(world.a.id);
    expect(version).toBe(2);
    const rows = await keyRows();
    expect(rows.map((r) => [r.version, r.status])).toEqual([
      [1, 'RETIRED'],
      [2, 'ACTIVE'],
    ]);
    expect(await phoneShown(oldId)).toContain('0922'); // retired keys still decrypt
    const fresh = await newCustomer('0933333333');
    expect(await phoneEnc(fresh)).toMatch(new RegExp(`^v2\\.${keyId}\\.`));
    const r = await h.app.get(ReencryptTenant).execute(world.a.id);
    expect(r['customers.phone_enc']).toBeGreaterThanOrEqual(3); // the v1-key customers and the legacy one
    const stale = await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM customers WHERE tenant_id = $1 AND phone_enc IS NOT NULL AND phone_enc NOT LIKE $2', [
      world.a.id,
      `v2.${keyId}.%`,
    ]);
    expect(stale.rows[0]!.n).toBe(0);
    expect(await phoneShown(oldId)).toContain('0922');
    expect(Object.values(await h.app.get(ReencryptTenant).execute(world.a.id)).every((n) => n === 0)).toBe(true); // idempotent
    // A retired key never comes back, and a key's identity is immutable.
    await expect(admin.query("UPDATE tenant_data_keys SET status = 'ACTIVE' WHERE tenant_id = $1 AND version = 1", [world.a.id])).rejects.toBeDefined();
    await expect(admin.query('UPDATE tenant_data_keys SET version = 9 WHERE tenant_id = $1 AND version = 2', [world.a.id])).rejects.toMatchObject({ code: '23000' });
    expect((await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'keys.reencrypted'", [world.a.id])).rowCount).toBeGreaterThan(0);
  });

  it('KMS-04 configuration: production needs its own KEK (not derived) and refuses the KMS simulator; KEKs are validated', () => {
    const base = { ...process.env, NODE_ENV: 'production', DATABASE_URL: 'postgres://lsc_app:x@db/lsc', REDIS_URL: 'redis://r', JWT_SECRET: 'x'.repeat(40) };
    const keysEnv = {
      TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
      PII_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString('base64'),
      PII_HMAC_KEY: Buffer.alloc(32, 3).toString('base64'),
      CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 4).toString('base64'),
    };
    expect(() => loadConfig({ ...base, ...keysEnv, KMS_PROVIDER: 'local' })).toThrow(/DATA_KEKS/);
    const kek = `prod-1:${Buffer.alloc(32, 5).toString('base64')}`;
    expect(loadConfig({ ...base, ...keysEnv, KMS_PROVIDER: 'local', DATA_KEKS: kek }).DATA_KEKS).toBe(kek);
    expect(() => loadConfig({ ...base, ...keysEnv, DATA_KEKS: 'bad' })).toThrow();
    // Two KEKs: the first wraps, the second still unwraps (rotation window).
    const a = Buffer.alloc(32, 6);
    const b = Buffer.alloc(32, 7);
    const oldP = new LocalKeyProvider([['k1', a]]);
    const both = new LocalKeyProvider([
      ['k2', b],
      ['k1', a],
    ]);
    return oldP.wrap(Buffer.alloc(32, 9), 'tenant:x').then(async (w) => {
      expect((await both.unwrap(w.wrapped, w.kekId, 'tenant:x')).equals(Buffer.alloc(32, 9))).toBe(true);
      await expect(both.unwrap(w.wrapped, w.kekId, 'tenant:y')).rejects.toBeDefined(); // bound to the tenant
      expect(both.activeKekId()).toBe('k2');
    });
  });
});
