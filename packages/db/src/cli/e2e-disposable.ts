/**
 * The end-to-end run on a disposable database (ADR-018 D8.2 to D8.4, Proposed; step S7c of its Phase 1).
 *
 *   node src/cli/e2e-disposable.ts           makes the database and runs Playwright (CI only: Linux with Docker)
 *   node src/cli/e2e-disposable.ts --smoke   makes the database, starts the guarded API, waits for /health, stops;
 *                                            runs no Playwright, so it may be used on any platform with Docker
 *
 * It starts a Docker container of the pinned PostgreSQL 16.16 (docker-provider.ts), provisions lsc_app, migrates up to
 * the migration before the held one, loads the administrative units, marks the database (a comment that carries the
 * nonce of the run), writes the handshake (create-new-only, in a directory made for this run), and gives the processes
 * it starts nothing but an allowlist of names and the path of the handshake. It never applies the held migration:
 * there is no option for it and nothing in this file can (founder decision of 2026-12-03: S7 applies no 0040).
 *
 * Playwright is refused on Windows (ADR-018 D8.3): the end-to-end run is for CI. `--smoke` is not Playwright.
 *
 * The container, the directory of the handshake and the API process are stopped in a `finally`. "OK:" is printed only
 * after all of them were stopped without an error; any failure, of the run or of the cleanup, exits with 1.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadAdminUnits } from '../admin-units.ts';
import { startDockerPostgres, type DockerServer } from '../docker-provider.ts';
import { generateApiSecrets, markerOf, playwrightEnvironment, writeHandshake } from '../e2e-handshake.ts';
import { migrate } from '../migrate.ts';
import { provisionRole } from '../provision.ts';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const GUARD = path.join(REPO, 'apps/api/dist/shared/infrastructure/e2e-guard.js');
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const args = process.argv.slice(2);
const smoke = args.includes('--smoke');
const unknown = args.filter((arg) => arg !== '--smoke');
if (unknown.length > 0) {
  console.error(`E2E_USAGE: unknown argument(s) ${unknown.join(' ')}; the only option is --smoke`);
  process.exit(2);
}
if (!smoke && process.platform === 'win32') {
  console.error('E2E_LOCAL_REFUSED: Playwright runs only on CI (Linux, Docker); use --smoke to check the database and the guarded API here (ADR-018 D8.3)');
  process.exit(2);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))));
    });
  });
}

/** The comment that the readers compare with the nonce of the handshake before they write anything. */
async function markDatabase(adminUrl: string, database: string, nonce: string): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await client.query(`COMMENT ON DATABASE ${client.escapeIdentifier(database)} IS ${client.escapeLiteral(markerOf(nonce))}`);
  } finally {
    await client.end();
  }
}

