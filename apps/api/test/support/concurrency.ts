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
 *  - polling of pg_stat_activity / pg_blocking_pids instead of sleeps, and a watchdog that ends the
 *    scenario as INCONCLUSIVE. The watchdog cancels nothing: S rolls back in `finally`, which frees the waiters.
 * Nothing here changes PostgreSQL configuration, installs extensions, cancels or terminates backends.
 */

const TEMP_DB = /^lsc_test_\d+_[0-9a-f]{6}$/;

/** Stops the run unless the target is the temporary database created by global-setup for this run. */
export async function assertTemporaryDatabase(admin: pg.Pool): Promise<string> {
  if (process.env.TEST_DATABASE_ADMIN_URL) throw new Error('STOP: TEST_DATABASE_ADMIN_URL is set; these probes run only on the harness embedded PostgreSQL');
  const db = (await admin.query<{ d: string }>('SELECT current_database() AS d')).rows[0]!.d;
  const appDb = new URL(inject('appUrl')).pathname.slice(1);
  if (!TEMP_DB.test(db) || db === 'lsc_dev' || appDb !== db) throw new Error(`STOP: target database "${db}" is not this run's temporary lsc_test_* database`);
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
  query: string;
}

/** Q1: what every backend of this run is doing, and who blocks it. */
export async function activity(admin: pg.Pool, prefix: string): Promise<Backend[]> {
  const r = await admin.query<Backend>(
    `SELECT pid, application_name AS app, state, wait_event_type AS "waitType", wait_event AS wait, pg_blocking_pids(pid) AS "blockedBy", left(query, 200) AS query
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

export class Inconclusive extends Error {}

/**
 * Waits until `who` (an application_name) has an active backend waiting on a lock held by `byWhom`.
 * On timeout the scenario is INCONCLUSIVE (no backend is cancelled).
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
  throw new Inconclusive(`INCONCLUSIVE: ${who} never waited on ${byWhom}; last activity ${JSON.stringify(last)}`);
}

export interface Outcome<T> {
  name: string;
  ok: boolean;
  value?: T;
  code?: string;
  detail?: string;
  message?: string;
  ms: number;
}

/** Runs a transaction body and records how it ended, without throwing. */
export function track<T>(name: string, p: () => Promise<T>): Promise<Outcome<T>> {
  const t0 = Date.now();
  return p().then(
    (value) => ({ name, ok: true, value, ms: Date.now() - t0 }),
    (e: unknown) => {
      const err = e as { code?: string; detail?: string; message?: string };
      return { name, ok: false, code: err.code, detail: err.detail, message: err.message?.slice(0, 300), ms: Date.now() - t0 };
    },
  );
}

/** Waits for both outcomes; if they do not settle in time the scenario is INCONCLUSIVE (nothing is cancelled). */
export async function settle<A, B>(admin: pg.Pool, prefix: string, a: Promise<Outcome<A>>, b: Promise<Outcome<B>>, timeoutMs = 20_000): Promise<[Outcome<A>, Outcome<B>]> {
  let timer: NodeJS.Timeout | undefined;
  const watchdog = new Promise<'timeout'>((r) => {
    timer = setTimeout(() => r('timeout'), timeoutMs);
  });
  const both = Promise.all([a, b]);
  const first = await Promise.race([both, watchdog]);
  clearTimeout(timer);
  if (first === 'timeout') {
    throw new Inconclusive(`INCONCLUSIVE: transactions did not settle in ${timeoutMs} ms; activity ${JSON.stringify(await activity(admin, prefix))}`);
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

/** I-AUDIT: the tenant's hash chain still verifies. */
export async function auditChainOk(admin: pg.Pool, tenantId: string): Promise<{ ok: boolean; events: number; reason: string | null }> {
  const r = await admin.query<{ ok: boolean; events_checked: string; reason: string | null }>('SELECT ok, events_checked, reason FROM audit_verify_chain($1)', [tenantId]);
  return { ok: r.rows[0]!.ok, events: Number(r.rows[0]!.events_checked), reason: r.rows[0]!.reason };
}

/** I-KHO: sellable + reserved per variant. */
export async function stock(admin: pg.Pool, variantId: string): Promise<{ sellable: number; reserved: number }> {
  const r = await admin.query<{ sellable: number; reserved: string }>(
    "SELECT v.sellable_qty AS sellable, coalesce((SELECT sum(quantity) FROM stock_reservations r WHERE r.variant_id = v.id AND r.status = 'RESERVED'), 0)::text AS reserved FROM product_variants v WHERE v.id = $1",
    [variantId],
  );
  return { sellable: r.rows[0]!.sellable, reserved: Number(r.rows[0]!.reserved) };
}

export const isDeadlock = (o: Outcome<unknown>) => !o.ok && o.code === '40P01';

export interface CycleResult {
  sPid: number;
  firstWait: { pid: number; blockedBy: number[]; query: string };
  secondWait: { pid: number; blockedBy: number[]; query: string };
  auditBeforeRelease: { pid: number; app: string; granted: boolean }[];
  outcomes: Outcome<unknown>[];
  committed: string[];
  rolledBack: string[];
  verdict: 'R REPRODUCED (one 40P01, the other committed)' | 'INCONCLUSIVE';
}

/**
 * The shape shared by K4–K6: S holds one lock; `first` runs until it waits on S; `second` runs until it
 * waits on `first`; S rolls back; both settle. Every step is confirmed in pg_stat_activity, never by time.
 */
export async function runCycle(
  admin: pg.Pool,
  tag: string,
  p: { tenantId: string; lock: (s: Session) => Promise<void>; first: { name: string; run: () => Promise<unknown> }; second: { name: string; run: () => Promise<unknown> } },
): Promise<CycleResult> {
  const s = await Session.open(`${tag}-S`);
  let open = true;
  try {
    await p.lock(s);
    const sPid = await s.pid();
    const f = track(p.first.name, p.first.run);
    const w1 = await waitBlocked(admin, tag, `${tag}-${p.first.name}`, `${tag}-S`);
    const g = track(p.second.name, p.second.run);
    const w2 = await waitBlocked(admin, tag, `${tag}-${p.second.name}`, `${tag}-${p.first.name}`);
    const auditBeforeRelease = await auditLock(admin, p.tenantId);
    await s.rollbackAndClose();
    open = false;
    const outcomes = await settle(admin, tag, f, g);
    const dead = outcomes.filter(isDeadlock);
    const ok = outcomes.filter((o) => o.ok);
    return {
      sPid,
      firstWait: { pid: w1.waiter.pid, blockedBy: w1.waiter.blockedBy, query: w1.waiter.query },
      secondWait: { pid: w2.waiter.pid, blockedBy: w2.waiter.blockedBy, query: w2.waiter.query },
      auditBeforeRelease,
      outcomes,
      committed: ok.map((o) => o.name),
      rolledBack: outcomes.filter((o) => !o.ok).map((o) => o.name),
      verdict: dead.length === 1 && ok.length === 1 ? 'R REPRODUCED (one 40P01, the other committed)' : 'INCONCLUSIVE',
    };
  } finally {
    if (open) await s.rollbackAndClose().catch(() => undefined);
  }
}

/** One line of a scenario report, printed so the run log carries the evidence. */
export function report(scenario: string, data: Record<string, unknown>): void {
  console.log(`[${scenario}] ${JSON.stringify(data)}`);
}
