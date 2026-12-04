/**
 * E2H-01..10: the handshake of the end-to-end database (ADR-018 D8.4, S7c). No server, no Docker; one temporary
 * directory, removed after each test.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  generateApiSecrets,
  HANDSHAKE_ENV,
  HandshakeInvalid,
  isForbiddenName,
  markerOf,
  parseHandshake,
  playwrightEnvironment,
  readHandshake,
  validateHandshake,
  writeHandshake,
  type Handshake,
} from './e2e-handshake.ts';

const good = (): Handshake => ({
  version: 1,
  nonce: '0123456789abcdef',
  database: 'lsc_test_e2e_abc123',
  adminUrl: 'postgres://postgres:admin-pass@127.0.0.1:55001/lsc_test_e2e_abc123',
  appUrl: 'postgres://lsc_app:app-pass@127.0.0.1:55001/lsc_test_e2e_abc123',
  secrets: generateApiSecrets(),
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'lsc-e2e-test-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(HandshakeInvalid);
    return (err as Error).message;
  }
  throw new Error('expected a refusal');
};

describe('the handshake file', () => {
  it('E2H-01 is written once, as it was given, and read back equal', () => {
    const file = path.join(dir, 'handshake.json');
    const handshake = good();
    writeHandshake(file, handshake);
    expect(readHandshake(file)).toEqual(handshake);
  });

  it('E2H-02 is create-new-only: a file that exists is not overwritten, and nothing of it changes', () => {
    const file = path.join(dir, 'handshake.json');
    writeFileSync(file, 'someone else');
    expect(() => writeHandshake(file, good())).toThrow(expect.objectContaining({ code: 'EEXIST' }));
    expect(readFileSync(file, 'utf8')).toBe('someone else');
    const second = path.join(dir, 'second.json');
    writeHandshake(second, good());
    expect(() => writeHandshake(second, good())).toThrow(expect.objectContaining({ code: 'EEXIST' }));
  });

  it('E2H-03 a file that is missing, empty or not JSON is refused before anything else', () => {
    expect(refusal(() => readHandshake(path.join(dir, 'missing.json')))).toContain('cannot be read');
    const empty = path.join(dir, 'empty.json');
    writeFileSync(empty, '');
    expect(refusal(() => readHandshake(empty))).toContain('not JSON');
    expect(refusal(() => parseHandshake('{"version":'))).toContain('not JSON');
    expect(refusal(() => parseHandshake('[]'))).toContain('not an object');
    expect(refusal(() => parseHandshake('null'))).toContain('not an object');
  });

  it('E2H-04 a handshake with a field more, a field less or another version is refused', () => {
    const h = good();
    expect(refusal(() => validateHandshake({ ...h, extra: 1 }))).toContain('fields');
    const { appUrl: _appUrl, ...without } = h;
    expect(refusal(() => validateHandshake(without))).toContain('fields');
    expect(refusal(() => validateHandshake({ ...h, version: 2 }))).toContain('version');
    expect(refusal(() => validateHandshake({ ...h, secrets: { ...h.secrets, extra: 'x' } }))).toContain('secrets');
    expect(refusal(() => validateHandshake({ ...h, secrets: { ...h.secrets, JWT_SECRET: '' } }))).toContain('JWT_SECRET');
    expect(refusal(() => validateHandshake({ ...h, secrets: null }))).toContain('no secrets');
  });

  it('E2H-05 the nonce, the database and the URLs must be what the script makes: loopback, the two roles, the same database', () => {
    const h = good();
    expect(refusal(() => validateHandshake({ ...h, nonce: 'XYZ' }))).toContain('nonce');
    expect(refusal(() => validateHandshake({ ...h, nonce: '0123456789ABCDEF' }))).toContain('nonce');
    for (const database of ['postgres', 'lsc_test_a', 'lsc_test_e2e_', 'lsc_test_e2e_UP', 'lsc_test_e2e_a;b']) {
      expect(refusal(() => validateHandshake({ ...h, database })), database).toContain('database name');
    }
    expect(refusal(() => validateHandshake({ ...h, adminUrl: 'postgres://postgres:p@db.example.com:5432/lsc_test_e2e_abc123' }))).toContain('127.0.0.1');
    expect(refusal(() => validateHandshake({ ...h, adminUrl: 'postgres://postgres:p@localhost:5432/lsc_test_e2e_abc123' }))).toContain('127.0.0.1');
    expect(refusal(() => validateHandshake({ ...h, adminUrl: 'http://postgres:p@127.0.0.1:5432/lsc_test_e2e_abc123' }))).toContain('postgres URL');
    expect(refusal(() => validateHandshake({ ...h, adminUrl: 'postgres://lsc_app:p@127.0.0.1:5432/lsc_test_e2e_abc123' }))).toContain('wrong role');
    expect(refusal(() => validateHandshake({ ...h, appUrl: 'postgres://postgres:p@127.0.0.1:5432/lsc_test_e2e_abc123' }))).toContain('wrong role');
    expect(refusal(() => validateHandshake({ ...h, appUrl: 'postgres://lsc_app@127.0.0.1:5432/lsc_test_e2e_abc123' }))).toContain('no password');
    expect(refusal(() => validateHandshake({ ...h, appUrl: 'postgres://lsc_app:p@127.0.0.1:5432/lsc_test_e2e_other' }))).toContain('another database');
    expect(refusal(() => validateHandshake({ ...h, adminUrl: 42 }))).toContain('not text');
    expect(refusal(() => validateHandshake({ ...h, adminUrl: 'not a url' }))).toContain('not a URL');
  });

  it('E2H-06 a refusal never carries a URL, a password or a secret', () => {
    const h = good();
    const messages = [
      refusal(() => validateHandshake({ ...h, adminUrl: 'postgres://postgres:admin-pass@db.example.com:5432/lsc_test_e2e_abc123' })),
      refusal(() => validateHandshake({ ...h, appUrl: 'postgres://lsc_app:app-pass@127.0.0.1:5432/lsc_test_e2e_other' })),
      refusal(() => validateHandshake({ ...h, nonce: h.secrets.JWT_SECRET })),
    ];
    for (const message of messages) {
      expect(message).not.toContain('admin-pass');
      expect(message).not.toContain('app-pass');
      expect(message).not.toContain(h.secrets.JWT_SECRET);
      expect(message).not.toContain('postgres://');
    }
  });
});

describe('the secrets, the marker and the environment', () => {
  it('E2H-07 the secrets have the shape that apps/api/src/config.ts asks for, and differ from each other and from run to run', () => {
    const a = generateApiSecrets();
    const b = generateApiSecrets();
    expect(a.JWT_SECRET.length).toBeGreaterThanOrEqual(32);
    for (const name of ['TOTP_ENCRYPTION_KEY', 'PII_ENCRYPTION_KEY', 'PII_HMAC_KEY', 'CREDENTIAL_ENCRYPTION_KEY'] as const) {
      expect(Buffer.from(a[name], 'base64')).toHaveLength(32);
    }
    expect(a.DATA_KEKS).toMatch(/^[A-Za-z0-9_-]{1,40}:[A-Za-z0-9+/=]{43,44}$/);
    expect(a.PII_HMAC_KEY).not.toBe(a.PII_ENCRYPTION_KEY);
    expect(new Set(Object.values(a)).size).toBe(Object.values(a).length);
    expect(b.JWT_SECRET).not.toBe(a.JWT_SECRET);
    expect(b.TOTP_ENCRYPTION_KEY).not.toBe(a.TOTP_ENCRYPTION_KEY);
  });

  it('E2H-08 the marker is the comment that the database carries, and it carries the nonce', () => {
    expect(markerOf('0123456789abcdef')).toBe('lsc-e2e:0123456789abcdef');
  });

  it('E2H-09 the environment of Playwright is the allowlisted names of the parent and the path of the handshake, and nothing forbidden', () => {
    const parent = {
      PATH: '/usr/bin',
      Path: undefined,
      HOME: '/home/runner',
      CI: 'true',
      DATABASE_URL: 'postgres://x',
      DATABASE_ADMIN_URL: 'postgres://y',
      PGHOST: 'h',
      pgpassword: 'secret',
      TEST_DATABASE_ADMIN_URL: 'postgres://z',
      TEST_REDIS_URL: 'redis://r',
      NODE_OPTIONS: '--require x',
      JWT_SECRET: 'not for Playwright',
      GITHUB_TOKEN: 'ghs_token',
      AWS_SECRET_ACCESS_KEY: 'aws',
    };
    const env = playwrightEnvironment(parent, '/tmp/h.json');
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/runner', CI: 'true', [HANDSHAKE_ENV]: '/tmp/h.json' });
    const windows = playwrightEnvironment({ Path: 'C:\\x', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\u' }, 'C:\\h.json');
    expect(windows).toEqual({ Path: 'C:\\x', SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\u', [HANDSHAKE_ENV]: 'C:\\h.json' });
  });

  it('E2H-10 the names that a process of the run never gets', () => {
    for (const name of ['DATABASE_URL', 'database_admin_url', 'PGHOST', 'pgpassword', 'TEST_DATABASE_ADMIN_URL', 'TEST_REDIS_URL', 'NODE_OPTIONS', 'node_options', 'LSC_EMBEDDED_PG_BIN_DIR']) {
      expect(isForbiddenName(name), name).toBe(true);
    }
    for (const name of ['PATH', 'HOME', 'CI', 'PLAYWRIGHT_BROWSERS_PATH', 'JWT_SECRET', HANDSHAKE_ENV]) expect(isForbiddenName(name), name).toBe(false);
  });
});
