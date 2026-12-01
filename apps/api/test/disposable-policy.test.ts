/**
 * What must be refused before a disposable PostgreSQL is started (ADR-018 D5, Proposed). No database and no
 * process: the trees here are small files made in a temporary directory, not PostgreSQL.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildTreeManifest,
  DisposableRefused,
  POSTGRES_16_TREE_MANIFEST_SHA256,
  preflight,
  refuseEnvironment,
  refusePlatform,
  verifyTree,
} from '../../../packages/db/src/disposable-policy';

const SOURCE = path.join(__dirname, '../../../packages/db/src/disposable-policy.ts');
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

/** The code of the refusal, or 'accepted'. Any other error is not a refusal and is thrown. */
async function refusal(run: () => unknown): Promise<string> {
  try {
    await run();
  } catch (err) {
    if (err instanceof DisposableRefused) return err.code;
    throw err;
  }
  return 'accepted';
}

let dir: string;
let tree: string;
let manifestPath: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'lsc-dsp-'));
  tree = path.join(dir, 'tree');
  manifestPath = path.join(dir, 'manifest.sha256');
  await mkdir(path.join(tree, 'bin'), { recursive: true });
  await mkdir(path.join(tree, 'share', 'extension'), { recursive: true });
  await writeFile(path.join(tree, 'bin', 'postgres.exe'), 'server');
  await writeFile(path.join(tree, 'share', 'extension', 'x.sql'), 'select 1;');
  await writeFile(path.join(tree, 'a b.txt'), 'space in a name');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Writes a manifest and returns the SHA-256 that pins exactly these bytes. */
async function pin(text?: string): Promise<string> {
  const manifest = text ?? (await buildTreeManifest(tree));
  await writeFile(manifestPath, manifest);
  return sha(manifest);
}
const verify = (pinned: string) => refusal(() => verifyTree(tree, manifestPath, pinned));

describe('environment', () => {
  it.each(['TEST_DATABASE_ADMIN_URL', 'LSC_EMBEDDED_PG_BIN_DIR', 'PGHOST', 'PGPASSWORD', 'PGDATA', 'PGOPTIONS', 'pgservice', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'test_database_admin_url'])(
    'DSP-01 %s is refused, also when empty',
    async (name) => {
      for (const value of ['anything', '']) expect(await refusal(() => refuseEnvironment({ PATH: 'x', [name]: value }))).toBe('FORBIDDEN_ENVIRONMENT');
    },
  );

  it('DSP-01 other variables are accepted, and an absent one is not a present one', async () => {
    const env = { PATH: 'x', ProgramFiles: 'y', DATABASE_URL: 'z', TEST_REDIS_URL: 'r', PGHOST: undefined };
    expect(await refusal(() => refuseEnvironment(env))).toBe('accepted');
  });

  it('DSP-01 the refusal names the variables and never prints a value', () => {
    const env = { TEST_DATABASE_ADMIN_URL: 'postgres://u:s3cret-value@host/db', PGPASSWORD: 'other-s3cret' };
    expect(() => refuseEnvironment(env)).toThrow(/PGPASSWORD, TEST_DATABASE_ADMIN_URL/);
    expect(() => refuseEnvironment(env)).not.toThrow(/s3cret/);
  });
});

describe('platform', () => {
  it('DSP-02 only Windows has a provider; there is no fallback elsewhere', async () => {
    for (const platform of ['linux', 'darwin', 'freebsd', '']) expect(await refusal(() => refusePlatform(platform))).toBe('UNSUPPORTED_PLATFORM');
    expect(await refusal(() => refusePlatform('win32'))).toBe('accepted');
  });
});

