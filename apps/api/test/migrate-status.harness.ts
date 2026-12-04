/**
 * db:migrate:status against real, disposable PostgreSQL 16.16 servers (ADR-018 D1, Proposed): it says what a
 * migration run would do, for both options, changes nothing, and says what migrate() really does. Every test runs
 * under the execution barrier of support/held-barrier.ts: the SQL of 0040 is never sent. The server is provisioned
 * with lsc_app by the real provisioning before any test (ADR-018 D3, S4.3). Run only with vitest.harness.config.ts.
 *
 * Barrier, by test: a read-only status run is seen through the 'readonly' mark and may not trip it; a test that also
 * calls migrate() sees that run's transaction too. None of the tests here sends the SQL of a migration to the barrier.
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
import { ROLE_CATALOG_SAVEPOINT } from '../../../packages/db/src/role-catalog';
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
  const [row] = await rowsOf<{ history: boolean; relations: number; routines: number }>(
    url,
    `SELECT pg_catalog.to_regclass('public.schema_migrations') IS NOT NULL AS history,
            (SELECT count(*)::int FROM pg_catalog.pg_class WHERE relnamespace = 'public'::pg_catalog.regnamespace AND relkind IN ('r','p','v','m','S','f','c')) AS relations,
            (SELECT count(*)::int FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::pg_catalog.regnamespace) AS routines`,
  );
  return { ...row!, role: await roleSnapshot(url) };
}

/** The role on this server, changed by `change`, and put back as the policy has it afterwards (checked). */
async function withRole<T>(url: string, change: string, work: () => Promise<T>, cleanup = ''): Promise<T> {
  await sql(url, change);
  try {
    return await work();
  } finally {
    if (cleanup) await sql(url, cleanup);
    await sql(url, 'ALTER ROLE lsc_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT');
    expect(await roleSnapshot(url), 'the role was put back as the policy has it').toEqual(COMPLIANT_ROLE);
  }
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
    const names = await migrate(url, { ...(stopBeforeHeld ? { stopBeforeHeld } : {}), log: (m) => log.push(m) });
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
  await migrate(url, { stopBeforeHeld: true });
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
  await provisionTestRole(server); // the real provisioning makes lsc_app; every test below finds it as the policy has it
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
    expect(before.role, 'lsc_app as the provisioning made it').toEqual(COMPLIANT_ROLE);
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
    // The role has a result of its own, never null: compliant, with the exact counts.
    expect(status.role).toEqual({ status: 'compliant', problems: [], summary: { problems: 0, memberOf: 0, hasMembers: 0, omitted: 0 } });
    expect(status.appliedKnown, 'an empty database has a history that is read, and empty').toBe(true);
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
    await migrate(url, { stopBeforeHeld: true, log: (m) => log.push(m) });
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
        await migrate(url, { stopBeforeHeld: true });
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

describe('the role in status (ADR-018 D3, S4.2B)', () => {
  const BAD: [string, string, string, string][] = [
    ['INHERIT', 'ALTER ROLE lsc_app INHERIT', '', 'INHERIT'],
    ['BYPASSRLS', 'ALTER ROLE lsc_app BYPASSRLS', '', 'ATTRIBUTE_WRONG'],
    ['a membership of lsc_app in another role', 'CREATE ROLE lsctest_group NOLOGIN; GRANT lsctest_group TO lsc_app', 'DROP ROLE lsctest_group', 'MEMBER_OF'],
    ['a member of lsc_app', 'CREATE ROLE lsctest_member NOLOGIN; GRANT lsc_app TO lsctest_member', 'DROP ROLE lsctest_member', 'HAS_MEMBERS'],
  ];

  it.each(BAD)('STA-10 %s: status shows the role as violations and says both runs would be refused as ROLE_POLICY, and changes nothing', async (_label, change, cleanup, code) => {
    const url = await database('rolebad');
    await withRole(
      url,
      change,
      async () => {
        const before = await footprint(url);
        const status = await migrationStatus(url);
        expect(status.role.status).toBe('violations');
        expect(status.role.problems.map((p) => p.code)).toContain(code);
        expect(status.role.summary.problems).toBeGreaterThan(0);
        for (const outcome of [status.outcomes.default, status.outcomes.stopBeforeHeld]) {
          expect(outcome).toMatchObject({ result: 'would_refuse', code: 'ROLE_POLICY' });
        }
        expect(await footprint(url)).toEqual(before);
        // And it is what migrate() really does, for both options: refused as ROLE_POLICY, with the same problems.
        expectMatches(status.outcomes.default, await actually(url), 'a bad role, without the option');
        expectMatches(status.outcomes.stopBeforeHeld, await actually(url, true), 'a bad role, with the option');
        expect(await footprint(url), 'migrate() changed nothing either').toEqual(before);
      },
      cleanup,
    );
  });

  it('STA-11 a missing role: status says ROLE_MISSING and both runs would be refused', async () => {
    const url = await database('norole');
    // The role cannot be dropped here (migrated databases of this server grant privileges to it): it is renamed, which for a
    // SCRAM password changes nothing else, and renamed back. No database may need it under its name while this runs.
    await sql(url, 'ALTER ROLE lsc_app RENAME TO lsctest_moved');
    try {
      const status = await migrationStatus(url);
      expect(status.role.status).toBe('violations');
      expect(status.role.problems.map((p) => p.code)).toEqual(['ROLE_MISSING']);
      expect(status.outcomes.default).toMatchObject({ result: 'would_refuse', code: 'ROLE_POLICY' });
      expect(await roleSnapshot(url)).toBeNull(); // status made no role
    } finally {
      await sql(url, 'ALTER ROLE lsctest_moved RENAME TO lsc_app');
      expect(await roleSnapshot(url)).toEqual(COMPLIANT_ROLE);
    }
  });

  // The role is reported whatever refusal came first. Two kinds are kept apart, as the rollback of the transaction differs:
  // a refusal that is the result of a check (the transaction was never in error), and one that came from a SQL error
  // that had to be rolled back to the savepoint before anything else could be read.

  describe('a refusal that is the result of a check', () => {
    const early: [string, (url: string) => Promise<{ url: string; release?: () => Promise<void> }>, string][] = [
      [
        'another session holds the migration lock',
        async (url) => {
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
        'LOCKED',
      ],
      [
        'session_replication_role is replica',
        async (url) => {
          await sql(url, `ALTER DATABASE ${dbName(url)} SET session_replication_role = replica`);
          return { url };
        },
        'REPLICATION_ROLE',
      ],
    ];

    it.each(early)('STA-12 %s: the refusal is the first one, and the role is still read, compliant or not', async (_label, build, code) => {
      for (const [roleLabel, change, cleanup, expectedStatus] of [
        ['compliant', 'SELECT 1', '', 'compliant'],
        ['with INHERIT', 'ALTER ROLE lsc_app INHERIT', '', 'violations'],
      ] as const) {
        const db = await database('earlyrole');
        const { url, release } = await build(db);
        try {
          await withRole(
            db,
            change,
            async () => {
              const before = await footprint(db);
              const status = await migrationStatus(url);
              expect(status.outcomes.default, roleLabel).toMatchObject({ result: 'would_refuse', code });
              expect(status.role.status, roleLabel).toBe(expectedStatus);
              if (expectedStatus === 'violations') expect(status.role.problems.map((p) => p.code)).toContain('INHERIT');
              // Not an empty list taken for "nothing wrong": a compliant result has no problems, a violation has them.
              expect(status.role.summary.problems === 0, roleLabel).toBe(expectedStatus === 'compliant');
              expect(await footprint(db)).toEqual(before);
              // Status left no lock and no open transaction of its own: the only lock is the holder's, where there is one.
              expect(await leftovers(db), roleLabel).toEqual(release ? [{ what: 'lock 1280525056,1' }] : []);
            },
            cleanup,
          );
        } finally {
          await release?.();
        }
      }
    });
  });

  describe('a refusal that came from a SQL error, rolled back', () => {
    const PROBE = 'lsc_status_sqlerr';

    it('STA-13 the identity of the server cannot be read (42501): FINGERPRINT, the transaction is usable again, and the role is still read', async () => {
      const db = await database('sqlerr');
      const password = `probe-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`;
      await sql(db, `CREATE ROLE ${PROBE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
      const asProbe = withOptions(db, (u) => {
        u.username = PROBE;
        u.password = password;
      });
      // pg_proc belongs to this database only: this database is the only one that changes, and it is not used again.
      const aclSql = `SELECT proacl::text AS acl FROM pg_catalog.pg_proc WHERE oid = 'pg_catalog.pg_control_system()'::pg_catalog.regprocedure`;
      const original = (await rowsOf<{ acl: string | null }>(db, aclSql))[0]!.acl;
      await sql(db, 'REVOKE EXECUTE ON FUNCTION pg_catalog.pg_control_system() FROM PUBLIC');
      try {
        const status = await migrationStatus(asProbe);
        // The error was in the first read of the server's identity: a FINGERPRINT refusal that came from a rolled-back error.
        for (const outcome of [status.outcomes.default, status.outcomes.stopBeforeHeld]) expect(outcome).toMatchObject({ result: 'would_refuse', code: 'FINGERPRINT' });
        expect(status.target.systemIdentifier).toBeNull();
        // The transaction was usable after the rollback to the savepoint: the session was read, and the role was.
        expect(status.session.inRecovery).toBe(false);
        expect(status.role).toEqual({ status: 'compliant', problems: [], summary: { problems: 0, memberOf: 0, hasMembers: 0, omitted: 0 } });
      } finally {
        await sql(db, 'GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO PUBLIC');
        console.info(`STA-13 ACL of pg_control_system() in this database: before ${String(original)}, after the restore ${String((await rowsOf<{ acl: string | null }>(db, aclSql))[0]!.acl)}`);
      }
      // With the privilege back, the same login reads the identity again.
      expect((await migrationStatus(asProbe)).target.systemIdentifier).toBe(server.identity.systemIdentifier);
    });
  });

  it('STA-14 a catalog that a non-superuser cannot read (REVOKE SELECT on pg_auth_members): the role is unassessable, never empty or compliant, the run is refused, the transaction is usable, and the ACL is restored exactly', async () => {
    const db = await database('norread');
    const password = `probe-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`;
    await sql(db, `CREATE ROLE lsc_status_noread LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
    const asProbe = withOptions(db, (u) => {
      u.username = 'lsc_status_noread';
      u.password = password;
    });
    const aclSql = `SELECT relacl::text AS acl FROM pg_catalog.pg_class WHERE oid = 'pg_catalog.pg_auth_members'::pg_catalog.regclass`;
    const original = (await rowsOf<{ acl: string | null }>(db, aclSql))[0]!.acl;
    console.info(`STA-14 original ACL of pg_auth_members: ${String(original)}`);
    expect(original, 'the way back is certain: PUBLIC may SELECT').toMatch(/(^|[{,]),?=r\/[^,}]+/);
    await sql(db, 'REVOKE SELECT ON pg_catalog.pg_auth_members FROM PUBLIC');
    try {
      const status = await migrationStatus(asProbe);
      expect(status.role.status).toBe('unassessable');
      expect(status.role.problems.map((p) => p.code)).toEqual(['CATALOG_INCOMPLETE']);
      expect(status.role.problems[0]!.detail).toContain('SQLSTATE 42501');
      expect(status.role.summary.problems).toBeGreaterThan(0);
      for (const outcome of [status.outcomes.default, status.outcomes.stopBeforeHeld]) expect(outcome).toMatchObject({ result: 'would_refuse', code: 'ROLE_POLICY' });
      expect(status.session.inRecovery, 'the transaction was usable after the failed read').toBe(false);
      // The superuser needs no privilege: its answer is the real one.
      expect((await migrationStatus(db)).role.status).toBe('compliant');
    } finally {
      await sql(db, 'GRANT SELECT ON pg_catalog.pg_auth_members TO PUBLIC');
      const restored = (await rowsOf<{ acl: string | null }>(db, aclSql))[0]!.acl;
      console.info(`STA-14 ACL after the restore: ${String(restored)}`);
      expect(restored, 'the ACL after the restore equals the original').toBe(original);
    }
    expect((await migrationStatus(asProbe)).role.status).toBe('compliant');
  });
});

// ---- STA-15..19: the inspection that ends with a SQL error, the transaction that is taken back, and the role that is read all the same (R3)

/**
 * Wraps the query function of pg for the connections of one application_name, and keeps what they sent. `before` may throw
 * (the statement is then not sent and the caller gets that error); `after` runs once the statement was answered and may
 * send more through `run`, which is the original function and is not seen by this wrapper.
 */
function intercept(
  app: string,
  hooks: { before?: (text: string, seen: number) => void; after?: (text: string, seen: number, run: (sql: string) => Promise<unknown>) => Promise<void> } = {},
) {
  const target = pg.Client.prototype as unknown as { query: (this: unknown, ...args: unknown[]) => unknown };
  const prior = target.query;
  const texts: string[] = [];
  target.query = function (this: unknown, ...args: unknown[]) {
    const params = (this as { connectionParameters?: { application_name?: string } }).connectionParameters;
    if (params?.application_name !== app) return prior.apply(this, args);
    const first = args[0];
    const text = typeof first === 'string' ? first : ((first as { text?: string } | undefined)?.text ?? '');
    texts.push(text);
    const seen = texts.filter((t) => t === text).length;
    try {
      hooks.before?.(text, seen);
    } catch (err) {
      return Promise.reject(err);
    }
    const answer = prior.apply(this, args) as Promise<unknown>;
    if (!hooks.after) return answer;
    return answer.then(async (result) => {
      await hooks.after!(text, seen, (sql) => prior.call(this, sql) as Promise<unknown>);
      return result;
    });
  };
  return { texts, stop: () => void (target.query = prior) };
}

const SEARCH_PATH_TEXT = 'SET LOCAL search_path = public, pg_temp';
const COMPLIANT_STATUS_ROLE = { status: 'compliant', problems: [], summary: { problems: 0, memberOf: 0, hasMembers: 0, omitted: 0 } };

describe('an inspection that ends with a SQL error (R3)', () => {
  type Kind = 'fingerprint' | 'history-read' | 'plain-error';
  const EXPECTED_CODE: Record<Kind, string> = { fingerprint: 'FINGERPRINT', 'history-read': 'SCHEMA_STATE', 'plain-error': 'INSPECTION_FAILED' };

  /**
   * A database of its own and a login that is not a superuser, where one read of the inspection fails with 42501:
   *  - fingerprint: EXECUTE on pg_control_system() is revoked from PUBLIC (a refusal that came from a SQL error: FINGERPRINT);
   *  - history-read: SELECT on pg_catalog.pg_depend is revoked from PUBLIC, in this database only, and the history table exists
   *    (the read of the history table fails inside its own try: SCHEMA_STATE);
   *  - plain-error: the history table exists and the login may not read it (the error is nothing's refusal: INSPECTION_FAILED).
   * pg_proc and pg_class belong to this database, which is not used again; what was revoked is granted back all the same.
   */
  async function fixture(kind: Kind) {
    const db = await database(`sqlerr${kind.replace('-', '')}`);
    const probe = `lsctest_probe_${++counter}`;
    const password = `probe-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`;
    await sql(db, `CREATE ROLE ${probe} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
    if (kind !== 'fingerprint') await sql(db, 'CREATE TABLE public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const url = withOptions(db, (u) => {
      u.username = probe;
      u.password = password;
    });
    const canRead = async (what: string) => (await rowsOf<{ ok: boolean }>(db, `SELECT ${what} AS ok`))[0]!.ok;
    if (kind === 'fingerprint') {
      await sql(db, 'REVOKE EXECUTE ON FUNCTION pg_catalog.pg_control_system() FROM PUBLIC');
      expect(await canRead(`has_function_privilege('${probe}', 'pg_catalog.pg_control_system()', 'EXECUTE')`), 'the login lost the privilege').toBe(false);
    }
    if (kind === 'history-read') {
      await sql(db, 'REVOKE SELECT ON pg_catalog.pg_depend FROM PUBLIC');
      expect(await canRead(`has_table_privilege('${probe}', 'pg_catalog.pg_depend', 'SELECT')`), 'the login lost the privilege').toBe(false);
    }
    return {
      db,
      url,
      probe,
      async restore() {
        if (kind === 'fingerprint') await sql(db, 'GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO PUBLIC');
        if (kind === 'history-read') await sql(db, 'GRANT SELECT ON pg_catalog.pg_depend TO PUBLIC');
        if (kind === 'fingerprint') expect(await canRead(`has_function_privilege('${probe}', 'pg_catalog.pg_control_system()', 'EXECUTE')`), 'the privilege is back').toBe(true);
        if (kind === 'history-read') expect(await canRead(`has_table_privilege('${probe}', 'pg_catalog.pg_depend', 'SELECT')`), 'the privilege is back').toBe(true);
      },
    };
  }

  it('STA-15 an error while the history table is read (42501): SCHEMA_STATE, the transaction is taken back to its savepoint, the session and the role are still read', async () => {
    const f = await fixture('history-read');
    try {
      const status = await migrationStatus(f.url);
      for (const outcome of [status.outcomes.default, status.outcomes.stopBeforeHeld]) {
        expect(outcome).toMatchObject({ result: 'would_refuse', code: 'SCHEMA_STATE' });
        expect(outcome.result === 'would_refuse' && outcome.detail).toContain('could not be read');
        expect(outcome.result === 'would_refuse' && outcome.detail, 'the error of the server that was rolled back').toContain('pg_depend');
      }
      expect(status.appliedKnown, 'the history was not read, so what is derived from it is not a fact').toBe(false);
      expect(status.role).toEqual(COMPLIANT_STATUS_ROLE);
      expect(status.session.inRecovery, 'the transaction was usable after the rollback').toBe(false);
      expect(await leftovers(f.db)).toEqual([]);
    } finally {
      await f.restore();
    }
  });

  it('STA-16 an error that nothing turned into a refusal (42501 reading the history): INSPECTION_FAILED with the SQLSTATE only, and the role is reported', async () => {
    const f = await fixture('plain-error');
    const status = await migrationStatus(f.url);
    for (const outcome of [status.outcomes.default, status.outcomes.stopBeforeHeld]) {
      expect(outcome).toMatchObject({ result: 'would_refuse', code: 'INSPECTION_FAILED' });
      const detail = outcome.result === 'would_refuse' ? outcome.detail : '';
      expect(detail).toContain('SQLSTATE 42501');
      expect(detail, 'the text of the error of the server').not.toContain('permission denied');
      expect(detail, 'the name of the table').not.toContain('schema_migrations');
    }
    expect(status.role).toEqual(COMPLIANT_STATUS_ROLE);
    expect(status.session.inRecovery).toBe(false);
    expect(status.appliedKnown, 'an empty list of applied files is not what the history says').toBe(false);
    expect(status.target.user).toBe(f.probe);
    expect(await leftovers(f.db)).toEqual([]);
  });

  it('STA-16b if the transaction cannot be taken back to the savepoint, the original error ends the command and nothing is reported', async () => {
    const f = await fixture('plain-error');
    const app = 'lsc_sta16b';
    const hook = intercept(app, {
      before: (text) => {
        if (text === 'ROLLBACK TO SAVEPOINT inspect') throw new Error('test: the rollback is blocked');
      },
    });
    let error: unknown;
    try {
      await migrationStatus(withOptions(f.url, (u) => u.searchParams.set('application_name', app)));
    } catch (err) {
      error = err;
    } finally {
      hook.stop();
    }
    expect(error, 'a status that cannot recover the transaction does not answer').toBeDefined();
    expect(error).toMatchObject({ code: '42501' }); // the error of the inspection, not the one of the blocked rollback
    expect((error as Error).message).not.toContain('the rollback is blocked');
    expect((error as Error).cause, 'the error of the recovery is kept as the cause').toMatchObject({ message: 'test: the rollback is blocked' });
    expect(hook.texts.filter((text) => text === 'ROLLBACK TO SAVEPOINT inspect')).toHaveLength(1);
    expect(hook.texts.at(-1), 'the connection still ended its transaction').toBe('ROLLBACK');
    expect(await leftovers(f.db)).toEqual([]);
  });

  it('STA-16c if the savepoint cannot be released after the rollback, the original error ends the command and nothing is reported', async () => {
    const f = await fixture('plain-error');
    const app = 'lsc_sta16c';
    const hook = intercept(app, {
      before: (text) => {
        if (text === 'RELEASE SAVEPOINT inspect') throw new Error('test: the release is blocked');
      },
    });
    let error: unknown;
    try {
      await migrationStatus(withOptions(f.url, (u) => u.searchParams.set('application_name', app)));
    } catch (err) {
      error = err;
    } finally {
      hook.stop();
    }
    expect(error, 'a status that cannot release the savepoint does not answer').toBeDefined();
    expect(error).toMatchObject({ code: '42501' });
    expect((error as Error).cause).toMatchObject({ message: 'test: the release is blocked' });
    expect(hook.texts.filter((text) => text === 'ROLLBACK TO SAVEPOINT inspect')).toHaveLength(1);
    expect(hook.texts.at(-1)).toBe('ROLLBACK');
    expect(await leftovers(f.db)).toEqual([]);
  });

  it('STA-16d if the search path cannot be set again after the recovery, the original error ends the command with the cause attached', async () => {
    const f = await fixture('plain-error');
    const app = 'lsc_sta16d';
    const hook = intercept(app, {
      before: (text, seen) => {
        if (text === SEARCH_PATH_TEXT && seen === 2) throw new Error('test: the search path is blocked');
      },
    });
    let error: unknown;
    try {
      await migrationStatus(withOptions(f.url, (u) => u.searchParams.set('application_name', app)));
    } catch (err) {
      error = err;
    } finally {
      hook.stop();
    }
    expect(error).toMatchObject({ code: '42501' });
    expect((error as Error).cause).toMatchObject({ message: 'test: the search path is blocked' });
    expect(hook.texts.at(-1)).toBe('ROLLBACK');
    expect(await leftovers(f.db)).toEqual([]);
  });

  it('STA-20 an error that is not an error of the server (the program, the file system) is not turned into a refusal: it ends the command with its own message, and the transaction is ended', async () => {
    const url = await copyOf(await migrated());
    const app = 'lsc_sta20';
    const hook = intercept(app, {
      before: (text) => {
        if (text === 'SELECT name FROM public.schema_migrations ORDER BY name') throw new Error('test: not an error of the server');
      },
    });
    let outcome: { resolved?: unknown; error?: unknown } = {};
    try {
      outcome = { resolved: await migrationStatus(withOptions(url, (u) => u.searchParams.set('application_name', app))) };
    } catch (error) {
      outcome = { error };
    } finally {
      hook.stop();
    }
    expect(outcome.resolved, 'no INSPECTION_FAILED for an error that is not a SQL error').toBeUndefined();
    expect((outcome.error as Error).message).toBe('test: not an error of the server');
    expect(hook.texts.filter((text) => text === 'ROLLBACK TO SAVEPOINT inspect'), 'no recovery was tried').toEqual([]);
    expect(hook.texts.at(-1)).toBe('ROLLBACK');
    expect(await leftovers(url)).toEqual([]);
  }, 300_000);

  it('STA-17 a transaction that is aborted when the role is read: status does not answer, and never says that the role is compliant', async () => {
    const db = await database('abortrole');
    const holder = new pg.Client({ connectionString: db });
    await holder.connect();
    await holder.query('SELECT pg_advisory_lock(1280525056, 1)'); // a check refusal first: LOCKED, not a SQL error
    const app = 'lsc_sta17';
    // After the statement that follows the rollback of the refusal (the second search_path), the transaction is put in error.
    const hook = intercept(app, {
      after: async (text, seen, run) => {
        if (text === SEARCH_PATH_TEXT && seen === 2) await run('SELECT 1/0').catch(() => undefined);
      },
    });
    let outcome: { resolved?: unknown; error?: unknown } = {};
    try {
      outcome = { resolved: await migrationStatus(withOptions(db, (u) => u.searchParams.set('application_name', app))) };
    } catch (error) {
      outcome = { error };
    } finally {
      hook.stop();
    }
    try {
      expect(hook.texts.filter((text) => text === SEARCH_PATH_TEXT), 'the search path was set again after the rollback').toHaveLength(2);
      expect(outcome.resolved, 'a status with a role read in an aborted transaction must not answer').toBeUndefined();
      expect(outcome.error).toMatchObject({ code: '25P02' });
      expect(hook.texts.at(-1), 'the aborted transaction was ended by the command').toBe('ROLLBACK');
      expect(await leftovers(db)).toEqual([{ what: 'lock 1280525056,1' }]); // only the lock of the holder
    } finally {
      await holder.query('SELECT pg_advisory_unlock(1280525056, 1)');
      await holder.end();
    }
    expect(await leftovers(db)).toEqual([]);
  });

  it.each(['fingerprint', 'history-read', 'plain-error'] as const)('STA-18 %s: the transaction is read-only, ends with ROLLBACK, writes and commits nothing, and leaves no lock or open transaction', async (kind) => {
    const f = await fixture(kind);
    const app = `lsc_sta18_${kind.replace('-', '')}`;
    const hook = intercept(app);
    let status: MigrationStatus;
    try {
      status = await migrationStatus(withOptions(f.url, (u) => u.searchParams.set('application_name', app)));
    } finally {
      hook.stop();
      await f.restore();
    }
    expect(status.outcomes.default).toMatchObject({ result: 'would_refuse', code: EXPECTED_CODE[kind] });
    expect(status.role).toEqual(COMPLIANT_STATUS_ROLE);
    // The exact statements, not their first words: one transaction, and it ends with a plain ROLLBACK.
    expect(hook.texts.filter((text) => /^\s*BEGIN/i.test(text))).toEqual(['BEGIN TRANSACTION READ ONLY']);
    expect(hook.texts.at(-1)).toBe('ROLLBACK');
    expect(hook.texts.filter((text) => /^\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|COMMIT|GRANT|REVOKE)/i.test(text))).toEqual([]);
    expect(await leftovers(f.db)).toEqual([]);
  });

  it('STA-19 how many times the role is read: once when a refusal came first or the role itself is the refusal or all went well, twice when a refusal came after it', async () => {
    const countReads = async (label: string, url: string) => {
      const app = `lsc_sta19_${++counter}`;
      const hook = intercept(app);
      try {
        await migrationStatus(withOptions(url, (u) => u.searchParams.set('application_name', app)));
      } finally {
        hook.stop();
      }
      return { label, reads: hook.texts.filter((text) => text === `SAVEPOINT ${ROLE_CATALOG_SAVEPOINT}`).length };
    };
    const results: { label: string; reads: number }[] = [];

    const migratedCopy = await copyOf(await migrated());
    results.push(await countReads('all went well', migratedCopy));

    const lockedDb = await database('countlock');
    const holder = new pg.Client({ connectionString: lockedDb });
    await holder.connect();
    await holder.query('SELECT pg_advisory_lock(1280525056, 1)');
    try {
      results.push(await countReads('a refusal before the role (LOCKED)', lockedDb));
    } finally {
      await holder.query('SELECT pg_advisory_unlock(1280525056, 1)');
      await holder.end();
    }

    const policyDb = await database('countpolicy');
    await withRole(policyDb, 'ALTER ROLE lsc_app INHERIT', async () => {
      results.push(await countReads('the role is the refusal (ROLE_POLICY)', policyDb));
    });

    const f = await fixture('history-read');
    try {
      results.push(await countReads('a refusal after the role (SCHEMA_STATE)', f.url));
    } finally {
      await f.restore();
    }
    console.info(`STA-19 reads of the role: ${JSON.stringify(results)}`);
    expect(results).toEqual([
      { label: 'all went well', reads: 1 },
      { label: 'a refusal before the role (LOCKED)', reads: 1 },
      { label: 'the role is the refusal (ROLE_POLICY)', reads: 1 },
      { label: 'a refusal after the role (SCHEMA_STATE)', reads: 2 },
    ]);
  });
});
