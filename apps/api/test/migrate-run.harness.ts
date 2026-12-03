/**
 * The migration runner against real, disposable PostgreSQL 16.16 servers (ADR-018 D1, D2, Proposed). Every test
 * runs under the execution barrier of support/held-barrier.ts: the SQL of 0040 is never sent, and a test fails if
 * the barrier had to stop it. Nothing is applied to anything but a server this file starts. Run only with
 * vitest.harness.config.ts.
 *
 * Two servers: "refusals" never gets a successful run, so no database there is ever migrated; "success" is where
 * migrations are applied. Both are provisioned with lsc_app by the real provisioning before any test (ADR-018 D3,
 * S4.3): migrate() only checks the role and never writes one, which is what these tests hold it to.
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startDisposablePostgres, type DisposableServer } from '../../../packages/db/src/disposable';
import { STOP_BEFORE_HELD_MESSAGE } from '../../../packages/db/src/held';
import { migrate } from '../../../packages/db/src/migrate';
import { startCommitProxy, type CommitProxy, type ProxyMode } from './support/commit-proxy';
import { HELD_NAME, installHeldBarrier, type HeldBarrier } from './support/held-barrier';
import { COMPLIANT_ROLE, provisionTestRole, roleSnapshot } from './support/provision';
import { stopAll } from './support/stop-all';

const MIGRATIONS = path.join(__dirname, '../../../packages/db/migrations');
const BEFORE_HELD = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql') && f !== HELD_NAME)
  .sort();
/** The passwords the provisioning was given on each server: they must not appear in anything a run says. */
const provisionedPasswords: string[] = [];

let barrier: HeldBarrier;
let refusals: DisposableServer;
let success: DisposableServer;
let counter = 0;

async function database(server: DisposableServer, label: string): Promise<string> {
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
const withDatabase = (url: string, name: string) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};
const withOptions = (url: string, change: (u: URL) => void) => {
  const u = new URL(url);
  change(u);
  return u.toString();
};

/** What a run may not change on a refusal: the schema, the history, and the cluster-wide role (its attributes and memberships). */
async function snapshot(url: string) {
  const [row] = await rowsOf<{ history: boolean; relations: number; routines: number }>(
    url,
    `SELECT pg_catalog.to_regclass('public.schema_migrations') IS NOT NULL AS history,
            (SELECT count(*)::int FROM pg_catalog.pg_class WHERE relnamespace = 'public'::pg_catalog.regnamespace AND relkind IN ('r','p','v','m','S','f','c')) AS relations,
            (SELECT count(*)::int FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::pg_catalog.regnamespace) AS routines`,
  );
  return { ...row!, role: await roleSnapshot(url) };
}

const historyOf = (url: string) =>
  rowsOf<{ name: string; at: string; xmin: string }>(url, 'SELECT name, applied_at::text AS at, xmin::text AS xmin FROM public.schema_migrations ORDER BY name');

/**
 * Changes the cluster-wide role, runs `work`, and puts the role back as the policy has it. The server is the one of
 * this file's own, so no other file sees the change; a test of this file runs alone on it. The restoring is checked.
 */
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

async function refusedWith(url: string, options: Partial<Parameters<typeof migrate>[1]> = {}) {
  const error = await migrate(url, { ...options }).then(
    () => undefined,
    (err: unknown) => err as Error & { code?: string; problems?: { code: string }[] },
  );
  expect(error, 'the run was expected to be refused').toBeDefined();
  return error!;
}

async function noWrites(url: string) {
  expect(await snapshot(url)).toEqual({ history: false, relations: 0, routines: 0, role: COMPLIANT_ROLE });
}

// ---- the test hooks: installed outside the migration, removed in finally, and shown to be gone

async function installHook(url: string, kind: 'block-0002' | 'temp-shadow') {
  await sql(url, 'CREATE SCHEMA test_hooks');
  await sql(url, 'CREATE TABLE test_hooks.log (note text)');
  const body =
    kind === 'block-0002'
      ? `IF pg_catalog.current_query() LIKE '%audit_events_chain%' THEN
           RAISE EXCEPTION 'test hook: the first CREATE TRIGGER of migration 0002 is blocked';
         END IF;`
      : `IF pg_catalog.current_query() LIKE '%audit_events_chain%' AND pg_catalog.to_regclass('pg_temp.audit_events') IS NULL THEN
           CREATE TEMP TABLE audit_events (junk int);
           INSERT INTO test_hooks.log VALUES ('a temporary audit_events existed in the runner session');
         END IF;`;
  await sql(
    url,
    `CREATE FUNCTION test_hooks.on_create_trigger() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN ${body} END $$`,
  );
  await sql(url, `CREATE EVENT TRIGGER test_hook ON ddl_command_start WHEN TAG IN ('CREATE TRIGGER') EXECUTE FUNCTION test_hooks.on_create_trigger()`);
}

async function removeHook(url: string) {
  await sql(url, 'DROP EVENT TRIGGER IF EXISTS test_hook');
  await sql(url, 'DROP SCHEMA IF EXISTS test_hooks CASCADE');
  const [left] = await rowsOf<{ triggers: number; schema: boolean }>(
    url,
    `SELECT (SELECT count(*)::int FROM pg_catalog.pg_event_trigger) AS triggers, pg_catalog.to_regnamespace('test_hooks') IS NOT NULL AS schema`,
  );
  expect(left).toEqual({ triggers: 0, schema: false });
}

// ---- a database that has been migrated once, to copy

