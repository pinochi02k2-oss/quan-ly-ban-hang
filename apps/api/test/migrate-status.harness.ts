/**
 * db:migrate:status against real, disposable PostgreSQL 16.16 servers (ADR-018 D1, Proposed): it says what a
 * migration run would do, for both options, changes nothing, and says what migrate() really does. Every test runs
 * under the execution barrier of support/held-barrier.ts: the SQL of 0040 is never sent. Run only with
 * vitest.harness.config.ts.
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startDisposablePostgres, type DisposableServer } from '../../../packages/db/src/disposable';
import { STOP_BEFORE_HELD_MESSAGE } from '../../../packages/db/src/held';
import { migrate } from '../../../packages/db/src/migrate';
import { migrationStatus, type MigrationStatus, type Outcome } from '../../../packages/db/src/status';
import { HELD_NAME, installHeldBarrier, type HeldBarrier } from './support/held-barrier';
import { stopAll } from './support/stop-all';

const MIGRATIONS = path.join(__dirname, '../../../packages/db/migrations');
const ALL_FILES = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const BEFORE_HELD = ALL_FILES.filter((f) => f !== HELD_NAME);
const APP_PASSWORD = 'status-app-password-123';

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

const sql = async (url: string, text: string) => {
  await rowsOf(url, text);
};

const dbName = (url: string) => new URL(url).pathname.slice(1);
const withOptions = (url: string, change: (u: URL) => void) => {
  const u = new URL(url);
  change(u);
  return u.toString();
};

/** Everything a status run must leave as it found it, including the cluster-wide role. */
async function footprint(url: string) {
  const [row] = await rowsOf<{ history: boolean; relations: number; routines: number; app_role: boolean }>(
    url,
    `SELECT pg_catalog.to_regclass('public.schema_migrations') IS NOT NULL AS history,
            (SELECT count(*)::int FROM pg_catalog.pg_class WHERE relnamespace = 'public'::pg_catalog.regnamespace AND relkind IN ('r','p','v','m','S','f','c')) AS relations,
            (SELECT count(*)::int FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::pg_catalog.regnamespace) AS routines,
            EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'lsc_app') AS app_role`,
  );
  return row!;
}

/** The advisory locks anyone holds on this database, and the transactions that are open on it. */
async function leftovers(url: string) {
  return rowsOf<{ what: string }>(
    url,
    `SELECT 'lock ' || l.classid::text || ',' || l.objid::text AS what FROM pg_catalog.pg_locks l
      WHERE l.locktype = 'advisory' AND l.database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())
     UNION ALL
     SELECT 'open transaction ' || a.pid::text FROM pg_catalog.pg_stat_activity a
      WHERE a.datname = pg_catalog.current_database() AND a.pid <> pg_catalog.pg_backend_pid() AND a.state LIKE 'idle in transaction%'`,
  );
}

/** What a connection sends, by kind only, filtered by application_name. No text is kept. */
function recordConnection(app: string) {
  const target = pg.Client.prototype as unknown as { query: (this: unknown, ...args: unknown[]) => unknown };
  const prior = target.query;
  const verbs: string[] = [];
  /** Every statement that starts a transaction, as the connection received it: upper case, one space between words. */
  const begins: string[] = [];
  target.query = function (this: unknown, ...args: unknown[]) {
    const params = (this as { connectionParameters?: { application_name?: string } }).connectionParameters;
    if (params?.application_name === app) {
      const first = args[0];
      const text = typeof first === 'string' ? first : ((first as { text?: string } | undefined)?.text ?? '');
      const words = text.trimStart().split(/\s+/);
      const head = (words[0] ?? '').toUpperCase();
      verbs.push(['CREATE', 'ALTER', 'DROP'].includes(head) ? `${head} ${(words[1] ?? '').toUpperCase()}` : head);
      // The verb alone cannot tell BEGIN from BEGIN TRANSACTION READ ONLY, so the whole statement is kept for BEGIN
      // only (it carries no value that could be a secret).
      if (head === 'BEGIN') begins.push(text.trim().replace(/\s+/g, ' ').toUpperCase());
    }
    return prior.apply(this, args);
  };
  return { verbs, begins, stop: () => void (target.query = prior) };
}

