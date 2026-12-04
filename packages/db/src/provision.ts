/**
 * Provisioning of the application role `lsc_app` (ADR-018 D3, Proposed; S4.3): the one place that creates the role,
 * restates its attributes or sets its password. `migrate()` only checks the policy and never writes a role.
 *
 * One transaction on the maintenance database `postgres`, because a role belongs to the cluster and not to a database:
 * BEGIN, name resolution, the provisioning lock `(1280525056, 2)` (the migration run takes `(1280525056, 1)` in each
 * database), no standby, a superuser, the identity of the server, then the role is read with the reader of
 * role-catalog.ts and judged by role-policy.ts. Whatever is written is read again in the same transaction, and unless
 * the role then meets the policy exactly, the transaction is rolled back.
 *
 *  - provision: a role that meets the policy is left alone (no password is asked for). A missing role is created, and
 *    only then is the password asked for. A role whose only problems are wrong attributes (ATTRIBUTE_WRONG, INHERIT) is
 *    restated with `repairAttributes`, without touching the password. Anything else is refused as a whole: a
 *    membership in either direction (never removed here), a catalog that is incomplete or cannot be assessed.
 *  - reset: only the password, only of a role that already meets the policy; attributes and memberships are not touched.
 *
 * The password is never sent: a SCRAM-SHA-256 verifier built here is (scram.ts), with the iteration count of the
 * server. Nothing prints a password or a verifier. What the server writes to its own log is not controlled here: a
 * server that logs DDL records the statement, verifier included. Only a superuser provisions (D3.6, S4 decision Q2).
 */
import pg from 'pg';
import {
  commitFailureKind,
  commitReplyKind,
  MIGRATION_LOCK_CLASS,
  MigrationFailed,
  MigrationRefused,
  OutcomeUnknown,
  quietly,
  sessionRefusal,
} from './migrate-guard.ts';
import { readFingerprint } from './migrate-inspect.ts';
import { inspectRoleCatalog } from './role-catalog.ts';
import { describeRoleResult, isRepairable, isRoleMissingOnly, RolePolicyRefused } from './role-refusal.ts';
import { POLICY_ROLE, ROLE_ATTRIBUTE_POLICY, type RolePolicyResult } from './role-policy.ts';
import { checkPassword, iterationsOfSetting, scramVerifier, ScramRefused, VERIFIER_PATTERN } from './scram.ts';

/** The second object of the advisory key `(1280525056, n)`: 2 is provisioning (1 is a migration run). */
export const PROVISION_LOCK_OBJECT = 2;

/** The maintenance database: the lock of provisioning lives here, whatever database the administrative URL names. */
export const MAINTENANCE_DATABASE = 'postgres';

export type ProvisionOutcome = 'unchanged' | 'created' | 'repaired' | 'password_reset';

export interface ProvisionOptions {
  /**
   * The password of `lsc_app`: asked for only when the role is created, or, for a reset, after the role was read and
   * found to meet the policy. Returns undefined when there is none.
   */
  getPassword: () => string | undefined;
  /** Provision only: restate the attributes of a role whose only problems are wrong attributes. */
  repairAttributes?: boolean;
  log?: (message: string) => void;
}

type Action = 'provision' | 'reset';

/** The same URL, on the maintenance database. A message never carries the URL. */
export function maintenanceUrl(adminUrl: string): string {
  let url: URL;
  try {
    url = new URL(adminUrl);
  } catch {
    throw new MigrationFailed('DATABASE_ADMIN_URL is not a valid URL');
  }
  url.pathname = `/${MAINTENANCE_DATABASE}`;
  return url.toString();
}

/** `LOGIN NOSUPERUSER ... NOINHERIT`: the policy as the clause of CREATE ROLE and ALTER ROLE. */
export const ATTRIBUTE_CLAUSE = ROLE_ATTRIBUTE_POLICY.map((entry) => `${entry.expected ? '' : 'NO'}${entry.attribute}`).join(' ');

/** An error message with anything that looks like a verifier taken out. Server messages do not carry one; this is for certainty. */
const scrub = (text: string) => text.replace(new RegExp(VERIFIER_PATTERN.source, 'g'), '[verifier]');

const quietLog = (options: ProvisionOptions, message: string) => quietly(options.log ?? (() => {}), message);

