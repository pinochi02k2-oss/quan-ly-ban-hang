/**
 * The guard of the end-to-end API (ADR-018 D8.4, Proposed; step S7c of its Phase 1). It is the only entry that the
 * end-to-end run uses to start the API: `node dist/shared/infrastructure/e2e-guard.js`. Before main.js is loaded, and
 * before the API writes to any database, it reads the handshake that the end-to-end script wrote and refuses unless the
 * database it is about to use carries the marker of that run.
 *
 * It is also the reader of the handshake for Playwright and its global setup (they `require` this compiled module):
 * readHandshake, apiEnvironment and verifyMarker. It reads the same format as packages/db/src/e2e-handshake.ts, which
 * writes it; the API compiles to CommonJS and cannot import that package, so the checks are written twice and a test
 * (test/e2e-guard.test.ts) writes with one and reads with the other.
 *
 * The production start (main.ts, worker.ts) does not use it and is unchanged. Nothing here approves a migration.
 */
import { readFileSync } from 'node:fs';
import { Client } from 'pg';

export const HANDSHAKE_ENV = 'LSC_E2E_HANDSHAKE';
export const MARKER_PREFIX = 'lsc-e2e:';
export const markerOf = (nonce: string) => `${MARKER_PREFIX}${nonce}`;

const SECRET_NAMES = ['JWT_SECRET', 'TOTP_ENCRYPTION_KEY', 'PII_ENCRYPTION_KEY', 'PII_HMAC_KEY', 'CREDENTIAL_ENCRYPTION_KEY', 'DATA_KEKS'] as const;

export interface E2eHandshake {
  readonly version: 1;
  readonly nonce: string;
  readonly database: string;
  readonly adminUrl: string;
  readonly appUrl: string;
  readonly secrets: Readonly<Record<(typeof SECRET_NAMES)[number], string>>;
}

/** The text never carries a URL, a password or a secret. */
export class E2eGuardRefused extends Error {
  constructor(detail: string) {
    super(`E2E_GUARD_REFUSED: ${detail}`);
    this.name = 'E2eGuardRefused';
  }
}

function checkUrl(value: unknown, role: 'admin' | 'app', database: string): string {
  if (typeof value !== 'string') throw new E2eGuardRefused(`${role}Url is not text`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new E2eGuardRefused(`${role}Url is not a URL`);
  }
  if (url.protocol !== 'postgres:') throw new E2eGuardRefused(`${role}Url is not a postgres URL`);
  if (url.hostname !== '127.0.0.1') throw new E2eGuardRefused(`${role}Url is not on 127.0.0.1`);
  if (url.username !== (role === 'admin' ? 'postgres' : 'lsc_app')) throw new E2eGuardRefused(`${role}Url names the wrong role`);
  if (url.password === '') throw new E2eGuardRefused(`${role}Url has no password`);
  if (url.pathname !== `/${database}`) throw new E2eGuardRefused(`${role}Url names another database`);
  return value;
}

/** Throws E2eGuardRefused unless the value has exactly the shape that the script writes. */
export function parseHandshake(text: string): E2eHandshake {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new E2eGuardRefused('the handshake is not JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new E2eGuardRefused('the handshake is not an object');
  const h = value as Record<string, unknown>;
  if (Object.keys(h).sort().join() !== 'adminUrl,appUrl,database,nonce,secrets,version') throw new E2eGuardRefused('the handshake has unexpected or missing fields');
  if (h.version !== 1) throw new E2eGuardRefused('the handshake has an unknown version');
  if (typeof h.nonce !== 'string' || !/^[0-9a-f]{16}$/.test(h.nonce)) throw new E2eGuardRefused('the nonce is not 16 hex characters');
  if (typeof h.database !== 'string' || !/^lsc_test_e2e_[a-z0-9]{1,40}$/.test(h.database)) throw new E2eGuardRefused('the database name is not lsc_test_e2e_*');
  const adminUrl = checkUrl(h.adminUrl, 'admin', h.database);
  const appUrl = checkUrl(h.appUrl, 'app', h.database);
  const secrets = h.secrets;
  if (typeof secrets !== 'object' || secrets === null) throw new E2eGuardRefused('the handshake has no secrets');
  const given = secrets as Record<string, unknown>;
  if (Object.keys(given).sort().join() !== [...SECRET_NAMES].sort().join()) throw new E2eGuardRefused('the secrets are unexpected or missing');
  for (const name of SECRET_NAMES) if (typeof given[name] !== 'string' || given[name] === '') throw new E2eGuardRefused(`secret ${name} is not text`);
  return { version: 1, nonce: h.nonce, database: h.database, adminUrl, appUrl, secrets: given as E2eHandshake['secrets'] };
}

export function readHandshake(file: string | undefined): E2eHandshake {
  if (!file) throw new E2eGuardRefused(`${HANDSHAKE_ENV} is not set: this process was not started by the end-to-end script`);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new E2eGuardRefused('the handshake file cannot be read');
  }
  return parseHandshake(text);
}

