import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { loadAdminUnits, migrate, provisionRole } from '@lsc/db';
import { startDisposablePostgres, type DisposableServer } from '../../../../packages/db/src/disposable';
import { DOCKER_LABEL_KEY } from '../../../../packages/db/src/docker-policy';
import { defaultDockerDeps, handleOf, startDockerPostgres, type ContainerHandle, type DockerServer } from '../../../../packages/db/src/docker-provider';
import { HELD_MIGRATIONS } from '../../../../packages/db/src/held';
import { installHeldBarrier } from './held-barrier';
import { describeLeftovers, findLeftovers } from './leftovers';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
    appUrl: string;
    /**
     * The container of this run when the server is a Docker container (what a test needs to run pg_dump in it, through
     * execIn of docker-provider.ts), and null when it is not: the Windows provider has no container.
     */
    pgToolsContainer: ContainerHandle | null;
  }
}

/** Which provider makes the disposable server. It is chosen by the platform or by the entry file, never by a variable. */
export type ProviderKind = 'windows' | 'docker';

/**
 * The provider of this platform (ADR-018 D5.2, D5.3): the Windows server on Windows, the Docker container on Linux.
 * There is no fallback and no other choice: any other platform is refused.
 */
export function providerOf(platform: string): ProviderKind {
  if (platform === 'win32') return 'windows';
  if (platform === 'linux') return 'docker';
  throw new Error(`no disposable PostgreSQL provider for "${platform}"; there is no fallback`);
}

/** What the setup needs of a server, whichever provider made it. */
interface Started {
  /** The line printed once the server is known: the numbers that identify it. */
  readonly announce: string;
  /** The container, for the provider that has one. */
  readonly container: ContainerHandle | null;
  createDatabase(name: string): Promise<void>;
  adminUrl(database: string): string;
  stop(): Promise<void>;
}

async function startWindows(): Promise<Started> {
  const server: DisposableServer = await startDisposablePostgres();
  const { identity } = server;
  return {
    announce:
      `disposable PostgreSQL: server_version_num ${identity.serverVersionNum}, system identifier ${identity.systemIdentifier}, ` +
      `127.0.0.1:${identity.port}, data directory ${identity.dataDirectory}`,
    container: null,
    createDatabase: (name) => server.createDatabase(name),
    adminUrl: (database) => server.adminUrl(database),
    stop: () => server.stop(),
  };
}

async function startDocker(): Promise<Started> {
  // The image is pulled by this setup only on Linux, where the CI job needs it; on any other machine an image that is
  // not there is an error, so that nothing is downloaded by accident.
  const server: DockerServer = await startDockerPostgres({ allowPull: process.platform === 'linux' });
  const { identity } = server;
  return {
    announce:
      `disposable PostgreSQL (Docker): server_version_num ${identity.serverVersionNum}, system identifier ${identity.systemIdentifier}, ` +
      `127.0.0.1:${identity.hostPort}, container ${identity.containerId}, image ${identity.image}`,
    container: handleOf(identity),
    createDatabase: (name) => server.createDatabase(name),
    adminUrl: (database) => server.adminUrl(database),
    stop: () => server.stop(),
  };
}

/** Read only: what an earlier run left behind. Nothing is stopped, removed or connected to. */
async function leftoversReport(kind: ProviderKind): Promise<string> {
  if (kind === 'windows') {
    return findLeftovers().then(describeLeftovers, (err: Error) => `the directories of earlier servers could not be listed: ${err.message}`);
  }
  try {
    const listed = (await defaultDockerDeps().docker(['ps', '-a', '--no-trunc', '--filter', `label=${DOCKER_LABEL_KEY}`, '--format', '{{.ID}} {{.Names}} {{.Status}}'])).trim();
    return listed === ''
      ? 'no container of an earlier disposable Docker server was found'
      : `containers of earlier disposable Docker servers, left as they are (nothing is stopped or removed here):\n${listed}`;
  } catch (err) {
    return `the containers of earlier servers could not be listed: ${(err as Error).message}`;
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
 * disposable PostgreSQL 16.16 server that this process starts and stops itself: the Windows provider
 * (packages/db/src/disposable.ts) or the Docker provider (docker-provider.ts), as `kind` says.
 *
 * There is no other way to get a server: TEST_DATABASE_ADMIN_URL, PG* variables and an unsupported platform are
 * refused by the provider before anything is created, and nothing falls back to an embedded or external server.
 * The held migration is never applied, and the execution barrier of held-barrier.ts is installed for this process
 * as it is for every worker (held-barrier-setup.ts).
 *
 * A server that cannot be shown to be stopped is reported (CLEANUP_FAILED) and nothing is removed or killed here by
 * hand. What earlier runs left behind is only reported (support/leftovers.ts for directories, containers by label).
 */
export async function setupWith(project: TestProject, kind: ProviderKind) {
  const barrier = installHeldBarrier();
  const uninstall = () => barrier.uninstall();

  let server: Started | undefined;
  let sharedAdminUrl: string | undefined;
  try {
    // Read only: a directory or a container of an earlier run may belong to a run in progress, so this does not stop anything.
    console.warn(await leftoversReport(kind));

    server = await (kind === 'windows' ? startWindows() : startDocker());
    console.info(server.announce);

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
    project.provide('pgToolsContainer', server.container);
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
