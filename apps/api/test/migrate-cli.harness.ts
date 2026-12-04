/**
 * db:migrate and db:migrate:status as an operator runs them (minus npm and the .env file), against real, disposable
 * PostgreSQL 16.16 servers (ADR-018 D1, D6.4; S3c, Proposed). Every command runs as a child process with the
 * execution barrier of support/held-barrier.ts loaded in it, and every test reads the report of that barrier: it was
 * armed, it saw this run's traffic, and it stopped nothing, because the SQL of 0040 is never sent. The parent has the
 * barrier too. The server is provisioned with lsc_app by the real provisioning before any test (ADR-018 D3, S4.3); db:migrate
 * no longer needs APP_DB_PASSWORD. Run only with vitest.harness.config.ts.
 *
 * Barrier, by test: a valid run to the planner sees begin, lock, history and commit; a refusal before the planner
 * (HELD_PENDING, REJECTED, ROLE_POLICY) sees begin and lock and neither history nor commit; status sees 'readonly'.
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startDisposablePostgres, type DisposableServer } from '../../../packages/db/src/disposable';
import { STOP_BEFORE_HELD_MESSAGE } from '../../../packages/db/src/held';
import { migrate } from '../../../packages/db/src/migrate';
import { runCli, type ChildRun } from './support/cli';
import { HELD_NAME, installHeldBarrier, type HeldBarrier } from './support/held-barrier';
import { COMPLIANT_ROLE, provisionTestRole, roleSnapshot } from './support/provision';
import { stopAll } from './support/stop-all';

const MIGRATIONS = path.join(__dirname, '../../../packages/db/migrations');
const ALL_FILES = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const BEFORE_HELD = ALL_FILES.filter((f) => f !== HELD_NAME);

let barrier: HeldBarrier;
let server: DisposableServer;
let counter = 0;

async function database(label: string): Promise<string> {
  const name = `lsc_test_${label}_${++counter}`;
  await server.createDatabase(name);
  return server.adminUrl(name);
}

async function rowsOf<T extends pg.QueryResultRow>(url: string, text: string, values?: unknown[]): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(text, values)).rows;
  } finally {
    await client.end();
  }
}

const dbName = (url: string) => new URL(url).pathname.slice(1);

/** Everything a refused run or a status run must leave as it found it, including the cluster-wide role. */
async function footprint(url: string) {
  const [row] = await rowsOf<{ history: boolean; relations: number }>(
    url,
    `SELECT pg_catalog.to_regclass('public.schema_migrations') IS NOT NULL AS history,
            (SELECT count(*)::int FROM pg_catalog.pg_class WHERE relnamespace = 'public'::pg_catalog.regnamespace AND relkind IN ('r','p','v','m','S','f','c')) AS relations`,
  );
  const recorded = row!.history ? (await rowsOf<{ n: number }>(url, 'SELECT count(*)::int AS n FROM public.schema_migrations'))[0]!.n : null;
  return { ...row!, recorded, role: await roleSnapshot(url) };
}

const recordedNames = async (url: string) => (await rowsOf<{ name: string }>(url, 'SELECT name FROM public.schema_migrations ORDER BY name')).map((r) => r.name);

const env = (url: string, extra: Record<string, string | undefined> = {}) => ({ DATABASE_ADMIN_URL: url, ...extra });

/** What the barrier in the child says: armed, saw this run's traffic, stopped nothing. */
function expectBarrier(run: ChildRun, seen: string[], notSeen: string[] = []) {
  expect(run.timedOut, run.output).toBe(false);
  expect(run.report, `no barrier report; the child printed: ${run.output}`).toBeDefined();
  expect(run.report).toMatchObject({ installed: true, armed: true, tripped: [] });
  expect(run.report!.observed, 'the barrier saw no query of the child').toBeGreaterThan(0);
  for (const mark of seen) expect(run.report!.seen, `the child should have sent ${mark}`).toContain(mark);
  for (const mark of notSeen) expect(run.report!.seen, `the child should not have sent ${mark}`).not.toContain(mark);
}

const count = (text: string, part: string) => text.split(part).length - 1;

let migratedOnce: Promise<string> | undefined;
/** A database at 0039, made in this process (with the barrier), to copy from. */
const migrated = () => (migratedOnce ??= (async () => {
  const url = await database('migrated');
  await migrate(url, { stopBeforeHeld: true });
  return url;
})());

async function copyOf(template: string): Promise<string> {
  const admin = await database('admin');
  const name = `lsc_test_copy_${++counter}`;
  await rowsOf(admin, `CREATE DATABASE ${name} TEMPLATE ${dbName(template)}`);
  const u = new URL(template);
  u.pathname = `/${name}`;
  return u.toString();
}

