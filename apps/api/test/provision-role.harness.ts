/**
 * Provisioning of the application role and the reset of its password (ADR-018 D3, Proposed; S4.3) against a
 * disposable PostgreSQL 16.16 created and stopped by the provider (D5): the library and the two commands, as an
 * operator runs them. PostgreSQL itself is the judge of the SCRAM verifier: a login with the password is the proof, on a
 * new TCP connection each time, and the path of authentication is shown (the first rule of pg_hba that matches the
 * connection says scram-sha-256).
 *
 * Replaces MIG-04..08 (ensureAppRole, gone): MIG-04 is PRV-H01, MIG-05 is PRV-H03 and PRV-H04, MIG-06 is PRV-H07, MIG-07 is
 * PRV-05 (provision.test.ts) and PRV-H16, and MIG-08 (the password of an existing role is left alone) is PRV-H03.
 *
 * Barrier: provisioning-only. The execution barrier of support/held-barrier.ts is installed and may not trip; the
 * traffic of a migration is not asked for, because no migration is run here. The server log was NOT looked at: whether a
 * server that logs DDL would keep the verifier is not checked. No setting of the server's logging is changed. Only
 * `scram_iterations` is changed on this server (ALTER SYSTEM, ALTER ROLE/DATABASE ... SET), always put back, with the
 * baseline taken first and checked after. Run only with vitest.harness.config.ts.
 */
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startDisposablePostgres, type DisposableServer } from '../../../packages/db/src/disposable';
import { provisionRole, resetRolePassword } from '../../../packages/db/src/provision';
import { scramVerifier, VERIFIER_PATTERN } from '../../../packages/db/src/scram';
import { runCli, silentListener, type ChildRun } from './support/cli';
import { installHeldBarrier, type HeldBarrier } from './support/held-barrier';
import { COMPLIANT_ROLE, loginResult, newPassword, roleSnapshot } from './support/provision';
import { asAdmin, createTestRole, dropTestRoles, loginUrl } from './support/roles';
import { stopAll } from './support/stop-all';

let barrier: HeldBarrier;
let server: DisposableServer;
let adminUrl: string;

/** The maintenance database of this server, as an administrator. */
const maintenance = () => {
  const url = new URL(adminUrl);
  url.pathname = '/postgres';
  return url.toString();
};

beforeAll(async () => {
  barrier = installHeldBarrier();
  server = await startDisposablePostgres();
  await server.createDatabase('lsc_test_prov');
  adminUrl = server.adminUrl('lsc_test_prov');
}, 300_000);

beforeEach(async () => {
  await dropTestRoles(adminUrl); // lsc_app and every lsctest_ role: a test starts on a server with no application role
});

afterEach(() => {
  expect(barrier.tripped(), 'the execution barrier stopped a query').toEqual([]);
});

afterAll(async () => {
  barrier?.uninstall();
  await stopAll([server]);
}, 300_000);

const sql = (text: string) => asAdmin(adminUrl, async (client) => void (await client.query(text)));
const rows = <T extends pg.QueryResultRow>(text: string, values?: unknown[]) => asAdmin(adminUrl, async (client) => (await client.query<T>(text, values)).rows);

async function failure(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await promise;
  } catch (err) {
    return err as Error & { code?: string };
  }
  throw new Error('expected a failure');
}

/** A password getter that says whether it was asked. */
function getter(password: string) {
  const asked: string[] = [];
  return {
    asked,
    getPassword: () => {
      asked.push('asked');
      return password;
    },
  };
}

const create = async (password = newPassword()) => {
  expect(await provisionRole(adminUrl, { getPassword: () => password })).toBe('created');
  return password;
};

// ---- the path of authentication: the first rule of pg_hba that matches this connection

interface HbaRule {
  line_number: number;
  type: string;
  database: string[] | null;
  user_name: string[] | null;
  address: string | null;
  netmask: string | null;
  auth_method: string;
  error: string | null;
}

