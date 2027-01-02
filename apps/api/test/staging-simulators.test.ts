import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config';
import * as relay from '../src/modules/outbox/infrastructure/outbox-relay';
import { AdapterRegistry } from '../src/shared/infrastructure/adapter-registry';
import { SimulatorRule } from '../src/shared/infrastructure/simulator-rule';
import * as health from '../src/worker-health';
import * as queues from '../src/worker-queues';
import { runWorker } from '../src/worker-run';
import * as schedule from '../src/worker-schedule';
import { bearer, createHarness, login, type Harness } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { createWorld, type World } from './support/world';

vi.mock('../src/worker-health', { spy: true });
vi.mock('../src/worker-schedule', { spy: true });
vi.mock('../src/worker-queues', { spy: true });
vi.mock('../src/modules/outbox/infrastructure/outbox-relay', { spy: true });

const key = () => randomBytes(32).toString('base64');
/** Nothing listens there: the limits fall back to memory, and a worker that starts anyway cannot do anything. */
const NO_REDIS = 'redis://127.0.0.1:1';

/** SIM-06 and SIM-07: the real application with the settings of staging. A database of its own, because the label holds for all. */
describe('staging binds four simulators, and only on a database that says staging (ADR-010, STEP_13I_PLAN §2)', { timeout: 120_000 }, () => {
  let isolated: IsolatedDatabase;
  let admin: pg.Pool;
  let world: World;
  const open: Harness[] = [];
  const staging: Partial<AppConfig> = { NODE_ENV: 'production', APP_ENV: 'staging', REDIS_URL: NO_REDIS, KMS_PROVIDER: 'local', DATA_KEKS: `k1:${key()}`, AUDIT_ANCHOR_STORE: 'disabled' };

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('staging');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 2 });
    world = await createWorld(admin, 'stg');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const h of open.splice(0)) await h.close();
  });
  afterAll(async () => {
    await admin?.end();
    await isolated?.drop();
  });

  const label = async (to: string | null) => {
    await admin.query('DELETE FROM deployment_environment');
    if (to !== null) await admin.query('INSERT INTO deployment_environment (environment) VALUES ($1)', [to]);
  };
  const start = async (config: Partial<AppConfig> = {}) => {
    const h = await createHarness({ databaseUrl: isolated.appUrl, config: { ...staging, ...config } });
    open.push(h);
    return h;
  };
  const connect = async (h: Harness) => {
    const token = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const pickup = { name: 'Kho', phone: '0901234567', addressLine: '1 Lê Lợi', provinceCode: '01', wardCode: '00004' };
    return h.http().post('/shipping-accounts').set(bearer(token)).send({ carrierCode: 'GHN', displayName: `GHN ${randomBytes(3).toString('hex')}`, simulated: true, pickup });
  };

  it('SIM-06 with the label staging it starts, holds exactly the four kinds, and a shop connects a simulated carrier', async () => {
    await label('staging');
    const h = await start();
    expect(h.app.get(AdapterRegistry).list().map((b) => `${b.port}:${b.provider}:${b.simulated}`).sort()).toEqual([
      'ai:simulated:true',
      'carrier:ghn-sim:true',
      'carrier:ghtk-sim:true',
      'messaging:simulated:true',
      'webhook_source:facebook_page_sim:true',
    ]);
    const r = await connect(h);
    expect([r.status, r.body.isSimulated], JSON.stringify(r.body)).toEqual([201, true]);
  });

  it.each([['development'], ['test'], ['production'], [null]])('SIM-06 with the label %s it does not start', async (to) => {
    await label(to);
    await expect(start()).rejects.toThrow(/APP_ENV is "staging", but the database/);
  });

  it('SIM-06 a simulated key service or anchor store is refused on staging too', async () => {
    await label('staging');
    await expect(start({ KMS_PROVIDER: 'simulated' })).rejects.toThrow(/simulated adapters: .*kms:simulated/);
    await expect(start({ AUDIT_ANCHOR_STORE: 'simulated' })).rejects.toThrow(/simulated adapters: .*audit-anchor:worm-sim/);
  });

  it('SIM-06 without APP_ENV the label staging allows nothing, and the label production allows nothing at any setting', async () => {
    await label('staging');
    const h = await start({ APP_ENV: undefined });
    expect(h.app.get(AdapterRegistry).list()).toEqual([]);
    const r = await connect(h);
    expect([r.status, r.body.code]).toEqual([409, 'CARRIER_ADAPTER_UNAVAILABLE']);
    await label('production');
    const real = await start({ APP_ENV: 'production' });
    expect(real.app.get(AdapterRegistry).list()).toEqual([]);
    await label('staging');
    await expect(start({ APP_ENV: 'production' })).rejects.toThrow(/APP_ENV is "production", but the database is labelled "staging"/);
  });

  it('SIM-07 the worker ends before the relay, a queue or a timer starts', async () => {
    await label('production');
    const settings = { ...staging, AUDIT_ANCHOR_STORE: 'disabled', DATABASE_URL: isolated.appUrl, LOG_LEVEL: 'silent' };
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, String(value));
    for (const name of ['JWT_SECRET', 'TOTP_ENCRYPTION_KEY', 'PII_ENCRYPTION_KEY', 'PII_HMAC_KEY', 'CREDENTIAL_ENCRYPTION_KEY']) vi.stubEnv(name, key());
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`the process ended with ${code}`);
    });
    const asked = vi.spyOn(SimulatorRule, 'of');
    await expect(runWorker()).rejects.toThrow('the process ended with 1');
    expect(exit).toHaveBeenCalled();
    // It ended because of the label, and not because something else did not work.
    await expect(asked.mock.results[0]!.value).rejects.toThrow('APP_ENV is "staging", but the database is labelled "production"');
    for (const started of [health.startHealthReports, schedule.startLookupSchedule, queues.startQueueWorkers, relay.relayTurn]) expect(started).not.toHaveBeenCalled();
  });

  it('SIM-07 every process and command builds the one application that asks for the label', () => {
    const src = join(__dirname, '../src');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    const starts = files.flatMap((f) => [...readFileSync(join(src, f), 'utf8').matchAll(/NestFactory\s*\.\s*create\w*\((.{0,20})/g)].map((m) => m[1]!));
    expect(starts.length).toBeGreaterThanOrEqual(11);
    for (const s of starts) expect(s).toMatch(/^AppModule\.register\(/);
  });
});
