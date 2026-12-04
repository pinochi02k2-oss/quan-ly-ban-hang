/**
 * The reader of the role catalog (ADR-018 D3, Proposed; S4.2A) against a disposable PostgreSQL 16.16 created and
 * stopped by the provider (D5): the same statement, read by three identities that see the same cluster, and what a
 * real server answers for each state of the role. The only server is the disposable one and the only database is a new
 * `lsc_test_*` database on it. No migration, no migration runner and no SQL of any migration is sent; the execution
 * barrier of support/held-barrier.ts is in place all the same. Run only with vitest.harness.config.ts.
 *
 * It does not change what migrate() and status() do: they still use administrative URLs and are not touched.
 */
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startDisposablePostgres, type DisposableServer } from '../../../packages/db/src/disposable';
import { inspectRoleCatalog, ROLE_CATALOG_SQL } from '../../../packages/db/src/role-catalog';
import type { RolePolicyResult } from '../../../packages/db/src/role-policy';
import { installHeldBarrier, type HeldBarrier } from './support/held-barrier';
import {
  addMembersOfPolicyRole,
  asAdmin,
  createPolicyRole,
  createTestRole,
  dropTestRoles,
  grantMembership,
  grantPlain,
  loginUrl,
  randomPassword,
  whoAmI,
} from './support/roles';
import { stopAll } from './support/stop-all';

let barrier: HeldBarrier;
let server: DisposableServer;
let adminUrl: string;

const APP_PASSWORD = randomPassword();
const CREATOR_PASSWORD = randomPassword();
const CREATOR = 'lsctest_creator';

/** Whether the three identities were shown to read the same: nothing after that is worth running if they were not. */
let proven = false;

beforeAll(async () => {
  barrier = installHeldBarrier();
  server = await startDisposablePostgres();
  await server.createDatabase('lsc_test_rolecat');
  adminUrl = server.adminUrl('lsc_test_rolecat');
}, 300_000);

afterEach(() => {
  expect(barrier.tripped(), 'the execution barrier stopped a query').toEqual([]);
});

afterAll(async () => {
  barrier?.uninstall();
  await stopAll([server]);
}, 300_000);

async function asLogin<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

const codes = (result: RolePolicyResult) => result.problems.map((p) => p.code);

/** What the statement answers, as a connection under this URL gets it, and what the reader makes of it. */
async function readAs(url: string) {
  return asLogin(url, async (client) => {
    const who = await whoAmI(client);
    // As migrate() and status() will call it: inside a transaction that the caller has opened. The reader makes a
    // savepoint, which exists only in a transaction block (outside one it says so: RC-13).
    await client.query('BEGIN TRANSACTION READ ONLY');
    try {
      const raw = await client.query<Record<string, unknown>>(ROLE_CATALOG_SQL, ['lsc_app']);
      const result = await inspectRoleCatalog(client);
      return { who, rows: raw.rows, result };
    } finally {
      await client.query('ROLLBACK');
    }
  });
}

/** `lsc_app` as the policy has it, the creator login, and a state with a membership in each direction, every combination of options, and 1,100 more. */
async function buildFullState(): Promise<{ combinations: number; bulk: number }> {
  await dropTestRoles(adminUrl);
  await createPolicyRole(adminUrl, { password: APP_PASSWORD });
  await createTestRole(adminUrl, CREATOR, 'LOGIN NOSUPERUSER CREATEROLE', CREATOR_PASSWORD);
  await createTestRole(adminUrl, 'lsctest_group_a');
  await grantPlain(adminUrl, 'lsctest_group_a', 'lsc_app'); // lsc_app is a member of it
  let combinations = 0;
  for (const admin of [true, false]) {
    for (const inherit of [true, false]) {
      for (const set of [true, false]) {
        const name = `lsctest_opt_${admin ? 'a' : 'n'}${inherit ? 'i' : 'n'}${set ? 's' : 'n'}`;
        await createTestRole(adminUrl, name);
        await grantMembership(adminUrl, 'lsc_app', name, { admin, inherit, set }); // it is a member of lsc_app
        combinations += 1;
      }
    }
  }
  await addMembersOfPolicyRole(adminUrl, 'lsctest_bulk_', 1100);
  return { combinations, bulk: 1100 };
}