type Got = { kind: 'applied'; names: string[]; log: string[] } | { kind: 'refused'; code: string; problems: string[] };

/** What migrate() really does with this URL and option. */
async function actually(url: string, stopBeforeHeld?: boolean): Promise<Got> {
  const log: string[] = [];
  try {
    const names = await migrate(url, { appPassword: APP_PASSWORD, ...(stopBeforeHeld ? { stopBeforeHeld } : {}), log: (m) => log.push(m) });
    return { kind: 'applied', names, log };
  } catch (err) {
    const e = err as { name?: string; code?: string; problems?: { code: string }[] };
    if (e.name === 'MigrationRefused' && e.code) return { kind: 'refused', code: e.code, problems: (e.problems ?? []).map((p) => p.code) };
    throw err;
  }
}

function expectMatches(predicted: Outcome, got: Got, label: string) {
  if (predicted.result === 'would_refuse') {
    expect(got.kind, `${label}: status predicted a refusal`).toBe('refused');
    if (got.kind === 'refused') {
      expect(got.code, label).toBe(predicted.code);
      expect(got.problems, label).toEqual((predicted.problems ?? []).map((p) => p.code));
    }
  } else {
    expect(got.kind, `${label}: status predicted a run`).toBe('applied');
    if (got.kind === 'applied') {
      expect(got.names, label).toEqual(predicted.files);
      expect(got.log.includes(STOP_BEFORE_HELD_MESSAGE), label).toBe(predicted.result === 'would_stop_before_held');
    }
  }
}

let migratedOnce: Promise<string> | undefined;
const migrated = () => (migratedOnce ??= (async () => {
  const url = await database('migrated');
  await migrate(url, { appPassword: APP_PASSWORD, stopBeforeHeld: true });
  return url;
})());

async function copyOf(template: string): Promise<string> {
  const admin = await database('admin');
  const name = `lsc_test_copy_${++counter}`;
  await sql(admin, `CREATE DATABASE ${name} TEMPLATE ${dbName(template)}`);
  const u = new URL(template);
  u.pathname = `/${name}`;
  return u.toString();
}

beforeAll(async () => {
  barrier = installHeldBarrier();
  server = await startDisposablePostgres();
}, 300_000);

beforeEach(() => {
  barrier.resetMarks();
});

afterEach(({ task }) => {
  expect(barrier.tripped()).toEqual([]);
  // The barrier must have seen this test's own traffic: a read-only transaction of status, or a transaction of migrate().
  expect(barrier.seen('readonly') || barrier.seen('begin'), `the barrier saw no status or runner traffic in "${task.name}"`).toBe(true);
});

afterAll(async () => {
  barrier?.uninstall();
  await stopAll([server]);
}, 300_000);

describe('status reads and changes nothing', () => {
  it('STA-01 on an empty database it creates nothing, leaves no lock or open transaction, and sends nothing that writes', async () => {
    const url = await database('readonly');
    const before = await footprint(url);
    expect(before.app_role, 'no run has touched this cluster yet').toBe(false);
    const app = 'lsc_sta01';
    const recorded = recordConnection(app);
    try {
      await migrationStatus(withOptions(url, (u) => u.searchParams.set('application_name', app)));
    } finally {
      recorded.stop();
    }
    expect(await footprint(url)).toEqual(before);
    expect(await leftovers(url)).toEqual([]);
    expect(recorded.verbs.at(0)).toBe('BEGIN');
    // The first statement is the read-only form, as the connection received it; a plain BEGIN fails this.
    expect(recorded.begins, 'status opens exactly one transaction, and it is READ ONLY').toEqual(['BEGIN TRANSACTION READ ONLY']);
    expect(recorded.verbs.filter((verb) => /^(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|COMMIT|GRANT|REVOKE)/.test(verb))).toEqual([]);
    expect(recorded.verbs.at(-1)).toBe('ROLLBACK');
    console.info(`STA-01 status sent: ${recorded.verbs.join(', ')}`);
  });
});

