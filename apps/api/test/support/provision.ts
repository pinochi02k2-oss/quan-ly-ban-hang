/**
 * What a harness needs of `lsc_app` on a disposable server (ADR-018 D3, S4.3): the role provisioned by the real
 * provisioning (not by hand), a snapshot of it that carries no password and no hash, and a login on a new TCP
 * connection. Not production code. Every function takes the disposable server or a URL of one.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { DisposableServer } from '../../../../packages/db/src/disposable';
import { provisionRole } from '../../../../packages/db/src/provision';

/** A password that the provisioning accepts: printable ASCII, 12 or more characters, random. */
export const newPassword = () => `pw-${randomBytes(12).toString('hex')}`;

/** What the policy requires of `lsc_app`, as `roleSnapshot()` shows it. */
export const COMPLIANT_ROLE = Object.freeze({
  login: true,
  superuser: false,
  bypass: false,
  createdb: false,
  createrole: false,
  replication: false,
  inherit: false,
  memberOf: 0,
  members: 0,
});
export type RoleSnapshot = typeof COMPLIANT_ROLE;

/**
 * The attributes of `lsc_app` and the number of memberships in each direction, or null if there is no such role. Read
 * from pg_roles and pg_auth_members only; there is no password, no hash and no pg_authid.
 */
export async function roleSnapshot(url: string): Promise<RoleSnapshot | null> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ role: RoleSnapshot | null }>(
      `SELECT (SELECT pg_catalog.jsonb_build_object(
                 'login', r.rolcanlogin, 'superuser', r.rolsuper, 'bypass', r.rolbypassrls, 'createdb', r.rolcreatedb,
                 'createrole', r.rolcreaterole, 'replication', r.rolreplication, 'inherit', r.rolinherit,
                 'memberOf', (SELECT count(*)::int FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid),
                 'members', (SELECT count(*)::int FROM pg_catalog.pg_auth_members m WHERE m.roleid = r.oid))
                FROM pg_catalog.pg_roles r WHERE r.rolname = 'lsc_app') AS role`,
    );
    return rows[0]?.role ?? null;
  } finally {
    await client.end();
  }
}

/** The role and every database of the cluster belong to one server: a database of its own gives the URL provisioning needs. */
export async function provisionTestRole(server: DisposableServer): Promise<{ password: string; adminUrl: string }> {
  const name = `lsc_test_provision_${randomBytes(4).toString('hex')}`;
  await server.createDatabase(name);
  const adminUrl = server.adminUrl(name);
  const password = newPassword();
  const outcome = await provisionRole(adminUrl, { getPassword: () => password });
  if (outcome !== 'created') throw new Error(`STOP: the provisioning of a new disposable server answered "${outcome}", not "created"`);
  return { password, adminUrl };
}

/** 'ok', or the SQLSTATE (or the message) of the refused login. A new TCP connection each time, closed at once. */
export async function loginResult(url: string, user: string, password: string): Promise<string> {
  const target = new URL(url);
  target.username = user;
  target.password = password;
  const client = new pg.Client({ connectionString: target.toString() });
  try {
    await client.connect();
  } catch (err) {
    return (err as { code?: string }).code ?? (err as Error).message;
  }
  await client.end();
  return 'ok';
}
