/**
 * MIG-08: migrate() sets the lsc_app password only when it creates the role; changing it afterwards is a separate,
 * explicit act. It needs a PostgreSQL server of its own, because roles are cluster-wide: changing the password on
 * the run's server would break the connections of other test files. The server is a disposable PostgreSQL 16.16
 * created and stopped by the provider (ADR-018 D5; S2c), and migrate() runs with stopBeforeHeld under the execution
 * barrier of support/held-barrier.ts: the SQL of 0040 is never sent. Run only with vitest.harness.config.ts.
 * (MIG-04..07, which need no server, stay in app-role-password.test.ts.)
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startDisposablePostgres, type DisposableServer } from '../../../packages/db/src/disposable';
import { migrate } from '../../../packages/db/src/migrate';
import { installHeldBarrier, type HeldBarrier } from './support/held-barrier';
import { stopAll } from './support/stop-all';

const password = () => `test-role-${randomBytes(12).toString('hex')}`;

let barrier: HeldBarrier;
let server: DisposableServer;
let adminUrl: string;

beforeAll(async () => {
  barrier = installHeldBarrier();
  server = await startDisposablePostgres();
  await server.createDatabase('lsc_test_role');
  adminUrl = server.adminUrl('lsc_test_role');
}, 300_000);

afterEach(() => {
  expect(barrier.tripped()).toEqual([]);
});

afterAll(async () => {
  barrier?.uninstall();
  await stopAll([server]);
}, 300_000);

/** 'ok', or the SQLSTATE of the refused login. */
async function login(secret: string): Promise<string> {
  const url = new URL(adminUrl);
  url.username = 'lsc_app';
  url.password = secret;
  const client = new pg.Client({ connectionString: url.toString() });
  try {
    await client.connect();
  } catch (err) {
    return (err as { code?: string }).code ?? (err as Error).message;
  }
  await client.end();
  return 'ok';
}

async function asAdmin<T extends pg.QueryResultRow>(sql: string) {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

describe('app role password, against a server of its own', () => {
  it('MIG-08 migrate() leaves an existing password alone unless the reset is asked for', async () => {
    const first = password();
    const second = password();
    const before = await asAdmin<{ n: number }>(`SELECT count(*)::int AS n FROM pg_catalog.pg_roles WHERE rolname = 'lsc_app'`);
    expect(before, 'a new server has no application role yet').toEqual([{ n: 0 }]);

    await migrate(adminUrl, { appPassword: first, stopBeforeHeld: true });
    expect(await login(first)).toBe('ok');

    await asAdmin('ALTER ROLE lsc_app BYPASSRLS');
    expect(await migrate(adminUrl, { appPassword: second, stopBeforeHeld: true })).toEqual([]);
    expect(await login(first), 'the first password after a second migrate()').toBe('ok');
    expect(await login(second), 'the second password after a second migrate()').toBe('28P01');
    expect(await asAdmin<{ rolbypassrls: boolean }>("SELECT rolbypassrls FROM pg_roles WHERE rolname = 'lsc_app'")).toEqual([{ rolbypassrls: false }]);

    await migrate(adminUrl, { appPassword: second, resetAppPassword: true, stopBeforeHeld: true });
    expect(await login(second)).toBe('ok');
    expect(await login(first)).toBe('28P01');

    // The barrier saw the runs of this test: a transaction, its lock and its history, and committed.
    for (const mark of ['begin', 'lock', 'history', 'commit']) expect(barrier.seen(mark), `the barrier saw ${mark}`).toBe(true);
    // And the history is the files before the held one, and nothing else.
    const names = await asAdmin<{ name: string }>('SELECT name FROM public.schema_migrations ORDER BY name');
    expect(names.length).toBeGreaterThan(0);
    expect(names.map((r) => r.name)).not.toContain('0040_function_relation_qualification.sql');
  }, 300_000);
});
