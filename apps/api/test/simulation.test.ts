import { Test } from '@nestjs/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AppModule } from '../src/app.module';
import { AdapterRegistry, SimulatorInProductionError } from '../src/shared/infrastructure/adapter-registry';
import { adminPool, bearer, createHarness, login, testConfig, type Harness } from './support/harness';
import { ruleFor } from './support/simulator-rule';
import { createWorld, type World } from './support/world';

describe('simulators and readiness (ADR-010)', () => {
  let admin: pg.Pool;

  beforeAll(() => {
    admin = adminPool();
  });
  afterAll(async () => {
    await admin?.end();
  });

  it('SIM-01 the registry refuses production with any simulator, and the app will not boot', async () => {
    const [inProduction, inDevelopment] = await Promise.all([ruleFor('production'), ruleFor('development')]);
    const registry = new AdapterRegistry();
    registry.register({ port: 'carrier', provider: 'ghn', simulated: false });
    expect(() => registry.assertSafeFor(inProduction)).not.toThrow();
    registry.register({ port: 'carrier', provider: 'ghtk', simulated: true });
    expect(() => registry.assertSafeFor(inDevelopment)).not.toThrow();
    expect(() => registry.assertSafeFor(inProduction)).toThrow(SimulatorInProductionError);
    expect(() => registry.register({ port: 'carrier', provider: 'ghtk', simulated: false })).toThrow(/already registered/);

    const production = { ...testConfig(), NODE_ENV: 'production' as const, REDIS_URL: 'redis://127.0.0.1:1' };
    await expect(Test.createTestingModule({ imports: [AppModule.register(production, { adapters: registry })] }).compile()).rejects.toThrow(
      SimulatorInProductionError,
    );
  });

  it('SIM-02 the database rejects simulated rows when the deployment environment is production', async () => {
    const c = await admin.connect();
    try {
      await c.query('CREATE TABLE IF NOT EXISTS sim_guard_probe (id serial PRIMARY KEY, is_simulated boolean NOT NULL)');
      await c.query("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'simulation_guard' AND tgrelid = 'sim_guard_probe'::regclass) THEN PERFORM attach_simulation_guard('sim_guard_probe'); END IF; END $$");
      await c.query('BEGIN');
      await c.query("UPDATE deployment_environment SET environment = 'production'");
      await c.query('SAVEPOINT s');
      await expect(c.query('INSERT INTO sim_guard_probe (is_simulated) VALUES (true)')).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK TO SAVEPOINT s');
      await c.query('INSERT INTO sim_guard_probe (is_simulated) VALUES (false)');
      await c.query('ROLLBACK'); // never leave the shared test database in "production"
      await c.query('INSERT INTO sim_guard_probe (is_simulated) VALUES (true)'); // allowed outside production
    } finally {
      c.release();
    }
  });

  it('SIM-03 the application role cannot change the deployment environment', async () => {
    const app = new pg.Client({ connectionString: inject('appUrl') });
    await app.connect();
    try {
      await expect(app.query("UPDATE deployment_environment SET environment = 'development'")).rejects.toMatchObject({ code: '42501' });
      const r = await app.query<{ environment: string }>('SELECT environment FROM deployment_environment');
      expect(r.rows[0]?.environment).toBe('development');
    } finally {
      await app.end();
    }
  });

  describe('readiness endpoint', () => {
    let h: Harness;
    let world: World;
    beforeAll(async () => {
      world = await createWorld(admin, 'sim');
      h = await createHarness();
    });
    afterAll(async () => {
      await h?.close();
    });

    it('INT-01 lists every integration with evidence; nothing is claimed beyond DOCUMENTED today', async () => {
      const token = (await login(h, world.a.staff, world.a.slug)).accessToken;
      const res = await h.http().get('/integrations/readiness').set(bearer(token));
      expect(res.status).toBe(200);
      const items = res.body.items as { provider: string; level: string; evidence: string }[];
      expect(items.map((i) => i.provider)).toEqual(expect.arrayContaining(['ghn', 'ghtk', 'facebook_page_live', 'tiktok_live', 'vietqr']));
      expect(items.every((i) => ['NOT_VERIFIED', 'DOCUMENTED'].includes(i.level))).toBe(true);
      expect(items.every((i) => i.evidence.length > 0)).toBe(true);
      expect((await h.http().get('/integrations/readiness')).status).toBe(401);
    });
  });
});