const ipv4 = (text: string) => text.split('.').reduce((n, part) => n * 256 + Number(part), 0);

/** The rule that PostgreSQL uses for a TCP connection without SSL from 127.0.0.1 to this database as this user; a rule that this cannot judge fails the test. */
function firstRuleFor(rules: HbaRule[], database: string, user: string): HbaRule {
  for (const rule of rules) {
    if (rule.error) throw new Error(`pg_hba line ${rule.line_number} has an error: ${rule.error}`);
    if (rule.type === 'local' || rule.type === 'hostssl' || rule.type === 'hostgssenc') continue; // not a rule for a TCP connection without SSL or GSS
    if (rule.type !== 'host' && rule.type !== 'hostnossl' && rule.type !== 'hostnogssenc') throw new Error(`pg_hba line ${rule.line_number}: type ${rule.type} cannot be judged here`);
    const names = (list: string[] | null, own: string, what: string) => {
      if (!list) throw new Error(`pg_hba line ${rule.line_number}: no ${what}`);
      for (const entry of list) if (['samerole', 'sameuser', 'replication'].includes(entry) || entry.startsWith('+') || entry.startsWith('@')) throw new Error(`pg_hba line ${rule.line_number}: ${what} "${entry}" cannot be judged here`);
      return list.includes('all') || list.includes(own);
    };
    if (!names(rule.database, database, 'database') || !names(rule.user_name, user, 'user')) continue;
    if (rule.address === null) throw new Error(`pg_hba line ${rule.line_number}: no address`);
    if (rule.address === 'all') return rule;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(rule.address)) {
      if (rule.address.includes(':')) continue; // an IPv6 rule is not for a connection to 127.0.0.1
      throw new Error(`pg_hba line ${rule.line_number}: address ${rule.address} cannot be judged here`);
    }
    if (rule.netmask === null || !/^\d+\.\d+\.\d+\.\d+$/.test(rule.netmask)) throw new Error(`pg_hba line ${rule.line_number}: netmask ${String(rule.netmask)} cannot be judged here`);
    const mask = ipv4(rule.netmask);
    if (((ipv4(rule.address) ^ ipv4('127.0.0.1')) & mask) === 0) return rule;
  }
  throw new Error('no rule of pg_hba matches the connection');
}

