import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import pg from 'pg';
import { inject } from 'vitest';
import type { AuthContext } from '../../src/shared/domain/auth-context';
import { createHarness, type Harness } from './harness';
import type { TestUser } from './world';

/**
 * Phase 11 concurrency probes (K4–K6, read-only plan approved 2026-11-29). Test-only helpers:
 *  - a safety gate that refuses any database other than the harness's own temporary `lsc_test_*` one;
 *  - one Nest application per transaction, each with its own `application_name`, so the waiting and the
 *    blocking backend can be named in pg_stat_activity;
 *  - a controller session S (admin) that holds one lock and always ends with ROLLBACK;
 *  - polling of pg_stat_activity / pg_blocking_pids instead of sleeps, and a watchdog that fails the
 *    scenario when a point is not reached. It cancels nothing: S rolls back in `finally`, which frees the waiters.
 * Nothing here classifies a run: the report writer does, from what is printed.
 * Nothing here changes PostgreSQL configuration, installs extensions, cancels or terminates backends.
 */

const TEMP_DB = /^lsc_test_\d+_[0-9a-f]{6}$/;

export interface Failure {
  message: string;
  code?: string;
  detail?: string;
  where?: string;
}

export function failureOf(e: unknown): Failure {
  const err = e as Partial<Failure>;
  return { message: err.message ?? String(e), code: err.code, detail: err.detail, where: err.where };
}

export type Measured<T> = { measured: true; value: T } | { measured: false; error: Failure };

/**
 * A reading that no synchronisation point rests on: an error is caught and printed, the sequence goes on and the
 * reading is not repeated. What its absence means depends on its role and is judged by the report writer.
 */
export async function measure<T>(label: string, run: () => Promise<T>): Promise<Measured<T>> {
  try {
    return { measured: true, value: await run() };
  } catch (e) {
    const error = failureOf(e);
    report('NOT MEASURED', { label, error });
    return { measured: false, error };
  }
}

/** Runs a technical check only on what was measured; something not measured is never treated as holding. */
export function whenMeasured<T>(m: Measured<T>, check: (value: T) => void): void {
  if (m.measured) check(m.value);
}

async function temporaryDatabase(admin: pg.Pool): Promise<string> {
  if (process.env.TEST_DATABASE_ADMIN_URL) throw new Error('STOP: TEST_DATABASE_ADMIN_URL is set; these probes run only on the harness embedded PostgreSQL');
  const db = (await admin.query<{ d: string }>('SELECT current_database() AS d')).rows[0]!.d;
  const appDb = new URL(inject('appUrl')).pathname.slice(1);
  if (!TEMP_DB.test(db) || db === 'lsc_dev' || appDb !== db) throw new Error(`STOP: target database "${db}" is not this run's temporary lsc_test_* database`);
  return db;
}

export interface ServerVersion {
  server_version: string;
  server_version_num: string;
  full_version: string;
}

async function readServer(admin: pg.Pool): Promise<ServerVersion> {
  return (await admin.query<ServerVersion>("SELECT current_setting('server_version') AS server_version, current_setting('server_version_num') AS server_version_num, version() AS full_version")).rows[0]!;
}

/** Stops the run unless the target is the temporary database created by global-setup for this run; prints SERVER. */
export async function assertTemporaryDatabase(admin: pg.Pool): Promise<string> {
  const db = await temporaryDatabase(admin);
  report('SERVER', { database: db, server: await measure('SERVER', () => readServer(admin)) });
  return db;
}

const TARGET_MAJOR = 16;

/**
 * The same guard for the R scenarios, which run on PostgreSQL 16 (major version 16, any minor): a server version
 * that cannot be read, or is another major version, stops the run.
 */
export async function assertTargetDatabase(admin: pg.Pool): Promise<string> {
  const db = await temporaryDatabase(admin);
  const server = await readServer(admin);
  report('SERVER', { database: db, server });
  if (Math.floor(Number(server.server_version_num) / 10_000) !== TARGET_MAJOR) {
    throw new Error(`STOP: server_version ${server.server_version} is not PostgreSQL ${TARGET_MAJOR}; the verification condition is not established`);
  }
  return db;
}

export const runTag = (scenario: string) => `conc-${scenario}-${randomBytes(3).toString('hex')}`;