/** A copy of the database at 0039 that also records 0040: written as a row, the SQL of 0040 is not run, here or ever. */
async function recordingHeld(): Promise<string> {
  const url = await copyOf(await migrated());
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await barrier.originalQuery.call(client, 'INSERT INTO public.schema_migrations (name) VALUES ($1)', [HELD_NAME]);
  } finally {
    await client.end();
  }
  return url;
}

beforeAll(async () => {
  barrier = installHeldBarrier();
  server = await startDisposablePostgres();
  await provisionTestRole(server);
}, 300_000);

afterEach(() => {
  expect(barrier.tripped(), 'the barrier of this process stopped a query').toEqual([]);
});

afterAll(async () => {
  barrier?.uninstall();
  await stopAll([server]);
}, 300_000);

describe('db:migrate', () => {
  it('CLI-01 an empty database, no flag: refused with 3, the flag is suggested, nothing is written, and status said so first', async () => {
    const url = await database('refused');
    const before = await footprint(url);
    expect(before.role, 'lsc_app as the provisioning made it').toEqual(COMPLIANT_ROLE);

    const status = await runCli('migrate-status', [], env(url));
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain('a run without --stop-before-held would be refused (HELD_PENDING)');

    const run = await runCli('migrate', [], env(url));
    expect(run.code, run.output).toBe(3);
    expect(run.stderr).toContain('migration refused: HELD_PENDING');
    expect(run.stderr).toContain('run again with --stop-before-held');
    expect(run.stderr, 'the name of the option in code').not.toContain('stopBeforeHeld');
    expect(run.output).not.toContain('up to date');
    expect(run.output).not.toContain(STOP_BEFORE_HELD_MESSAGE);
    expect(await footprint(url)).toEqual(before);
    expectBarrier(run, ['begin', 'lock'], ['history', 'commit']);
  }, 300_000);

  it('CLI-02 an empty database, with the flag: applies the files before the held one, prints the notice once, exits 0, never says up to date', async () => {
    const url = await database('stop');
    const run = await runCli('migrate', ['--stop-before-held'], env(url));
    expect(run.code, run.output).toBe(0);
    expect(count(run.stdout, STOP_BEFORE_HELD_MESSAGE), 'the notice').toBe(1);
    expect(run.stdout).toContain(`${BEFORE_HELD.length} migration(s) applied, before the held migration.`);
    expect(run.stdout).toContain('The database is NOT up to date');
    expect(run.output).not.toContain('Database is up to date');
    expect(await recordedNames(url)).toEqual(BEFORE_HELD);
    expectBarrier(run, ['begin', 'lock', 'history', 'commit']);
  }, 300_000);

  it('CLI-03 a database at 0039, with the flag: nothing to apply, the notice is printed, and it still never says up to date', async () => {
    const url = await copyOf(await migrated());
    const run = await runCli('migrate', ['--stop-before-held'], env(url));
    expect(run.code, run.output).toBe(0);
    expect(count(run.stdout, STOP_BEFORE_HELD_MESSAGE), 'the notice').toBe(1);
    expect(run.stdout).toContain('0 migration(s) applied, before the held migration.');
    expect(run.output).not.toContain('Database is up to date');
    expect(await recordedNames(url)).toEqual(BEFORE_HELD);
    expectBarrier(run, ['begin', 'lock', 'commit'], ['history']);
  }, 300_000);

  it('CLI-04 a database that records 0040: refused with 3, with the flag or without it, and nothing changes', async () => {
    const url = await recordingHeld();
    const before = await footprint(url);
    for (const args of [[], ['--stop-before-held']]) {
      const run = await runCli('migrate', args, env(url));
      expect(run.code, `${args.join(' ')}: ${run.output}`).toBe(3);
      expect(run.stderr).toContain('migration refused: REJECTED');
      expect(run.stderr).toContain('HELD_RECORDED');
      expect(run.output).not.toContain('up to date');
      expectBarrier(run, ['begin', 'lock'], ['history', 'commit']);
    }
    expect(await footprint(url)).toEqual(before);
  }, 300_000);

  it('CLI-05 nothing outside the command line turns the flag on: not STOP_BEFORE_HELD, CI, NODE_ENV or a similar variable', async () => {
    const url = await database('envonly');
    const before = await footprint(url);
    const run = await runCli('migrate', [], env(url, { STOP_BEFORE_HELD: '1', LSC_STOP_BEFORE_HELD: 'true', CI: 'true', NODE_ENV: 'development' }));
    expect(run.code, run.output).toBe(3);
    expect(run.stderr).toContain('HELD_PENDING');
    expect(await footprint(url)).toEqual(before);
    expectBarrier(run, ['begin', 'lock'], ['history', 'commit']);
  }, 300_000);
});