describe('create, and the proof that PostgreSQL accepts the verifier', () => {
  it('PRV-H01 a server with no lsc_app: created as the policy has it, with no membership at all, and the password logs in; a wrong one does not', async () => {
    expect(await roleSnapshot(adminUrl)).toBeNull();
    const password = await create();
    // The role as the policy has it, and with zero membership rows in either direction: a superuser creator gets no automatic grant (D3.6).
    expect(await roleSnapshot(adminUrl)).toEqual(COMPLIANT_ROLE);
    expect(await rows('SELECT count(*)::int AS n FROM pg_catalog.pg_auth_members m WHERE m.member = \'lsc_app\'::pg_catalog.regrole OR m.roleid = \'lsc_app\'::pg_catalog.regrole')).toEqual([{ n: 0 }]);
    expect(await loginResult(adminUrl, 'lsc_app', password), 'the password').toBe('ok');
    expect(await loginResult(adminUrl, 'lsc_app', `${password}x`), 'a wrong password').toBe('28P01');
    expect(await loginResult(adminUrl, 'lsc_app', newPassword()), 'another password').toBe('28P01');
  });

  it('PRV-H02 the login really goes through SCRAM: TCP from 127.0.0.1, no SSL, the first matching rule of pg_hba is scram-sha-256, no rule has an error, and a wrong password fails', async () => {
    const password = await create();
    const target = new URL(loginUrl(adminUrl, 'lsc_app', password));
    const client = new pg.Client({ connectionString: target.toString() });
    await client.connect();
    let database: string;
    try {
      const [who] = (await client.query<{ addr: string; db: string; usr: string; ssl: boolean; auth_ok: number }>(
        `SELECT inet_server_addr()::text AS addr, current_database()::text AS db, current_user::text AS usr,
                coalesce((SELECT s.ssl FROM pg_catalog.pg_stat_ssl s WHERE s.pid = pg_catalog.pg_backend_pid()), false) AS ssl, 1 AS auth_ok`,
      )).rows;
      expect(who).toMatchObject({ addr: '127.0.0.1/32', usr: 'lsc_app', ssl: false });
      database = who!.db;
    } finally {
      await client.end();
    }
    const rules = await rows<HbaRule>('SELECT line_number, type, database, user_name, address, netmask, auth_method, error FROM pg_catalog.pg_hba_file_rules ORDER BY line_number');
    expect(rules.length).toBeGreaterThan(0);
    expect(rules.filter((rule) => rule.error), 'rules with an error').toEqual([]);
    const rule = firstRuleFor(rules, database, 'lsc_app');
    console.info(`PRV-H02 the first rule of pg_hba for this connection: line ${rule.line_number}, ${rule.type} ${String(rule.database)} ${String(rule.user_name)} ${String(rule.address)}/${String(rule.netmask)} ${rule.auth_method}`);
    expect(rule.auth_method).toBe('scram-sha-256');
    // The negative control on a new connection: under trust or peer a wrong password would be let in.
    expect(await loginResult(adminUrl, 'lsc_app', `${password}-wrong`)).toBe('28P01');
    expect(await loginResult(adminUrl, 'lsc_app', password)).toBe('ok');
  });

  it('PRV-H03 a second provisioning finds the role as the policy has it: unchanged, no password asked for, the password left alone', async () => {
    const password = await create();
    const spy = getter(newPassword());
    expect(await provisionRole(adminUrl, spy)).toBe('unchanged');
    expect(spy.asked).toEqual([]);
    expect(await loginResult(adminUrl, 'lsc_app', password), 'the first password after the second provisioning').toBe('ok');
    expect(await loginResult(adminUrl, 'lsc_app', spy.getPassword()), 'a password that was never given').toBe('28P01');
  });

  it('PRV-H04 a role with wrong attributes: refused without --repair-attributes and left as it is; with it, restated without the password, which keeps working', async () => {
    const password = await create();
    await sql('ALTER ROLE lsc_app INHERIT BYPASSRLS CREATEROLE');
    const bad = await roleSnapshot(adminUrl);
    expect(bad).toMatchObject({ inherit: true, bypass: true, createrole: true });
    const spy = getter(newPassword());
    const refused = await failure(provisionRole(adminUrl, spy));
    expect(refused).toMatchObject({ code: 'ROLE_POLICY' });
    expect(await roleSnapshot(adminUrl)).toEqual(bad);
    expect(spy.asked).toEqual([]);
    expect(await provisionRole(adminUrl, { ...spy, repairAttributes: true })).toBe('repaired');
    expect(spy.asked).toEqual([]);
    expect(await roleSnapshot(adminUrl)).toEqual(COMPLIANT_ROLE);
    expect(await loginResult(adminUrl, 'lsc_app', password), 'the password survived the repair').toBe('ok');
  });

  it('PRV-H05 a membership in either direction is refused with and without --repair-attributes, nothing is changed and nothing is removed', async () => {
    await create();
    await createTestRole(adminUrl, 'lsctest_group');
    await createTestRole(adminUrl, 'lsctest_member');
    for (const grant of ['GRANT lsctest_group TO lsc_app', 'GRANT lsc_app TO lsctest_member']) {
      await sql(grant);
      const before = await roleSnapshot(adminUrl);
      expect(before!.memberOf + before!.members).toBe(1);
      for (const repairAttributes of [false, true]) {
        const spy = getter(newPassword());
        const error = await failure(provisionRole(adminUrl, { ...spy, repairAttributes }));
        expect(error).toMatchObject({ code: 'ROLE_POLICY' });
        expect(spy.asked).toEqual([]);
        expect(await roleSnapshot(adminUrl), 'the membership is still there').toEqual(before);
      }
      await sql(grant.replace('GRANT', 'REVOKE').replace(' TO ', ' FROM '));
    }
    expect(await roleSnapshot(adminUrl)).toEqual(COMPLIANT_ROLE);
  });

  it('PRV-H06 an attribute that is wrong together with a membership is not repaired in part', async () => {
    await create();
    await createTestRole(adminUrl, 'lsctest_group');
    await sql('GRANT lsctest_group TO lsc_app');
    await sql('ALTER ROLE lsc_app INHERIT');
    const before = await roleSnapshot(adminUrl);
    expect(await failure(provisionRole(adminUrl, { getPassword: () => newPassword(), repairAttributes: true }))).toMatchObject({ code: 'ROLE_POLICY' });
    expect(await roleSnapshot(adminUrl)).toEqual(before);
  });
});