function waitForExit(child: ChildProcess, ms: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

let primary: unknown;
let hasPrimary = false;
const cleanupFailures: string[] = [];
let server: DockerServer | undefined;
let workdir: string | undefined;
let api: ChildProcess | undefined;
let exitCodeOfRun = 0;
try {
  server = await startDockerPostgres({ allowPull: process.platform === 'linux' });
  const { identity } = server;
  console.log(
    `disposable PostgreSQL (Docker): server_version_num ${identity.serverVersionNum}, system identifier ${identity.systemIdentifier}, ` +
      `127.0.0.1:${identity.hostPort}, container ${identity.containerId}`,
  );

  const nonce = randomBytes(8).toString('hex');
  const database = `lsc_test_e2e_${randomBytes(4).toString('hex')}`;
  await server.createDatabase(database);
  const adminUrl = server.adminUrl(database);

  // The role is cluster-wide and created here before any migration; migrate() only checks it. The cluster is new.
  const appPassword = randomBytes(24).toString('hex');
  const provisioned = await provisionRole(adminUrl, { getPassword: () => appPassword });
  console.log(`provisioning lsc_app: ${provisioned}`);
  if (provisioned !== 'created') throw new Error(`provisionRole returned "${provisioned}", expected "created" on a fresh disposable cluster`);
  await migrate(adminUrl, { stopBeforeHeld: true });
  const units = await loadAdminUnits(adminUrl);
  console.log(`database ${database}: schema before the held migration, admin units ${units.version} (${units.provinces} provinces / ${units.wards} wards)`);
  await markDatabase(adminUrl, database, nonce);

  const appUrl = new URL(adminUrl);
  appUrl.username = 'lsc_app';
  appUrl.password = appPassword;
  workdir = await mkdtemp(path.join(os.tmpdir(), 'lsc-e2e-'));
  const file = path.join(workdir, 'handshake.json');
  writeHandshake(file, { version: 1, nonce, database, adminUrl, appUrl: appUrl.toString(), secrets: generateApiSecrets() });
  console.log('handshake written (create-new-only); the URLs and the secrets are in the file and are not printed');

  if (smoke) {
    if (!existsSync(GUARD)) throw new Error('the API is not built: run `npm run build -w @lsc/api` first');
    const guard = createRequire(import.meta.url)(GUARD) as {
      readHandshake(file: string): unknown;
      apiEnvironment(handshake: unknown, file: string, port: number, parent: NodeJS.ProcessEnv): Record<string, string>;
    };
    const port = await freePort();
    const env = guard.apiEnvironment(guard.readHandshake(file), file, port, process.env);
    api = spawn(process.execPath, [GUARD], { cwd: path.join(REPO, 'apps/api'), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    for (const stream of [api.stdout, api.stderr]) stream?.on('data', (chunk: Buffer) => (tail = (tail + chunk.toString()).slice(-1500)));
    let answered = false;
    for (let attempt = 0; attempt < 120 && !answered; attempt++) {
      if (api.exitCode !== null) throw new Error(`the guarded API exited with ${api.exitCode} before it answered: ${tail}`);
      answered = await fetch(`http://127.0.0.1:${port}/health`).then((response) => response.ok, () => false);
      if (!answered) await pause(500);
    }
    if (!answered) throw new Error(`the guarded API did not answer /health in 60 s: ${tail}`);
    console.log(`the guarded API answered /health on 127.0.0.1:${port}`);
  } else {
    const code = await new Promise<number>((resolve, reject) => {
      const child = spawn('npx', ['playwright', 'test'], { cwd: path.join(REPO, 'apps/web'), env: playwrightEnvironment(process.env, file), stdio: 'inherit' });
      child.on('error', reject);
      child.on('exit', (exit) => resolve(exit ?? 1));
    });
    exitCodeOfRun = code;
    if (code !== 0) throw new Error(`Playwright exited with ${code}`);
  }
} catch (err) {
  primary = err;
  hasPrimary = true;
} finally {
  // Each step is attempted whatever the one before did; a failure is reported and never replaces the primary error.
  if (api) {
    try {
      api.kill();
      if (!(await waitForExit(api, 10_000))) cleanupFailures.push('the guarded API did not exit within 10 s of the request to stop it');
    } catch (err) {
      cleanupFailures.push(`the guarded API could not be stopped: ${message(err)}`);
    }
  }
  if (workdir) {
    try {
      await rm(workdir, { recursive: true, force: true });
    } catch (err) {
      cleanupFailures.push(`the directory of the handshake could not be removed: ${message(err)}`);
    }
  }
  if (server) {
    try {
      await server.stop();
    } catch (err) {
      // Nothing is killed or removed by hand.
      cleanupFailures.push(`the disposable server could not be stopped: ${message(err)}`);
    }
  }
}

if (hasPrimary) console.error(`FAILED: ${message(primary)}`);
for (const failure of cleanupFailures) console.error(`CLEANUP_FAILED: ${failure}`);
if (hasPrimary || cleanupFailures.length > 0) {
  process.exitCode = exitCodeOfRun !== 0 ? exitCodeOfRun : 1;
} else {
  console.log(`OK: ${smoke ? 'the database was made and the guarded API answered' : 'Playwright passed'}; the API, the handshake and the server were stopped; no held migration was applied`);
}
