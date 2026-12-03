/**
 * A PostgreSQL 16.16 server in a Docker container that is created here, used by this process and destroyed here
 * (ADR-018 D5.3 to D5.7, Proposed; step S7a of its Phase 1). It takes no URL, container id or image name, so it
 * cannot be pointed at a server or a container that already exists. It runs no migration.
 *
 * The container is made from the one pinned image, with PGDATA on a tmpfs, no volume or bind mount, a port bound to
 * 127.0.0.1 only, and a label whose value is the nonce of this run. Everything it removes, it finds by that label
 * and nonce: it never removes a container by name pattern, never prunes, and never touches a container, volume or
 * image that it did not create. The password is random, lives in this process and in the environment of the docker
 * CLI process that creates the container, and is neither printed nor put on a command line. It is also the
 * POSTGRES_PASSWORD of the container, so whoever can read `docker inspect` on this engine can read it; the server is
 * disposable and listens on 127.0.0.1 only. The container is removed with `docker rm -f` (SIGKILL), which the
 * tmpfs data of a disposable server allows; there is no gentler stop.
 *
 * The cluster is made with `initdb --locale=C -E UTF8`, as the Windows provider makes its own, so that the text of a
 * query sorts the same on both; the server is asked for its collation and encoding and refused if they differ.
 * execIn() is for a test process that was handed the identity of the container (vitest `provide` carries data, not
 * the server object): before every command it checks the label and the system identifier, so that a command never
 * runs in a container that is not the one of this run.
 *
 * Before the container is trusted it is inspected (id, label, no mounts, loopback port, tmpfs) and the server in it
 * is identified over TCP from the host (version 16.16, data directory, system identifier read a second way inside
 * the container, a wrong password refused). A failure at any point removes what this run created and reports
 * CLEANUP_FAILED, with the original error, if that cannot be shown.
 *
 * Not covered: a process that is killed leaves its container running; a container that cannot be shown to be gone is
 * left for a person to deal with; the volume list is compared with a baseline taken at the start, so a volume made
 * by someone else during the run is reported as a failed cleanup.
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import {
  assertDatabaseName,
  containerProblems,
  CONTAINER_PORT,
  DOCKER_IMAGE,
  DOCKER_LABEL_KEY,
  dockerIdentityProblems,
  hostPortOf,
  pgdataOf,
  refuseContext,
  refuseDockerEnvironment,
  refuseEngine,
  refuseImage,
  volumeProblems,
  type ContainerInspect,
  type ObservedDockerServer,
} from './docker-policy.ts';

export type DockerServerErrorCode = 'COMMAND_FAILED' | 'NOT_READY' | 'IDENTITY_MISMATCH' | 'UNKNOWN_DATABASE' | 'STOPPED' | 'CLEANUP_FAILED';

export class DockerServerError extends Error {
  readonly code: DockerServerErrorCode;
  constructor(code: DockerServerErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'DockerServerError';
    this.code = code;
  }
}

/** What was observed after the start. */
export interface DockerIdentity extends ObservedDockerServer {
  readonly containerId: string;
  /** The value of the label of this run. */
  readonly nonce: string;
  readonly image: string;
  /** The port on 127.0.0.1 that Docker chose. */
  readonly hostPort: number;
}

export interface DockerServer {
  readonly identity: DockerIdentity;
  createDatabase(name: string): Promise<void>;
  /** Superuser URL of a database that createDatabase() made, and of no other. */
  adminUrl(database: string): string;
  /** Removes the container of this run and shows that nothing of it is left. Further calls return the same outcome. */
  stop(): Promise<void>;
}

/** Runs `docker <args>` and returns stdout. `extraEnv` is added to the environment of that one process. */
export type DockerCli = (args: readonly string[], extraEnv?: Readonly<Record<string, string>>) => Promise<string>;

/** Everything the provider takes from outside itself, so that a test can replace each of them. */
export interface DockerDeps {
  readonly docker: DockerCli;
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly nonce: () => string;
  readonly password: () => string;
  readonly pause: (ms: number) => Promise<void>;
}

