/**
 * Applies every migration that is not held to a brand-new, disposable PostgreSQL 16.16 and checks a few invariants
 * (ADR-018 D5.6, S5). Runs without Docker and without vitest — use before pushing migration changes.
 *
 * The server comes only from the disposable provider (disposable.ts), which refuses PG* variables,
 * TEST_DATABASE_ADMIN_URL, a platform other than Windows and a missing or altered PostgreSQL 16.16 tree; nothing here
 * falls back to another server. It fails unless the last applied migration is exactly the expected one and no held
 * migration is in the history. Since the founder decision of 2026-12-10 (ADR-018) nothing is held, so the run applies
 * 0040, the Phase 11 migrations 0041 to 0055 (11.B.1 to the late-waybill keep) and the Phase 12 migrations 0056 (11.C), 0057 (erasure repair), 0058 (11.H.2a), 0059 (11.H.2b), 0060 (erasure race), 0061 (11.D step 0), 0062 (11.D step 1), 0063 (11.D step 3), 0064 (11.D step 5), 0065 (11.E step E1), 0066 (11.E step E2), 0067 (11.F part 2), 0068 (the edit screen), 0069 (11.H.3) and 0070 and 0071 (Phase 13, 13.F) to this disposable database and expects 0071 last;
 * that is not approval of any of them for any persistent database.
 *
 * The final "OK:" line is printed only after the client and the server have both been stopped without an error: a
 * verification that passed but could not be cleaned up is a failure (CLEANUP_FAILED), never a success.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { startDisposablePostgres, type DisposableServer } from '../disposable.ts';
import { HELD_MIGRATIONS } from '../held.ts';
import { migrate } from '../migrate.ts';
import { provisionRole } from '../provision.ts';
import { loadAdminUnits } from '../admin-units.ts';
import { findStaleFunctions } from '../stale-functions.ts';

const EXPECTED_SERVER_VERSION_NUM = '160016';
const EXPECTED_LAST_MIGRATION = '0071_import_block_warnings';
const stem = (name: string) => name.replace(/\.sql$/, '');

/** What a passed verification returns. Nothing is printed as a success until the cleanup has also succeeded. */
interface Verified {
  readonly lastMigration: string;
}

