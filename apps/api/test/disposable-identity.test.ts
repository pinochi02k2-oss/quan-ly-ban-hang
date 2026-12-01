/**
 * The parts of the disposable PostgreSQL provider that need no server (ADR-018 D5, Proposed). The tests that
 * start a server are in disposable-server.harness.ts.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertDatabaseName,
  childEnvironment,
  cleanUpCluster,
  DisposableServerError,
  identityProblems,
  readPidFile,
  repositoryPreflightInput,
  type CleanupOperations,
  type Cluster,
  type ClusterState,
  type ExpectedServer,
  type ObservedServer,
} from '../../../packages/db/src/disposable';
import { POSTGRES_16_TREE_MANIFEST_SHA256 } from '../../../packages/db/src/disposable-policy';

const ROOT = path.join(__dirname, '../../..');

const EXPECTED: ExpectedServer = { dataDirectory: 'C:\\Temp\\lsc-disposable-a\\data', systemIdentifier: '7000000000000000001', port: 50123 };
const OBSERVED: ObservedServer = {
  serverVersionNum: '160016',
  dataDirectory: 'c:/temp/lsc-disposable-a/data',
  systemIdentifier: '7000000000000000001',
  listenAddresses: '127.0.0.1',
  unixSocketDirectories: '',
  port: 50123,
  pidFilePort: 50123,
  postmasterPid: 4242,
  inRecovery: false,
  databases: ['postgres', 'template0', 'template1'],
  appRoleExists: false,
};

describe('the provider uses only what the repository pins', () => {
  it('DSP-08 takes the tree, the manifest and its SHA-256 from fixed places; the caller adds only env and platform', () => {
    const env = { PATH: 'x' };
    expect(repositoryPreflightInput(env, 'win32')).toEqual({
      env,
      platform: 'win32',
      treeDir: path.join(ROOT, '.local', 'pg16', 'edb-16.16-2', 'pgsql'),
      manifestPath: path.join(ROOT, '.local', 'pg16', 'edb-16.16-2', 'MANIFEST-FULL.sha256'),
      manifestSha256: POSTGRES_16_TREE_MANIFEST_SHA256,
    });
  });

  it('DSP-08 a source scan finds no import of the migration runner and no TEST_DATABASE_ADMIN_URL', () => {
    const source = readFileSync(path.join(ROOT, 'packages/db/src/disposable.ts'), 'utf8');
    expect(source).not.toMatch(/\.\/(migrate|embedded|index)(\.ts)?['"]/);
    expect(source).not.toMatch(/TEST_DATABASE_ADMIN_URL|LSC_EMBEDDED_PG_BIN_DIR/);
  });
});

describe('what a PostgreSQL program is given', () => {
  // Node on Windows can add these from this process to a child, although the given environment does not name them.
  const ADDED_BY_NODE = ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'SYSTEMDRIVE', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR'];

  it('DSP-17 passes five variables', () => {
    const env = childEnvironment();
    expect(Object.keys(env).sort()).toEqual(['LC_ALL', 'PATH', 'SystemRoot', 'TEMP', 'TMP']);
    expect(env.PATH!.split(';')[0]).toBe(path.join(ROOT, '.local', 'pg16', 'edb-16.16-2', 'pgsql', 'bin'));
    expect(env.PATH!.split(';')).toHaveLength(2);
  });

  it('DSP-17 a real child sees those and what Node adds, and no variable of ours (the child is node, not PostgreSQL)', () => {
    const marked = ['PGHOST', 'DATABASE_URL', 'DATABASE_ADMIN_URL', 'TEST_DATABASE_ADMIN_URL', 'NODE_OPTIONS', 'LSC_MARKER'];
    const saved = marked.map((name) => [name, process.env[name]] as const);
    try {
      for (const name of marked) process.env[name] = name === 'NODE_OPTIONS' ? '--no-warnings' : 'must-not-be-passed';
      const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env)))'], {
        env: childEnvironment(),
        encoding: 'utf8',
      });
      expect(child.status).toBe(0);
      const names = (JSON.parse(child.stdout) as string[]).map((name) => name.toUpperCase());
      expect(names).toEqual(expect.arrayContaining(['LC_ALL', 'PATH', 'SYSTEMROOT', 'TEMP', 'TMP']));
      const others = names.filter((name) => !['LC_ALL', 'PATH', 'SYSTEMROOT', 'TEMP', 'TMP'].includes(name));
      expect(others.filter((name) => !ADDED_BY_NODE.includes(name))).toEqual([]);
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

describe('server identity', () => {
  it('DSP-09 accepts the server that was created, whatever the case and slashes of the Windows path', () => {
    expect(identityProblems(OBSERVED, EXPECTED)).toEqual([]);
  });

  it.each<[string, Partial<ObservedServer>]>([
    ['another version', { serverVersionNum: '160015' }],
    ['PostgreSQL 19', { serverVersionNum: '190000' }],
    ['another data directory', { dataDirectory: 'c:/temp/lsc-disposable-b/data' }],
    ['another system identifier', { systemIdentifier: '7000000000000000002' }],
    ['listening beyond loopback', { listenAddresses: '*' }],
    ['listening on a Unix socket', { unixSocketDirectories: 'C:/Temp' }],
    ['another port', { port: 5432 }],
    ['another port in postmaster.pid', { pidFilePort: 5432 }],
    ['no postmaster pid', { postmasterPid: 0 }],
    ['a standby', { inRecovery: true }],
    ['another database', { databases: ['lsc_dev', 'postgres', 'template0', 'template1'] }],
    ['the application role already there', { appRoleExists: true }],
  ])('DSP-09 refuses %s', (_label, change) => {
    expect(identityProblems({ ...OBSERVED, ...change }, EXPECTED)).toHaveLength(1);
  });
});

describe('database names', () => {
  it.each(['lsc_test_a', 'lsc_test_run_01'])('DSP-10 accepts %s', (name) => {
    expect(() => assertDatabaseName(name)).not.toThrow();
  });

  it.each(['lsc_dev', 'postgres', 'template1', 'lsc_test_', 'LSC_TEST_a', 'lsc_test_a;drop', 'lsc_test_a b', 'x_lsc_test_a', `lsc_test_${'a'.repeat(60)}`])(
    'DSP-10 refuses %s',
    (name) => {
      expect(() => assertDatabaseName(name)).toThrow(DisposableServerError);
    },
  );
});

describe('postmaster.pid', () => {
  // Reads only: nothing here calls anything of the provider that deletes.
  let dataDir: string;
  const pidFile = () => path.join(dataDir, 'postmaster.pid');

  beforeEach(() => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'lsc-pidfile-'));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('DSP-18 is "no file" only when there is no file', async () => {
    expect(await readPidFile(dataDir)).toBeUndefined();
  });

  it('DSP-18 gives the postmaster pid and the port of a complete file', async () => {
    writeFileSync(pidFile(), ['4242', dataDir, '1700000000', '50123', ''].join(String.fromCharCode(10)));
    expect(await readPidFile(dataDir)).toEqual({ pid: 4242, port: 50123 });
  });

  it.each(['', 'not a pid', '0', '-5', '12abc'])('DSP-18 is an error when the first line is %j', async (content) => {
    writeFileSync(pidFile(), content);
    await expect(readPidFile(dataDir)).rejects.toThrow(/CLEANUP_FAILED/);
  });

  it('DSP-18 is an error when the file is there and cannot be read', async () => {
    mkdirSync(pidFile());
    await expect(readPidFile(dataDir)).rejects.toThrow(/CLEANUP_FAILED/);
  });
});

describe('cleanup of a cluster, with the file system and the processes replaced', () => {
  // The paths do not exist and every operation is a stand-in: nothing can be read, signalled or deleted.
  const BASE = 'Z:/no-such/lsc-disposable-a';
  const PID = 4242;

  interface World {
    pidFile?: number | 'unreadable';
    alive?: number[];
    stopFails?: boolean;
    stopLeavesItRunning?: boolean;
    removeFails?: boolean;
  }

  function stand(world: World) {
    const calls: string[] = [];
    const alive = new Set(world.alive ?? []);
    let pidFile = world.pidFile;
    const operations: CleanupOperations = {
      async readPidFile() {
        if (pidFile === 'unreadable') throw new DisposableServerError('CLEANUP_FAILED', 'postmaster.pid cannot be read');
        return pidFile === undefined ? undefined : { pid: pidFile };
      },
      isAlive: (pid) => alive.has(pid),
      async stopServer(...args: unknown[]) {
        calls.push(['stop', ...args.slice(1)].join(' '));
        if (world.stopFails) throw new Error('pg_ctl stop failed');
        if (!world.stopLeavesItRunning) {
          alive.delete(PID);
          pidFile = undefined;
        }
      },
      async removeDirectory(directory) {
        calls.push(`remove ${directory}`);
        if (world.removeFails) throw new Error('EBUSY');
      },
    };
    return { calls, operations };
  }

  async function run(state: ClusterState, world: World, postmasterPid?: number, owned = new Set([BASE])) {
    const cluster: Cluster = { base: BASE, state, postmasterPid };
    const { calls, operations } = stand(world);
    let error: string | undefined;
    try {
      await cleanUpCluster(cluster, owned, operations, 200);
    } catch (err) {
      if (!(err instanceof DisposableServerError)) throw err;
      error = err.message;
    }
    return { calls, error, state: cluster.state, cluster, owned, operations };
  }

  it('DSP-20 does nothing at all with a directory that is not in the ownership registry', async () => {
    for (const state of ['NOT_STARTED', 'RUNNING_VERIFIED'] as const) {
      const result = await run(state, { pidFile: PID, alive: [PID] }, PID, new Set(['Z:/no-such/another']));
      expect(result.error).toMatch(/CLEANUP_FAILED.*not a directory/);
      expect(result.calls).toEqual([]);
      expect(result.state).toBe(state);
    }
  });

  it('DSP-20 removes the directory of a cluster that was never started', async () => {
    const result = await run('NOT_STARTED', {});
    expect(result.error).toBeUndefined();
    expect(result.calls).toEqual([`remove ${BASE}`]);
  });

  it.each<[string, World]>([
    ['there is no postmaster.pid', {}],
    ['postmaster.pid cannot be read', { pidFile: 'unreadable' }],
    ['pg_ctl has ended and the pid in the file is no process', { pidFile: PID }],
    ['a process with the pid in the file is alive', { pidFile: PID, alive: [PID] }],
  ])('DSP-21 keeps the directory after an attempted start that was not verified, when %s', async (_label, world) => {
    const result = await run('START_ATTEMPTED', world);
    expect(result.error).toMatch(/CLEANUP_FAILED/);
    expect(result.error).toContain(path.join(BASE, 'data'));
    expect(result.calls).toEqual([]); // neither removed nor signalled
    expect(result.state).toBe('CLEANUP_FAILED');
  });

  it('DSP-21 names the pid it read, and a second call does nothing either', async () => {
    const result = await run('START_ATTEMPTED', { pidFile: PID, alive: [PID] });
    expect(result.error).toContain(`postmaster.pid names ${PID}`);
    await expect(cleanUpCluster(result.cluster, result.owned, result.operations, 200)).rejects.toThrow(/CLEANUP_FAILED/);
    expect(result.calls).toEqual([]);
  });

  it.each<[string, World, string[]]>([
    ['it is running', { pidFile: PID, alive: [PID] }, ['stop', `remove ${BASE}`]],
    ['it has already gone and left no file', {}, [`remove ${BASE}`]],
    ['it has already gone and left its file, which is not signalled', { pidFile: PID }, [`remove ${BASE}`]],
  ])('DSP-22 removes the directory of a verified server once it is shown to be stopped: %s', async (_label, world, calls) => {
    const result = await run('RUNNING_VERIFIED', world, PID);
    expect(result.error).toBeUndefined();
    expect(result.calls).toEqual(calls);
    expect(result.state).toBe('STOPPED_VERIFIED');
  });

  it.each<[string, World, string[]]>([
    ['it is alive and postmaster.pid is gone', { alive: [PID] }, []],
    ['postmaster.pid cannot be read', { pidFile: 'unreadable', alive: [PID] }, []],
    ['postmaster.pid names another process', { pidFile: 999, alive: [999] }, []],
    ['the stop fails, with no second attempt', { pidFile: PID, alive: [PID], stopFails: true }, ['stop']],
    ['it is still alive after a stop that reported success', { pidFile: PID, alive: [PID], stopLeavesItRunning: true }, ['stop']],
    ['the removal fails', {}, [`remove ${BASE}`]],
  ])('DSP-23 reports CLEANUP_FAILED for a verified server when %s', async (label, world, calls) => {
    const result = await run('RUNNING_VERIFIED', label === 'the removal fails' ? { removeFails: true } : world, PID);
    expect(result.error).toMatch(/CLEANUP_FAILED/);
    expect(result.error).toContain(String(PID));
    expect(result.calls).toEqual(calls);
    expect(result.state).toBe('CLEANUP_FAILED');
  });

  it('DSP-23 a source scan finds the fast stop mode only, no other', () => {
    const source = readFileSync(path.join(ROOT, 'packages/db/src/disposable.ts'), 'utf8');
    expect(source).toContain("'-m', 'fast'");
    expect(source).not.toMatch(/immediate|'smart'|SIGKILL|SIGTERM|SIGQUIT/);
  });

  it('DSP-23 keeps a "verified" cluster that has no postmaster pid', async () => {
    const result = await run('RUNNING_VERIFIED', {});
    expect(result.error).toMatch(/CLEANUP_FAILED/);
    expect(result.calls).toEqual([]);
  });
});