export interface DockerStartOptions {
  /**
   * Pull the pinned image (about 420 MB) when it is absent. Off, an absent image is an error and nothing is downloaded.
   * Default: false, so that nothing is downloaded by accident; a caller that needs it, such as the setup of a CI job,
   * says so.
   */
  readonly allowPull?: boolean;
}

/** The variables the docker CLI needs to find its engine and its contexts; no PG*, DOCKER_* or test variable. */
const CLI_ENV_NAMES = ['PATH', 'SystemRoot', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'ProgramData', 'ProgramFiles', 'ComSpec'];

function cliEnvironment(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of CLI_ENV_NAMES) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

const realDocker: DockerCli = (args, extraEnv) =>
  new Promise((resolve, reject) => {
    execFile(
      'docker',
      [...args],
      { env: { ...cliEnvironment(), ...extraEnv }, windowsHide: true, maxBuffer: 32 * 2 ** 20, timeout: args[0] === 'pull' ? 900_000 : 120_000 },
      (err, stdout, stderr) => {
        // Arguments hold no password; the output of the commands used here holds none either.
        if (err) reject(new DockerServerError('COMMAND_FAILED', `docker ${args.slice(0, 2).join(' ')}: ${(stderr || err.message).slice(-1500)}`));
        else resolve(stdout);
      },
    );
  });