let migratedOnce: Promise<{ url: string; applied: string[]; log: string[]; ms: number }> | undefined;

function migrated() {
  migratedOnce ??= (async () => {
    const url = await database(success, 'migrated');
    const log: string[] = [];
    const started = Date.now();
    const applied = await migrate(url, { stopBeforeHeld: true, log: (m) => log.push(m) });
    return { url, applied, log, ms: Date.now() - started };
  })();
  return migratedOnce;
}

async function copyOf(template: string): Promise<string> {
  const admin = await database(success, 'admin');
  const name = `lsc_test_copy_${++counter}`;
  await sql(admin, `CREATE DATABASE ${name} TEMPLATE ${dbName(template)}`);
  return withDatabase(template, name);
}

beforeAll(async () => {
  barrier = installHeldBarrier();
  refusals = await startDisposablePostgres();
  success = await startDisposablePostgres();
  // Each server is new and has no lsc_app: the real provisioning makes it, as it will on any server (ADR-018 D3).
  for (const server of [refusals, success]) provisionedPasswords.push((await provisionTestRole(server)).password);
}, 300_000);

beforeEach(() => {
  barrier.resetMarks();
});

afterEach(({ task }) => {
  // Whatever else a test says, no query carrying 0040 may have reached the barrier.
  expect(barrier.tripped()).toEqual([]);
  // And the barrier must have seen this test's own runner open its transaction and take its lock: it is on the pg
  // client that the runner uses. Only RUN-00 never starts the runner.
  if (!task.name.startsWith('RUN-00')) {
    expect(barrier.seen('begin') && barrier.seen('lock'), `the barrier saw no runner traffic in "${task.name}"`).toBe(true);
  }
});

afterAll(async () => {
  let checkFailed: unknown;
  try {
    // No run changed a role on either server: lsc_app is as the provisioning made it, with no membership.
    for (const server of [refusals, success]) {
      if (!server) continue;
      expect(await roleSnapshot(await database(server, 'final')), 'lsc_app at the end of the file').toEqual(COMPLIANT_ROLE);
    }
  } catch (err) {
    checkFailed = err;
  }
  barrier?.uninstall();
  try {
    await stopAll([refusals, success]); // both are tried, whatever the first does
  } catch (err) {
    if (checkFailed) throw new AggregateError([checkFailed, err], 'the final check failed and servers were not removed');
    throw err;
  }
  if (checkFailed) throw checkFailed;
}, 300_000);