async function lockOrRefuse(client: pg.Client): Promise<void> {
  const taken = await client.query<{ held: boolean }>(`SELECT pg_catalog.pg_try_advisory_xact_lock(${MIGRATION_LOCK_CLASS}, ${PROVISION_LOCK_OBJECT}) AS held`);
  if (taken.rows[0]?.held !== true) throw new MigrationRefused('LOCKED', 'another session holds the provisioning lock of this server');
}

async function sessionChecks(client: pg.Client): Promise<void> {
  const facts = await client.query<{ in_recovery: boolean | null; replication_role: string | null; superuser: boolean | null }>(
    `SELECT pg_catalog.pg_is_in_recovery() AS in_recovery,
            pg_catalog.current_setting('session_replication_role', true) AS replication_role,
            (SELECT r.rolsuper FROM pg_catalog.pg_roles r WHERE r.rolname = current_user) AS superuser`,
  );
  const row = facts.rows[0];
  const refusal = sessionRefusal({ inRecovery: row?.in_recovery ?? null, replicationRole: row?.replication_role ?? null });
  if (refusal) throw new MigrationRefused(refusal.code, refusal.detail);
  if (row?.superuser !== true) throw new MigrationRefused('NOT_SUPERUSER', 'provisioning needs a superuser; this connection is not one (ADR-018 D3)');
}

/** The verifier of a password, built with the iteration count of this server; every refusal happens before a statement is written. */
async function buildVerifier(client: pg.Client, options: ProvisionOptions, why: string): Promise<string> {
  let iterations: number;
  try {
    const { rows } = await client.query('SELECT s.setting, s.source, s.context FROM pg_catalog.pg_settings s WHERE s.name = $1', ['scram_iterations']);
    iterations = iterationsOfSetting(rows.length === 1 ? rows[0] : undefined);
  } catch (err) {
    if (err instanceof ScramRefused) throw new MigrationRefused('SCRAM_SETTING', err.message);
    throw new MigrationFailed(`scram_iterations could not be read from the server; nothing was committed: ${scrub((err as Error).message)}`);
  }
  // The password is asked for only now: the role is known to need it, and the server is known to accept a verifier.
  const password = options.getPassword();
  if (password === undefined || password === '') throw new MigrationFailed(`APP_DB_PASSWORD must be set to ${why} (see .env.example); nothing was committed`);
  try {
    checkPassword(password);
    return await scramVerifier(password, iterations);
  } catch (err) {
    if (err instanceof ScramRefused) throw new MigrationFailed(`APP_DB_PASSWORD is not usable: ${err.message}; nothing was committed`);
    throw err;
  }
}

/** Writes one statement, then reads the role again: unless it meets the policy now, nothing is committed. */
async function writeAndVerify(client: pg.Client, statement: string, what: string): Promise<void> {
  try {
    await client.query(statement);
  } catch (err) {
    // No cause is attached: the statement holds a verifier, and an error object could keep it.
    throw new MigrationFailed(`${what} failed; nothing was committed: ${scrub((err as Error).message)}`);
  }
  const after: RolePolicyResult = await inspectRoleCatalog(client);
  if (after.status !== 'compliant') {
    throw new MigrationFailed(`${what} did not leave ${POLICY_ROLE} as the policy requires (${describeRoleResult(after)}); nothing was committed`);
  }
}

/** The part of the run between the checks and COMMIT. Returns what it did, and whether anything was written. */
async function decide(client: pg.Client, action: Action, options: ProvisionOptions): Promise<{ outcome: ProvisionOutcome; wrote: boolean }> {
  const role = await inspectRoleCatalog(client);

  if (action === 'reset') {
    if (role.status !== 'compliant') throw new RolePolicyRefused(role, 'the password is not reset: ');
    const verifier = await buildVerifier(client, options, 'reset the password');
    await writeAndVerify(client, `ALTER ROLE ${POLICY_ROLE} PASSWORD ${client.escapeLiteral(verifier)}`, 'setting the password');
    return { outcome: 'password_reset', wrote: true };
  }

  if (role.status === 'compliant') return { outcome: 'unchanged', wrote: false };

  if (isRoleMissingOnly(role)) {
    const verifier = await buildVerifier(client, options, 'create the role');
    await writeAndVerify(client, `CREATE ROLE ${POLICY_ROLE} ${ATTRIBUTE_CLAUSE} PASSWORD ${client.escapeLiteral(verifier)}`, 'creating the role');
    return { outcome: 'created', wrote: true };
  }

  if (isRepairable(role)) {
    if (options.repairAttributes !== true) throw new RolePolicyRefused(role, 'the attributes are not restated without --repair-attributes: ');
    await writeAndVerify(client, `ALTER ROLE ${POLICY_ROLE} ${ATTRIBUTE_CLAUSE}`, 'restating the attributes');
    return { outcome: 'repaired', wrote: true };
  }

  // A membership, an incomplete catalog or a catalog that cannot be assessed: refused as a whole, with or without the option.
  throw new RolePolicyRefused(role, 'nothing is changed, not even with --repair-attributes (a membership is never removed here, and an incomplete catalog is not repaired): ');
}