function withAppName(url: string, name: string): string {
  const u = new URL(url);
  u.searchParams.set('application_name', name);
  return u.toString();
}

/** A log sink for createHarness's logDestination. Several Nest apps in one process may share one root logger, so a file's apps should all write here. */
export function logSink(lines: string[]): Writable {
  return new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(...chunk.toString('utf8').split(String.fromCharCode(10)).map((x) => x.trim()).filter(Boolean));
      cb();
    },
  });
}

/** A Nest application whose database connections all carry `application_name = name`. */
export function taggedHarness(name: string, logs?: { level: string; lines: string[] }): Promise<Harness> {
  return createHarness({
    databaseUrl: withAppName(inject('appUrl'), name),
    ...(logs ? { logLevel: logs.level, logDestination: logSink(logs.lines) } : {}),
  });
}

/** The controller session: an admin connection inside an open transaction. Always closed with ROLLBACK. */
export class Session {
  private constructor(
    readonly name: string,
    private readonly client: pg.Client,
  ) {}

  static async open(name: string): Promise<Session> {
    const client = new pg.Client({ connectionString: withAppName(inject('adminUrl'), name) });
    await client.connect();
    await client.query('BEGIN');
    return new Session(name, client);
  }

  query<R extends pg.QueryResultRow = pg.QueryResultRow>(sql: string, params: unknown[] = []) {
    return this.client.query<R>(sql, params);
  }

