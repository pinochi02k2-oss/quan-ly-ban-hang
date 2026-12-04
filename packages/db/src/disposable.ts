/**
 * A PostgreSQL 16.16 server that is created here, used by this process and destroyed here (ADR-018 D5,
 * Proposed). Windows only. It takes no URL, directory or binary path, so it cannot be pointed at a server that
 * already exists. It runs no migration.
 *
 * A cluster moves NOT_STARTED -> START_ATTEMPTED -> RUNNING_VERIFIED -> STOPPED_VERIFIED, or to CLEANUP_FAILED.
 * Its directory is removed only if no start was ever attempted, or its verified postmaster is shown to be gone.
 * "No postmaster.pid" or "pg_ctl has ended" never shows that. The only process id kept is the postmaster's, read
 * from postmaster.pid; the ids of the pg_ctl processes started here are not used for anything.
 *
 * Not covered: a process that is killed leaves its server running and its directory behind; a kept directory (and
 * any server in it) is for a person to deal with; the postmaster being gone is not a check of its child processes.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { POSTGRES_16_TREE_MANIFEST_SHA256, preflight, type PreflightInput } from './disposable-policy.ts';

const INSTALL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.local/pg16/edb-16.16-2');
const BIN = path.join(INSTALL, 'pgsql', 'bin');
const SERVER_VERSION_NUM = '160016';
const DATABASE_NAME = /^lsc_test_[a-z0-9_]{1,50}$/;

export type ServerErrorCode = 'COMMAND_FAILED' | 'IDENTITY_MISMATCH' | 'INVALID_DATABASE_NAME' | 'UNKNOWN_DATABASE' | 'STOPPED' | 'CLEANUP_FAILED';

export class DisposableServerError extends Error {
  readonly code: ServerErrorCode;
  constructor(code: ServerErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'DisposableServerError';
    this.code = code;
  }
}

/** What the running server says about itself, plus what its postmaster.pid says. */
export interface ObservedServer {
  readonly serverVersionNum: string;
  readonly dataDirectory: string;
  readonly systemIdentifier: string;
  readonly listenAddresses: string;
  /** Empty: no Unix-domain socket. */
  readonly unixSocketDirectories: string;
  readonly port: number;
  readonly pidFilePort: number;
  /** Line 1 of postmaster.pid. Not the id of a pg_ctl process. */
  readonly postmasterPid: number;
  readonly inRecovery: boolean;
  readonly databases: readonly string[];
  readonly appRoleExists: boolean;
}

/** What was created: known before the server answers. */
export interface ExpectedServer {
  readonly dataDirectory: string;
  readonly systemIdentifier: string;
  readonly port: number;
}

export interface DisposableServer {
  /** As observed after the start. */
  readonly identity: ObservedServer;
  createDatabase(name: string): Promise<void>;
  /** Superuser URL of a database that createDatabase() made, and of no other. */
  adminUrl(database: string): string;
  /** Stops the server and removes its directory. Further calls return the same outcome. */
  stop(): Promise<void>;
}

/** Where the provider looks, whatever the caller wants: only the environment and the platform are passed in. */
export function repositoryPreflightInput(env: PreflightInput['env'], platform: string): PreflightInput {
  return {
    env,
    platform,
    treeDir: path.join(INSTALL, 'pgsql'),
    manifestPath: path.join(INSTALL, 'MANIFEST-FULL.sha256'),
    manifestSha256: POSTGRES_16_TREE_MANIFEST_SHA256,
  };
}

/** Windows paths: case and the direction of the slashes do not matter. */
const samePath = (a: string, b: string) => path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase();

export function identityProblems(observed: ObservedServer, expected: ExpectedServer): string[] {
  const checks: [boolean, string][] = [
    [observed.serverVersionNum === SERVER_VERSION_NUM, `server_version_num ${observed.serverVersionNum}`],
    [samePath(observed.dataDirectory, expected.dataDirectory), 'data_directory is not the directory created here'],
    [observed.systemIdentifier === expected.systemIdentifier, 'system identifier differs from the initialised cluster'],
    [observed.listenAddresses === '127.0.0.1', `listen_addresses ${observed.listenAddresses}`],
    [observed.unixSocketDirectories === '', `unix_socket_directories ${observed.unixSocketDirectories}`],
    [observed.port === expected.port, `port ${observed.port}`],
    [observed.pidFilePort === expected.port, `postmaster.pid names port ${observed.pidFilePort}`],
    [observed.postmasterPid > 0, 'no postmaster pid'],
    [!observed.inRecovery, 'the server is in recovery'],
    [observed.databases.join() === 'postgres,template0,template1', `databases ${observed.databases.join(', ')}`],
    [!observed.appRoleExists, 'role lsc_app already exists'],
  ];
  return checks.filter(([ok]) => !ok).map(([, problem]) => problem);
}

