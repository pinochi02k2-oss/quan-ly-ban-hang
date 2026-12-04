/**
 * The handshake between the script that makes the end-to-end database and the processes that use it (ADR-018 D8.4,
 * Proposed; step S7c of its Phase 1). Pure: nothing here starts a process or opens a connection; it writes one file
 * and builds environments.
 *
 * The script that makes the disposable database writes a file, create-new-only, that names that database and holds
 * the secrets of the run. Playwright, its global setup and the API read it; a missing or invalid file stops them
 * before anything starts. The database carries a marker (a comment on the database, `lsc-e2e:<nonce>`) that the
 * readers compare with the nonce of the file before they write anything to it, so that a file pointing at some other
 * database, or a database that was not made for this run, is refused.
 *
 * The processes that the script starts do not inherit its environment: they get the names of an allowlist and the
 * path of the file, and no DATABASE_*, PG*, TEST_* or NODE_OPTIONS (the API is the one exception, handled by the
 * reader of the file, which gives it its own DATABASE_URL: apps/api/src/shared/infrastructure/e2e-guard.ts).
 *
 * apps/api/src/shared/infrastructure/e2e-guard.ts holds its own reader of the same format, because the API compiles
 * to CommonJS and cannot import this package; a test of the API keeps the two equal.
 *
 * Not a security boundary: whoever can edit this file or write the handshake can point the processes anywhere.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

/** The one variable that tells a process where the handshake is. */
export const HANDSHAKE_ENV = 'LSC_E2E_HANDSHAKE';
export const MARKER_PREFIX = 'lsc-e2e:';
export const markerOf = (nonce: string) => `${MARKER_PREFIX}${nonce}`;

/** The secrets that the API needs (apps/api/src/config.ts), made for one run. */
export interface ApiSecrets {
  readonly JWT_SECRET: string;
  readonly TOTP_ENCRYPTION_KEY: string;
  readonly PII_ENCRYPTION_KEY: string;
  readonly PII_HMAC_KEY: string;
  readonly CREDENTIAL_ENCRYPTION_KEY: string;
  readonly DATA_KEKS: string;
}

export interface Handshake {
  readonly version: 1;
  /** 16 lower-case hex characters; the value of the marker of the database. */
  readonly nonce: string;
  readonly database: string;
  /** Superuser URL of the database, for the setup that makes shops and users. Loopback only. */
  readonly adminUrl: string;
  /** URL of lsc_app on the same database, for the API. Loopback only. */
  readonly appUrl: string;
  readonly secrets: ApiSecrets;
}

/** The text never carries a URL, a password or a secret. */
export class HandshakeInvalid extends Error {
  constructor(detail: string) {
    super(`HANDSHAKE_INVALID: ${detail}`);
    this.name = 'HandshakeInvalid';
  }
}

/** Fresh secrets for one run. `random` is replaceable for tests. */
export function generateApiSecrets(random: (size: number) => Buffer = randomBytes): ApiSecrets {
  const key = () => random(32).toString('base64');
  return {
    JWT_SECRET: random(48).toString('base64'),
    TOTP_ENCRYPTION_KEY: key(),
    PII_ENCRYPTION_KEY: key(),
    PII_HMAC_KEY: key(),
    CREDENTIAL_ENCRYPTION_KEY: key(),
    DATA_KEKS: `e2e-1:${key()}`,
  };
}

const NONCE = /^[0-9a-f]{16}$/;
const DATABASE = /^lsc_test_e2e_[a-z0-9]{1,40}$/;
const SECRET_NAMES = ['JWT_SECRET', 'TOTP_ENCRYPTION_KEY', 'PII_ENCRYPTION_KEY', 'PII_HMAC_KEY', 'CREDENTIAL_ENCRYPTION_KEY', 'DATA_KEKS'] as const;

