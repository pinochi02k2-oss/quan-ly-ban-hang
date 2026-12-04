/**
 * The disposable PostgreSQL provider with real servers (ADR-018 D5, Proposed). Starts PostgreSQL 16.16 from
 * .local/pg16 on Windows; runs no migration. Run only with vitest.harness.config.ts: it is not part of
 * `npm test`, which has its own database setup and also runs on Linux.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  childEnvironment,
  DisposableServerError,
  startDisposablePostgres,
  startDisposablePostgresForTest,
  type DisposableServer,
  type ObservedServer,
} from '../../../packages/db/src/disposable';
import { DisposableRefused } from '../../../packages/db/src/disposable-policy';

const leftovers = () => readdirSync(os.tmpdir()).filter((name) => name.startsWith('lsc-disposable-'));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const portAnswers = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

async function query<T extends pg.QueryResultRow>(url: string, sql: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

/** 'ok', or the SQLSTATE of the refused login. */
async function login(url: string): Promise<string> {
  try {
    await query(url, 'SELECT 1');
    return 'ok';
  } catch (err) {
    return (err as { code?: string }).code ?? (err as Error).message;
  }
}

/**
 * Removes what the provider rightly refused to remove. Stops with pg_ctl on that data directory, and refuses any
 * path that is not a disposable-server directory directly in the temporary directory.
 */