describe('db:migrate:status', () => {
  it('MIG-17 the command prints the target, the pending files and what a run would do, never the connection string or a password, and changes nothing', async () => {
    const url = await database('status');
    const name = dbName(url);
    const secret = new URL(url).password;
    const before = await footprint(url);

    const ok = await runCli('migrate-status', [], env(url));
    expect(ok.code, ok.output).toBe(0);
    expect(ok.output).toContain(`database: ${name}`);
    expect(ok.output).toContain(`pending: ${ALL_FILES.length}`);
    expect(ok.output).toContain('0001_foundation.sql');
    expect(ok.output).toContain(`system identifier: ${server.identity.systemIdentifier}`);
    expect(ok.output).toContain(`held, pending: ${HELD_NAME}`);
    expect(ok.output).toContain('held, recorded in this database: none');
    expect(ok.output).toContain('session: standby false, replication role origin, migration lock held by another session false');
    expect(ok.output).toContain('a run without --stop-before-held would be refused (HELD_PENDING)');
    expect(ok.output, 'the code is printed once').not.toContain('HELD_PENDING): HELD_PENDING');
    expect(ok.output, 'the name of the option in code').not.toContain('stopBeforeHeld');
    expect(ok.output).toContain('Run db:migrate with --stop-before-held to apply only what comes before it');
    expect(ok.output).toContain(`a run with --stop-before-held would apply ${BEFORE_HELD.length} file(s), then stop before ${HELD_NAME}`);
    expect(ok.output).toContain('Nothing was changed.');
    expect(ok.output).not.toContain('postgres://');
    expect(ok.output).not.toContain(`:${secret}@`);
    expect(ok.output).not.toContain(secret);
    expect(await footprint(url)).toEqual(before);
    expectBarrier(ok, ['readonly'], ['begin', 'lock', 'history', 'commit']);

    const marker = `marker-${randomBytes(8).toString('hex')}`;
    const wrong = new URL(url);
    wrong.password = marker;
    for (const bad of [wrong.toString(), `postgres://someone:${marker}@[not-a-host`]) {
      const failed = await runCli('migrate-status', [], env(bad));
      expect(failed.code, failed.output).toBe(1);
      expect(failed.output).toContain('migration status failed');
      expect(failed.output).not.toContain(marker);
      expect(failed.report, 'the barrier report').toMatchObject({ installed: true, armed: true, tripped: [] });
    }

    const unset = await runCli('migrate-status', [], { DATABASE_ADMIN_URL: undefined });
    expect(unset.code).toBe(1);
    expect(unset.output).toContain('DATABASE_ADMIN_URL must be set');
  }, 300_000);

  it('CLI-06 a database that records 0040: status exits 0 and says a run would be refused, and a run is', async () => {
    const url = await recordingHeld();
    const status = await runCli('migrate-status', [], env(url));
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain(`held, recorded in this database: ${HELD_NAME}`);
    expect(status.output).toContain('a run without --stop-before-held would be refused (REJECTED)');
    expect(status.output).toContain('a run with --stop-before-held would be refused (REJECTED)');
    expectBarrier(status, ['readonly'], ['commit', 'history']);
    const run = await runCli('migrate', ['--stop-before-held'], env(url));
    expect(run.code, run.output).toBe(3);
    expectBarrier(run, ['begin'], ['history', 'commit']);
  }, 300_000);

  it('CLI-08 status prints the role: compliant on a provisioned server, and the problems and the exact counts when it is not', async () => {
    const url = await database('statusrole');
    const ok = await runCli('migrate-status', [], env(url));
    expect(ok.code, ok.output).toBe(0);
    expect(ok.output).toContain('role lsc_app: compliant');
    await rowsOf(url, 'ALTER ROLE lsc_app INHERIT');
    try {
      const bad = await runCli('migrate-status', [], env(url));
      expect(bad.code, bad.output).toBe(0);
      expect(bad.output).toContain('role lsc_app: violations (1 problem(s); member of 0 role(s), 0 member(s))');
      expect(bad.output).toContain('INHERIT');
      expect(bad.output).toContain('a run without --stop-before-held would be refused (ROLE_POLICY)');
      expectBarrier(bad, ['readonly'], ['commit', 'history']);
    } finally {
      await rowsOf(url, 'ALTER ROLE lsc_app NOINHERIT');
    }
    expect(await roleSnapshot(url)).toEqual(COMPLIANT_ROLE);
  }, 300_000);
});