export function assertDatabaseName(name: string): void {
  if (!DATABASE_NAME.test(name)) throw new DisposableServerError('INVALID_DATABASE_NAME', `${JSON.stringify(name)} is not lsc_test_*`);
}

/**
 * The five variables this provider passes to a PostgreSQL program; it passes no other.
 *
 * A child can see more than these: Node on Windows may add HOMEDRIVE, HOMEPATH, LOGONSERVER, SYSTEMDRIVE,
 * USERDOMAIN, USERNAME, USERPROFILE and WINDIR from this process. That was observed with a Node child only; what a
 * PostgreSQL program receives, or passes to its own children, was not checked.
 */
export function childEnvironment(): Record<string, string> {
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const temp = os.tmpdir();
  return { SystemRoot: systemRoot, TEMP: temp, TMP: temp, PATH: `${BIN};${path.join(systemRoot, 'System32')}`, LC_ALL: 'C' };
}

/**
 * Runs one of the pinned programs. Output is collected only for programs that end with their children: the
 * server that "pg_ctl start" leaves behind would keep the pipes open.
 */
function run(program: 'initdb' | 'pg_controldata' | 'pg_ctl', args: string[], collect = true): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(BIN, `${program}.exe`), args, {
      env: childEnvironment(),
      stdio: collect ? ['ignore', 'pipe', 'pipe'] : 'ignore',
      windowsHide: true,
    });
    let output = '';
    child.stdout?.on('data', (d) => (output += d));
    child.stderr?.on('data', (d) => (output += d));
    child.on('error', (err) => reject(new DisposableServerError('COMMAND_FAILED', `${program}: ${err.message}`)));
    child.on(collect ? 'close' : 'exit', (code) =>
      code === 0 ? resolve(output) : reject(new DisposableServerError('COMMAND_FAILED', `${program} exited with ${code}: ${output.slice(-2000)}`)),
    );
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))));
    });
  });
}

/**
 * postmaster.pid: line 1 is the postmaster's pid, line 4 the port. Undefined only when there is no such file. A
 * file that is there and cannot be read, or names no process, is an error: it must never be taken to mean "no
 * server".
 */