describe('three identities read the same catalog (visibility proof)', () => {
  it('RC-01 the superuser, a non-superuser with CREATEROLE and lsc_app itself get exactly the same rows, and the same judgement', async () => {
    const { combinations, bulk } = await buildFullState();
    const identities = [
      { label: 'superuser postgres', url: adminUrl, user: 'postgres', superuser: true, createRole: true },
      { label: 'non-superuser with CREATEROLE', url: loginUrl(adminUrl, CREATOR, CREATOR_PASSWORD), user: CREATOR, superuser: false, createRole: true },
      { label: 'lsc_app', url: loginUrl(adminUrl, 'lsc_app', APP_PASSWORD), user: 'lsc_app', superuser: false, createRole: false },
    ];
    const reads = [];
    for (const identity of identities) {
      const read = await readAs(identity.url).catch((error: unknown) => {
        throw new Error(`STOP: ${identity.label} could not read the catalog: ${(error as Error).message}`);
      });
      expect(read.who, identity.label).toEqual({ user: identity.user, superuser: identity.superuser, createRole: identity.createRole });
      reads.push({ identity, ...read });
    }

    const [first, ...others] = reads;
    expect(first!.rows).toHaveLength(1);
    const row = first!.rows[0]!;
    const memberships = row['memberships'] as unknown[];
    // The state that was built: one membership of lsc_app, the eight option combinations, and the bulk.
    expect(memberships).toHaveLength(1 + combinations + bulk);
    expect(row['server_version_num']).toBe('160016');
    for (const other of others) {
      // Every returned fact, normalised the same way (JSON text of the whole answer), and the judgement made from it.
      expect(JSON.stringify(other.rows), `${other.identity.label} against ${first!.identity.label}`).toBe(JSON.stringify(first!.rows));
      expect(other.result, other.identity.label).toEqual(first!.result);
    }
    expect(first!.result.status, `the reader's own words: ${JSON.stringify(first!.result.problems.slice(0, 3))}`).toBe('violations');
    expect(first!.result.summary).toMatchObject({ memberOf: 1, hasMembers: combinations + bulk });
    console.info(
      `RC-01 identities: ${reads.map((r) => `${r.identity.user} (superuser ${r.who.superuser}, createrole ${r.who.createRole})`).join(', ')}; ` +
        `rows: ${memberships.length}; every fact equal across the three; summary ${JSON.stringify(first!.result.summary)}`,
    );
    proven = true;
  }, 300_000);
});