describe('db:migrate:status when part of the inspection fails (R3)', () => {
  it('CLI-11 a SQL error that nothing turned into a refusal: exit 0, INSPECTION_FAILED with the SQLSTATE only, the role printed, the history and what is derived from it printed as unknown, and a warning', async () => {
    const url = await database('inspfail');
    const probe = `lsctest_cli_probe_${++counter}`;
    const password = `probe-${randomBytes(12).toString('hex')}`;
    await rowsOf(url, `CREATE ROLE ${probe} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
    await rowsOf(url, 'CREATE TABLE public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const asProbe = new URL(url);
    asProbe.username = probe;
    asProbe.password = password;
    const run = await runCli('migrate-status', [], env(asProbe.toString()));
    expect(run.code, run.output).toBe(0);
    expect(run.stdout).toContain('role lsc_app: compliant');
    expect(run.stdout).toContain('applied: unknown (the history could not be read)');
    expect(run.stdout).toContain('pending: unknown');
    expect(run.stdout).toContain('held, pending: unknown');
    expect(run.stdout).toContain('a run without --stop-before-held would be refused (INSPECTION_FAILED): the inspection could not be completed (SQLSTATE 42501)');
    expect(run.stdout).toContain('a run with --stop-before-held would be refused (INSPECTION_FAILED)');
    expect(run.stdout).toContain('WARNING: the inspection did not complete');
    expect(run.stdout, 'the code is printed once').not.toContain('INSPECTION_FAILED): INSPECTION_FAILED');
    expect(run.output, 'the text of the error of the server').not.toContain('permission denied');
    expect(run.output).not.toContain(password);
    expect(run.output).not.toContain('postgres://');
    expectBarrier(run, ['readonly'], ['begin', 'lock', 'history', 'commit']);
  }, 300_000);
});

describe('db:migrate and the role policy', () => {
  it('CLI-09 a role that does not meet the policy: refused with 3 as ROLE_POLICY, before the held migration is looked at; the hint names the repair; nothing changes', async () => {
    const url = await database('rolepolicy');
    await rowsOf(url, 'ALTER ROLE lsc_app INHERIT');
    try {
      const before = await footprint(url);
      for (const args of [[], ['--stop-before-held']]) {
        const run = await runCli('migrate', args, env(url));
        expect(run.code, `${args.join(' ')}: ${run.output}`).toBe(3);
        expect(run.stderr).toContain('migration refused: ROLE_POLICY: the role lsc_app does not meet the role policy');
        expect(run.stderr).toContain('db:provision-role --repair-attributes');
        expect(run.stderr).not.toContain('HELD_PENDING');
        expect(run.output).not.toContain('up to date');
        expectBarrier(run, ['begin', 'lock'], ['history', 'commit']);
      }
      expect(await footprint(url)).toEqual(before);
    } finally {
      await rowsOf(url, 'ALTER ROLE lsc_app NOINHERIT');
    }
  }, 300_000);

  it('CLI-10 db:migrate does not need APP_DB_PASSWORD, and does not print it when it is set', async () => {
    const url = await database('nopassword');
    const marker = `marker-${randomBytes(8).toString('hex')}`;
    const withoutIt = await runCli('migrate', [], env(url));
    expect(withoutIt.code, withoutIt.output).toBe(3); // HELD_PENDING, not a complaint about a missing setting
    expect(withoutIt.output).not.toContain('APP_DB_PASSWORD');
    const withIt = await runCli('migrate', ['--stop-before-held'], env(url, { APP_DB_PASSWORD: marker }));
    expect(withIt.code, withIt.output).toBe(0);
    expect(withIt.output).not.toContain(marker);
    expect(await roleSnapshot(url)).toEqual(COMPLIANT_ROLE);
  }, 300_000);
});

describe('db:migrate never prints a secret', () => {
  it('CLI-07 db:migrate with a wrong password or an unparseable URL, with and without the flag: exit 1, a line that names the failure, and not the password', async () => {
    const url = await database('secret');
    const marker = `marker-${randomBytes(8).toString('hex')}`;
    const wrong = new URL(url);
    wrong.password = marker;
    for (const bad of [wrong.toString(), `postgres://someone:${marker}@[not-a-host`]) {
      for (const [command, args] of [
        ['migrate', ['--stop-before-held']],
        ['migrate', []],
      ] as const) {
        const run = await runCli(command, [...args], env(bad, { APP_DB_PASSWORD: `${marker}-app` }));
        expect(run.code, run.output).toBe(1);
        expect(run.stderr).toContain('migration run failed');
        expect(run.output).not.toContain(marker);
        expect(run.report, 'the barrier report').toMatchObject({ installed: true, armed: true, tripped: [] });
      }
    }
  }, 300_000);
});
