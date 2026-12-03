import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { loadAdminUnits, migrate, provisionRole } from '@lsc/db';
import { startDisposablePostgres, type DisposableServer } from '../../../../packages/db/src/disposable';
import { HELD_MIGRATIONS } from '../../../../packages/db/src/held';
import { installHeldBarrier } from './held-barrier';
import { describeLeftovers, findLeftovers } from './leftovers';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
    appUrl: string;
  }
}

/** What the history of the shared database says, for the log of a run: how many files, the last one, and whether a held one is recorded. Never throws. */
async function historyLine(adminUrl: string): Promise<string> {
  const client = new pg.Client({ connectionString: adminUrl });
  try {
    await client.connect();
    const exists = await client.query<{ yes: boolean }>("SELECT pg_catalog.to_regclass('public.schema_migrations') IS NOT NULL AS yes");
    if (!exists.rows[0]?.yes) return 'no history table yet';
    const names = (await client.query<{ name: string }>('SELECT name FROM public.schema_migrations ORDER BY name')).rows.map((r) => r.name);
    const held = HELD_MIGRATIONS.map((h) => `${h.name} ${names.includes(h.name) ? 'RECORDED' : 'not recorded'}`).join(', ');
    return `${names.length} recorded, first ${names[0] ?? '-'}, last ${names.at(-1) ?? '-'}; ${held}`;
  } catch (err) {
    return `the history could not be read: ${(err as Error).message}`;
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Creates a fresh database for the run, migrated up to the migration before the held one (ADR-018 D1, D5), on a
 * disposable PostgreSQL 16.16 server that this process starts and stops itself (packages/db/src/disposable.ts).
 *
 * There is no other way to get a server: TEST_DATABASE_ADMIN_URL, PG* variables and a non-Windows system are
 * refused by the provider before anything is created, and nothing falls back to an embedded or external server.
 * The held migration is never applied, and the execution barrier of held-barrier.ts is installed for this process
 * as it is for every worker (held-barrier-setup.ts).
 *
 * A server that cannot be shown to be stopped keeps its directory and the error says where (CLEANUP_FAILED);
 * nothing is removed or killed here. Directories of earlier runs are only reported (support/leftovers.ts).
 */
export default async function setup(project: TestProject) {
  const barrier = installHeldBarrier();
  const uninstall = () => barrier.uninstall();

  let server: DisposableServer | undefined;
  let sharedAdminUrl: string | undefined;
  try {
    // Read only: a directory of an earlier run may belong to a run in progress, so this does not stop anything.
    console.warn(await findLeftovers().then(describeLeftovers, (err: Error) => `the directories of earlier servers could not be listed: ${err.message}`));

    server = await startDisposablePostgres();
    const { identity } = server;
    console.info(
      `disposable PostgreSQL: server_version_num ${identity.serverVersionNum}, system identifier ${identity.systemIdentifier}, ` +
        `127.0.0.1:${identity.port}, data directory ${identity.dataDirectory}`,
    );

    const appPassword = `test-app-${randomBytes(12).toString('hex')}`;
    const dbName = `lsc_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
    await server.createDatabase(dbName);
    const adminUrl = server.adminUrl(dbName);
    sharedAdminUrl = adminUrl;
    console.info(`migration history before the setup (${dbName}): ${await historyLine(adminUrl)}`);
    // The role is cluster-wide and created here, by the provisioning of ADR-018 D3, before any migration: migrate()
    // only checks it. The server is new, so the role does not exist yet and the password is asked for.
    console.info(`provisioning lsc_app: ${await provisionRole(adminUrl, { getPassword: () => appPassword })}`);
    // stopBeforeHeld: the run stops before 0040 and says so. That is not approval of 0040.
    await migrate(adminUrl, { stopBeforeHeld: true });
    console.info(`migration history after the setup: ${await historyLine(adminUrl)}`);
    await loadAdminUnits(adminUrl); // the bundled post-2025 dataset (ADDR tests)
    const appUrl = new URL(adminUrl);
    appUrl.username = 'lsc_app';
    appUrl.password = appPassword;

    project.provide('adminUrl', adminUrl);
    project.provide('appUrl', appUrl.toString());
  } catch (err) {
    // The setup error is the one to report; a server that cannot be stopped is reported beside it.
    if (server) await server.stop().catch((stopError: Error) => console.error(`the disposable server could not be stopped: ${stopError.message}`));
    uninstall();
    throw err;
  }

  return async () => {
    try {
      if (sharedAdminUrl) console.info(`migration history after the run: ${await historyLine(sharedAdminUrl)}`);
      await server!.stop();
    } finally {
      const tripped = barrier.tripped();
      uninstall();
      if (tripped.length > 0) throw new Error(`the execution barrier stopped ${tripped.length} quer(ies) in the process that set the database up: ${tripped.join('; ')}`);
    }
  };
}