export async function readPidFile(dataDir: string): Promise<{ pid: number; port: number } | undefined> {
  let text: string;
  try {
    text = await readFile(path.join(dataDir, 'postmaster.pid'), 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return undefined;
    throw new DisposableServerError('CLEANUP_FAILED', `postmaster.pid in ${dataDir} cannot be read: ${code}`);
  }
  const lines = text.split('\n');
  const pid = Number(lines[0]?.trim());
  if (!Number.isInteger(pid) || pid <= 0) throw new DisposableServerError('CLEANUP_FAILED', `postmaster.pid in ${dataDir} names no process`);
  return { pid, port: Number(lines[3]?.trim() || 0) };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0); // signal 0 only asks whether the process exists
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export type ClusterState = 'NOT_STARTED' | 'START_ATTEMPTED' | 'RUNNING_VERIFIED' | 'STOPPED_VERIFIED' | 'CLEANUP_FAILED';

export interface Cluster {
  /** The directory made for this cluster; its data directory is "data" inside it. */
  readonly base: string;
  state: ClusterState;
  /** Set only together with RUNNING_VERIFIED. */
  postmasterPid?: number;
}

/** Everything the cleanup does outside itself, so that a test can replace all of it. */
export interface CleanupOperations {
  readPidFile(dataDir: string): Promise<{ pid: number } | undefined>;
  isAlive(pid: number): boolean;
  /** "pg_ctl stop -m fast" on this data directory. There is no harsher second attempt. */
  stopServer(dataDir: string): Promise<void>;
  removeDirectory(directory: string): Promise<void>;
}

/**
 * Removes the directory of a cluster if, and only if, its state allows it; otherwise it keeps everything and fails
 * with CLEANUP_FAILED. A server is asked to stop only through pg_ctl, in fast mode, and only while postmaster.pid
 * names the pid that was verified. That pid is all the ownership rests on: a pid reused by the system after the
 * server died is not detected (a known, accepted limit). "owned" is the registry of the directories that may be
 * touched at all. A removal that fails part-way can leave a directory partly deleted.
 */
export async function cleanUpCluster(
  cluster: Cluster,
  owned: ReadonlySet<string>,
  operations: CleanupOperations,
  waitMs = 10_000,
): Promise<void> {
  if (!owned.has(cluster.base)) {
    throw new DisposableServerError('CLEANUP_FAILED', `${cluster.base} is not a directory this process made for a disposable server`);
  }
  const dataDir = path.join(cluster.base, 'data');
  const { postmasterPid } = cluster;
  const failed = (why: string) => {
    cluster.state = 'CLEANUP_FAILED';
    const pid = postmasterPid ? `, postmaster pid ${postmasterPid}` : '';
    return new DisposableServerError('CLEANUP_FAILED', `${why} (data directory ${dataDir}${pid})`);
  };
  const message = (err: unknown) => (err as Error).message;
  const remove = async () => {
    try {
      await operations.removeDirectory(cluster.base);
    } catch (err) {
      throw failed(`the removal failed and may have been partial: ${message(err)}`);
    }
  };

  switch (cluster.state) {
    case 'STOPPED_VERIFIED':
      return;
    case 'CLEANUP_FAILED':
      throw failed('an earlier cleanup failed; the directory is kept');
    case 'NOT_STARTED':
      await remove();
      return;
    case 'START_ATTEMPTED': {
      // Read for the report only: nothing found or not found here shows that no server is coming up.
      const seen = await operations.readPidFile(dataDir).then(
        (file) => (file ? `postmaster.pid names ${file.pid}` : 'there is no postmaster.pid'),
        message,
      );
      throw failed(`a start was attempted and no server of it was verified (${seen}); nothing was signalled, the directory is kept`);
    }
    case 'RUNNING_VERIFIED':
      break;
  }

  if (!postmasterPid) throw failed('no verified postmaster pid; the directory is kept');
  const file = await operations.readPidFile(dataDir).catch((err: unknown) => {
    throw failed(`${message(err)}; nothing was signalled, the directory is kept`);
  });
  if (file && file.pid !== postmasterPid) {
    throw failed(`postmaster.pid names ${file.pid}, not the verified server; nothing was signalled, the directory is kept`);
  }
  if (operations.isAlive(postmasterPid)) {
    // Asked to stop only while its own postmaster.pid names the verified postmaster.
    if (file) {
      await operations.stopServer(dataDir).catch((err: unknown) => {
        throw failed(`pg_ctl stop failed: ${message(err)}; the directory is kept`);
      });
    }
    for (let waited = 0; operations.isAlive(postmasterPid) && waited < waitMs; waited += 100) {
      await new Promise((r) => setTimeout(r, 100));
    }
    if (operations.isAlive(postmasterPid)) throw failed('the server is still running; the directory is kept');
  }
  cluster.state = 'STOPPED_VERIFIED';
  await remove();
}

const PREFIX = 'lsc-disposable-';

/** The directories this process made and has not removed. Nothing else is ever removed. */
const owned = new Set<string>();

const OPERATIONS: CleanupOperations = {
  readPidFile,
  isAlive: alive,
  stopServer: async (dataDir) => {
    await run('pg_ctl', ['-D', dataDir, '-m', 'fast', '-w', '-t', '60', 'stop']);
  },
  removeDirectory: (directory) => rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
};

async function dispose(cluster: Cluster): Promise<void> {
  await cleanUpCluster(cluster, owned, OPERATIONS);
  owned.delete(cluster.base);
}

async function withClient<T>(url: string, use: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

async function observe(url: string, dataDir: string): Promise<ObservedServer> {
  const row = await withClient(url, async (client) => {
    const { rows } = await client.query<{
      v: string;
      d: string;
      l: string;
      u: string;
      p: string;
      r: boolean;
      id: string;
      dbs: string[];
      app: boolean;
    }>(
      `SELECT current_setting('server_version_num') AS v, current_setting('data_directory') AS d,
              current_setting('listen_addresses') AS l,
              current_setting('unix_socket_directories') AS u, current_setting('port') AS p, pg_is_in_recovery() AS r,
              (SELECT system_identifier::text FROM pg_control_system()) AS id,
              ARRAY(SELECT datname::text FROM pg_database ORDER BY datname) AS dbs,
              EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lsc_app') AS app`,
    );
    return rows[0]!;
  });
  const pidFile = await readPidFile(dataDir);
  return Object.freeze({
    serverVersionNum: row.v,
    dataDirectory: await realpath(row.d),
    systemIdentifier: row.id,
    listenAddresses: row.l,
    unixSocketDirectories: row.u,
    port: Number(row.p),
    pidFilePort: pidFile?.port ?? 0,
    postmasterPid: pidFile?.pid ?? 0,
    inRecovery: row.r,
    databases: Object.freeze(row.dbs),
    appRoleExists: row.app,
  });
}

/** For the tests of failed starts. The identity checks apply whatever these do. */
export interface StartHooks {
  /** After initdb, before "pg_ctl start". */
  beforeStart?(dataDirectory: string): void;
  /** After "pg_ctl start" succeeded, before the server is verified. */
  afterStart?(dataDirectory: string): void;
  /** Problems added to those of the identity checks, after the server was verified or not. */
  extraCheck?(observed: ObservedServer): string[];
}

async function start(hooks: StartHooks): Promise<DisposableServer> {
  // Before anything is created or started.
  await preflight(repositoryPreflightInput(process.env, process.platform));

  const base = await mkdtemp(path.join(os.tmpdir(), PREFIX));
  owned.add(base);
  const cluster: Cluster = { base, state: 'NOT_STARTED' };
  const dataDir = path.join(base, 'data');
  try {
    await mkdir(dataDir);
    const password = randomBytes(24).toString('hex');
    const passwordFile = path.join(base, 'password');
    await writeFile(passwordFile, password, { flag: 'wx' });
    try {
      await run('initdb', ['-D', dataDir, '-U', 'postgres', '--auth=scram-sha-256', `--pwfile=${passwordFile}`, '-E', 'UTF8', '--locale=C']);
    } finally {
      await rm(passwordFile, { force: true });
    }
    const control = await run('pg_controldata', ['-D', dataDir]);
    const systemIdentifier = /^Database system identifier:\s+(\d+)/m.exec(control)?.[1];
    if (!systemIdentifier) throw new DisposableServerError('COMMAND_FAILED', 'pg_controldata printed no system identifier');

    const port = await freePort();
    const log = path.join(base, 'server.log');
    hooks.beforeStart?.(dataDir);
    // From here on a server may exist, whatever the outcome of the command.
    cluster.state = 'START_ATTEMPTED';
    await run('pg_ctl', ['-D', dataDir, '-o', `-p ${port} -h 127.0.0.1`, '-l', log, '-w', '-t', '60', 'start'], false).catch(async (err) => {
      const tail = (await readFile(log, 'utf8').catch(() => '')).slice(-2000);
      throw new DisposableServerError('COMMAND_FAILED', `${(err as Error).message}\n${tail}`);
    });
    hooks.afterStart?.(dataDir);

    const url = (database: string) => `postgres://postgres:${password}@127.0.0.1:${port}/${database}`;
    // The password is random, so another server that took the port would refuse it.
    const observed = await observe(url('postgres'), dataDir);
    const expected = { dataDirectory: await realpath(dataDir), systemIdentifier, port };
    const problems = identityProblems(observed, expected);
    if (problems.length === 0 && alive(observed.postmasterPid)) {
      cluster.postmasterPid = observed.postmasterPid;
      cluster.state = 'RUNNING_VERIFIED';
    } else if (problems.length === 0) {
      problems.push('the postmaster is not running');
    }
    problems.push(...(hooks.extraCheck?.(observed) ?? []));
    if (problems.length > 0) throw new DisposableServerError('IDENTITY_MISMATCH', problems.join('; '));

    const created = new Set<string>();
    let stopped: Promise<void> | undefined;
    const running = () => {
      if (stopped) throw new DisposableServerError('STOPPED', 'this server has been stopped');
    };
    return Object.freeze({
      identity: observed,
      async createDatabase(name: string) {
        running();
        assertDatabaseName(name);
        await withClient(url('postgres'), (client) => client.query(`CREATE DATABASE ${client.escapeIdentifier(name)}`));
        created.add(name);
      },
      adminUrl(database: string) {
        running();
        if (!created.has(database)) throw new DisposableServerError('UNKNOWN_DATABASE', `${JSON.stringify(database)} was not created here`);
        return url(database);
      },
      stop() {
        stopped ??= dispose(cluster);
        return stopped;
      },
    });
  } catch (err) {
    // A failed cleanup is reported with the error that led to it.
    await dispose(cluster).catch((cleanup: Error) => {
      throw new DisposableServerError('CLEANUP_FAILED', `${cleanup.message}; after: ${(err as Error).message}`);
    });
    throw err;
  }
}

export function startDisposablePostgres(): Promise<DisposableServer> {
  return start({});
}

export function startDisposablePostgresForTest(hooks: StartHooks): Promise<DisposableServer> {
  return start(hooks);
}
