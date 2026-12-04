/**
 * What a disposable PostgreSQL server of an earlier run may have left behind (ADR-018 D5; S2c): directories of the
 * provider in the temporary directory, and whether the process that their postmaster.pid names still exists.
 *
 * READ ONLY. It lists and it reports. It never removes a file, never signals a process (not even signal 0: the
 * existence of a process is asked of `tasklist`, which only reads), and never connects to a server. A person decides
 * what to do with what it finds. The provider itself never removes a directory it could not show to be free of a
 * running server (disposable.ts), and a run that was killed leaves its server and directory behind; this is how they
 * are noticed.
 */
import { execFile } from 'node:child_process';
import { lstat, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readPidFile } from '../../../../packages/db/src/disposable';

/** The prefix of the directories of the provider (PREFIX in disposable.ts; a test keeps the two equal). */
export const PROVIDER_DIRECTORY_PREFIX = 'lsc-disposable-';

export type LeftoverVerdict =
  /** The directory has no data directory or no postmaster.pid: nothing names a server. */
  | 'NO_SERVER_FILE'
  /** postmaster.pid is there and cannot be read or names no process. */
  | 'PID_FILE_UNREADABLE'
  /** The pid exists and is a PostgreSQL process: a server may still be running (or the pid was reused). */
  | 'POSTGRES_PROCESS_PRESENT'
  /** The pid does not exist, or is another program: the pid file is stale. */
  | 'PID_NOT_POSTGRES'
  /** This system cannot say. */
  | 'PROCESS_UNKNOWN';

export interface Leftover {
  readonly directory: string;
  readonly verdict: LeftoverVerdict;
  readonly pid: number | null;
  readonly port: number | null;
}

/** What is asked of the system, so that a test can answer without touching it. */
export interface LeftoverOperations {
  /** Names in the directory, with whether each is a plain directory (a link or a file is not followed). */
  list(root: string): Promise<{ name: string; plainDirectory: boolean }[]>;
  readPid(dataDirectory: string): Promise<{ pid: number; port: number } | undefined>;
  /** The image name of the process with this id, null if there is none, undefined if this system cannot say. */
  imageOf(pid: number): Promise<string | null | undefined>;
}

const real: LeftoverOperations = {
  async list(root) {
    const names = await readdir(root);
    const out: { name: string; plainDirectory: boolean }[] = [];
    for (const name of names) {
      if (!name.startsWith(PROVIDER_DIRECTORY_PREFIX)) continue;
      try {
        out.push({ name, plainDirectory: (await lstat(path.join(root, name))).isDirectory() });
      } catch {
        out.push({ name, plainDirectory: false });
      }
    }
    return out;
  },
  readPid: readPidFile,
  imageOf(pid) {
    if (process.platform !== 'win32') return Promise.resolve(undefined);
    return new Promise((resolve) => {
      execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 15_000, windowsHide: true }, (err, stdout) => {
        if (err) return resolve(undefined);
        const first = stdout.trim().split(/\r?\n/)[0] ?? '';
        const image = /^"([^"]+)","(\d+)"/.exec(first);
        resolve(image && Number(image[2]) === pid ? image[1]! : null);
      });
    });
  },
};

export async function findLeftovers(root: string = os.tmpdir(), operations: LeftoverOperations = real): Promise<Leftover[]> {
  const found: Leftover[] = [];
  for (const { name, plainDirectory } of await operations.list(root)) {
    const directory = path.join(root, name);
    if (!plainDirectory) {
      // Not followed, not read: something that is not a plain directory is reported as it is.
      found.push({ directory, verdict: 'PID_FILE_UNREADABLE', pid: null, port: null });
      continue;
    }
    let file: { pid: number; port: number } | undefined;
    try {
      file = await operations.readPid(path.join(directory, 'data'));
    } catch {
      found.push({ directory, verdict: 'PID_FILE_UNREADABLE', pid: null, port: null });
      continue;
    }
    if (!file) {
      found.push({ directory, verdict: 'NO_SERVER_FILE', pid: null, port: null });
      continue;
    }
    const image = await operations.imageOf(file.pid);
    const verdict: LeftoverVerdict = image === undefined ? 'PROCESS_UNKNOWN' : image !== null && /^postgres(\.exe)?$/i.test(image) ? 'POSTGRES_PROCESS_PRESENT' : 'PID_NOT_POSTGRES';
    found.push({ directory, verdict, pid: file.pid, port: file.port || null });
  }
  return found;
}

/** One line per directory, for a person. Says what was found; removes nothing. */
export function describeLeftovers(found: readonly Leftover[]): string {
  if (found.length === 0) return 'no directory of an earlier disposable PostgreSQL server was found';
  const lines = found.map((l) => `  ${l.directory}: ${l.verdict}${l.pid ? ` (pid ${l.pid}${l.port ? `, port ${l.port}` : ''})` : ''}`);
  return [
    `${found.length} directory(ies) of a disposable PostgreSQL server in ${os.tmpdir()} (one may belong to a run in progress; nothing was removed or stopped):`,
    ...lines,
  ].join('\n');
}