describe('manifest of the whole tree', () => {
  it('lists every file with "/" paths in byte order, and an unchanged tree is accepted', async () => {
    expect(await buildTreeManifest(tree)).toBe(
      `${sha('space in a name')}  a b.txt\n${sha('server')}  bin/postgres.exe\n${sha('select 1;')}  share/extension/x.sql\n`,
    );
    expect(await verifyTree(tree, manifestPath, await pin())).toBe(3);
  });

  it('DSP-03 pins the manifest of the whole PostgreSQL 16.16 tree', () => {
    expect(POSTGRES_16_TREE_MANIFEST_SHA256).toBe('70b0a952e3d885919587bfb57f7ca00e820050a8c1296830bf88f3813ab70e09');
  });

  it('DSP-03 a manifest that is not the pinned one is refused, also if it matches the tree', async () => {
    const pinned = await pin();
    await writeFile(path.join(tree, 'bin', 'postgres.exe'), 'replaced');
    await pin(); // someone rewrites the manifest to match what they changed
    expect(await verify(pinned)).toBe('MANIFEST_NOT_PINNED');
    expect(await verify('0'.repeat(64))).toBe('MANIFEST_NOT_PINNED');
    await rm(manifestPath);
    expect(await verify(pinned)).toBe('MANIFEST_UNREADABLE');
  });

  it('DSP-04 a missing, extra or changed file is refused, outside bin too', async () => {
    const pinned = await pin();
    const sql = path.join(tree, 'share', 'extension', 'x.sql');
    await writeFile(sql, 'select 2;');
    expect(await verify(pinned)).toBe('TREE_CHANGED_FILE');
    await rm(sql);
    expect(await verify(pinned)).toBe('TREE_MISSING_FILE');
    await writeFile(sql, 'select 1;');
    expect(await verify(pinned)).toBe('accepted');
    await writeFile(path.join(tree, 'bin', 'planted.dll'), 'x');
    expect(await verify(pinned)).toBe('TREE_EXTRA_FILE');
  });

  it('DSP-04 a tree that is not there is refused', async () => {
    const pinned = await pin();
    await rm(tree, { recursive: true });
    expect(await verify(pinned)).toBe('TREE_UNREADABLE');
  });

  it('DSP-05 a junction above the tree is refused, as its parent and further up', async () => {
    const pinned = await pin();
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    const moved = path.join(dir, 'holder', 'mid', 'tree');
    await mkdir(path.dirname(moved), { recursive: true });
    await rename(tree, moved);
    const at = (treeDir: string) => refusal(() => verifyTree(treeDir, manifestPath, pinned));
    expect(await at(moved)).toBe('accepted'); // the same tree by its plain path
    await symlink(path.dirname(moved), path.join(dir, 'to-mid'), type);
    await symlink(path.join(dir, 'holder'), path.join(dir, 'to-holder'), type);
    expect(await at(path.join(dir, 'to-mid', 'tree'))).toBe('TREE_LINK');
    expect(await at(path.join(dir, 'to-holder', 'mid', 'tree'))).toBe('TREE_LINK');
  });

  it('DSP-05 a junction or directory link is refused, inside the tree and as the tree', async () => {
    const pinned = await pin();
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    const link = path.join(tree, 'share', 'link');
    await symlink(path.join(tree, 'bin'), link, type);
    expect(await verify(pinned)).toBe('TREE_LINK');
    await rm(link, { recursive: false, force: true });
    const alias = path.join(dir, 'alias');
    await symlink(tree, alias, type);
    expect(await refusal(() => verifyTree(alias, manifestPath, pinned))).toBe('TREE_LINK');
  });

  const line = (p: string) => `${sha('server')}  ${p}\n`;
  it.each([
    ['empty', ''],
    ['no final newline', line('a').trimEnd()],
    ['CRLF', line('a').replace('\n', '\r\n')],
    ['one space', `${sha('x')} a\n`],
    ['upper-case hash', `${sha('x').toUpperCase()}  a\n`],
    ['short hash', 'abc  a\n'],
    ['parent segment', line('bin/../../a')],
    ['dot segment', line('./a')],
    ['absolute', line('/a')],
    ['drive', line('C:/a')],
    ['backslash', line('bin\\a')],
    ['empty segment', line('bin//a')],
    ['the same path twice', line('a') + line('a')],
    ['paths that differ only in case', line('A') + line('a')],
    ['wrong order', line('b') + line('a')],
    ['a blank line', `${line('a')}\n`],
  ])('DSP-06 a manifest with %s is refused, even when pinned', async (_label, text) => {
    expect(await verify(await pin(text))).toBe('MANIFEST_INVALID');
  });
});

describe('preflight', () => {
  const input = async () => ({ env: {}, platform: 'win32', treeDir: tree, manifestPath, manifestSha256: await pin() });

  it('accepts a clean environment, Windows and a tree that matches', async () => {
    expect(await preflight(await input())).toBe(3);
  });

  it('DSP-07 refuses on the environment and the platform before it reads the tree', async () => {
    const missing = { ...(await input()), treeDir: path.join(dir, 'no-such'), manifestPath: path.join(dir, 'no-such') };
    expect(await refusal(() => preflight({ ...missing, env: { PGHOST: 'h' } }))).toBe('FORBIDDEN_ENVIRONMENT');
    expect(await refusal(() => preflight({ ...missing, platform: 'linux' }))).toBe('UNSUPPORTED_PLATFORM');
    expect(await refusal(() => preflight(missing))).toBe('MANIFEST_UNREADABLE');
  });

  // A text scan, not a proof: it sees single-quoted imports only, and not fetch or other globals.
  it('DSP-07 a source scan finds only the hashing, file and path imports, and no "process." or import.meta', async () => {
    const source = await readFile(SOURCE, 'utf8');
    const imports = [...source.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)'([^']+)'/g)].map((m) => m[1]).sort();
    expect(imports).toEqual(['node:crypto', 'node:fs/promises', 'node:path']);
    expect(source).not.toMatch(/process\s*\.|import\.meta/);
  });
});
