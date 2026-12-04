/**
 * What must hold before a disposable PostgreSQL may be started (ADR-018 D5, Proposed). Refusals only: this module
 * starts nothing and connects to nothing, and the caller passes the environment and the platform in.
 *
 * The check of the tree is against mistakes and accidental replacement. It is not a security boundary: a file can
 * change after it was read, whoever can edit the source can edit the pinned hash, empty directories are not
 * listed, and libraries that Windows loads from elsewhere are not covered.
 */
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export type RefusalCode =
  | 'FORBIDDEN_ENVIRONMENT'
  | 'UNSUPPORTED_PLATFORM'
  | 'MANIFEST_UNREADABLE'
  | 'MANIFEST_NOT_PINNED'
  | 'MANIFEST_INVALID'
  | 'TREE_UNREADABLE'
  | 'TREE_LINK'
  | 'TREE_MISSING_FILE'
  | 'TREE_EXTRA_FILE'
  | 'TREE_CHANGED_FILE';

export class DisposableRefused extends Error {
  readonly code: RefusalCode;
  constructor(code: RefusalCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'DisposableRefused';
    this.code = code;
  }
}

/**
 * SHA-256 of the manifest of the whole `pgsql/` tree of the EDB PostgreSQL 16.16 Windows x64 binaries ZIP
 * (ZIP SHA-256 add1de261b150e6923266abee293f05050795e73f5356158aee4221a2170c073; 20416 files). Made with
 * buildTreeManifest() and compared once with the bytes of every ZIP entry on 2026-12-01.
 */
export const POSTGRES_16_TREE_MANIFEST_SHA256 = '70b0a952e3d885919587bfb57f7ca00e820050a8c1296830bf88f3813ab70e09';

export interface PreflightInput {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  /** The extracted PostgreSQL directory itself. */
  readonly treeDir: string;
  readonly manifestPath: string;
  /** SHA-256 the manifest must have. */
  readonly manifestSha256: string;
}

const FORBIDDEN = new Set(['TEST_DATABASE_ADMIN_URL', 'LSC_EMBEDDED_PG_BIN_DIR', 'DOCKER_HOST', 'DOCKER_CONTEXT']);

/** Windows treats variable names without case. A variable that is set counts, also when it is empty. */
export function refuseEnvironment(env: PreflightInput['env']): void {
  const found = Object.keys(env)
    .filter((name) => env[name] !== undefined)
    .filter((name) => name.toUpperCase().startsWith('PG') || FORBIDDEN.has(name.toUpperCase()))
    .sort();
  // Names only: the values can hold passwords.
  if (found.length > 0) throw new DisposableRefused('FORBIDDEN_ENVIRONMENT', `unset ${found.join(', ')}`);
}

export function refusePlatform(platform: string): void {
  if (platform !== 'win32') {
    throw new DisposableRefused('UNSUPPORTED_PLATFORM', `no disposable PostgreSQL provider for "${platform}"; there is no fallback`);
  }
}

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/**
 * Refuses a path that goes through a link: each directory on the way, up to the drive, and the path itself.
 * Checked one by one rather than by comparing with realpath(), which also rewrites case and 8.3 short names.
 */
async function refuseLinkedPath(target: string): Promise<void> {
  for (let current = path.resolve(target); ; current = path.dirname(current)) {
    if ((await lstat(current)).isSymbolicLink()) throw new DisposableRefused('TREE_LINK', current);
    if (path.dirname(current) === current) return;
  }
}

/**
 * Every file below root as a "/" path. Refused: root reached through a symbolic link or junction, and an entry
 * that is neither a plain directory nor a plain file. Tested with junctions (directory symlinks outside Windows);
 * how other Windows reparse points are reported here is not known.
 */