function checkUrl(value: unknown, role: 'admin' | 'app', database: string): void {
  if (typeof value !== 'string') throw new HandshakeInvalid(`${role}Url is not text`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HandshakeInvalid(`${role}Url is not a URL`);
  }
  if (url.protocol !== 'postgres:') throw new HandshakeInvalid(`${role}Url is not a postgres URL`);
  if (url.hostname !== '127.0.0.1') throw new HandshakeInvalid(`${role}Url is not on 127.0.0.1`);
  if (url.username !== (role === 'admin' ? 'postgres' : 'lsc_app')) throw new HandshakeInvalid(`${role}Url names the wrong role`);
  if (url.password === '') throw new HandshakeInvalid(`${role}Url has no password`);
  if (url.pathname !== `/${database}`) throw new HandshakeInvalid(`${role}Url names another database`);
}

/** Throws HandshakeInvalid unless the value has exactly the shape this module writes. */
export function validateHandshake(value: unknown): Handshake {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HandshakeInvalid('not an object');
  const h = value as Record<string, unknown>;
  const keys = Object.keys(h).sort().join();
  if (keys !== 'adminUrl,appUrl,database,nonce,secrets,version') throw new HandshakeInvalid('unexpected or missing fields');
  if (h.version !== 1) throw new HandshakeInvalid('unknown version');
  if (typeof h.nonce !== 'string' || !NONCE.test(h.nonce)) throw new HandshakeInvalid('the nonce is not 16 hex characters');
  if (typeof h.database !== 'string' || !DATABASE.test(h.database)) throw new HandshakeInvalid('the database name is not lsc_test_e2e_*');
  checkUrl(h.adminUrl, 'admin', h.database);
  checkUrl(h.appUrl, 'app', h.database);
  const secrets = h.secrets;
  if (typeof secrets !== 'object' || secrets === null) throw new HandshakeInvalid('no secrets');
  const given = secrets as Record<string, unknown>;
  if (Object.keys(given).sort().join() !== [...SECRET_NAMES].sort().join()) throw new HandshakeInvalid('unexpected or missing secrets');
  for (const name of SECRET_NAMES) if (typeof given[name] !== 'string' || given[name] === '') throw new HandshakeInvalid(`secret ${name} is not text`);
  return h as unknown as Handshake;
}

export function parseHandshake(text: string): Handshake {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HandshakeInvalid('not JSON');
  }
  return validateHandshake(value);
}

/**
 * Writes the handshake to a file that must not exist (flag `wx`: an existing file, or a link, is an error) and that
 * only its owner can read where the system keeps modes.
 */
export function writeHandshake(file: string, handshake: Handshake): void {
  validateHandshake(handshake);
  writeFileSync(file, JSON.stringify(handshake), { flag: 'wx', mode: 0o600 });
}

export function readHandshake(file: string): Handshake {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new HandshakeInvalid('the handshake file cannot be read');
  }
  return parseHandshake(text);
}

/** What a process of the run may inherit of the environment of the script, whatever its case on this system. */
const INHERITED = new Set([
  'PATH', 'SYSTEMROOT', 'COMSPEC', 'PROGRAMDATA', 'PROGRAMFILES', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR',
  'LANG', 'LC_ALL', 'TZ', 'CI', 'GITHUB_ACTIONS', 'GITHUB_STEP_SUMMARY', 'PLAYWRIGHT_BROWSERS_PATH', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'NEXT_TELEMETRY_DISABLED',
]);

/** Names that a process of the run never gets from this module. */
export function isForbiddenName(name: string): boolean {
  const upper = name.toUpperCase();
  return upper.startsWith('DATABASE_') || upper.startsWith('PG') || upper.startsWith('TEST_') || upper === 'NODE_OPTIONS' || upper === 'LSC_EMBEDDED_PG_BIN_DIR';
}

/**
 * The environment of Playwright: the allowlisted names of the parent and the path of the handshake, nothing else.
 * The secrets and the URLs stay in the file.
 */
export function playwrightEnvironment(parent: Readonly<Record<string, string | undefined>>, handshakeFile: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && INHERITED.has(name.toUpperCase()) && !isForbiddenName(name)) env[name] = value;
  }
  env[HANDSHAKE_ENV] = handshakeFile;
  for (const name of Object.keys(env)) {
    if (isForbiddenName(name)) throw new HandshakeInvalid(`the environment holds ${name}`);
  }
  return env;
}