function removeByHand(dataDirectory: string): void {
  const base = path.dirname(dataDirectory);
  const real = (target: string) => realpathSync.native(target).toLowerCase();
  if (real(path.dirname(base)) !== real(os.tmpdir()) || !path.basename(base).startsWith('lsc-disposable-')) {
    throw new Error(`refusing to remove ${base}`);
  }
  if (existsSync(path.join(dataDirectory, 'postmaster.pid'))) {
    const env = childEnvironment();
    const stop = spawnSync(path.join(env.PATH!.split(';')[0]!, 'pg_ctl.exe'), ['-D', dataDirectory, '-m', 'fast', '-w', 'stop'], { env });
    expect(stop.status).toBe(0);
  }
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

let before: string[];

beforeAll(() => {
  before = leftovers();
});

afterAll(() => {
  // Nothing this run created may be left behind.
  expect(leftovers().filter((name) => !before.includes(name))).toEqual([]);
});

describe('refusals before anything starts', () => {
  it.each(['PGHOST', 'TEST_DATABASE_ADMIN_URL'])('DSP-11 with %s set it refuses, and creates no directory', async (name) => {
    const had = leftovers();
    process.env[name] = 'set-by-the-test';
    try {
      await expect(startDisposablePostgres()).rejects.toThrow(DisposableRefused);
    } finally {
      delete process.env[name];
    }
    expect(leftovers()).toEqual(had);
  });
});

describe('a started server', () => {
  let first: DisposableServer;
  let second: DisposableServer;
  let urlA: string;
  let urlB: string;

  beforeAll(async () => {
    first = await startDisposablePostgres();
    second = await startDisposablePostgres();
    await first.createDatabase('lsc_test_a');
    await second.createDatabase('lsc_test_b');
    urlA = first.adminUrl('lsc_test_a');
    urlB = second.adminUrl('lsc_test_b');
  }, 300_000);

  afterAll(async () => {
    await first?.stop();
    await second?.stop();
  }, 120_000);

  it('DSP-12 is PostgreSQL 16.16 in its own new directory, listening on TCP loopback and no Unix socket, with nothing in it yet', async () => {
    const { identity } = first;
    expect(identity.serverVersionNum).toBe('160016');
    expect(identity.dataDirectory).toMatch(/lsc-disposable-[^\\/]+[\\/]data$/i);
    expect(identity.listenAddresses).toBe('127.0.0.1');
    expect(identity.unixSocketDirectories).toBe('');
    expect(identity.databases).toEqual(['postgres', 'template0', 'template1']);
    expect(identity.appRoleExists).toBe(false);
    expect(identity.systemIdentifier).toMatch(/^\d{10,}$/);
    expect(alive(identity.postmasterPid)).toBe(true);
    const [row] = await query<{ id: string; v: string }>(
      urlA,
      "SELECT system_identifier::text AS id, current_setting('server_version_num') AS v FROM pg_control_system()",
    );
    expect(row).toEqual({ id: identity.systemIdentifier, v: '160016' });
  });

  it('DSP-13 two servers share nothing: identifier, port, directory and password', async () => {
    expect(second.identity.systemIdentifier).not.toBe(first.identity.systemIdentifier);
    expect(second.identity.port).not.toBe(first.identity.port);
    expect(second.identity.dataDirectory).not.toBe(first.identity.dataDirectory);
    expect(new URL(urlB).password).not.toBe(new URL(urlA).password);
    expect(new URL(urlA).password).toMatch(/^[0-9a-f]{48}$/);

    expect(await login(urlA)).toBe('ok');
    const crossed = new URL(urlA);
    crossed.password = new URL(urlB).password;
    expect(await login(crossed.toString())).toBe('28P01');
    crossed.password = 'postgres';
    expect(await login(crossed.toString())).toBe('28P01');
  });

  it('DSP-14 gives URLs only for databases it created, and runs no migration', async () => {
    for (const name of ['postgres', 'lsc_dev', 'lsc_test_b', 'lsc_test_never']) {
      expect(() => first.adminUrl(name), name).toThrow(DisposableServerError);
    }
    await expect(first.createDatabase('lsc_dev')).rejects.toThrow(DisposableServerError);
    const [row] = await query<{ history: string | null; tables: number }>(
      urlA,
      "SELECT to_regclass('public.schema_migrations')::text AS history, (SELECT count(*)::int FROM pg_tables WHERE schemaname = 'public') AS tables",
    );
    expect(row).toEqual({ history: null, tables: 0 });
  });

  it('DSP-15 stop() ends the process, closes the port and removes the directory; a second stop() is harmless', async () => {
    const { postmasterPid, port, dataDirectory } = second.identity;
    expect(await portAnswers(port)).toBe(true);
    await second.stop();
    await second.stop();
    expect(alive(postmasterPid)).toBe(false);
    expect(await portAnswers(port)).toBe(false);
    expect(existsSync(path.dirname(dataDirectory))).toBe(false);
    expect(() => second.adminUrl('lsc_test_b')).toThrow(DisposableServerError);
    await expect(second.createDatabase('lsc_test_c')).rejects.toThrow(DisposableServerError);
  }, 120_000);
});

describe('a failure after the server was verified', () => {
  it('DSP-16 the verified server is stopped and its directory removed', async () => {
    let seen: ObservedServer | undefined;
    await expect(
      startDisposablePostgresForTest({
        extraCheck: (observed) => {
          seen = observed;
          return ['refused by the test'];
        },
      }),
    ).rejects.toThrow(/IDENTITY_MISMATCH.*refused by the test/);
    expect(seen).toBeDefined();
    expect(alive(seen!.postmasterPid)).toBe(false);
    expect(await portAnswers(seen!.port)).toBe(false);
    expect(existsSync(path.dirname(seen!.dataDirectory))).toBe(false);
  }, 180_000);
});

describe('a server whose postmaster.pid cannot be trusted', () => {
  it.each(['damaged', 'missing'] as const)(
    'DSP-19 stop() keeps the directory and leaves the process when postmaster.pid is %s',
    async (how) => {
      const server = await startDisposablePostgres();
      const { postmasterPid, port, dataDirectory } = server.identity;
      const pidFile = path.join(dataDirectory, 'postmaster.pid');
      const saved = readFileSync(pidFile, 'utf8');
      try {
        if (how === 'damaged') writeFileSync(pidFile, 'damaged');
        else renameSync(pidFile, `${pidFile}.aside`);
        await expect(server.stop()).rejects.toThrow(/CLEANUP_FAILED/);
        expect(alive(postmasterPid)).toBe(true);
        expect(existsSync(path.join(dataDirectory, 'PG_VERSION'))).toBe(true);
      } finally {
        // Put it back and remove the server, whatever the assertions said.
        writeFileSync(pidFile, saved);
        rmSync(`${pidFile}.aside`, { force: true });
        removeByHand(dataDirectory);
      }
      expect(alive(postmasterPid)).toBe(false);
      expect(await portAnswers(port)).toBe(false);
      expect(existsSync(path.dirname(dataDirectory))).toBe(false);
    },
    180_000,
  );
});

describe('a start that was attempted and not verified', () => {
  it('DSP-24 keeps the directory when pg_ctl start itself fails and leaves no postmaster.pid', async () => {
    let dataDirectory = '';
    try {
      await expect(
        startDisposablePostgresForTest({
          beforeStart: (directory) => {
            dataDirectory = directory;
            appendFileSync(path.join(directory, 'postgresql.conf'), `${String.fromCharCode(10)}no_such_setting = 1${String.fromCharCode(10)}`);
          },
        }),
      ).rejects.toThrow(/CLEANUP_FAILED[\s\S]*there is no postmaster\.pid[\s\S]*after: COMMAND_FAILED/);
      expect(existsSync(path.join(dataDirectory, 'PG_VERSION'))).toBe(true);
      expect(existsSync(path.join(dataDirectory, 'postmaster.pid'))).toBe(false);
    } finally {
      if (dataDirectory) removeByHand(dataDirectory);
    }
  }, 180_000);

  it('DSP-25 keeps the directory and does not signal the server when it fails before verification', async () => {
    let dataDirectory = '';
    let pid = 0;
    try {
      await expect(
        startDisposablePostgresForTest({
          afterStart: (directory) => {
            dataDirectory = directory;
            pid = Number(readFileSync(path.join(directory, 'postmaster.pid'), 'utf8').split(String.fromCharCode(10))[0]);
            throw new Error('failed by the test before verification');
          },
        }),
      ).rejects.toThrow(/CLEANUP_FAILED[\s\S]*postmaster\.pid names \d+[\s\S]*failed by the test/);
      expect(alive(pid)).toBe(true);
      expect(existsSync(path.join(dataDirectory, 'PG_VERSION'))).toBe(true);
    } finally {
      if (dataDirectory) removeByHand(dataDirectory);
    }
    expect(alive(pid)).toBe(false);
  }, 180_000);
});
