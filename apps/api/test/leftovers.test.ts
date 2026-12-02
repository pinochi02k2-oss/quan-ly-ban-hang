/**
 * The read-only report of what an earlier disposable server left behind (ADR-018 D5; S2c). No database, no server:
 * the directories are made here, in a directory of this test, and the process lookups are answered by the test.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeLeftovers, findLeftovers, PROVIDER_DIRECTORY_PREFIX, type LeftoverOperations } from './support/leftovers';

let root: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'lsc-leftovers-test-'));
});

afterAll(async () => {
  // Only the directory this test made.
  await rm(root, { recursive: true, force: true });
});

/** Every file and directory under `dir`, with the size of each file, so that "nothing changed" can be compared. */
async function snapshot(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(`${entry.name}/`, ...(await snapshot(full)).map((s) => `${entry.name}/${s}`));
    else out.push(`${entry.name} ${(await readFile(full)).length}`);
  }
  return out.sort();
}

const pidFile = (pid: number, port: number) => `${pid}\n/data\n1764000000\n${port}\n`;

describe('leftovers of a disposable server', () => {
  it('LFT-01 the directories of the provider are found and told apart; nothing else is looked at', async () => {
    await mkdir(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}empty`), { recursive: true });
    await mkdir(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}nofile`, 'data'), { recursive: true });
    await mkdir(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}running`, 'data'), { recursive: true });
    await writeFile(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}running`, 'data', 'postmaster.pid'), pidFile(4242, 55432));
    await mkdir(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}stale`, 'data'), { recursive: true });
    await writeFile(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}stale`, 'data', 'postmaster.pid'), pidFile(4343, 55433));
    await mkdir(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}other`, 'data'), { recursive: true });
    await writeFile(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}other`, 'data', 'postmaster.pid'), pidFile(4444, 55434));
    await mkdir(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}garbage`, 'data'), { recursive: true });
    await writeFile(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}garbage`, 'data', 'postmaster.pid'), 'not a pid\n');
    await mkdir(path.join(root, 'unrelated-directory'), { recursive: true });
    await writeFile(path.join(root, `${PROVIDER_DIRECTORY_PREFIX}a-file`), 'x');

    const images: Record<number, string | null> = { 4242: 'postgres.exe', 4343: null, 4444: 'notepad.exe' };
    const operations: LeftoverOperations = {
      async list(directory) {
        return (await readdir(directory, { withFileTypes: true })).filter((e) => e.name.startsWith(PROVIDER_DIRECTORY_PREFIX)).map((e) => ({ name: e.name, plainDirectory: e.isDirectory() }));
      },
      readPid: (dataDirectory) => import('../../../packages/db/src/disposable').then((m) => m.readPidFile(dataDirectory)),
      imageOf: async (pid) => images[pid],
    };

    const before = await snapshot(root);
    const found = await findLeftovers(root, operations);
    const by = Object.fromEntries(found.map((l) => [path.basename(l.directory).replace(PROVIDER_DIRECTORY_PREFIX, ''), l]));

    expect(Object.keys(by).sort()).toEqual(['a-file', 'empty', 'garbage', 'nofile', 'other', 'running', 'stale']);
    expect(by['empty']).toMatchObject({ verdict: 'NO_SERVER_FILE', pid: null });
    expect(by['nofile']).toMatchObject({ verdict: 'NO_SERVER_FILE', pid: null });
    expect(by['running']).toMatchObject({ verdict: 'POSTGRES_PROCESS_PRESENT', pid: 4242, port: 55432 });
    expect(by['stale']).toMatchObject({ verdict: 'PID_NOT_POSTGRES', pid: 4343 });
    expect(by['other']).toMatchObject({ verdict: 'PID_NOT_POSTGRES', pid: 4444 });
    expect(by['garbage']).toMatchObject({ verdict: 'PID_FILE_UNREADABLE', pid: null });
    expect(by['a-file']).toMatchObject({ verdict: 'PID_FILE_UNREADABLE' }); // not a directory: reported, not read
    // Read only: not one file or directory was created, removed or changed.
    expect(await snapshot(root)).toEqual(before);
  });

  it('LFT-02 a system that cannot say whether a process exists is reported as unknown, not as stale', async () => {
    const operations: LeftoverOperations = {
      list: async () => [{ name: `${PROVIDER_DIRECTORY_PREFIX}running`, plainDirectory: true }],
      readPid: async () => ({ pid: 4242, port: 55432 }),
      imageOf: async () => undefined,
    };
    expect(await findLeftovers(root, operations)).toMatchObject([{ verdict: 'PROCESS_UNKNOWN', pid: 4242 }]);
  });

  it('LFT-03 the report names every directory and says that nothing was removed or stopped', () => {
    expect(describeLeftovers([])).toContain('no directory');
    const text = describeLeftovers([{ directory: path.join(root, 'lsc-disposable-x'), verdict: 'POSTGRES_PROCESS_PRESENT', pid: 7, port: 55432 }]);
    expect(text).toContain('lsc-disposable-x');
    expect(text).toContain('POSTGRES_PROCESS_PRESENT (pid 7, port 55432)');
    expect(text).toContain('nothing was removed or stopped');
  });

  it('LFT-04 the prefix is the one of the provider, and the module has no way to remove or signal anything', async () => {
    const provider = await readFile(path.join(__dirname, '../../../packages/db/src/disposable.ts'), 'utf8');
    expect(provider).toContain(`const PREFIX = '${PROVIDER_DIRECTORY_PREFIX}';`);
    const source = await readFile(path.join(__dirname, 'support/leftovers.ts'), 'utf8');
    // Code only: the comments say what it never does.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const forbidden of [/\brm\s*\(/, /\brmdir\s*\(/, /\bunlink\s*\(/, /\bwriteFile\s*\(/, /\brename\s*\(/, /process\.kill/, /\.kill\s*\(/, /\bnet\./, /pg\.Client/]) {
      expect(code, String(forbidden)).not.toMatch(forbidden);
    }
  });
});