describe('what the migration role may read', () => {
  it('RUN-00 a login that is not a superuser can read pg_control_system(), and it names this cluster', async () => {
    const admin = await database(success, 'probe');
    const password = `probe-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`;
    await sql(admin, `CREATE ROLE lsc_probe LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
    const [attributes] = await rowsOf<{ rolsuper: boolean; members: number }>(
      admin,
      `SELECT rolsuper, (SELECT count(*)::int FROM pg_catalog.pg_auth_members WHERE member = r.oid) AS members FROM pg_catalog.pg_roles r WHERE rolname = 'lsc_probe'`,
    );
    expect(attributes).toEqual({ rolsuper: false, members: 0 });
    const asProbe = withOptions(admin, (u) => {
      u.username = 'lsc_probe';
      u.password = password;
    });
    const [who] = await rowsOf<{ current_user: string; su: boolean }>(
      asProbe,
      'SELECT current_user, (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) AS su',
    );
    expect(who).toEqual({ current_user: 'lsc_probe', su: false });
    const [control] = await rowsOf<{ system_identifier: string }>(asProbe, 'SELECT system_identifier::text FROM pg_catalog.pg_control_system()');
    expect(control!.system_identifier).toBe(success.identity.systemIdentifier);
  });
});

describe('a held migration that is pending', () => {
  it('RUN-01 refuses the whole run before any write, also where the old runner would have written first', async () => {
    const url = await database(refusals, 'held');
    await installHook(url, 'block-0002'); // the old runner dies at 0002 after writing 0001; this one must never get there
    try {
      const error = await refusedWith(url);
      expect(error).toMatchObject({ code: 'HELD_PENDING' });
      expect(error.message).toContain(HELD_NAME);
      await noWrites(url);
      // The barrier saw the runner open its transaction and take its lock: it is on the pg client the runner uses.
      expect(barrier.seen('begin') && barrier.seen('lock')).toBe(true);
      expect(barrier.seen('history')).toBe(false);
    } finally {
      await removeHook(url);
    }
  });
});

describe('--stop-before-held', () => {
  it('RUN-02 applies exactly the 39 migrations before the held one, in one transaction, and a second run applies none', async () => {
    const { url, applied, log, ms } = await migrated();
    expect(applied).toEqual(BEFORE_HELD);
    expect(applied).toHaveLength(39);
    expect(log.at(-1)).toBe(STOP_BEFORE_HELD_MESSAGE);
    const target = log.find((line) => line.startsWith('target '));
    expect(target).toMatch(/^target 127\.0\.0\.1:\d+ database lsc_test_migrated_\d+ \(oid \d+\) system identifier \d+$/);
    expect(target).toContain(success.identity.systemIdentifier);
    console.info(`RUN-02: 39 migrations in one transaction took ${ms} ms; server_version_num ${success.identity.serverVersionNum}; ${target}`);

    const history = await historyOf(url);
    expect(history.map((row) => row.name)).toEqual(BEFORE_HELD);
    expect(history.at(-1)!.name).toMatch(/^0039_/);
    expect(history.some((row) => row.name === HELD_NAME)).toBe(false);
    // One transaction: one start time and one transaction id for every row.
    expect(new Set(history.map((row) => row.at)).size).toBe(1);
    expect(new Set(history.map((row) => row.xmin)).size).toBe(1);
    // 0040 sets search_path on this function and 0039 leaves it unset.
    const [fn] = await rowsOf<{ proconfig: string[] | null }>(url, `SELECT proconfig FROM pg_catalog.pg_proc WHERE proname = 'forbid_simulated_in_production'`);
    expect(fn!.proconfig).toBeNull();
    expect(await roleSnapshot(url)).toEqual(COMPLIANT_ROLE);

    const again = await migrate(url, { stopBeforeHeld: true });
    expect(again).toEqual([]);
    expect(await historyOf(url)).toEqual(history);
    expect(barrier.seen('commit') && barrier.seen('history')).toBe(true);
  }, 300_000);

  it('RUN-03 a failure in the middle commits nothing: not the migrations before it, not the history; the role is not touched either', async () => {
    const url = await database(refusals, 'midway');
    await installHook(url, 'block-0002');
    try {
      const error = await refusedWith(url, { stopBeforeHeld: true }).catch((e: unknown) => e as Error);
      expect(error.message).toMatch(/Migration 0002_audit_outbox_functions\.sql failed/);
      expect(error.message).toContain('test hook');
      await noWrites(url); // 0001 and the part of 0002 before the blocked CREATE TRIGGER are gone; lsc_app is as it was
    } finally {
      await removeHook(url);
    }
  });
});

describe('the migration lock', () => {
  it('RUN-04 a session that holds the lock makes the run refuse at once, with no write; after it lets go, a run goes through (and writes no role)', async () => {
    const url = await database(success, 'lock');
    const holder = new pg.Client({ connectionString: url });
    await holder.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(1280525056, 1)');
      const started = Date.now();
      const error = await refusedWith(url, { stopBeforeHeld: true });
      expect(error).toMatchObject({ code: 'LOCKED' });
      expect(Date.now() - started, 'refused at once, not after waiting').toBeLessThan(5_000);
      expect(await snapshot(url)).toEqual({ history: false, relations: 0, routines: 0, role: COMPLIANT_ROLE }); // nothing written, the role untouched
    } finally {
      await holder.query('SELECT pg_advisory_unlock(1280525056, 1)');
      await holder.end();
    }
    expect(await migrate(url, { stopBeforeHeld: true })).toHaveLength(39);
    expect((await snapshot(url)).role).toEqual(COMPLIANT_ROLE); // a run writes no role, accepted or not
  }, 300_000);
});

describe('a database that records the held migration', () => {
  it('RUN-05 is refused with and without --stop-before-held, before any write, although nothing is pending', async () => {
    const url = await copyOf((await migrated()).url);
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      // The row is written by the test with the original query function; the SQL of 0040 is not run, here or ever.
      await barrier.originalQuery.call(client, 'INSERT INTO public.schema_migrations (name) VALUES ($1)', [HELD_NAME]);
    } finally {
      await client.end();
    }
    const before = { rows: await historyOf(url), snapshot: await snapshot(url) };
    expect(before.rows.at(-1)!.name).toBe(HELD_NAME);
    expect(before.snapshot.role).toEqual(COMPLIANT_ROLE);

    for (const options of [{}, { stopBeforeHeld: true }]) {
      const error = await refusedWith(url, options);
      expect(error).toMatchObject({ code: 'REJECTED' });
      expect(error.problems!.map((p) => p.code)).toContain('HELD_RECORDED');
      expect({ rows: await historyOf(url), snapshot: await snapshot(url) }).toEqual(before);
    }
  }, 300_000);
});

describe('losing the connection around COMMIT', () => {
  interface Evidence {
    xid: string | null;
    pid: number | null;
    locks: { classid: string; objid: string; objsubid: number; granted: boolean; database: string }[];
  }

  async function viaProxy(server: DisposableServer, label: string, mode: ProxyMode) {
    const url = await database(server, label);
    const target = new URL(url);
    const proxy = await startCommitProxy({ host: target.hostname, port: Number(target.port) }, mode);
    const app = `lsc_run06_${counter}`;
    const runnerUrl = withOptions(url, (u) => {
      u.hostname = '127.0.0.1';
      u.port = String(proxy.port);
      u.searchParams.set('application_name', app);
    });
    const observed: { evidence?: Evidence } = {};
    proxy.onCommit = async () => {
      // An independent connection, straight to the server, while the runner is waiting to be answered.
      const [backend] = await rowsOf<{ pid: number; xid: string | null }>(
        url,
        'SELECT pid, backend_xid::text AS xid FROM pg_catalog.pg_stat_activity WHERE application_name = $1',
        [app],
      );
      const locks = backend
        ? await rowsOf<Evidence['locks'][number]>(
            url,
            `SELECT l.classid::text AS classid, l.objid::text AS objid, l.objsubid::int AS objsubid, l.granted, d.datname AS database
               FROM pg_catalog.pg_locks l JOIN pg_catalog.pg_database d ON d.oid = l.database
              WHERE l.locktype = 'advisory' AND l.pid = $1`,
            [backend.pid],
          )
        : [];
      observed.evidence = { xid: backend?.xid ?? null, pid: backend?.pid ?? null, locks };
    };
    return { url, proxy, runnerUrl, app, observed };
  }

  async function waitUntilGone(url: string, app: string) {
    for (let i = 0; i < 200; i += 1) {
      const rows = await rowsOf(url, 'SELECT 1 FROM pg_catalog.pg_stat_activity WHERE application_name = $1', [app]);
      if (rows.length === 0) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`the migration backend ${app} did not end`);
  }

  const xactStatus = async (url: string, xid: string) => (await rowsOf<{ s: string | null }>(url, 'SELECT pg_catalog.pg_xact_status($1::xid8) AS s', [xid]))[0]!.s;

  function expectNoSecrets(error: Error, runnerUrl: string, proxy: CommitProxy) {
    const password = decodeURIComponent(new URL(runnerUrl).password);
    for (const text of [error.message, JSON.stringify(proxy.events)]) {
      expect(text).not.toContain(password);
      for (const provisioned of provisionedPasswords) expect(text).not.toContain(provisioned);
      expect(text).not.toMatch(/postgres:\/\//);
    }
  }

  it('RUN-06A COMMIT reaches the proxy, not the backend: the outcome is unknown and the database rolled back', async () => {
    const { url, proxy, runnerUrl, app, observed } = await viaProxy(refusals, 'commita', { kind: 'drop-commit-before-backend' });
    try {
      const error = await refusedWith(runnerUrl, { stopBeforeHeld: true });
      expect(error).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
      expectNoSecrets(error, runnerUrl, proxy);
      expect(proxy.counts).toEqual({ connections: 1, commitsReceived: 1, commitsForwarded: 0, commitAnswered: 0 });
      await waitUntilGone(url, app);
      await noWrites(url);
      expect(observed.evidence!.xid).not.toBeNull();
      expect(await xactStatus(url, observed.evidence!.xid!)).toBe('aborted');
      console.info(`RUN-06A trace: ${proxy.events.join(' | ')}; counts ${JSON.stringify(proxy.counts)}; xact status aborted`);
    } finally {
      await proxy.close();
    }
  }, 300_000);

  it('RUN-06B the backend commits and the answer is lost: the outcome is unknown and the database committed', async () => {
    const { url, proxy, runnerUrl, app, observed } = await viaProxy(success, 'commitb', { kind: 'drop-reply-after-backend' });
    try {
      const error = await refusedWith(runnerUrl, { stopBeforeHeld: true });
      expect(error).toMatchObject({ code: 'OUTCOME_UNKNOWN' });
      expectNoSecrets(error, runnerUrl, proxy);
      expect(proxy.counts).toEqual({ connections: 1, commitsReceived: 1, commitsForwarded: 1, commitAnswered: 1 });
      await waitUntilGone(url, app);
      expect((await historyOf(url)).map((row) => row.name)).toEqual(BEFORE_HELD);
      expect(await xactStatus(url, observed.evidence!.xid!)).toBe('committed');
      // While the runner waited for its answer, it held the migration lock on this database, on its own backend.
      const [database] = await rowsOf<{ datname: string }>(url, 'SELECT current_database() AS datname');
      expect(observed.evidence!.locks).toEqual([{ classid: '1280525056', objid: '1', objsubid: 2, granted: true, database: database!.datname }]);
      console.info(`RUN-06B trace: ${proxy.events.join(' | ')}; counts ${JSON.stringify(proxy.counts)}; xact status committed; lock ${JSON.stringify(observed.evidence!.locks)}`);
    } finally {
      await proxy.close();
    }
  }, 300_000);

  it('RUN-06C the connection is lost before COMMIT is sent: not unknown, nothing committed, no second try', async () => {
    const { url, proxy, runnerUrl, app } = await viaProxy(refusals, 'commitc', { kind: 'drop-query', matches: (query) => query.includes('pg_locks') });
    try {
      const error = await refusedWith(runnerUrl, { stopBeforeHeld: true });
      expect(error.code).not.toBe('OUTCOME_UNKNOWN');
      expect(error.message).toMatch(/before COMMIT was sent; nothing was committed/);
      expectNoSecrets(error, runnerUrl, proxy);
      expect(proxy.counts).toEqual({ connections: 1, commitsReceived: 0, commitsForwarded: 0, commitAnswered: 0 });
      await waitUntilGone(url, app);
      await noWrites(url);
    } finally {
      await proxy.close();
    }
  }, 300_000);

  it.each(['applied', 'stop-notice'] as const)(
    'RUN-08 a logger that throws on the %s message after COMMIT was confirmed does not change the result',
    async (failOn) => {
      const { url, proxy, runnerUrl } = await viaProxy(success, `logfail${failOn === 'applied' ? 'a' : 'b'}`, { kind: 'pass' });
      const threw: { on: string; commitsReceived: number; commitAnswered: number }[] = [];
      try {
        const log = (message: string) => {
          const kind = message.startsWith('applied ') ? 'applied' : message === STOP_BEFORE_HELD_MESSAGE ? 'stop-notice' : 'other';
          if (kind !== failOn) return;
          // Noted at the moment it throws: the proxy has already seen the backend answer COMMIT.
          threw.push({ on: kind, commitsReceived: proxy.counts.commitsReceived, commitAnswered: proxy.counts.commitAnswered });
          throw new Error('the logger failed');
        };
        const applied = await migrate(runnerUrl, { stopBeforeHeld: true, log });
        expect(applied).toEqual(BEFORE_HELD);
        expect(threw.length).toBeGreaterThanOrEqual(1);
        expect(threw[0]).toEqual({ on: failOn, commitsReceived: 1, commitAnswered: 1 });
        expect(proxy.counts).toEqual({ connections: 1, commitsReceived: 1, commitsForwarded: 1, commitAnswered: 1 });
        const history = await historyOf(url);
        expect(history.map((row) => row.name)).toEqual(BEFORE_HELD);
        expect(history.some((row) => row.name === HELD_NAME)).toBe(false);
        expect(barrier.seen('commit')).toBe(true);
      } finally {
        await proxy.close();
      }
    },
    300_000,
  );
});

describe('a database that is at 0039, as a developer\'s is', () => {
  /** What the runner connection sends, by kind and size only: no text is kept. Filtered by application_name. */
  function recordRunner(app: string) {
    const target = pg.Client.prototype as unknown as { query: (this: unknown, ...args: unknown[]) => unknown };
    const prior = target.query;
    const calls: { verb: string; length: number }[] = [];
    target.query = function (this: unknown, ...args: unknown[]) {
      const params = (this as { connectionParameters?: { application_name?: string } }).connectionParameters;
      if (params?.application_name === app) {
        const first = args[0];
        const text = typeof first === 'string' ? first : ((first as { text?: string } | undefined)?.text ?? '');
        const words = text.trimStart().split(/\s+/);
        const head = (words[0] ?? '').toUpperCase();
        calls.push({ verb: ['CREATE', 'ALTER', 'DROP'].includes(head) ? `${head} ${(words[1] ?? '').toUpperCase()}` : head, length: text.length });
      }
      return prior.apply(this, args);
    };
    return { calls, stop: () => void (target.query = prior) };
  }

  const stateOf = async (url: string) => ({ history: await historyOf(url), snapshot: await snapshot(url) });
  const WRITES = /^(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|COMMIT)/;

  it('RUN-09A without stopBeforeHeld: HELD_PENDING, nothing sent that writes, nothing changed', async () => {
    const url = await copyOf((await migrated()).url);
    const before = await stateOf(url);
    expect(before.history.map((row) => row.name)).toEqual(BEFORE_HELD);
    expect(before.snapshot.role).toEqual(COMPLIANT_ROLE);

    const app = 'lsc_run09a';
    const recorded = recordRunner(app);
    let error: Error & { code?: string };
    try {
      error = await refusedWith(withOptions(url, (u) => u.searchParams.set('application_name', app)));
    } finally {
      recorded.stop();
    }
    expect(error).toMatchObject({ code: 'HELD_PENDING' });
    expect(error.message).toContain(HELD_NAME);
    expect(await stateOf(url)).toEqual(before); // the 39 rows with their transaction ids, the relations, the role
    const verbs = recorded.calls.map((call) => call.verb);
    expect(verbs.filter((verb) => WRITES.test(verb))).toEqual([]);
    expect(verbs.at(0)).toBe('BEGIN');
    expect(verbs.at(-1)).toBe('ROLLBACK');
    expect(Math.max(...recorded.calls.map((call) => call.length))).toBeLessThan(3_000); // no migration file was sent
    console.info(`RUN-09A runner sent: ${verbs.join(', ')}`);
  }, 300_000);

  it('RUN-09B with stopBeforeHeld: nothing to apply, nothing in the history changes, and no role is written', async () => {
    const url = await copyOf((await migrated()).url);
    const before = await stateOf(url);
    expect(before.snapshot.role).toEqual(COMPLIANT_ROLE);

    const app = 'lsc_run09b';
    const log: string[] = [];
    const recorded = recordRunner(app);
    let applied: string[];
    try {
      applied = await migrate(withOptions(url, (u) => u.searchParams.set('application_name', app)), { stopBeforeHeld: true, log: (m) => log.push(m) });
    } finally {
      recorded.stop();
    }
    expect(applied).toEqual([]);
    expect(log.some((line) => line.startsWith('applied '))).toBe(false);
    expect(log.at(-1)).toBe(STOP_BEFORE_HELD_MESSAGE);

    const after = await stateOf(url);
    expect(after.history).toEqual(before.history); // same 39 rows, same transaction ids: none written, none changed
    expect(after.history.some((row) => row.name === HELD_NAME)).toBe(false);
    expect(after.snapshot).toEqual(before.snapshot); // the role too: the side effect that this test used to record is gone (S4.2B)

    const verbs = recorded.calls.map((call) => call.verb);
    expect(verbs.filter((verb) => verb === 'INSERT')).toEqual([]);
    expect(verbs.filter((verb) => verb === 'ALTER ROLE' || verb === 'CREATE ROLE')).toEqual([]); // no role is written, by a run that was accepted either
    expect(verbs.filter((verb) => verb === 'CREATE TABLE')).toHaveLength(1); // CREATE TABLE IF NOT EXISTS: it exists, so nothing is created
    expect(verbs.filter((verb) => verb === 'COMMIT')).toHaveLength(1);
    expect(Math.max(...recorded.calls.map((call) => call.length))).toBeLessThan(3_000);
    console.info(`RUN-09B runner sent: ${verbs.join(', ')}`);
  }, 300_000);
});

describe('the migration search path', () => {
  async function succeedsWithEvilFirst(prepare: (url: string) => Promise<string | void>) {
    const url = await database(success, 'path');
    await sql(url, 'CREATE SCHEMA evil');
    const runnerUrl = (await prepare(url)) ?? url;
    expect(await migrate(runnerUrl, { stopBeforeHeld: true })).toEqual(BEFORE_HELD);
    const [placed] = await rowsOf<{ evil: number; public: number }>(
      url,
      `SELECT (SELECT count(*)::int FROM pg_catalog.pg_class WHERE relnamespace = 'evil'::pg_catalog.regnamespace) AS evil,
              (SELECT count(*)::int FROM pg_catalog.pg_class WHERE relnamespace = 'public'::pg_catalog.regnamespace AND relkind = 'r') AS public`,
    );
    expect(placed!.evil).toBe(0);
    expect(placed!.public).toBeGreaterThan(50);
    return url;
  }

  it('RUN-07 a search_path in the connection URL does not move the migrations out of public', async () => {
    await succeedsWithEvilFirst(async (url) => withOptions(url, (u) => u.searchParams.set('options', '-c search_path=evil,public')));
  }, 300_000);

  it('RUN-07 a search_path set on the role in that database does not either', async () => {
    await succeedsWithEvilFirst(async (url) => {
      await sql(url, `ALTER ROLE postgres IN DATABASE ${dbName(url)} SET search_path = evil, public`);
    });
  }, 300_000);

  it('RUN-07 nor one set on the database', async () => {
    await succeedsWithEvilFirst(async (url) => {
      await sql(url, `ALTER DATABASE ${dbName(url)} SET search_path = evil, public`);
    });
  }, 300_000);

  it('RUN-07 a temporary table of the runner session with the name of a public table does not take its place', async () => {
    const url = await database(success, 'temp');
    await installHook(url, 'temp-shadow');
    try {
      expect(await migrate(url, { stopBeforeHeld: true })).toEqual(BEFORE_HELD);
      const [log] = await rowsOf<{ n: number }>(url, 'SELECT count(*)::int AS n FROM test_hooks.log');
      expect(log!.n, 'the temporary table must have existed during the run').toBe(1);
      // Whatever the shadow did not change: the tables, and the triggers with the tables they are on, are those of a run without it.
      const shape = (u: string) =>
        rowsOf<{ what: string }>(
          u,
          `SELECT 'relation ' || c.relname::text || ' ' || c.relkind::text AS what FROM pg_catalog.pg_class c WHERE c.relnamespace = 'public'::pg_catalog.regnamespace AND c.relkind IN ('r','p','v','m','S','f')
           UNION ALL
           SELECT 'trigger ' || t.tgrelid::pg_catalog.regclass::text || ' ' || t.tgname::text FROM pg_catalog.pg_trigger t WHERE NOT t.tgisinternal
           ORDER BY 1`,
        );
      const shadowed = await shape(url);
      expect(shadowed.length).toBeGreaterThan(100);
      expect(shadowed).toEqual(await shape((await migrated()).url));
    } finally {
      await removeHook(url);
    }
  }, 300_000);
});

describe('what the database must look like before a run', () => {
  /** The fixture itself is in the database: what must not change is what it was before the run. */
  const refusedFor = async (url: string, code: string, problem?: string) => {
    const before = await snapshot(url);
    const error = await refusedWith(url, { stopBeforeHeld: true });
    expect(error).toMatchObject({ code });
    if (problem) expect(error.problems!.map((p) => p.code)).toContain(problem);
    expect(await snapshot(url)).toEqual(before);
    expect(before.role).toEqual(COMPLIANT_ROLE);
  };

  it.each([
    ['a table', 'CREATE TABLE public.leftover (a int)'],
    ['a view', 'CREATE VIEW public.leftover AS SELECT 1 AS a'],
    ['a materialized view', 'CREATE MATERIALIZED VIEW public.leftover AS SELECT 1 AS a'],
    ['a sequence', 'CREATE SEQUENCE public.leftover'],
    ['a function', 'CREATE FUNCTION public.leftover() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$'],
    ['a procedure', 'CREATE PROCEDURE public.leftover() LANGUAGE sql AS $$ SELECT 1 $$'],
    ['an enum type', `CREATE TYPE public.leftover AS ENUM ('a')`],
    ['a composite type', 'CREATE TYPE public.leftover AS (a int)'],
    ['a domain', 'CREATE DOMAIN public.leftover AS int'],
    ['a range type', 'CREATE TYPE public.leftover AS RANGE (subtype = int4)'],
  ])('RUN-07 %s in public, with nothing recorded, is refused', async (_label, ddl) => {
    const url = await database(refusals, 'object');
    await sql(url, ddl);
    await refusedFor(url, 'REJECTED', 'UNTRACKED_OBJECTS');
  });

  it('RUN-07 objects in another schema are not looked at', async () => {
    const url = await database(success, 'other');
    await sql(url, 'CREATE SCHEMA elsewhere');
    await sql(url, 'CREATE TABLE elsewhere.leftover (a int)');
    expect(await migrate(url, { stopBeforeHeld: true })).toEqual(BEFORE_HELD);
  }, 300_000);

  it('RUN-07 what an extension installed in public is not counted', async () => {
    const url = await database(success, 'extension');
    await sql(url, 'CREATE EXTENSION citext');
    expect((await rowsOf<{ n: number }>(url, `SELECT count(*)::int AS n FROM pg_catalog.pg_proc WHERE pronamespace = 'public'::pg_catalog.regnamespace`))[0]!.n).toBeGreaterThan(0);
    expect(await migrate(url, { stopBeforeHeld: true })).toEqual(BEFORE_HELD);
  }, 300_000);

  it('RUN-07 an empty history table that is the runner\'s own is not an object', async () => {
    const url = await database(success, 'emptyhistory');
    await sql(url, 'CREATE TABLE public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    expect(await migrate(url, { stopBeforeHeld: true })).toEqual(BEFORE_HELD);
  }, 300_000);

  it.each([
    ['no primary key and no time column', 'CREATE TABLE public.schema_migrations (name text)'],
    ['another column type', 'CREATE TABLE public.schema_migrations (name varchar(30) PRIMARY KEY, applied_at timestamptz NOT NULL)'],
    ['an extra column', 'CREATE TABLE public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL, extra int)'],
    ['a nullable name', 'CREATE TABLE public.schema_migrations (name text, applied_at timestamptz NOT NULL, UNIQUE (name))'],
    ['a view of that name', 'CREATE VIEW public.schema_migrations AS SELECT 1::text AS name, now() AS applied_at'],
  ])('RUN-07 a history table with %s is refused, not trusted', async (_label, ddl) => {
    const url = await database(refusals, 'history');
    await sql(url, ddl);
    await refusedFor(url, 'SCHEMA_STATE');
  });

  it('RUN-07 a history that names a file this tree does not have is refused', async () => {
    const url = await database(refusals, 'unknown');
    await sql(url, 'CREATE TABLE public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    await sql(url, `INSERT INTO public.schema_migrations (name) VALUES ('0001_not_ours.sql')`);
    const error = await refusedWith(url, { stopBeforeHeld: true });
    expect(error).toMatchObject({ code: 'REJECTED' });
    expect(error.problems!.map((p) => p.code)).toContain('UNKNOWN_APPLIED');
    expect((await snapshot(url)).role).toEqual(COMPLIANT_ROLE);
  });
});

describe('the replication role of the session', () => {
  const ways: [string, (url: string) => Promise<string | void>][] = [
    ['the connection URL', async (url) => withOptions(url, (u) => u.searchParams.set('options', '-c session_replication_role=replica'))],
    ['the role in that database', async (url) => void (await sql(url, `ALTER ROLE postgres IN DATABASE ${dbName(url)} SET session_replication_role = replica`))],
    ['the database', async (url) => void (await sql(url, `ALTER DATABASE ${dbName(url)} SET session_replication_role = replica`))],
    ['the connection URL (local)', async (url) => withOptions(url, (u) => u.searchParams.set('options', '-c session_replication_role=local'))],
  ];

  it.each(ways)('RUN-07 a value other than origin from %s is refused before any write', async (_label, prepare) => {
    const url = await database(refusals, 'replica');
    const runnerUrl = (await prepare(url)) ?? url;
    const error = await refusedWith(runnerUrl, { stopBeforeHeld: true });
    expect(error).toMatchObject({ code: 'REPLICATION_ROLE' });
    await noWrites(url);
  });
});

describe('the role policy (ADR-018 D3, S4.2B)', () => {
  /** The barrier is installed; the run began its transaction and took its lock, and got no further: no history row, no COMMIT. */
  const refusedBeforeThePlanner = () => {
    expect(barrier.seen('begin') && barrier.seen('lock'), 'the runner opened its transaction and took its lock').toBe(true);
    expect(barrier.seen('history') || barrier.seen('commit'), 'nothing was written or committed').toBe(false);
  };

  const BAD: [string, string, string, string][] = [
    ['INHERIT', 'ALTER ROLE lsc_app INHERIT', '', 'INHERIT'],
    ['BYPASSRLS', 'ALTER ROLE lsc_app BYPASSRLS', '', 'ATTRIBUTE_WRONG'],
    ['NOLOGIN', 'ALTER ROLE lsc_app NOLOGIN', '', 'ATTRIBUTE_WRONG'],
    ['CREATEROLE', 'ALTER ROLE lsc_app CREATEROLE', '', 'ATTRIBUTE_WRONG'],
    ['a membership of lsc_app in another role', 'CREATE ROLE lsctest_group NOLOGIN; GRANT lsctest_group TO lsc_app', 'DROP ROLE lsctest_group', 'MEMBER_OF'],
    ['a member of lsc_app', 'CREATE ROLE lsctest_member NOLOGIN; GRANT lsc_app TO lsctest_member', 'DROP ROLE lsctest_member', 'HAS_MEMBERS'],
  ];

  it.each(BAD)('RUN-10 %s: refused as ROLE_POLICY before the plan, with and without --stop-before-held; nothing is written and the role is not repaired', async (_label, change, cleanup, code) => {
    const url = await database(refusals, 'rolepolicy');
    await withRole(
      url,
      change,
      async () => {
        const before = await snapshot(url);
        expect(before.role).not.toEqual(COMPLIANT_ROLE);
        // The database is empty and 0040 is pending: without the policy, the answer would be HELD_PENDING.
        for (const options of [{}, { stopBeforeHeld: true }]) {
          barrier.resetMarks();
          const error = await refusedWith(url, options);
          expect(error).toMatchObject({ code: 'ROLE_POLICY' });
          expect(error.problems!.map((p) => p.code)).toContain(code);
          expect(error.message).toContain('does not meet the role policy');
          for (const provisioned of provisionedPasswords) expect(error.message).not.toContain(provisioned);
          expect(await snapshot(url), 'the run changed nothing, the role included').toEqual(before);
          refusedBeforeThePlanner();
        }
      },
      cleanup,
    );
  });

  it('RUN-10 a missing role: refused as ROLE_POLICY (ROLE_MISSING) before any migration reaches the grants that need it, and no role is made', async () => {
    const url = await database(refusals, 'norole');
    const { provisionRole } = await import('../../../packages/db/src/provision');
    await sql(url, 'DROP ROLE lsc_app');
    try {
      expect(await roleSnapshot(url)).toBeNull();
      const error = await refusedWith(url, { stopBeforeHeld: true });
      expect(error).toMatchObject({ code: 'ROLE_POLICY' });
      expect(error.problems!.map((p) => p.code)).toEqual(['ROLE_MISSING']);
      expect(await snapshot(url)).toEqual({ history: false, relations: 0, routines: 0, role: null });
      refusedBeforeThePlanner();
    } finally {
      // The real provisioning makes it again (a new password: the file only needs a role that meets the policy).
      await provisionRole(url, { getPassword: () => `again-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}` });
      expect(await roleSnapshot(url)).toEqual(COMPLIANT_ROLE);
    }
  });

  it('RUN-10 the policy is checked before the planner: a database that records the held migration and a bad role gives ROLE_POLICY, not REJECTED', async () => {
    const url = await copyOf((await migrated()).url);
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await barrier.originalQuery.call(client, 'INSERT INTO public.schema_migrations (name) VALUES ($1)', [HELD_NAME]);
    } finally {
      await client.end();
    }
    await withRole(url, 'ALTER ROLE lsc_app INHERIT', async () => {
      barrier.resetMarks();
      expect(await refusedWith(url, { stopBeforeHeld: true })).toMatchObject({ code: 'ROLE_POLICY' });
      refusedBeforeThePlanner();
    });
    // With the role as the policy has it, the same database is refused for the held migration, as before.
    expect(await refusedWith(url, { stopBeforeHeld: true })).toMatchObject({ code: 'REJECTED' });
  }, 300_000);

  it('RUN-10b the policy is checked before the history is read: a history table that is not the table of the runner and a bad role give ROLE_POLICY, not SCHEMA_STATE', async () => {
    const url = await database(refusals, 'rolethenhistory');
    await sql(url, 'CREATE VIEW public.schema_migrations AS SELECT 1::text AS name, now() AS applied_at');
    // With the role as the policy has it, the history is what is refused: the view is not the table of the runner.
    expect(await refusedWith(url, { stopBeforeHeld: true })).toMatchObject({ code: 'SCHEMA_STATE' });
    await withRole(url, 'ALTER ROLE lsc_app INHERIT', async () => {
      barrier.resetMarks();
      expect(await refusedWith(url, { stopBeforeHeld: true })).toMatchObject({ code: 'ROLE_POLICY' });
      refusedBeforeThePlanner();
    });
  });

  it('RUN-12 a run whose session no longer holds the migration lock when it is about to COMMIT is refused as LOCKED and commits nothing', async () => {
    const url = await database(refusals, 'lostlock');
    const app = 'lsc_run12';
    const target = pg.Client.prototype as unknown as { query: (this: unknown, ...args: unknown[]) => unknown };
    const prior = target.query;
    let answered = 0;
    // The statement that asks pg_locks whether this very backend holds the lock is answered "no" by the test, and nothing else is changed:
    // the lock itself was taken as always (the barrier saw it), so this is the answer of a session that lost it.
    target.query = function (this: unknown, ...args: unknown[]) {
      const params = (this as { connectionParameters?: { application_name?: string } }).connectionParameters;
      const first = args[0];
      const text = typeof first === 'string' ? first : ((first as { text?: string } | undefined)?.text ?? '');
      if (params?.application_name === app && text.includes('pg_catalog.pg_locks') && text.includes('l.pid = pg_catalog.pg_backend_pid()')) {
        answered += 1;
        return prior.call(this, 'SELECT false AS held');
      }
      return prior.apply(this, args);
    };
    let error: (Error & { code?: string }) | undefined;
    try {
      error = await refusedWith(withOptions(url, (u) => u.searchParams.set('application_name', app)), { stopBeforeHeld: true });
    } finally {
      target.query = prior;
    }
    expect(answered, 'the check before COMMIT was asked').toBe(1);
    expect(error).toMatchObject({ code: 'LOCKED' });
    expect(error!.message).toContain('this session no longer holds the migration lock; nothing was committed');
    expect(barrier.seen('lock') && barrier.seen('history'), 'the run went through every migration before the check').toBe(true);
    expect(barrier.seen('commit'), 'no COMMIT was sent').toBe(false);
    await noWrites(url);
  }, 300_000);

  it('RUN-11 a run that is accepted writes no role: ALTER ROLE and CREATE ROLE are never sent, and the role is as the provisioning left it', async () => {
    const url = await database(success, 'norolewrite');
    const app = `lsc_run11_${counter}`;
    const target = pg.Client.prototype as unknown as { query: (this: unknown, ...args: unknown[]) => unknown };
    const prior = target.query;
    const sent: string[] = [];
    target.query = function (this: unknown, ...args: unknown[]) {
      const params = (this as { connectionParameters?: { application_name?: string } }).connectionParameters;
      if (params?.application_name === app) {
        const first = args[0];
        sent.push(typeof first === 'string' ? first : ((first as { text?: string } | undefined)?.text ?? ''));
      }
      return prior.apply(this, args);
    };
    try {
      expect(await migrate(withOptions(url, (u) => u.searchParams.set('application_name', app)), { stopBeforeHeld: true })).toEqual(BEFORE_HELD);
    } finally {
      target.query = prior;
    }
    expect(sent.length).toBeGreaterThan(40);
    expect(sent.filter((text) => /\b(ALTER|CREATE|DROP)\s+ROLE\b/i.test(text.slice(0, 40)))).toEqual([]);
    expect(await roleSnapshot(url)).toEqual(COMPLIANT_ROLE);
    expect(barrier.seen('history') && barrier.seen('commit')).toBe(true); // the valid run went to the planner: the barrier saw its traffic
  }, 300_000);
});