interface RunState {
  commitSent: boolean;
  committed: boolean;
}

async function run(client: pg.Client, action: Action, options: ProvisionOptions, state: RunState): Promise<ProvisionOutcome> {
  await client.query('BEGIN');
  await client.query('SET LOCAL search_path = pg_catalog, pg_temp');
  await lockOrRefuse(client);
  await sessionChecks(client);
  const fingerprint = await readFingerprint(client);
  quietLog(options, `target ${client.host}:${client.port} database ${fingerprint.database} (oid ${fingerprint.databaseOid}) system identifier ${fingerprint.systemIdentifier}`);

  const { outcome, wrote } = await decide(client, action, options);
  if (!wrote) {
    await client.query('ROLLBACK'); // nothing was written; nothing to commit
    return outcome;
  }

  const stillHeld = await client.query<{ held: boolean }>(
    `SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_locks l
         WHERE l.locktype = 'advisory'
           AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database())
           AND l.classid = ${MIGRATION_LOCK_CLASS} AND l.objid = ${PROVISION_LOCK_OBJECT} AND l.objsubid = 2
           AND l.pid = pg_catalog.pg_backend_pid() AND l.granted
     ) AS held`,
  );
  if (stillHeld.rows[0]?.held !== true) throw new MigrationRefused('LOCKED', 'this session no longer holds the provisioning lock; nothing was committed');

  state.commitSent = true;
  let reply: pg.QueryResult;
  try {
    reply = await client.query('COMMIT');
  } catch (err) {
    if (commitFailureKind(err) === 'NOT_COMMITTED') throw new MigrationFailed(`the server refused COMMIT; nothing was committed: ${scrub((err as Error).message)}`);
    throw new OutcomeUnknown(scrub((err as Error)?.message ?? 'the connection ended'), 'Check the role with db:migrate:status.');
  }
  if (commitReplyKind(reply.command) !== 'COMMITTED') throw new MigrationFailed(`the server answered COMMIT with ${String(reply.command)}; nothing was committed`);
  state.committed = true;
  return outcome;
}

/**
 * Runs one provisioning action on a connection that the caller made to the maintenance database. Exposed for the
 * tests that stand in for the server; the commands call `provisionRole` and `resetRolePassword`.
 */
export async function runProvisioning(client: pg.Client, action: Action, options: ProvisionOptions): Promise<ProvisionOutcome> {
  const state: RunState = { commitSent: false, committed: false };
  try {
    return await run(client, action, options, state);
  } catch (err) {
    if (!state.commitSent) await client.query('ROLLBACK').catch(() => {});
    if (err instanceof MigrationRefused || err instanceof MigrationFailed || err instanceof OutcomeUnknown) throw err;
    if (state.commitSent) throw new OutcomeUnknown(`an unexpected error after COMMIT was sent: ${scrub((err as Error).message)}`, 'Check the role with db:migrate:status.');
    throw new MigrationFailed(`provisioning failed before COMMIT was sent; nothing was committed: ${scrub((err as Error).message)}`);
  }
}

async function withConnection(adminUrl: string, action: Action, options: ProvisionOptions): Promise<ProvisionOutcome> {
  const client = new pg.Client({ connectionString: maintenanceUrl(adminUrl) });
  client.on('error', () => {});
  await client.connect();
  try {
    return await runProvisioning(client, action, options);
  } finally {
    await client.end().catch(() => {});
  }
}

/** Creates `lsc_app`, restates its attributes, or finds it as the policy requires. See the header. */
export function provisionRole(adminUrl: string, options: ProvisionOptions): Promise<ProvisionOutcome> {
  return withConnection(adminUrl, 'provision', options);
}

/** Sets the password of a `lsc_app` that already meets the policy, and nothing else. See the header. */
export function resetRolePassword(adminUrl: string, options: ProvisionOptions): Promise<ProvisionOutcome> {
  return withConnection(adminUrl, 'reset', options);
}