describe('reset of the password', () => {
  it('PRV-H07 of a role that meets the policy: the old password stops working, the new one works, and the attributes are not touched', async () => {
    const first = await create();
    const second = newPassword();
    expect(await resetRolePassword(adminUrl, { getPassword: () => second })).toBe('password_reset');
    expect(await loginResult(adminUrl, 'lsc_app', second), 'the new password').toBe('ok');
    expect(await loginResult(adminUrl, 'lsc_app', first), 'the old password').toBe('28P01');
    expect(await roleSnapshot(adminUrl)).toEqual(COMPLIANT_ROLE);
  });

  it('PRV-H08 of a role that does not meet the policy, or of none: refused, the password is not asked for, nothing changes, the old password still works', async () => {
    const first = await create();
    await sql('ALTER ROLE lsc_app INHERIT');
    const bad = await roleSnapshot(adminUrl);
    const spy = getter(newPassword());
    expect(await failure(resetRolePassword(adminUrl, spy))).toMatchObject({ code: 'ROLE_POLICY' });
    expect(spy.asked).toEqual([]);
    expect(await roleSnapshot(adminUrl)).toEqual(bad);
    expect(await loginResult(adminUrl, 'lsc_app', first)).toBe('ok');
    await sql('DROP ROLE lsc_app');
    expect(await failure(resetRolePassword(adminUrl, spy))).toMatchObject({ code: 'ROLE_POLICY' });
    expect(await roleSnapshot(adminUrl), 'a reset makes no role').toBeNull();
    expect(spy.asked).toEqual([]);
  });
});

describe('who provisions, and what else holds', () => {
  it('PRV-H09 a login that is not a superuser (CREATEROLE) is refused, and creates no role, so no automatic grant either', async () => {
    const creatorPassword = newPassword();
    await createTestRole(adminUrl, 'lsctest_creator', 'LOGIN NOSUPERUSER CREATEROLE', creatorPassword);
    const asCreator = loginUrl(adminUrl, 'lsctest_creator', creatorPassword);
    const spy = getter(newPassword());
    expect(await failure(provisionRole(asCreator, spy))).toMatchObject({ code: 'NOT_SUPERUSER' });
    expect(await failure(resetRolePassword(asCreator, spy))).toMatchObject({ code: 'NOT_SUPERUSER' });
    expect(spy.asked).toEqual([]);
    expect(await roleSnapshot(adminUrl)).toBeNull();
  });

  it('PRV-H10 the provisioning lock (1280525056, 2) on the maintenance database: held by another session, provisioning is refused at once; the migration lock (…, 1) does not stop it', async () => {
    const holder = new pg.Client({ connectionString: maintenance() });
    await holder.connect();
    try {
      await holder.query('SELECT pg_advisory_lock(1280525056, 2)');
      const started = Date.now();
      const spy = getter(newPassword());
      expect(await failure(provisionRole(adminUrl, spy))).toMatchObject({ code: 'LOCKED' });
      expect(await failure(resetRolePassword(adminUrl, spy))).toMatchObject({ code: 'LOCKED' });
      expect(Date.now() - started, 'refused at once, not after waiting').toBeLessThan(10_000);
      expect(await roleSnapshot(adminUrl)).toBeNull();
      await holder.query('SELECT pg_advisory_unlock(1280525056, 2)');
      await holder.query('SELECT pg_advisory_lock(1280525056, 1)'); // the lock of a migration run on the same database
      expect(await provisionRole(adminUrl, { getPassword: () => newPassword() })).toBe('created');
    } finally {
      await holder.end();
    }
  });

  it('PRV-H11 two provisioning runs at once: one creates the role, the other is refused or finds it; never two roles and never an error of the server', async () => {
    const passwords = [newPassword(), newPassword()];
    const results = await Promise.allSettled(passwords.map((password) => provisionRole(adminUrl, { getPassword: () => password })));
    const outcomes = results.map((r) => (r.status === 'fulfilled' ? r.value : (r.reason as { code?: string }).code));
    console.info(`PRV-H11 outcomes: ${JSON.stringify(outcomes)}`);
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
    expect(outcomes.filter((o) => o !== 'created').every((o) => o === 'unchanged' || o === 'LOCKED')).toBe(true);
    expect(await roleSnapshot(adminUrl)).toEqual(COMPLIANT_ROLE);
  });
});