/** Names the API process gets from its parent, whatever their case on this system. */
const INHERITED = new Set(['PATH', 'SYSTEMROOT', 'COMSPEC', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ']);

const forbidden = (name: string) => {
  const upper = name.toUpperCase();
  return upper.startsWith('PG') || upper.startsWith('TEST_') || upper === 'NODE_OPTIONS' || upper === 'DATABASE_ADMIN_URL' || upper === 'LSC_EMBEDDED_PG_BIN_DIR';
};

/**
 * The environment of the API of the run: the allowlisted names of the parent, the secrets of the handshake, the URL of
 * lsc_app as its DATABASE_URL (the only database variable it gets), and the path of the handshake, so that the guard
 * can read it. No PG*, TEST_*, NODE_OPTIONS or administrative URL, whatever the parent holds.
 */
export function apiEnvironment(
  handshake: E2eHandshake,
  handshakeFile: string,
  port: number,
  parent: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && INHERITED.has(name.toUpperCase()) && !forbidden(name)) env[name] = value;
  }
  Object.assign(env, handshake.secrets, {
    NODE_ENV: 'test',
    PORT: String(port),
    LOG_LEVEL: 'warn',
    DATABASE_URL: handshake.appUrl,
    [HANDSHAKE_ENV]: handshakeFile,
  });
  for (const name of Object.keys(env)) if (forbidden(name)) throw new E2eGuardRefused(`the environment holds ${name}`);
  return env;
}

/** The part of a pg client that the check uses. */
export interface MarkerClient {
  query(sql: string): Promise<{ rows: { db: string | null; marker: string | null }[] }>;
}

const MARKER_SQL = `SELECT pg_catalog.current_database() AS db, pg_catalog.shobj_description(d.oid, 'pg_database') AS marker
                      FROM pg_catalog.pg_database d WHERE d.datname = pg_catalog.current_database()`;

/**
 * Refuses unless the database of this connection is the one of the handshake and carries the marker of its nonce. It
 * only reads, so it can be called before anything writes. The comment on a database is readable by every role.
 */
export async function verifyMarker(client: MarkerClient, handshake: E2eHandshake): Promise<void> {
  const row = (await client.query(MARKER_SQL)).rows[0];
  if (!row) throw new E2eGuardRefused('the database could not be identified');
  if (row.db !== handshake.database) throw new E2eGuardRefused('this connection is on another database than the handshake names');
  if (row.marker !== markerOf(handshake.nonce)) throw new E2eGuardRefused('the database does not carry the marker of this run');
}

/** Connects with a URL, checks the marker, and closes. The URL is not repeated in any message. */
export async function verifyDatabase(url: string, handshake: E2eHandshake): Promise<void> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  try {
    await client.connect();
  } catch {
    throw new E2eGuardRefused('the database of the handshake cannot be reached');
  }
  try {
    await verifyMarker(client, handshake);
  } finally {
    await client.end().catch(() => {});
  }
}

/** What the guard may start after its check: the API (the default) or the outbox worker that a spec starts. */
export function entryOf(argv: readonly string[]): 'main' | 'worker' {
  if (argv.length === 0) return 'main';
  if (argv.length === 1 && argv[0] === 'worker') return 'worker';
  throw new E2eGuardRefused('the only argument the guard accepts is "worker"');
}

/** The start of the API or the worker of the run: read, compare, check the marker, and only then load the entry. */
async function guardedStart(entry: 'main' | 'worker'): Promise<void> {
  const file = process.env[HANDSHAKE_ENV];
  const handshake = readHandshake(file);
  if (process.env.DATABASE_URL !== handshake.appUrl) throw new E2eGuardRefused('DATABASE_URL is not the URL of the handshake');
  await verifyDatabase(handshake.appUrl, handshake);
  await import(entry === 'worker' ? '../../worker.js' : '../../main.js');
}

// Only when node runs this file itself. A `require` of it, by Playwright or by a test, starts nothing.
if (typeof require !== 'undefined' && require.main === module) {
  Promise.resolve()
    .then(() => guardedStart(entryOf(process.argv.slice(2))))
    .catch((err: unknown) => {
      // The message of a refusal carries no URL or secret; anything else is shown as its text only.
      console.error(err instanceof E2eGuardRefused ? err.message : `E2E_GUARD_FAILED: ${(err as Error).message}`);
      process.exit(1);
    });
}
