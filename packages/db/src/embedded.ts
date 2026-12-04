import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

export interface EmbeddedPostgresHandle {
  port: number;
  /** Superuser URL for the given database name. */
  adminUrl(database: string): string;
  createDatabase(name: string): Promise<void>;
  stop(): Promise<void>;
}

interface Options {
  dataDir: string;
  port?: number;
  persistent?: boolean;
  password?: string;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === 'object' && addr ? resolve(addr.port) : reject(new Error('no port'))));
    });
  });
}

/**
 * Starts a real PostgreSQL server from npm-distributed binaries. Used for tests and for local
 * development on machines without Docker. Not for production.
 */
export async function startEmbeddedPostgres(opts: Options): Promise<EmbeddedPostgresHandle> {
  const port = opts.port ?? (await freePort());
  const password = opts.password ?? 'postgres';
  await mkdir(opts.dataDir, { recursive: true });
  const adminUrl = (db: string) => `postgres://postgres:${encodeURIComponent(password)}@127.0.0.1:${port}/${db}`;

  if (process.platform !== 'win32' && process.env[BIN_DIR_ENV]) throw new Error(`${BIN_DIR_ENV} is supported on Windows only`);

  if (process.platform === 'win32') {
    const binDir = await windowsBinDir();
    return startWithPgCtl(binDir, { ...opts, port, password }, adminUrl);
  }

  const server = new EmbeddedPostgres({
    databaseDir: opts.dataDir,
    user: 'postgres',
    password,
    port,
    persistent: opts.persistent ?? false,
    onLog: () => {},
  });
  if (!(await exists(path.join(opts.dataDir, 'PG_VERSION')))) await server.initialise();
  await server.start();
  return { port, adminUrl, createDatabase: (name) => server.createDatabase(name), stop: () => server.stop() };
}

/**
 * Names the `bin` directory of the PostgreSQL binaries to use instead of the installed package, so that a run
 * can use another major version without changing the project dependency. Windows only. Never falls back.
 */
const BIN_DIR_ENV = 'LSC_EMBEDDED_PG_BIN_DIR';

async function namedBinDir(dir: string): Promise<string> {
  const binDir = path.resolve(dir);
  for (const name of ['initdb.exe', 'pg_ctl.exe', 'postgres.exe']) {
    if (!(await exists(path.join(binDir, name)))) throw new Error(`${BIN_DIR_ENV}: ${name} not found in ${binDir}`);
  }
  return binDir;
}

// ---------------------------------------------------------------- Windows

/**
 * Windows' CreateProcess cannot start executables whose path exceeds 260 characters, which deeply
 * nested checkouts hit easily. In that case the binaries are copied once to a short temp path.
 */
async function windowsBinDir(): Promise<string> {
  const named = process.env[BIN_DIR_ENV];
  if (named) return namedBinDir(named);
  const pkg = '@embedded-postgres/windows-x64';
  const bins = (await import(pkg)) as { initdb: string };
  const nativeDir = path.resolve(path.dirname(bins.initdb), '..');
  if (bins.initdb.length < 240) return path.dirname(bins.initdb);

  const target = path.join(os.tmpdir(), 'lsc-pg-native');
  const marker = path.join(target, '.lsc-source');
  const current = await readFile(marker, 'utf8').catch(() => '');
  if (current !== nativeDir) {
    await rm(target, { recursive: true, force: true });
    await cp(nativeDir, target, { recursive: true });
    await writeFile(marker, nativeDir);
  }
  return path.join(target, 'bin');
}

async function startWithPgCtl(
  binDir: string,
  opts: Required<Pick<Options, 'port' | 'password'>> & Options,
  adminUrl: (db: string) => string,
): Promise<EmbeddedPostgresHandle> {
  const exe = (name: string) => path.join(binDir, `${name}.exe`);
  if (!(await exists(path.join(opts.dataDir, 'PG_VERSION')))) {
    const pwfile = path.join(os.tmpdir(), `lsc-pgpw-${process.pid}-${Date.now()}`);
    await writeFile(pwfile, opts.password);
    try {
      await run(exe('initdb'), ['-D', opts.dataDir, '-U', 'postgres', '--auth=password', `--pwfile=${pwfile}`, '-E', 'UTF8', '--locale=C']);
    } finally {
      await rm(pwfile, { force: true });
    }
  }
  const logFile = path.join(opts.dataDir, 'server.log');
  await run(exe('pg_ctl'), ['-D', opts.dataDir, '-o', `-p ${opts.port} -h 127.0.0.1`, '-l', logFile, '-w', '-t', '60', 'start']);

  return {
    port: opts.port,
    adminUrl,
    createDatabase: async (name) => {
      const c = new pg.Client({ connectionString: adminUrl('postgres') });
      await c.connect();
      try {
        await c.query(`CREATE DATABASE ${c.escapeIdentifier(name)}`);
      } finally {
        await c.end();
      }
    },
    stop: async () => {
      await run(exe('pg_ctl'), ['-D', opts.dataDir, '-m', 'fast', '-w', 'stop']);
      if (!opts.persistent) await rm(opts.dataDir, { recursive: true, force: true });
    },
  };
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} exited with ${code}: ${output.slice(-2000)}`)),
    );
  });
}

async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false,
  );
}