/** Connects, checks and returns. Closing the client and stopping the server are the caller's job, so that they happen whatever this does. */
async function verify(server: DisposableServer, database: string, c: pg.Client): Promise<Verified> {
  const { identity } = server;
  const url = server.adminUrl(database);

  await c.connect();
  // The server that answers on this connection, not only what the provider recorded at its start.
  const version = (await c.query<{ server_version_num: string }>('SHOW server_version_num')).rows[0]?.server_version_num;
  if (version !== EXPECTED_SERVER_VERSION_NUM) throw new Error(`server_version_num is ${version}, expected ${EXPECTED_SERVER_VERSION_NUM}`);
  console.log(`server: PostgreSQL server_version_num ${version}, system identifier ${identity.systemIdentifier}, 127.0.0.1:${identity.port}, database ${database}`);

  // The role is cluster-wide and created here, before any migration: migrate() only checks it. The password is random,
  // lives in this process only and is neither printed nor stored. The cluster is new, so the role must be created:
  // any other outcome ('unchanged', 'repaired', 'password_reset') means this is not the fresh server that was assumed.
  const appPassword = randomBytes(24).toString('hex');
  const provisioned = await provisionRole(url, { getPassword: () => appPassword });
  console.log(`provisioning lsc_app: ${provisioned}`);
  if (provisioned !== 'created') throw new Error(`provisionRole returned "${provisioned}", expected "created" on a fresh disposable cluster`);

  const applied = await migrate(url, { stopBeforeHeld: true });
  const units = await loadAdminUnits(url);
  const again = await loadAdminUnits(url); // idempotent
  const counted = await c.query<{ p: number; w: number }>('SELECT (SELECT count(*)::int FROM admin_provinces) AS p, (SELECT count(*)::int FROM admin_wards) AS w');
  const stale = await findStaleFunctions(c);
  const roles = await c.query('SELECT code FROM system_role_templates ORDER BY code');
  const history = (await c.query<{ name: string }>('SELECT name FROM public.schema_migrations ORDER BY name')).rows.map((r) => r.name);

  const last = history.at(-1);
  const heldRecorded = HELD_MIGRATIONS.filter((held) => history.includes(held.name)).map((held) => held.name);
  console.log(`${applied.length} migrations applied to a fresh database`);
  console.log(`last applied migration: ${last ?? '(none)'}`);
  console.log(
    HELD_MIGRATIONS.length === 0
      ? 'held migrations: none'
      : `held migrations: ${HELD_MIGRATIONS.map((held) => `${held.name} ${history.includes(held.name) ? 'RECORDED' : 'not applied'}`).join(', ')}; ` +
          'the run stopped before them: they were neither applied nor approved, and this run does not verify them',
  );
  console.log(`system roles: ${roles.rows.map((r) => r.code).join(', ')}`);
  console.log(`admin units ${units.version}: loaded ${units.provinces} provinces / ${units.wards} wards; second load no-op: ${!again.loaded}; rows ${counted.rows[0]?.p} / ${counted.rows[0]?.w}`);

  if (last === undefined || stem(last) !== EXPECTED_LAST_MIGRATION) throw new Error(`the last applied migration is ${last ?? '(none)'}, expected ${EXPECTED_LAST_MIGRATION}`);
  if (heldRecorded.length > 0) throw new Error(`a held migration is in the history: ${heldRecorded.join(', ')}`);
  if (stale.length) throw new Error(`functions referencing pre-rename tables: ${stale.join(', ')}`);
  return { lastMigration: stem(last) };
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

let primary: unknown;
let hasPrimary = false;
let verified: Verified | undefined;
const cleanupFailures: string[] = [];
// Errors that the client emits on its own, for example when the server drops an idle connection. Recorded, never thrown
// from the event callback; any entry makes the run fail and keeps "OK:" from being printed.
const clientErrors: string[] = [];
let server: DisposableServer | undefined;
let client: pg.Client | undefined;
try {
  server = await startDisposablePostgres();
  const database = `lsc_test_verify_${randomBytes(4).toString('hex')}`;
  await server.createDatabase(database);
  // Assigned before connect(), so that the client is closed even when the connection fails.
  client = new pg.Client({ connectionString: server.adminUrl(database) });
  // Before connect(): without a listener, an 'error' event of the client would be thrown and could end the process
  // before the cleanup below. The message of a pg error carries no connection string, password or verifier.
  client.on('error', (err: Error) => {
    clientErrors.push(messageOf(err));
  });
  verified = await verify(server, database, client);
} catch (err) {
  primary = err;
  hasPrimary = true;
} finally {
  // Each step is attempted whatever the one before did; a failure is reported and never replaces the primary error.
  if (client) {
    try {
      await client.end();
    } catch (err) {
      cleanupFailures.push(`the database client could not be closed: ${messageOf(err)}`);
    }
  }
  if (server) {
    try {
      await server.stop();
    } catch (err) {
      // Nothing is killed or removed by hand.
      cleanupFailures.push(`the disposable server could not be stopped: ${messageOf(err)}`);
    }
  }
}

if (hasPrimary) console.error(`FAILED: ${messageOf(primary)}`);
// Read after the cleanup, so that an error emitted while the client was being closed is counted too.
for (const failure of clientErrors) console.error(`CLIENT_ERROR: ${failure}`);
for (const failure of cleanupFailures) console.error(`CLEANUP_FAILED: ${failure}`);
if (hasPrimary || clientErrors.length > 0 || cleanupFailures.length > 0 || verified === undefined) {
  process.exitCode = 1;
} else {
  console.log(`OK: every check passed and the client and the server were stopped; last applied migration ${verified.lastMigration}, no held migration applied`);
}
