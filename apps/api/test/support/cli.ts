/**
 * Runs a command of packages/db as a child process, the way an operator runs it minus npm and the .env file, with
 * the execution barrier of held-barrier.ts in front of every query it sends (ADR-018 D1.5, D6.4). The child writes a
 * report of what the barrier saw; a run without a report is a failure of the test that made it.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const CLI_DIR = path.join(__dirname, '../../../../packages/db/src/cli');
const PRELOAD = path.join(__dirname, 'held-barrier-preload.ts');

/** What the barrier of the child saw. */
export interface BarrierReport {
  installed: boolean;
  armed: boolean;
  observed: number;
  tripped: string[];
  seen: string[];
}

export interface ChildRun {
  code: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  /** stdout and stderr together, for what a test must not find in them. */
  output: string;
  /** Undefined when the child ended without writing one. */
  report: BarrierReport | undefined;
}

/** Settings that must not leak from the machine of whoever runs the tests into the child. */
const DROPPED = ['DATABASE_ADMIN_URL', 'DATABASE_URL', 'APP_DB_PASSWORD', 'TEST_DATABASE_ADMIN_URL', 'LSC_EMBEDDED_PG_BIN_DIR', 'NODE_OPTIONS'];

function childEnvironment(env: Record<string, string | undefined>, reportFile: string): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(result)) if (key.toUpperCase().startsWith('PG') || DROPPED.includes(key.toUpperCase())) delete result[key];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete result[key];
    else result[key] = value;
  }
  result.LSC_BARRIER_REPORT = reportFile;
  return result;
}

/** `node --import <barrier> ...nodeArguments`, with the environment above plus `env`. */
export async function runWithBarrier(nodeArguments: string[], env: Record<string, string | undefined>, options: { cwd?: string; timeoutMs?: number } = {}): Promise<ChildRun> {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'lsc-cli-barrier-'));
  const reportFile = path.join(directory, 'report.json');
  try {
    return await new Promise<ChildRun>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', pathToFileURL(PRELOAD).href, ...nodeArguments], {
        env: childEnvironment(env, reportFile),
        cwd: options.cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, options.timeoutMs ?? 120_000);
      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        let report: BarrierReport | undefined;
        try {
          report = JSON.parse(readFileSync(reportFile, 'utf8')) as BarrierReport;
        } catch {
          report = undefined;
        }
        resolve({ code, timedOut, stdout, stderr, output: `${stdout}${stderr}`, report });
      });
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * A loopback port where nobody speaks PostgreSQL: it only counts the connections made and the bytes received, so a
 * test can show that a child opened none and sent nothing. The kernel completes a connection before this process
 * looks at it, so `settle()` gives the events of the listener time to run before the counts are read.
 */
export async function silentListener(): Promise<{ port: number; connections: () => number; bytes: () => number; settle: () => Promise<void>; stop: () => Promise<void> }> {
  let connections = 0;
  let bytes = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    socket.on('data', (chunk) => (bytes += chunk.length));
    socket.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    connections: () => connections,
    bytes: () => bytes,
    settle: () => new Promise((resolve) => setTimeout(resolve, 300)),
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** One of the commands of packages/db: 'migrate', 'migrate-status', 'provision-role' or 'reset-app-password'. */
export const runCli = (command: 'migrate' | 'migrate-status' | 'provision-role' | 'reset-app-password', args: string[], env: Record<string, string | undefined>) =>
  runWithBarrier([path.join(CLI_DIR, `${command}.ts`), ...args], env);