  async pid(): Promise<number> {
    return (await this.client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
  }

  async rollbackAndClose(): Promise<void> {
    try {
      await this.client.query('ROLLBACK');
    } finally {
      await this.client.end();
    }
  }
}

export interface Backend {
  pid: number;
  app: string;
  state: string | null;
  waitType: string | null;
  wait: string | null;
  blockedBy: number[];
  xactStart: string | null;
  queryStart: string | null;
  query: string;
}

/** Q1: what every backend of this run is doing, and who blocks it. */
export async function activity(admin: pg.Pool, prefix: string): Promise<Backend[]> {
  const r = await admin.query<Backend>(
    `SELECT pid, application_name AS app, state, wait_event_type AS "waitType", wait_event AS wait, pg_blocking_pids(pid) AS "blockedBy", xact_start::text AS "xactStart", query_start::text AS "queryStart", left(query, 200) AS query
       FROM pg_stat_activity WHERE datname = current_database() AND application_name LIKE $1 || '%' ORDER BY application_name, pid`,
    [prefix],
  );
  return r.rows;
}

/** Q2: backends holding or waiting for the per-tenant audit advisory lock (key 'audit:' || tenant_id). */
export async function auditLock(admin: pg.Pool, tenantId: string): Promise<{ pid: number; app: string; granted: boolean }[]> {
  const r = await admin.query<{ pid: number; app: string; granted: boolean }>(
    `WITH k AS (SELECT hashtextextended('audit:' || $1::text, 0) AS v)
     SELECT l.pid, a.application_name AS app, l.granted
       FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid, k
      WHERE l.locktype = 'advisory' AND l.objsubid = 1
        AND l.classid::text::bigint = ((k.v >> 32) & 4294967295) AND l.objid::text::bigint = (k.v & 4294967295)`,
    [tenantId],
  );
  return r.rows;
}

/** A synchronisation point was not reached. */
export class NotReached extends Error {}

/**
 * Waits until `who` (an application_name) has an active backend waiting on a lock held by `byWhom`.
 * On timeout the point is not reached and the scenario fails (no backend is cancelled).
 */
export async function waitBlocked(admin: pg.Pool, prefix: string, who: string, byWhom: string, timeoutMs = 15_000): Promise<{ waiter: Backend; blocker: Backend; snapshot: Backend[] }> {
  const until = Date.now() + timeoutMs;
  let last: Backend[] = [];
  while (Date.now() < until) {
    last = await activity(admin, prefix);
    for (const w of last.filter((b) => b.app === who && b.state === 'active' && b.waitType === 'Lock')) {
      const blocker = last.find((b) => b.app === byWhom && w.blockedBy.includes(b.pid));
      if (blocker) return { waiter: w, blocker, snapshot: last };
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new NotReached(`NOT REACHED: ${who} never waited on ${byWhom}; last activity ${JSON.stringify(last)}`);
}

export interface Outcome<T> {
  name: string;
  ok: boolean;
  value?: T;
  code?: string;
  detail?: string;
  where?: string;
  message?: string;
  ms: number;
}

/** Runs a transaction body and records how it ended, without throwing. */
export function track<T>(name: string, p: () => Promise<T>): Promise<Outcome<T>> {
  const t0 = Date.now();
  return p().then(
    (value) => ({ name, ok: true, value, ms: Date.now() - t0 }),
    (e: unknown) => {
      const err = failureOf(e);
      return { name, ok: false, code: err.code, detail: err.detail, where: err.where, message: err.message, ms: Date.now() - t0 };
    },
  );
}

/** Waits for both outcomes; if they do not settle in time the point is not reached (nothing is cancelled). */
export async function settle<A, B>(admin: pg.Pool, prefix: string, a: Promise<Outcome<A>>, b: Promise<Outcome<B>>, timeoutMs = 20_000): Promise<[Outcome<A>, Outcome<B>]> {
  let timer: NodeJS.Timeout | undefined;
  const watchdog = new Promise<'timeout'>((r) => {
    timer = setTimeout(() => r('timeout'), timeoutMs);
  });
  const both = Promise.all([a, b]);
  const first = await Promise.race([both, watchdog]);
  clearTimeout(timer);
  if (first === 'timeout') {
    throw new NotReached(`NOT REACHED: transactions did not settle in ${timeoutMs} ms; activity ${JSON.stringify(await measure('activity at time-out', () => activity(admin, prefix)))}`);
  }
  return first;
}

/** The caller's real permissions, loaded from its roles (what the auth guard attaches to a request). */
export async function authFor(admin: pg.Pool, tenantId: string, user: TestUser): Promise<AuthContext> {
  const r = await admin.query<{ code: string }>(
    'SELECT DISTINCT rp.permission_code AS code FROM tenant_member_roles mr JOIN role_permissions rp ON rp.tenant_id = mr.tenant_id AND rp.role_id = mr.role_id WHERE mr.membership_id = $1',
    [user.membershipId],
  );
  return {
    userId: user.id,
    tenantId,
    membershipId: user.membershipId,
    scope: 'full',
    permissions: new Set(r.rows.map((x) => x.code)) as AuthContext['permissions'],
    totpEnabled: true,
    actor: { kind: 'user' },
  };
}

export interface AuditChain {
  ok: boolean;
  events: number;
  reason: string | null;
  firstBadSeq: string | null;
  headHash: string | null;
}

/** I-AUDIT: the tenant's hash chain still verifies. A result with no event measures nothing. */
export async function auditChainOk(admin: pg.Pool, tenantId: string): Promise<AuditChain> {
  const r = await admin.query<{ ok: boolean; events_checked: string; first_bad_seq: string | null; reason: string | null; head_hash: string | null }>(
    'SELECT ok, events_checked, first_bad_seq, reason, head_hash FROM audit_verify_chain($1)',
    [tenantId],
  );
  const row = r.rows[0]!;
  return { ok: row.ok, events: Number(row.events_checked), reason: row.reason, firstBadSeq: row.first_bad_seq, headHash: row.head_hash };
}

export async function auditChain(admin: pg.Pool, tenantId: string): Promise<Measured<AuditChain>> {
  const m = await measure('Q-AUDIT', () => auditChainOk(admin, tenantId));
  if (m.measured && m.value.events === 0) return { measured: false, error: { message: 'audit chain has no event for this tenant' } };
  return m;
}

/** The numbers PostgreSQL prints for the tenant's audit advisory lock. */
export async function auditKey(admin: pg.Pool, tenantId: string) {
  const r = await admin.query(
    `SELECT (SELECT oid FROM pg_database WHERE datname = current_database()) AS database_oid,
            ((k.v >> 32) & 4294967295) AS classid, (k.v & 4294967295) AS objid, 1 AS objsubid
       FROM (SELECT hashtextextended('audit:' || $1::text, 0) AS v) k`,
    [tenantId],
  );
  return r.rows[0] as Record<string, unknown>;
}

/** I-STOCK: sellable + reserved of a variant of the tenant. */
export async function stock(admin: pg.Pool, tenantId: string, variantId: string): Promise<{ sellable: number; reserved: number }> {
  const r = await admin.query<{ sellable: number; reserved: string }>(
    `SELECT v.sellable_qty AS sellable,
            coalesce((SELECT sum(r.quantity) FROM stock_reservations r WHERE r.tenant_id = $1 AND r.variant_id = v.id AND r.status = 'RESERVED'), 0)::text AS reserved
       FROM product_variants v WHERE v.tenant_id = $1 AND v.id = $2`,
    [tenantId, variantId],
  );
  return { sellable: r.rows[0]!.sellable, reserved: Number(r.rows[0]!.reserved) };
}

export type Row = Record<string, unknown>;

async function rows(admin: pg.Pool, sql: string, params: unknown[]): Promise<Row[]> {
  return (await admin.query(sql, params)).rows as Row[];
}

/** The business-state and commit-marker readings, each filtered by tenant. */
export const read = {
  comments: (a: pg.Pool, t: string, platformCommentIds: string[]) =>
    rows(a, 'SELECT platform_comment_id, parse_status, order_item_id FROM live_comments WHERE tenant_id = $1 AND platform_comment_id = ANY($2) ORDER BY 1', [t, platformCommentIds]),
  items: (a: pg.Pool, t: string, orderIds: string[]) =>
    rows(a, 'SELECT order_id, id, variant_id, quantity, status, source_comment_id FROM order_items WHERE tenant_id = $1 AND order_id = ANY($2) ORDER BY order_id, id', [t, orderIds]),
  orders: (a: pg.Pool, t: string, orderIds: string[]) => rows(a, 'SELECT id, version, status, notes FROM orders WHERE tenant_id = $1 AND id = ANY($2) ORDER BY id', [t, orderIds]),
  drift: (a: pg.Pool, t: string, versionIds: string[]) =>
    rows(
      a,
      'SELECT i.version_id, i.order_id, i.order_version AS snapshot_version, o.content_version AS live_version FROM order_export_items i JOIN orders o ON o.tenant_id = i.tenant_id AND o.id = i.order_id WHERE i.tenant_id = $1 AND i.version_id = ANY($2) ORDER BY 1, 2',
      [t, versionIds],
    ),
  requests: (a: pg.Pool, t: string, versionIds: string[]) =>
    rows(a, 'SELECT version_id, status, close_reason FROM order_approval_requests WHERE tenant_id = $1 AND version_id = ANY($2) ORDER BY version_id', [t, versionIds]),
  payments: (a: pg.Pool, t: string, orderIds: string[]) =>
    rows(a, 'SELECT id, order_id, status, reconciliation_status, amount::text AS amount FROM payment_transactions WHERE tenant_id = $1 AND order_id = ANY($2) ORDER BY order_id, id', [t, orderIds]),
  recon: (a: pg.Pool, t: string, filenames: string[]) =>
    rows(
      a,
      'SELECT r.filename, i.line_no, i.line_key, i.status, i.order_id, i.transaction_id FROM reconciliation_runs r LEFT JOIN reconciliation_items i ON i.tenant_id = r.tenant_id AND i.run_id = r.id WHERE r.tenant_id = $1 AND r.filename = ANY($2) ORDER BY 1, 2',
      [t, filenames],
    ),
  consolidations: (a: pg.Pool, t: string, livestreamId: string) =>
    rows(a, 'SELECT run_no, trigger, status FROM consolidation_runs WHERE tenant_id = $1 AND livestream_id = $2 ORDER BY run_no', [t, livestreamId]),
  versions: (a: pg.Pool, t: string, batchIds: string[]) =>
    rows(a, 'SELECT batch_id, id, version_no, status FROM order_export_versions WHERE tenant_id = $1 AND batch_id = ANY($2) ORDER BY batch_id, version_no', [t, batchIds]),
  decisions: (a: pg.Pool, t: string, versionIds: string[]) =>
    rows(a, 'SELECT export_version_id, decision, resulting_status FROM approval_decisions WHERE tenant_id = $1 AND export_version_id = ANY($2) ORDER BY export_version_id', [t, versionIds]),
  review: (a: pg.Pool, t: string, commentId: string) => rows(a, 'SELECT id, kind, status FROM review_queue_items WHERE tenant_id = $1 AND comment_id = $2 ORDER BY created_at', [t, commentId]),
  itemsPerComment: (a: pg.Pool, t: string, platformCommentIds: string[]) =>
    rows(
      a,
      'SELECT lc.platform_comment_id, count(oi.id)::text AS n FROM live_comments lc LEFT JOIN order_items oi ON oi.tenant_id = lc.tenant_id AND oi.source_comment_id = lc.id::text WHERE lc.tenant_id = $1 AND lc.platform_comment_id = ANY($2) GROUP BY 1 ORDER BY 1',
      [t, platformCommentIds],
    ),
  count: async (a: pg.Pool, sql: string, params: unknown[]) => Number((await a.query<{ n: string }>(sql, params)).rows[0]!.n),
};

export const isDeadlock = (o: Outcome<unknown>) => !o.ok && o.code === '40P01';

export interface Wait {
  name: string;
  pid: number;
  blockedBy: number[];
  query: string;
}

export interface CycleResult {
  sPid: number;
  firstWait: Wait;
  secondWait: Wait;
  auditKey: Measured<Row>;
  auditBeforeRelease: { pid: number; app: string; granted: boolean }[];
  auditBeforeReleaseError?: Failure;
  outcomes: Outcome<unknown>[];
  /** How the calls returned. A call that returned without error is not evidence of a commit. */
  returnedOk: string[];
  returnedError: string[];
  deadlocks: number;
  deadlockPids: number[];
  otherPids: number[];
}

const waitOf = (name: string, w: { waiter: Backend }): Wait => ({ name, pid: w.waiter.pid, blockedBy: w.waiter.blockedBy, query: w.waiter.query });

/**
 * The shape shared by K4–K6: S holds one lock; `first` runs until it waits on S; `second` runs until it
 * waits on `first`; S rolls back; both settle. Every step is confirmed in pg_stat_activity, never by time.
 * What was observed is printed also when a point is not reached.
 */
export async function runCycle(
  admin: pg.Pool,
  tag: string,
  p: { tenantId: string; lock: (s: Session) => Promise<void>; first: { name: string; run: () => Promise<unknown> }; second: { name: string; run: () => Promise<unknown> } },
): Promise<CycleResult> {
  const key = await measure('Q-AUDITKEY', () => auditKey(admin, p.tenantId));
  const seen: Record<string, unknown> = { tag, auditKey: key };
  const started: Promise<Outcome<unknown>>[] = [];
  const s = await Session.open(`${tag}-S`);
  let open = true;
  try {
    await p.lock(s);
    const sPid = await s.pid();
    seen.sPid = sPid;
    const f = track(p.first.name, p.first.run);
    started.push(f);
    const w1 = waitOf(p.first.name, await waitBlocked(admin, tag, `${tag}-${p.first.name}`, `${tag}-S`));
    seen.firstWait = w1;
    const g = track(p.second.name, p.second.run);
    started.push(g);
    const w2 = waitOf(p.second.name, await waitBlocked(admin, tag, `${tag}-${p.second.name}`, `${tag}-${p.first.name}`));
    seen.secondWait = w2;
    const locks = await measure('auditLock', () => auditLock(admin, p.tenantId));
    seen.auditBeforeRelease = locks;
    await s.rollbackAndClose();
    open = false;
    const outcomes = await settle(admin, tag, f, g);
    const pidOf = (name: string) => (name === w1.name ? w1.pid : w2.pid);
    const dead = outcomes.filter(isDeadlock);
    return {
      sPid,
      firstWait: w1,
      secondWait: w2,
      auditKey: key,
      auditBeforeRelease: locks.measured ? locks.value : [],
      ...(locks.measured ? {} : { auditBeforeReleaseError: locks.error }),
      outcomes,
      returnedOk: outcomes.filter((o) => o.ok).map((o) => o.name),
      returnedError: outcomes.filter((o) => !o.ok).map((o) => o.name),
      deadlocks: dead.length,
      deadlockPids: dead.map((o) => pidOf(o.name)),
      otherPids: outcomes.filter((o) => !isDeadlock(o)).map((o) => pidOf(o.name)),
    };
  } catch (e) {
    if (open) {
      open = false;
      await s.rollbackAndClose().catch(() => undefined);
    }
    const ended = await Promise.race([Promise.all(started), new Promise<'still running'>((r) => setTimeout(r, 20_000, 'still running').unref())]);
    report('NOT REACHED', { ...seen, outcomes: ended, error: failureOf(e) });
    throw e;
  } finally {
    if (open) await s.rollbackAndClose().catch(() => undefined);
  }
}

/** Q-ACT: one backend of one application, by PID. */
export async function backendActivity(admin: pg.Pool, applicationName: string, pid: number): Promise<Row[]> {
  return rows(
    admin,
    `SELECT pid, application_name, state, wait_event_type, wait_event, xact_start::text AS xact_start, query_start::text AS query_start,
            pg_blocking_pids(pid) AS blocked_by, query
       FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1 AND pid = $2`,
    [applicationName, pid],
  );
}

/** Q-POOL: every backend of one exact application name, in one statement of its own. Run once. */
export async function poolActivity(admin: pg.Pool, applicationName: string): Promise<Row[]> {
  return rows(
    admin,
    `SELECT pid, application_name, state, xact_start::text AS xact_start, state_change::text AS state_change, query_start::text AS query_start
       FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1 ORDER BY pid`,
    [applicationName],
  );
}

/**
 * Q-TA1..Q-TA4 and the PGOPTIONS check: where `track_activities` could be set for the application role. Each is
 * read on its own; only whether PGOPTIONS is set is reported, never its value.
 */
export async function trackActivitiesSources(admin: pg.Pool) {
  return {
    taSettings: await measure('Q-TA1', () => rows(admin, "SELECT setting, source, boot_val, reset_val, pending_restart FROM pg_settings WHERE name = 'track_activities'", [])),
    taFiles: await measure('Q-TA2', () => rows(admin, "SELECT sourcefile, sourceline, setting, applied, error FROM pg_file_settings WHERE lower(name) = 'track_activities'", [])),
    taRoleAndDatabase: await measure('Q-TA3', () =>
      rows(
        admin,
        `SELECT setrole, setdatabase, setconfig FROM pg_db_role_setting
          WHERE setrole IN (0::oid, 'lsc_app'::regrole::oid)
            AND setdatabase IN (0::oid, (SELECT oid FROM pg_database WHERE datname = current_database()))`,
        [],
      ),
    ),
    taPrivilege: await measure('Q-TA4', () =>
      rows(admin, "SELECT has_parameter_privilege('lsc_app', 'track_activities', 'SET') AS can_set, (SELECT rolsuper FROM pg_roles WHERE rolname = 'lsc_app') AS is_superuser", []),
    ),
    pgOptionsSet: process.env.PGOPTIONS !== undefined,
  };
}

/** One line of a scenario report, printed so the run log carries the evidence. */
export function report(scenario: string, data: Record<string, unknown>): void {
  console.log(`[${scenario}] ${JSON.stringify(data)}`);
}

/**
 * What a concurrent pair of transactions looked like while it ran (the overlap counts of ROL-21 and STP-07).
 * The database is sampled every few milliseconds while `run` is in flight: `overlapped` is true when two backends were
 * seen in an open transaction at the same instant, `waited` when a backend was seen waiting on a lock. It is a sampled
 * indication, not an exact count from begin to commit: a short transaction can be missed, and any other transaction of
 * the same database in the window is counted too (the callers run nothing else concurrently). `waited` is the stronger
 * of the two, because a lock wait needs two transactions in conflict. It does not classify the run; the caller counts.
 */
export async function sampleOverlap<T>(admin: pg.Pool, run: () => Promise<T>): Promise<{ value: T; overlapped: boolean; waited: boolean; samples: number }> {
  let done = false;
  let overlapped = false;
  let waited = false;
  let samples = 0;
  const sampler = (async () => {
    while (!done) {
      const r = await admin.query<{ open_tx: number; waiting: number }>(
        `SELECT count(*) FILTER (WHERE xact_start IS NOT NULL AND state IN ('active', 'idle in transaction'))::int AS open_tx,
                count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS waiting
           FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'`,
      );
      samples++;
      if (r.rows[0]!.open_tx >= 2) overlapped = true;
      if (r.rows[0]!.waiting >= 1) waited = true;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  })();
  try {
    const value = await run();
    return { value, overlapped, waited, samples };
  } finally {
    done = true;
    await sampler;
  }
}

/** Waits until some backend of the database waits on a lock (a forced case: the second transaction is blocked by the first). */
export async function waitAnyLockWait(admin: pg.Pool, timeoutMs = 15_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const r = await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()");
    if (r.rowCount) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new NotReached('NOT REACHED: no backend ever waited on a lock');
}