describe('scram_iterations', () => {
  const DEFAULT_ITERATIONS = '4096';
  const settingSql = `SELECT setting, source, context, sourcefile FROM pg_catalog.pg_settings WHERE name = 'scram_iterations'`;

  /** What this server has about scram_iterations: the value, its source, and every place it is set outside the default. */
  const baseline = async () => {
    const [setting] = await rows<{ setting: string; source: string; context: string; sourcefile: string | null }>(settingSql);
    const perRole = (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM pg_catalog.pg_db_role_setting WHERE setconfig::text LIKE '%scram_iterations%'`))[0]!.n;
    const inFiles = (await rows<{ n: number }>(`SELECT count(*)::int AS n FROM pg_catalog.pg_file_settings WHERE name = 'scram_iterations'`))[0]!.n;
    return { setting, perRole, inFiles };
  };

  /** The same, as a new connection to the maintenance database (where provisioning connects) sees it: the only way to see the source of a setting made for new sessions. */
  const seenByNewConnection = async () => {
    const client = new pg.Client({ connectionString: maintenance() });
    await client.connect();
    try {
      return (await client.query<{ setting: string; source: string }>(settingSql)).rows[0]!;
    } finally {
      await client.end();
    }
  };

  it('PRV-H12 the baseline: the default, no setting of it for any role, database or file', async () => {
    const before = await baseline();
    console.info(`PRV-H12 baseline: ${JSON.stringify(before)}`);
    expect(before.setting).toMatchObject({ setting: DEFAULT_ITERATIONS, source: 'default' });
    expect(before.perRole).toBe(0);
    expect(before.inFiles).toBe(0);
  });

  const ways: [string, string, string][] = [
    ['the connection (the options of the URL)', '', ''],
    ['the login role', 'ALTER ROLE postgres SET scram_iterations = 5000', 'ALTER ROLE postgres RESET scram_iterations'],
    ['the maintenance database', 'ALTER DATABASE postgres SET scram_iterations = 5000', 'ALTER DATABASE postgres RESET scram_iterations'],
    ['the login role in the maintenance database', 'ALTER ROLE postgres IN DATABASE postgres SET scram_iterations = 5000', 'ALTER ROLE postgres IN DATABASE postgres RESET scram_iterations'],
    ['every role (ALTER ROLE ALL)', 'ALTER ROLE ALL SET scram_iterations = 5000', 'ALTER ROLE ALL RESET scram_iterations'],
  ];

  it.each(ways)('PRV-H13 a value set by %s is not the configuration of the server: refused before the password is asked for, nothing created', async (_label, set, reset) => {
    const before = await baseline();
    const url = _label.startsWith('the connection') ? `${adminUrl}${adminUrl.includes('?') ? '&' : '?'}options=${encodeURIComponent('-c scram_iterations=5000')}` : adminUrl;
    if (set) await sql(set);
    try {
      const seen = set ? await seenByNewConnection() : undefined;
      if (seen) console.info(`PRV-H13 ${_label}: a new connection sees scram_iterations = ${seen.setting}, source "${seen.source}"`);
      const spy = getter(newPassword());
      const error = await failure(provisionRole(url, spy));
      expect(error).toMatchObject({ code: 'SCRAM_SETTING' });
      if (seen) expect(error.message).toContain(`"${seen.source}"`);
      expect(spy.asked).toEqual([]);
      expect(await roleSnapshot(adminUrl)).toBeNull();
    } finally {
      if (reset) await sql(reset);
      expect(await baseline(), `scram_iterations as it was before "${_label}"`).toEqual(before);
    }
    // With the setting gone, the same provisioning goes through.
    expect(await provisionRole(url === adminUrl ? url : adminUrl, { getPassword: () => newPassword() })).toBe('created');
  });

  it('PRV-H14 ALTER SYSTEM: the configuration file is the configuration of the server: its value is used, the login works, and a value above 100,000 is refused; put back and checked', async () => {
    const before = await baseline();
    const wait = async (value: string) => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if ((await seenByNewConnection()).setting === value) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`scram_iterations did not become ${value}`);
    };
    try {
      await sql('ALTER SYSTEM SET scram_iterations = 10000');
      await sql('SELECT pg_catalog.pg_reload_conf()');
      await wait('10000');
      const seen = await seenByNewConnection();
      console.info(`PRV-H14 after ALTER SYSTEM: scram_iterations = ${seen.setting}, source "${seen.source}"`);
      expect(seen.source).toBe('configuration file');
      const password = await create();
      expect(await loginResult(adminUrl, 'lsc_app', password), 'a verifier with the 10000 iterations of the server').toBe('ok');
      await dropTestRoles(adminUrl);

      await sql('ALTER SYSTEM SET scram_iterations = 100001');
      await sql('SELECT pg_catalog.pg_reload_conf()');
      await wait('100001');
      const spy = getter(newPassword());
      const refused = await failure(provisionRole(adminUrl, spy));
      expect(refused).toMatchObject({ code: 'SCRAM_SETTING' });
      expect(refused.message).toContain('at most 100000');
      expect(spy.asked).toEqual([]);
      expect(await roleSnapshot(adminUrl)).toBeNull();
    } finally {
      await sql('ALTER SYSTEM RESET scram_iterations');
      await sql('SELECT pg_catalog.pg_reload_conf()');
      await wait(DEFAULT_ITERATIONS);
    }
    const after = await baseline();
    expect(after, 'scram_iterations is as it was before ALTER SYSTEM').toEqual(before);
    expect(await provisionRole(adminUrl, { getPassword: () => newPassword() })).toBe('created');
  });

  it('PRV-H15 the limit of the client: a verifier of 100,000 iterations logs in with the default pg, one of 100,001 does not (and what the derivation costs)', async () => {
    const timings: Record<string, number> = {};
    const make = async (iterations: number) => {
      const password = newPassword();
      const started = performance.now();
      const verifier = await scramVerifier(password, iterations);
      timings[String(iterations)] = Math.round(performance.now() - started);
      return { password, verifier };
    };
    // The verifier of 100,001 iterations is derived here by hand, with that count: scramVerifier refuses more than the cap.
    const { pbkdf2Sync, createHash, createHmac, randomBytes } = await import('node:crypto');
    const over = newPassword();
    const salt = randomBytes(16);
    const salted = pbkdf2Sync(over, salt, 100001, 32, 'sha256');
    const overVerifier = `SCRAM-SHA-256$100001:${salt.toString('base64')}$${createHash('sha256').update(createHmac('sha256', salted).update('Client Key').digest()).digest().toString('base64')}:${createHmac('sha256', salted).update('Server Key').digest().toString('base64')}`;
    const low = await make(4096);
    const edge = await make(100000);
    console.info(`PRV-H15 derivation time, ms: ${JSON.stringify(timings)}`);
    expect(VERIFIER_PATTERN.test(edge.verifier)).toBe(true);
    await sql(`CREATE ROLE lsctest_s4096 LOGIN PASSWORD '${low.verifier}'`);
    await sql(`CREATE ROLE lsctest_s100000 LOGIN PASSWORD '${edge.verifier}'`);
    await sql(`CREATE ROLE lsctest_s100001 LOGIN PASSWORD '${overVerifier}'`);
    expect(await loginResult(adminUrl, 'lsctest_s4096', low.password)).toBe('ok');
    expect(await loginResult(adminUrl, 'lsctest_s100000', edge.password), 'the limit itself').toBe('ok');
    const refused = await loginResult(adminUrl, 'lsctest_s100001', over);
    expect(refused, 'one iteration above the default limit of the client').toMatch(/exceeds scramMaxIterations/);
  }, 300_000);
});

// ---- the commands, as an operator runs them

describe('db:provision-role and db:reset-app-password', () => {
  const barrierOf = (run: ChildRun) => {
    expect(run.timedOut, run.output).toBe(false);
    expect(run.report, `no barrier report; the child printed: ${run.output}`).toMatchObject({ installed: true, armed: true, tripped: [] });
  };
  const noSecret = (run: ChildRun, ...secrets: string[]) => {
    for (const secret of secrets) expect(run.output).not.toContain(secret);
    expect(run.output).not.toMatch(VERIFIER_PATTERN);
  };
  const env = (extra: Record<string, string | undefined> = {}) => ({ DATABASE_ADMIN_URL: adminUrl, ...extra });

  it('PRV-H16 db:provision-role: a missing role needs APP_DB_PASSWORD, and says so before anything is written; a short one is refused; a good one creates the role and is printed nowhere', async () => {
    const none = await runCli('provision-role', [], env());
    barrierOf(none);
    expect(none.code, none.output).toBe(1);
    expect(none.stderr).toContain('APP_DB_PASSWORD must be set to create the role');
    expect(await roleSnapshot(adminUrl)).toBeNull();

    const marker = `short-${Math.random().toString(16).slice(2)}`;
    const short = await runCli('provision-role', [], env({ APP_DB_PASSWORD: marker.slice(0, 8) }));
    barrierOf(short);
    expect(short.code, short.output).toBe(1);
    noSecret(short, marker.slice(0, 8));
    expect(await roleSnapshot(adminUrl)).toBeNull();

    const password = newPassword();
    const made = await runCli('provision-role', [], env({ APP_DB_PASSWORD: password }));
    barrierOf(made);
    expect(made.code, made.output).toBe(0);
    expect(made.stdout).toContain('lsc_app was created');
    noSecret(made, password);
    expect(await roleSnapshot(adminUrl)).toEqual(COMPLIANT_ROLE);
    expect(await loginResult(adminUrl, 'lsc_app', password)).toBe('ok');
  }, 300_000);

  it('PRV-H17 db:provision-role on a role that meets the policy needs no password: exit 0, nothing changed; and attributes are repaired only with the flag, also without a password', async () => {
    const password = await create();
    const again = await runCli('provision-role', [], env());
    barrierOf(again);
    expect(again.code, again.output).toBe(0);
    expect(again.stdout).toContain('already meets the role policy');
    expect(await loginResult(adminUrl, 'lsc_app', password)).toBe('ok');

    await sql('ALTER ROLE lsc_app INHERIT');
    const refused = await runCli('provision-role', [], env());
    expect(refused.code, refused.output).toBe(3);
    expect(refused.stderr).toContain('provisioning refused: ROLE_POLICY');
    expect(refused.stderr).toContain('db:provision-role --repair-attributes');
    expect((await roleSnapshot(adminUrl))!.inherit).toBe(true);
    const repaired = await runCli('provision-role', ['--repair-attributes'], env());
    barrierOf(repaired);
    expect(repaired.code, repaired.output).toBe(0);
    expect(repaired.stdout).toContain('attributes of lsc_app were restated');
    expect(await roleSnapshot(adminUrl)).toEqual(COMPLIANT_ROLE);
    expect(await loginResult(adminUrl, 'lsc_app', password)).toBe('ok');
  }, 300_000);

  it('PRV-H18 db:provision-role: a wrong argument ends with 2 before anything is read or connected, and the value is not printed; a missing URL is 1; a login that is not a superuser is 3', async () => {
    const listener = await silentListener();
    try {
      const marker = `marker-${Math.random().toString(16).slice(2)}`;
      const url = `postgres://u:${marker}@127.0.0.1:${listener.port}/db`;
      for (const args of [[url], ['--repair-attributes', '--repair-attributes'], ['--nope']]) {
        const run = await runCli('provision-role', args, { DATABASE_ADMIN_URL: url, APP_DB_PASSWORD: marker });
        barrierOf(run);
        expect(run.code, run.output).toBe(2);
        noSecret(run, marker);
      }
      await listener.settle();
      expect([listener.connections(), listener.bytes()], 'no connection was made').toEqual([0, 0]);
    } finally {
      await listener.stop();
    }
    const unset = await runCli('provision-role', [], { DATABASE_ADMIN_URL: undefined });
    expect(unset.code).toBe(1);
    expect(unset.stderr).toContain('DATABASE_ADMIN_URL must be set');

    const creatorPassword = newPassword();
    await createTestRole(adminUrl, 'lsctest_creator', 'LOGIN NOSUPERUSER CREATEROLE', creatorPassword);
    const notSuper = await runCli('provision-role', [], { DATABASE_ADMIN_URL: loginUrl(adminUrl, 'lsctest_creator', creatorPassword), APP_DB_PASSWORD: newPassword() });
    barrierOf(notSuper);
    expect(notSuper.code, notSuper.output).toBe(3);
    expect(notSuper.stderr).toContain('NOT_SUPERUSER');
    expect(await roleSnapshot(adminUrl)).toBeNull();
  }, 300_000);

  it('PRV-H19 db:reset-app-password: only the password, of a role that meets the policy; the new one works, the old one does not, and it is printed nowhere', async () => {
    const first = await create();
    const second = newPassword();
    const run = await runCli('reset-app-password', [], env({ APP_DB_PASSWORD: second }));
    barrierOf(run);
    expect(run.code, run.output).toBe(0);
    expect(run.stdout).toContain('lsc_app password set');
    noSecret(run, first, second);
    expect(await loginResult(adminUrl, 'lsc_app', second)).toBe('ok');
    expect(await loginResult(adminUrl, 'lsc_app', first)).toBe('28P01');
    expect(await roleSnapshot(adminUrl)).toEqual(COMPLIANT_ROLE);

    const noPassword = await runCli('reset-app-password', [], env());
    expect(noPassword.code, noPassword.output).toBe(1);
    expect(noPassword.stderr).toContain('APP_DB_PASSWORD must be set');
    expect(await loginResult(adminUrl, 'lsc_app', second), 'the password after a reset without one').toBe('ok');

    await sql('ALTER ROLE lsc_app INHERIT');
    const refused = await runCli('reset-app-password', [], env({ APP_DB_PASSWORD: newPassword() }));
    expect(refused.code, refused.output).toBe(3);
    expect(refused.stderr).toContain('password reset refused: ROLE_POLICY');
    expect(await loginResult(adminUrl, 'lsc_app', second), 'the password of a role that does not meet the policy').toBe('ok');
    expect((await roleSnapshot(adminUrl))!.inherit, 'the reset did not repair').toBe(true);

    const bad = await runCli('reset-app-password', ['--repair-attributes'], env({ APP_DB_PASSWORD: newPassword() }));
    expect(bad.code, bad.output).toBe(2);
  }, 300_000);
});