async function listFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const walk = async (relative: string): Promise<void> => {
    for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) files.push(child);
      else throw new DisposableRefused('TREE_LINK', child);
    }
  };
  try {
    await refuseLinkedPath(root);
    await walk('');
  } catch (err) {
    if (err instanceof DisposableRefused) throw err;
    throw new DisposableRefused('TREE_UNREADABLE', (err as Error).message);
  }
  return files.sort(byBytes);
}

async function hashFiles(root: string, files: readonly string[]): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const file = files[next++]!;
      try {
        hashes.set(file, sha256(await readFile(path.join(root, file))));
      } catch (err) {
        throw new DisposableRefused('TREE_UNREADABLE', (err as Error).message);
      }
    }
  };
  await Promise.all(Array.from({ length: 16 }, worker));
  return hashes;
}

const LINE = /^([0-9a-f]{64}) {2}(.+)$/;

function safePath(file: string): boolean {
  // No backslash, no ":" (drive or stream) and no control character.
  if (/[\\:\u0000-\u001f]/.test(file)) return false;
  return file.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** "<sha256>  <path>" lines, LF, paths in byte order and unique also without case. */
function parseManifest(text: string): Map<string, string> {
  const invalid = (detail: string) => new DisposableRefused('MANIFEST_INVALID', detail);
  if (!text.endsWith('\n')) throw invalid('empty, or no final newline');
  const entries = new Map<string, string>();
  const folded = new Set<string>();
  let previous: string | undefined;
  for (const [index, line] of text.slice(0, -1).split('\n').entries()) {
    const match = LINE.exec(line);
    const file = match?.[2];
    if (!match || !file || !safePath(file)) throw invalid(`line ${index + 1}`);
    if (previous !== undefined && byBytes(previous, file) >= 0) throw invalid(`line ${index + 1}: order or duplicate`);
    if (folded.has(file.toLowerCase())) throw invalid(`line ${index + 1}: differs from another path only in case`);
    folded.add(file.toLowerCase());
    entries.set(file, match[1]!);
    previous = file;
  }
  return entries;
}

/** The manifest of a tree, in the form verifyTree() reads. */
export async function buildTreeManifest(treeDir: string): Promise<string> {
  const files = await listFiles(treeDir);
  const hashes = await hashFiles(treeDir, files);
  const text = files.map((file) => `${hashes.get(file)}  ${file}\n`).join('');
  parseManifest(text);
  return text;
}

/** Returns the number of files, all of them verified. Refuses on the first kind of difference. */
export async function verifyTree(treeDir: string, manifestPath: string, manifestSha256: string): Promise<number> {
  let bytes: Buffer;
  try {
    bytes = await readFile(manifestPath);
  } catch (err) {
    throw new DisposableRefused('MANIFEST_UNREADABLE', (err as Error).message);
  }
  // The manifest lies next to what it describes, so only the hash pinned in source makes it mean anything.
  if (sha256(bytes) !== manifestSha256) throw new DisposableRefused('MANIFEST_NOT_PINNED', manifestPath);
  const expected = parseManifest(bytes.toString('utf8'));

  const files = await listFiles(treeDir);
  const present = new Set(files);
  const missing = [...expected.keys()].find((file) => !present.has(file));
  if (missing !== undefined) throw new DisposableRefused('TREE_MISSING_FILE', missing);
  const extra = files.find((file) => !expected.has(file));
  if (extra !== undefined) throw new DisposableRefused('TREE_EXTRA_FILE', extra);
  const hashes = await hashFiles(treeDir, files);
  const changed = files.find((file) => hashes.get(file) !== expected.get(file));
  if (changed !== undefined) throw new DisposableRefused('TREE_CHANGED_FILE', changed);
  return files.length;
}

/** Everything that must pass before anything is started. Cheap refusals come first. */
export async function preflight(input: PreflightInput): Promise<number> {
  refuseEnvironment(input.env);
  refusePlatform(input.platform);
  return verifyTree(input.treeDir, input.manifestPath, input.manifestSha256);
}
