/**
 * Roles for a test that reads the catalog of a disposable PostgreSQL (ADR-018 D3, S4.2A), made and removed by SQL.
 * Every call checks first that it is talking to the disposable server of the provider and to one of its test
 * databases, so that a wrong URL cannot make a role anywhere else. The roles made here are `lsc_app`, which is the
 * policy role and lives in the cluster of that one disposable server, and roles whose names start with `lsctest_`.
 * Not production code, and not a provisioner: it is how a test builds the state that the reader must read.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';

export const POLICY_ROLE_NAME = 'lsc_app';
export const TEST_ROLE_PREFIX = 'lsctest_';

/** A password for a role of a test: random, and not worth keeping. */
export const randomPassword = () => `pw-${randomBytes(12).toString('hex')}`;

export async function asAdmin<T>(adminUrl: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** The same server and database, as another login. */
export function loginUrl(adminUrl: string, user: string, password: string): string {
  const url = new URL(adminUrl);
  url.username = user;
  url.password = password;
  return url.toString();
}

/**
 * Refuses anything but a test database of the disposable server: a loopback address, a name that the provider gives
 * (`lsc_test_*`), and the version that the provider proves (PostgreSQL 16.16).
 */
export async function assertDisposableTarget(adminUrl: string): Promise<void> {
  const url = new URL(adminUrl);
  if (url.hostname !== '127.0.0.1' || !/^\/lsc_test_[a-z0-9_]+$/.test(url.pathname)) throw new Error('STOP: not a test database of the disposable server');
  await asAdmin(adminUrl, async (client) => {
    const { rows } = await client.query<{ version: string; db: string }>(`SELECT current_setting('server_version_num') AS version, current_database()::text AS db`);
    if (rows[0]?.version !== '160016' || !/^lsc_test_/.test(rows[0].db)) throw new Error('STOP: not PostgreSQL 16.16 and a test database');
  });
}

/** The attributes of the policy role, and what a test may change about them. */
export interface PolicyRoleOptions {
  login?: boolean;
  superuser?: boolean;
  bypassRls?: boolean;
  createDb?: boolean;
  createRole?: boolean;
  replication?: boolean;
  /** The policy says NOINHERIT; true makes the role INHERIT, as PostgreSQL does by default. */
  inherit?: boolean;
  password?: string;
}

/** Makes `lsc_app` with the attributes of the policy, except where `options` change one. */
export async function createPolicyRole(adminUrl: string, options: PolicyRoleOptions = {}): Promise<void> {
  await assertDisposableTarget(adminUrl);
  await asAdmin(adminUrl, async (client) => {
    const flags = [
      options.login === false ? 'NOLOGIN' : 'LOGIN',
      options.superuser ? 'SUPERUSER' : 'NOSUPERUSER',
      options.bypassRls ? 'BYPASSRLS' : 'NOBYPASSRLS',
      options.createDb ? 'CREATEDB' : 'NOCREATEDB',
      options.createRole ? 'CREATEROLE' : 'NOCREATEROLE',
      options.replication ? 'REPLICATION' : 'NOREPLICATION',
      options.inherit ? 'INHERIT' : 'NOINHERIT',
    ];
    const password = options.password === undefined ? '' : ` PASSWORD ${client.escapeLiteral(options.password)}`;
    await client.query(`CREATE ROLE ${POLICY_ROLE_NAME} ${flags.join(' ')}${password}`);
  });
}

/** Makes a role with one of the test names. */
export async function createTestRole(adminUrl: string, name: string, attributes = 'NOLOGIN', password?: string): Promise<void> {
  if (!name.startsWith(TEST_ROLE_PREFIX)) throw new Error('STOP: a test role starts with its prefix');
  await assertDisposableTarget(adminUrl);
  await asAdmin(adminUrl, async (client) => {
    await client.query(`CREATE ROLE ${client.escapeIdentifier(name)} ${attributes}${password === undefined ? '' : ` PASSWORD ${client.escapeLiteral(password)}`}`);
  });
}

/** `GRANT role TO member WITH ...`, by the superuser, with the three options of PostgreSQL 16 stated. */
export async function grantMembership(adminUrl: string, role: string, member: string, options: { admin: boolean; inherit: boolean; set: boolean }): Promise<void> {
  await assertDisposableTarget(adminUrl);
  await asAdmin(adminUrl, async (client) => {
    await client.query(
      `GRANT ${client.escapeIdentifier(role)} TO ${client.escapeIdentifier(member)} WITH ADMIN ${options.admin ? 'TRUE' : 'FALSE'}, INHERIT ${options.inherit ? 'TRUE' : 'FALSE'}, SET ${options.set ? 'TRUE' : 'FALSE'}`,
    );
  });
}

/** `GRANT role TO member` with whatever PostgreSQL does by default. */
export async function grantPlain(adminUrl: string, role: string, member: string): Promise<void> {
  await assertDisposableTarget(adminUrl);
  await asAdmin(adminUrl, async (client) => {
    await client.query(`GRANT ${client.escapeIdentifier(role)} TO ${client.escapeIdentifier(member)}`);
  });
}

/** `count` roles named `<prefix>NNNN`, each made a member of lsc_app, in one transaction. */
export async function addMembersOfPolicyRole(adminUrl: string, prefix: string, count: number): Promise<void> {
  if (!prefix.startsWith(TEST_ROLE_PREFIX)) throw new Error('STOP: a test role starts with its prefix');
  await assertDisposableTarget(adminUrl);
  await asAdmin(adminUrl, async (client) => {
    await client.query(
      `DO $$
       BEGIN
         FOR i IN 1..${Math.trunc(count)} LOOP
           EXECUTE format('CREATE ROLE %I NOLOGIN', ${client.escapeLiteral(prefix)} || lpad(i::text, 4, '0'));
           EXECUTE format('GRANT ${POLICY_ROLE_NAME} TO %I', ${client.escapeLiteral(prefix)} || lpad(i::text, 4, '0'));
         END LOOP;
       END $$`,
    );
  });
}

/**
 * Drops `lsc_app` and every role of the test prefix, and nothing else. Their memberships go with them. Safe to call
 * when none exists.
 */
export async function dropTestRoles(adminUrl: string): Promise<void> {
  await assertDisposableTarget(adminUrl);
  await asAdmin(adminUrl, async (client) => {
    const { rows } = await client.query<{ rolname: string }>(
      `SELECT rolname::text FROM pg_catalog.pg_roles WHERE rolname = $1 OR rolname LIKE $2 ESCAPE '\\' ORDER BY rolname`,
      [POLICY_ROLE_NAME, `${TEST_ROLE_PREFIX.replaceAll('_', '\\_')}%`],
    );
    for (const { rolname } of rows) await client.query(`DROP ROLE ${client.escapeIdentifier(rolname)}`);
  });
}

/** Who a connection is, as the server says. */
export async function whoAmI(client: pg.Client): Promise<{ user: string; superuser: boolean; createRole: boolean }> {
  const { rows } = await client.query<{ user: string; superuser: boolean; createrole: boolean }>(
    `SELECT current_user::text AS "user", r.rolsuper AS superuser, r.rolcreaterole AS createrole FROM pg_catalog.pg_roles r WHERE r.rolname = current_user`,
  );
  return { user: rows[0]!.user, superuser: rows[0]!.superuser, createRole: rows[0]!.createrole };
}