describe('what status says', () => {
  it('STA-02 an empty database: all files unrecorded; refused without the option, stops before the held file with it', async () => {
    const url = await database('empty');
    const status = await migrationStatus(url);
    expect(status.pending).toEqual(ALL_FILES);
    expect(status.applied).toEqual([]);
    expect(status.unknown).toEqual([]);
    expect(status.held).toEqual({ pending: [HELD_NAME], recorded: [] });
    expect(status.outcomes.default).toMatchObject({ result: 'would_refuse', code: 'HELD_PENDING' });
    expect(status.outcomes.default.result === 'would_refuse' && status.outcomes.default.detail).toContain(HELD_NAME);
    expect(status.outcomes.stopBeforeHeld).toEqual({ result: 'would_stop_before_held', files: BEFORE_HELD, held: HELD_NAME });
    expect(status.target).toMatchObject({ host: '127.0.0.1', database: dbName(url), user: 'postgres', serverVersion: expect.any(String) });
    expect(status.target.systemIdentifier).toBe(server.identity.systemIdentifier);
    expect(status.target.databaseOid).toMatch(/^\d+$/);
    expect(status.session).toEqual({ inRecovery: false, replicationRole: 'origin', lockHeldByAnotherSession: false });
  });

  it('STA-03 a database at 0039: the held file is the only one unrecorded; refused without the option, nothing to apply with it', async () => {
    const status = await migrationStatus(await migrated());
    expect(status.applied).toEqual(BEFORE_HELD);
    expect(status.pending).toEqual([HELD_NAME]);
    expect(status.held).toEqual({ pending: [HELD_NAME], recorded: [] });
    expect(status.outcomes.default).toMatchObject({ result: 'would_refuse', code: 'HELD_PENDING' });
    expect(status.outcomes.stopBeforeHeld).toEqual({ result: 'would_stop_before_held', files: [], held: HELD_NAME });
  });

  it('STA-04 a database that records 0040: refused with and without the option, and said to be recorded', async () => {
    const url = await copyOf(await migrated());
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      // The row is written by the test with the original query function; the SQL of 0040 is not run, here or ever.
      await barrier.originalQuery.call(client, 'INSERT INTO public.schema_migrations (name) VALUES ($1)', [HELD_NAME]);
    } finally {
      await client.end();
    }
    const status = await migrationStatus(url);
    expect(status.held).toEqual({ pending: [], recorded: [HELD_NAME] });
    for (const outcome of [status.outcomes.default, status.outcomes.stopBeforeHeld]) {
      expect(outcome).toMatchObject({ result: 'would_refuse', code: 'REJECTED' });
      expect(outcome.result === 'would_refuse' && outcome.problems?.map((p) => p.code)).toContain('HELD_RECORDED');
    }
  }, 300_000);

  it('STA-06 the target it prints is the one migrate() logs', async () => {
    const url = await database('target');
    const status = await migrationStatus(url);
    const log: string[] = [];
    await migrate(url, { appPassword: APP_PASSWORD, stopBeforeHeld: true, log: (m) => log.push(m) });
    const { host, port, database: name, databaseOid, systemIdentifier } = status.target;
    expect(log.find((line) => line.startsWith('target '))).toBe(`target ${host}:${port} database ${name} (oid ${databaseOid}) system identifier ${systemIdentifier}`);
  }, 300_000);

  it('STA-08 a login that is not a superuser can run it', async () => {
    const admin = await database('probe');
    const password = `probe-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`;
    await sql(admin, `CREATE ROLE lsc_status_probe LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
    const asProbe = withOptions(admin, (u) => {
      u.username = 'lsc_status_probe';
      u.password = password;
    });
    const status = await migrationStatus(asProbe);
    expect(status.target.user).toBe('lsc_status_probe');
    expect(status.target.systemIdentifier).toBe(server.identity.systemIdentifier);
    expect(status.outcomes.stopBeforeHeld).toMatchObject({ result: 'would_stop_before_held' });
  });

  it('STA-09 the older fields keep their meaning: a schema ahead of public and a search_path in the URL change nothing', async () => {
    const url = await database('stray');
    await sql(url, 'CREATE TABLE public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    await sql(url, `INSERT INTO public.schema_migrations (name) VALUES ('0001_foundation.sql')`);
    await sql(url, 'CREATE SCHEMA mig_stray');
    await sql(url, 'CREATE TABLE mig_stray.schema_migrations (name text PRIMARY KEY)');
    const status = await migrationStatus(withOptions(url, (u) => u.searchParams.set('options', '-c search_path=mig_stray')));
    expect(status.applied).toEqual(['0001_foundation.sql']);
    expect(status.pending).toEqual(ALL_FILES.slice(1));
  });

  it('STA-09 a recorded name with no file is reported, and the run would be refused', async () => {
    const url = await database('unknown');
    await sql(url, 'CREATE TABLE public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    await sql(url, `INSERT INTO public.schema_migrations (name) VALUES ('9999_not_in_the_repository.sql')`);
    const status = await migrationStatus(url);
    expect(status.unknown).toEqual(['9999_not_in_the_repository.sql']);
    expect(status.applied).toEqual(['9999_not_in_the_repository.sql']);
    expect(status.outcomes.default).toMatchObject({ result: 'would_refuse', code: 'REJECTED' });
  });
});

describe('status says what migrate() really does', () => {
  interface State {
    label: string;
    /** Makes the database; returns the URL status and migrate() are both given, and what to release afterwards. */
    build: () => Promise<{ url: string; release?: () => Promise<void> }>;
    check?: (status: MigrationStatus) => void;
  }

  const states: State[] = [
    { label: 'an empty database', build: async () => ({ url: await database('eqempty') }) },
    {
      label: 'an empty database, with a search_path in the URL',
      build: async () => {
        const url = await database('eqpath');
        await sql(url, 'CREATE SCHEMA evil');
        return { url: withOptions(url, (u) => u.searchParams.set('options', '-c search_path=evil,public')) };
      },
    },
    {
      label: 'a database at 0039',
      build: async () => {
        const url = await database('eq0039');
        await migrate(url, { appPassword: APP_PASSWORD, stopBeforeHeld: true });
        return { url };
      },
    },
    {
      label: 'a database that records 0040',
      build: async () => {
        const url = await copyOf(await migrated());
        const client = new pg.Client({ connectionString: url });
        await client.connect();
        try {
          await barrier.originalQuery.call(client, 'INSERT INTO public.schema_migrations (name) VALUES ($1)', [HELD_NAME]);
        } finally {
          await client.end();
        }
        return { url };
      },
    },
    {
      label: 'a table of the application with nothing recorded',
      build: async () => {
        const url = await database('eqtable');
        await sql(url, 'CREATE TABLE public.leftover (a int)');
        return { url };
      },
    },
    {
      label: 'a history table that is not the runner\'s',
      build: async () => {
        const url = await database('eqview');
        await sql(url, 'CREATE VIEW public.schema_migrations AS SELECT 1::text AS name, now() AS applied_at');
        return { url };
      },
    },
    {
      label: 'a history that names a file this tree does not have',
      build: async () => {
        const url = await database('equnknown');
        await sql(url, 'CREATE TABLE public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
        await sql(url, `INSERT INTO public.schema_migrations (name) VALUES ('0001_not_ours.sql')`);
        return { url };
      },
    },
    {
      label: 'session_replication_role = replica on the database',
      build: async () => {
        const url = await database('eqreplica');
        await sql(url, `ALTER DATABASE ${dbName(url)} SET session_replication_role = replica`);
        return { url };
      },
      check: (status) => expect(status.session.replicationRole).toBe('replica'),
    },
    {
      label: 'another session holding the migration lock',
      build: async () => {
        const url = await database('eqlock');
        const holder = new pg.Client({ connectionString: url });
        await holder.connect();
        await holder.query('SELECT pg_advisory_lock(1280525056, 1)');
        return {
          url,
          release: async () => {
            await holder.query('SELECT pg_advisory_unlock(1280525056, 1)');
            await holder.end();
          },
        };
      },
      check: (status) => expect(status.session.lockHeldByAnotherSession).toBe(true),
    },
  ];

  it.each(states)('STA-05 $label', async ({ build, check, label }) => {
    const { url, release } = await build();
    try {
      const status = await migrationStatus(url);
      check?.(status);
      // The refusals write nothing, so the plain run goes first; the run that may apply goes last.
      expectMatches(status.outcomes.default, await actually(url), `${label}, without the option`);
      expectMatches(status.outcomes.stopBeforeHeld, await actually(url, true), `${label}, with the option`);
    } finally {
      await release?.();
    }
  }, 300_000);
});