export function defaultDockerDeps(): DockerDeps {
  return {
    docker: realDocker,
    platform: process.platform,
    env: process.env,
    nonce: () => randomBytes(8).toString('hex'),
    password: () => randomBytes(24).toString('hex'),
    pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** The entrypoint of the image passes this to initdb. The Windows provider runs `initdb -E UTF8 --locale=C`. */
const INITDB_ARGS = 'POSTGRES_INITDB_ARGS=--locale=C -E UTF8';

const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter((line) => line !== '');
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function volumeNames(docker: DockerCli): Promise<string[]> {
  return lines(await docker(['volume', 'ls', '-q'])).sort();
}

/**
 * Removes the containers that carry the label of this run, each after reading its label back, then shows that none is
 * left and that the volume list is the baseline. Nothing else is touched. Fails with CLEANUP_FAILED otherwise.
 */
export async function removeRun(docker: DockerCli, nonce: string, baseline: readonly string[]): Promise<void> {
  const filter = `label=${DOCKER_LABEL_KEY}=${nonce}`;
  const errors: string[] = [];
  const ids = lines(await docker(['ps', '-aq', '--no-trunc', '--filter', filter]).catch((err: unknown) => {
    errors.push(`ps: ${message(err)}`);
    return '';
  }));
  for (const id of ids) {
    try {
      const label = (await docker(['inspect', id, '--format', `{{index .Config.Labels "${DOCKER_LABEL_KEY}"}}`])).trim();
      if (label !== nonce) {
        errors.push(`${id} carries another label; not removed`);
        continue;
      }
      await docker(['rm', '-f', id]);
    } catch (err) {
      // The container may be gone already (--rm); the check below decides.
      errors.push(`${id}: ${message(err)}`);
    }
  }
  const problems: string[] = [];
  try {
    const left = lines(await docker(['ps', '-aq', '--no-trunc', '--filter', filter]));
    if (left.length > 0) problems.push(`containers of this run remain: ${left.join(', ')}`);
    problems.push(...volumeProblems(baseline, await volumeNames(docker)));
  } catch (err) {
    problems.push(`the result could not be checked: ${message(err)}`);
  }
  if (problems.length > 0) throw new DockerServerError('CLEANUP_FAILED', `${problems.join('; ')}${errors.length ? ` (earlier: ${errors.join('; ')})` : ''}`);
}

async function withClient<T>(url: string, use: (client: pg.Client) => Promise<T>): Promise<T> {
  // A connection that never answers must not hang the run, nor the cleanup of its error path.
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

async function observe(url: string): Promise<ObservedDockerServer> {
  const row = await withClient(url, async (client) => {
    const { rows } = await client.query<{ v: string; d: string; r: boolean; id: string; dbs: string[]; app: boolean }>(
      `SELECT current_setting('server_version_num') AS v, current_setting('data_directory') AS d, pg_is_in_recovery() AS r,
              (SELECT system_identifier::text FROM pg_control_system()) AS id,
              ARRAY(SELECT datname::text FROM pg_database ORDER BY datname) AS dbs,
              EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lsc_app') AS app`,
    );
    return rows[0]!;
  });
  return Object.freeze({
    serverVersionNum: row.v,
    dataDirectory: row.d,
    systemIdentifier: row.id,
    inRecovery: row.r,
    databases: Object.freeze(row.dbs),
    appRoleExists: row.app,
  });
}

/** The image must be here, with the pinned digest; returns its PGDATA. Pulls only when absent and allowed. */
async function pinnedImage(deps: DockerDeps, allowPull: boolean): Promise<string> {
  const inspectDigests = async () =>
    ((JSON.parse(await deps.docker(['image', 'inspect', DOCKER_IMAGE, '--format', '{{json .RepoDigests}}'])) as string[] | null) ?? []);
  let digests: string[];
  try {
    digests = await inspectDigests();
  } catch (err) {
    if (!allowPull) throw new DockerServerError('COMMAND_FAILED', `the pinned image is not present and pulling is not allowed here (${message(err)})`);
    await deps.docker(['pull', DOCKER_IMAGE]);
    digests = await inspectDigests();
  }
  refuseImage(digests);
  return pgdataOf(JSON.parse(await deps.docker(['image', 'inspect', DOCKER_IMAGE, '--format', '{{json .Config.Env}}'])) as string[]);
}

export async function startDockerPostgresWith(deps: DockerDeps, options: DockerStartOptions = {}): Promise<DockerServer> {
  // Before anything is created or started. `deps.env` is what is checked; the docker CLI itself gets only the names
  // of CLI_ENV_NAMES from process.env, which holds no PG*, DOCKER_* or test variable. With the real dependencies the
  // two are the same environment; a test may pass another.
  refuseDockerEnvironment(deps.env);
  refuseContext(deps.platform, await deps.docker(['context', 'show']));
  refuseEngine(await deps.docker(['version', '--format', '{{.Server.Os}}']));
  const pgdata = await pinnedImage(deps, options.allowPull ?? false);

  const nonce = deps.nonce();
  const password = deps.password();
  const baseline = await volumeNames(deps.docker);
  let containerId: string | undefined;
  try {
    const out = await deps.docker(
      [
        'run', '-d', '--rm', '--name', `lsc-disposable-${nonce}`, '--label', `${DOCKER_LABEL_KEY}=${nonce}`,
        '--tmpfs', `${pgdata}:rw`, '-p', `127.0.0.1::${CONTAINER_PORT}`, '-e', 'POSTGRES_PASSWORD', '-e', INITDB_ARGS, DOCKER_IMAGE,
      ],
      { POSTGRES_PASSWORD: password },
    );
    // Docker prints the id of the new container; progress or warnings may come before it.
    const id = lines(out).at(-1) ?? '';
    if (!/^[0-9a-f]{64}$/.test(id)) throw new DockerServerError('COMMAND_FAILED', 'docker run printed no container id');
    containerId = id;

    const inspect = (JSON.parse(await deps.docker(['inspect', id])) as ContainerInspect[])[0];
    if (!inspect) throw new DockerServerError('IDENTITY_MISMATCH', 'docker inspect returned nothing');
    const container = containerProblems(inspect, { id, nonce, pgdata });
    if (container.length > 0) throw new DockerServerError('IDENTITY_MISMATCH', container.join('; '));
    const hostPort = hostPortOf(inspect)!;

    // The image's temporary start-up server listens on the socket only, so readiness is asked over TCP.
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      ready = await deps.docker(['exec', id, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'postgres']).then(() => true, () => false);
      if (!ready) await deps.pause(1000);
    }
    if (!ready) {
      const log = await deps.docker(['logs', '--tail', '40', id]).catch(() => '');
      throw new DockerServerError('NOT_READY', `the server did not answer in 60 s: ${log.slice(-1500)}`);
    }

    const insideId = (
      await deps.docker(['exec', id, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atc', 'SELECT system_identifier::text FROM pg_control_system()'])
    ).trim();
    const url = (database: string) => `postgres://postgres:${password}@127.0.0.1:${hostPort}/${database}`;
    const observed = await observe(url('postgres'));
    const problems = dockerIdentityProblems(observed, { pgdata, systemIdentifier: insideId });
    if (problems.length > 0) throw new DockerServerError('IDENTITY_MISMATCH', problems.join('; '));

    // The cluster must sort and encode like the one of the Windows provider (initdb --locale=C -E UTF8). PostgreSQL 16 has
    // no `lc_collate` setting (the server refused it): the collation is read from the catalog, where a new database
    // takes it from template1, which initdb made with the locale it was given.
    const text = await withClient(url('postgres'), async (client) =>
      (
        await client.query<{ c: string; e: string }>(
          `SELECT (SELECT datcollate FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()) AS c, current_setting('server_encoding') AS e`,
        )
      ).rows[0]!,
    );
    if (text.c !== 'C' || text.e !== 'UTF8') throw new DockerServerError('IDENTITY_MISMATCH', `collation ${text.c} and server_encoding ${text.e}, not C and UTF8`);

    // Negative control: a server that trusts every connection would also pass the checks above.
    const refused = await withClient(`postgres://postgres:wrong-${nonce}@127.0.0.1:${hostPort}/postgres`, async () => 'accepted').catch((err: unknown) => (err as { code?: string }).code ?? message(err));
    if (refused !== '28P01') throw new DockerServerError('IDENTITY_MISMATCH', `a wrong password was not refused by password authentication (${refused})`);

    const created = new Set<string>();
    let stopped: Promise<void> | undefined;
    const running = () => {
      if (stopped) throw new DockerServerError('STOPPED', 'this server has been stopped');
    };
    return Object.freeze({
      identity: Object.freeze({ ...observed, containerId: id, nonce, image: DOCKER_IMAGE, hostPort }),
      async createDatabase(name: string) {
        running();
        assertDatabaseName(name);
        await withClient(url('postgres'), (client) => client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`));
        created.add(name);
      },
      adminUrl(database: string) {
        running();
        if (!created.has(database)) throw new DockerServerError('UNKNOWN_DATABASE', `${JSON.stringify(database)} was not created here`);
        return url(database);
      },
      stop() {
        stopped ??= removeRun(deps.docker, nonce, baseline);
        return stopped;
      },
    });
  } catch (err) {
    // What was made is found by its label, also when the failure came before the id was known. A failed cleanup is
    // reported with the error that led to it.
    await removeRun(deps.docker, nonce, baseline).catch((cleanup: Error) => {
      throw new DockerServerError('CLEANUP_FAILED', `${cleanup.message}; after: ${message(err)}${containerId ? ` (container ${containerId})` : ''}`);
    });
    throw err;
  }
}

export function startDockerPostgres(options?: DockerStartOptions): Promise<DockerServer> {
  return startDockerPostgresWith(defaultDockerDeps(), options);
}

/** What a process that did not start the server needs to act on its container: plain data, so that it can be handed over. */
export interface ContainerHandle {
  readonly containerId: string;
  readonly nonce: string;
  readonly systemIdentifier: string;
}

export function handleOf(identity: DockerIdentity): ContainerHandle {
  return { containerId: identity.containerId, nonce: identity.nonce, systemIdentifier: identity.systemIdentifier };
}

/**
 * Runs `docker exec <container> <args>` in the container of the handle, after reading its label back (it must be the
 * nonce of this run) and reading its system identifier (it must be the one the provider saw). Either failing is
 * IDENTITY_MISMATCH and the command is not run. The check is made before every command, because any of them may
 * write. Returns stdout.
 */
export async function execIn(handle: ContainerHandle, args: readonly string[], docker: DockerCli = defaultDockerDeps().docker): Promise<string> {
  const label = (await docker(['inspect', handle.containerId, '--format', `{{index .Config.Labels "${DOCKER_LABEL_KEY}"}}`])).trim();
  if (label !== handle.nonce) throw new DockerServerError('IDENTITY_MISMATCH', 'the container does not carry the nonce of this run; nothing was run in it');
  const seen = (
    await docker(['exec', handle.containerId, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atc', 'SELECT system_identifier::text FROM pg_control_system()'])
  ).trim();
  if (seen !== handle.systemIdentifier) throw new DockerServerError('IDENTITY_MISMATCH', 'the system identifier of the container is not the one of this run; nothing was run in it');
  return docker(['exec', handle.containerId, ...args]);
}