describe('what a real server answers for each state of the role', () => {
  const guard = () => {
    if (!proven) throw new Error('STOP: the three identities were not shown to read the same catalog, so nothing else is run');
  };

  it('RC-02 no role: ROLE_MISSING, from a read that worked', async () => {
    guard();
    await dropTestRoles(adminUrl);
    const { rows, result } = await readAs(adminUrl);
    expect(rows[0]).toMatchObject({ role: null, memberships: [], server_version_num: '160016' });
    expect(result.status).toBe('violations');
    expect(codes(result)).toEqual(['ROLE_MISSING']);
  });

  it('RC-03 the role as the policy has it: compliant', async () => {
    guard();
    await dropTestRoles(adminUrl);
    await createPolicyRole(adminUrl);
    expect((await readAs(adminUrl)).result).toMatchObject({ status: 'compliant', problems: [] });
  });

  it.each([
    ['NOLOGIN', { login: false }, 'LOGIN'],
    ['SUPERUSER', { superuser: true }, 'SUPERUSER'],
    ['BYPASSRLS', { bypassRls: true }, 'BYPASSRLS'],
    ['CREATEDB', { createDb: true }, 'CREATEDB'],
    ['CREATEROLE', { createRole: true }, 'CREATEROLE'],
    ['REPLICATION', { replication: true }, 'REPLICATION'],
  ] as const)('RC-04 only %s wrong: exactly one ATTRIBUTE_WRONG, for %s', async (_label, options, attribute) => {
    guard();
    await dropTestRoles(adminUrl);
    await createPolicyRole(adminUrl, options);
    const { result } = await readAs(adminUrl);
    expect(codes(result)).toEqual(['ATTRIBUTE_WRONG']);
    expect(result.problems[0]?.attribute).toBe(attribute);
  });

  it('RC-05 INHERIT, which is what CREATE ROLE gives when nothing is said (and what the runner of today creates)', async () => {
    guard();
    await dropTestRoles(adminUrl);
    await createPolicyRole(adminUrl, { inherit: true });
    const { result } = await readAs(adminUrl);
    expect(codes(result)).toEqual(['INHERIT']);
  });

  it('RC-06 a membership in each direction, with the options that were granted', async () => {
    guard();
    await dropTestRoles(adminUrl);
    await createPolicyRole(adminUrl);
    await createTestRole(adminUrl, 'lsctest_up');
    await createTestRole(adminUrl, 'lsctest_down');
    await grantMembership(adminUrl, 'lsctest_up', 'lsc_app', { admin: false, inherit: false, set: true }); // lsc_app is a member of lsctest_up
    await grantMembership(adminUrl, 'lsc_app', 'lsctest_down', { admin: true, inherit: false, set: false }); // lsctest_down is a member of lsc_app
    const { result } = await readAs(adminUrl);
    expect(codes(result)).toEqual(['MEMBER_OF', 'HAS_MEMBERS']);
    expect(result.problems[0]?.membership).toMatchObject({ role: 'lsctest_up', member: 'lsc_app', grantor: 'postgres', adminOption: false, inheritOption: false, setOption: true });
    expect(result.problems[1]?.membership).toMatchObject({ role: 'lsc_app', member: 'lsctest_down', grantor: 'postgres', adminOption: true, inheritOption: false, setOption: false });
    expect(result.problems[1]?.membership?.automaticGrantShape).toBe(true); // ADMIN TRUE, INHERIT FALSE, SET FALSE: the shape of the automatic grant, here made by hand
    expect(result.problems[0]?.membership?.automaticGrantShape).toBe(false);
  });

  it('RC-07 all eight combinations of the options come back as they were granted', async () => {
    guard();
    await dropTestRoles(adminUrl);
    await createPolicyRole(adminUrl);
    const granted: string[] = [];
    for (const admin of [true, false]) {
      for (const inherit of [true, false]) {
        for (const set of [true, false]) {
          const name = `lsctest_o_${granted.length}`;
          await createTestRole(adminUrl, name);
          await grantMembership(adminUrl, 'lsc_app', name, { admin, inherit, set });
          granted.push(`${name}:${admin}:${inherit}:${set}`);
        }
      }
    }
    const { result } = await readAs(adminUrl);
    const read = result.problems.map((p) => `${p.membership?.member}:${p.membership?.adminOption}:${p.membership?.inheritOption}:${p.membership?.setOption}`);
    expect([...read].sort()).toEqual([...granted].sort());
  });

  it('RC-08 more than 1,000 memberships: all 1,100 are read, counted, and none is silently left out', async () => {
    guard();
    await dropTestRoles(adminUrl);
    await createPolicyRole(adminUrl);
    await addMembersOfPolicyRole(adminUrl, 'lsctest_many_', 1100);
    const independent = await asAdmin(adminUrl, async (c) => (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_catalog.pg_auth_members WHERE roleid = 'lsc_app'::pg_catalog.regrole`)).rows[0]!.n);
    expect(independent).toBe(1100);
    const { rows, result } = await readAs(adminUrl);
    expect((rows[0]!['memberships'] as unknown[]).length).toBe(1100);
    expect(result.summary).toMatchObject({ hasMembers: 1100, memberOf: 0, problems: 1100, omitted: 1050 });
    expect(result.problems.filter((p) => p.membership !== undefined)).toHaveLength(50);
  }, 300_000);

  it('RC-09 inside a READ ONLY transaction, and the transaction is left as it was', async () => {
    guard();
    await dropTestRoles(adminUrl);
    await createPolicyRole(adminUrl);
    const result = await asLogin(adminUrl, async (client) => {
      await client.query('BEGIN TRANSACTION READ ONLY');
      const read = await inspectRoleCatalog(client);
      const stillOpen = await client.query<{ ro: string }>(`SELECT current_setting('transaction_read_only') AS ro`);
      expect(stillOpen.rows[0]?.ro).toBe('on');
      await client.query('ROLLBACK');
      return read;
    });
    expect(result.status).toBe('compliant');
  });

  it('RC-10 after a statement that failed and was rolled back by the caller, the transaction still reads; and a transaction already in error cannot be saved, and is said not to be assessable', async () => {
    guard();
    await dropTestRoles(adminUrl);
    await createPolicyRole(adminUrl);
    await asLogin(adminUrl, async (client) => {
      await client.query('BEGIN');
      await client.query('SAVEPOINT caller');
      await expect(client.query('SELECT 1/0')).rejects.toMatchObject({ code: '22012' });
      await client.query('ROLLBACK TO SAVEPOINT caller');
      expect((await inspectRoleCatalog(client)).status).toBe('compliant');
      await client.query('ROLLBACK');

      // No savepoint of the caller: the error aborts the transaction, which the reader must not pretend to recover.
      await client.query('BEGIN');
      await expect(client.query('SELECT 1/0')).rejects.toMatchObject({ code: '22012' });
      const aborted = await inspectRoleCatalog(client);
      expect(aborted.status).toBe('unassessable');
      expect(aborted.problems[0]?.detail).toContain('SQLSTATE 25P02');
      // The caller's transaction is the caller's: it can still be rolled back, and the connection works again.
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      expect((await inspectRoleCatalog(client)).status).toBe('compliant');
      await client.query('ROLLBACK');
    });
  });
});

describe('a catalog that cannot be read, on a real server (FQ8)', () => {
  const guard = () => {
    if (!proven) throw new Error('STOP: the three identities were not shown to read the same catalog, so nothing else is run');
  };

  it('RC-13 outside a transaction block the savepoint cannot be made (25P01): not assessable, and the SELECT is not sent', async () => {
    guard();
    await dropTestRoles(adminUrl);
    await createPolicyRole(adminUrl);
    const result = await asLogin(adminUrl, (client) => inspectRoleCatalog(client));
    expect(result.status).toBe('unassessable');
    expect(result.problems[0]?.detail).toContain('the savepoint could not be made (SQLSTATE 25P01)');
  });

  it('RC-11 the automatic grant of PostgreSQL 16, made by a real CREATE ROLE: only if the server already makes the extra grant itself', async (context) => {
    guard();
    const setting = await asAdmin(adminUrl, async (c) => (await c.query<{ value: string }>(`SELECT current_setting('createrole_self_grant') AS value`)).rows[0]!.value);
    console.info(`RC-11 createrole_self_grant on this server is ${JSON.stringify(setting)}`);
    if (setting === '') {
      // Not changed, as instructed: the setting is empty on this server, so this test is not run.
      context.skip();
      return;
    }
    await dropTestRoles(adminUrl);
    await createTestRole(adminUrl, CREATOR, 'LOGIN NOSUPERUSER CREATEROLE', CREATOR_PASSWORD);
    await asLogin(loginUrl(adminUrl, CREATOR, CREATOR_PASSWORD), async (client) => {
      await client.query(`CREATE ROLE ${'lsc_app'} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT`);
    });
    const { result } = await readAs(adminUrl);
    expect(result.status).toBe('violations');
    expect(codes(result)).toContain('HAS_MEMBERS');
    console.info(`RC-11 real grants read: ${JSON.stringify(result.problems.map((p) => p.membership))}`);
  });

  it('RC-12 REVOKE SELECT on pg_auth_members from PUBLIC: a non-superuser gets 42501 and the reader says not assessable, the savepoint recovers the transaction, and the ACL is restored exactly', async () => {
    guard();
    await dropTestRoles(adminUrl);
    await createPolicyRole(adminUrl, { password: APP_PASSWORD });
    await createTestRole(adminUrl, CREATOR, 'LOGIN NOSUPERUSER CREATEROLE', CREATOR_PASSWORD);
    const aclSql = `SELECT relacl::text AS acl FROM pg_catalog.pg_class WHERE oid = 'pg_catalog.pg_auth_members'::pg_catalog.regclass`;
    const original = await asAdmin(adminUrl, async (c) => (await c.query<{ acl: string | null }>(aclSql)).rows[0]!.acl);
    console.info(`RC-12 original ACL of pg_auth_members: ${String(original)}`);
    // The way back has to be certain before anything is changed: the original ACL must hold SELECT for PUBLIC, which GRANT restores.
    expect(original, 'the original ACL must say that PUBLIC may SELECT').toMatch(/(^|[{,]),?=r\/[^,}]+/);

    let revoked = false;
    let controlled = false;
    try {
      await asAdmin(adminUrl, async (c) => {
        await c.query('REVOKE SELECT ON pg_catalog.pg_auth_members FROM PUBLIC');
      });
      revoked = true;
      for (const [label, url] of [
        ['non-superuser with CREATEROLE', loginUrl(adminUrl, CREATOR, CREATOR_PASSWORD)],
        ['lsc_app', loginUrl(adminUrl, 'lsc_app', APP_PASSWORD)],
      ] as const) {
        await asLogin(url, async (client) => {
          await client.query('BEGIN');
          const result = await inspectRoleCatalog(client);
          expect(result.status, label).toBe('unassessable');
          expect(codes(result), label).toEqual(['CATALOG_INCOMPLETE']);
          expect(result.problems[0]?.detail, label).toContain('SQLSTATE 42501');
          // The savepoint recovered the transaction: it is not in error, and the caller can go on and end it.
          expect((await client.query('SELECT 1 AS ok')).rows[0]).toEqual({ ok: 1 });
          await client.query('ROLLBACK');
          controlled = true;
        });
      }
      // The superuser needs no privilege: it still reads. The negative control is for the others.
      expect((await readAs(adminUrl)).result.status).toBe('compliant');
    } finally {
      if (revoked) {
        await asAdmin(adminUrl, async (c) => {
          await c.query('GRANT SELECT ON pg_catalog.pg_auth_members TO PUBLIC');
        });
      }
      const restored = await asAdmin(adminUrl, async (c) => (await c.query<{ acl: string | null }>(aclSql)).rows[0]!.acl);
      console.info(`RC-12 ACL after the restore: ${String(restored)}`);
      expect(restored, 'the ACL after the restore equals the original, character for character').toBe(original);
    }
    expect(controlled).toBe(true);
    // And with the ACL back, the non-superuser reads again.
    expect((await readAs(loginUrl(adminUrl, CREATOR, CREATOR_PASSWORD))).result.status).toBe('compliant');
  }, 300_000);
});
