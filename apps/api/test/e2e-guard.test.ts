/**
 * E2G-01..10: the guard of the end-to-end API and the handshake it reads (ADR-018 D8.4, S7c). No server, no Docker and
 * no connection: the marker is checked against a stand-in client. The writer of the handshake is the one of
 * packages/db, so these tests also keep the two readers of the same format equal.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import {
  apiEnvironment,
  E2eGuardRefused,
  entryOf,
  HANDSHAKE_ENV,
  markerOf,
  parseHandshake,
  readHandshake,
  verifyMarker,
  type E2eHandshake,
  type MarkerClient,
} from '../src/shared/infrastructure/e2e-guard';
import {
  generateApiSecrets,
  HANDSHAKE_ENV as WRITER_HANDSHAKE_ENV,
  markerOf as writerMarkerOf,
  writeHandshake,
  type Handshake,
} from '../../../packages/db/src/e2e-handshake';

const written = (): Handshake => ({
  version: 1,
  nonce: '0123456789abcdef',
  database: 'lsc_test_e2e_abc123',
  adminUrl: 'postgres://postgres:admin-pass@127.0.0.1:55001/lsc_test_e2e_abc123',
  appUrl: 'postgres://lsc_app:app-pass@127.0.0.1:55001/lsc_test_e2e_abc123',
  secrets: generateApiSecrets(),
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'lsc-e2g-test-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const refusal = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(E2eGuardRefused);
    return (err as Error).message;
  }
  throw new Error('expected a refusal');
};

describe('the handshake as the guard reads it', () => {
  it('E2G-01 what packages/db writes, the guard reads back equal, and the shared names are the same', () => {
    const file = path.join(dir, 'h.json');
    const handshake = written();
    writeHandshake(file, handshake);
    expect(readHandshake(file)).toEqual(handshake);
    expect(HANDSHAKE_ENV).toBe(WRITER_HANDSHAKE_ENV);
    expect(markerOf('0123456789abcdef')).toBe(writerMarkerOf('0123456789abcdef'));
  });

  it('E2G-02 no variable, no file, an empty file, text that is not JSON or not an object: all refused before anything starts', () => {
    expect(refusal(() => readHandshake(undefined))).toContain('not started by the end-to-end script');
    expect(refusal(() => readHandshake(''))).toContain('not started by the end-to-end script');
    expect(refusal(() => readHandshake(path.join(dir, 'missing.json')))).toContain('cannot be read');
    const empty = path.join(dir, 'empty.json');
    writeFileSync(empty, '');
    expect(refusal(() => readHandshake(empty))).toContain('not JSON');
    expect(refusal(() => parseHandshake('[]'))).toContain('not an object');
  });

  it('E2G-03 the same refusals as the writer: fields, version, nonce, database, loopback, roles, passwords, secrets', () => {
    const h = written();
    const text = (change: Record<string, unknown>) => JSON.stringify({ ...h, ...change });
    expect(refusal(() => parseHandshake(text({ extra: 1 })))).toContain('fields');
    expect(refusal(() => parseHandshake(text({ version: 2 })))).toContain('version');
    expect(refusal(() => parseHandshake(text({ nonce: 'XYZ' })))).toContain('nonce');
    expect(refusal(() => parseHandshake(text({ database: 'postgres' })))).toContain('database name');
    expect(refusal(() => parseHandshake(text({ adminUrl: 'postgres://postgres:p@db.example.com:5432/lsc_test_e2e_abc123' })))).toContain('127.0.0.1');
    expect(refusal(() => parseHandshake(text({ appUrl: 'postgres://postgres:p@127.0.0.1:5432/lsc_test_e2e_abc123' })))).toContain('wrong role');
    expect(refusal(() => parseHandshake(text({ appUrl: 'postgres://lsc_app@127.0.0.1:5432/lsc_test_e2e_abc123' })))).toContain('no password');
    expect(refusal(() => parseHandshake(text({ appUrl: 'postgres://lsc_app:p@127.0.0.1:5432/lsc_test_e2e_other' })))).toContain('another database');
    expect(refusal(() => parseHandshake(text({ secrets: { ...h.secrets, JWT_SECRET: '' } })))).toContain('JWT_SECRET');
    expect(refusal(() => parseHandshake(text({ secrets: { ...h.secrets, extra: 'x' } })))).toContain('secrets');
  });

  it('E2G-04 a refusal never carries a URL, a password or a secret', () => {
    const h = written();
    const messages = [
      refusal(() => parseHandshake(JSON.stringify({ ...h, adminUrl: 'postgres://postgres:admin-pass@db.example.com:5432/lsc_test_e2e_abc123' }))),
      refusal(() => parseHandshake(JSON.stringify({ ...h, appUrl: 'postgres://lsc_app:app-pass@127.0.0.1:5432/lsc_test_e2e_other' }))),
      refusal(() => parseHandshake(JSON.stringify({ ...h, nonce: h.secrets.JWT_SECRET }))),
    ];
    for (const message of messages) {
      expect(message).not.toContain('admin-pass');
      expect(message).not.toContain('app-pass');
      expect(message).not.toContain(h.secrets.JWT_SECRET);
      expect(message).not.toContain('postgres://');
    }
  });
});

describe('the environment of the API of the run', () => {
  const handshake = (): E2eHandshake => written() as E2eHandshake;

  it('E2G-05 gets the secrets, its own DATABASE_URL, a port and the path of the handshake, and nothing from a parent that is not allowlisted', () => {
    const h = handshake();
    const env = apiEnvironment(
      h,
      '/tmp/h.json',
      3456,
      {
        PATH: '/usr/bin',
        HOME: '/home/runner',
        GITHUB_TOKEN: 'ghs_token',
        JWT_SECRET: 'from the parent',
        DATABASE_URL: 'postgres://parent',
        DATABASE_ADMIN_URL: 'postgres://admin',
        PGHOST: 'h',
        pgpassword: 'secret',
        TEST_DATABASE_ADMIN_URL: 'postgres://z',
        TEST_REDIS_URL: 'redis://r',
        NODE_OPTIONS: '--require x',
      },
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/runner',
      ...h.secrets,
      NODE_ENV: 'test',
      PORT: '3456',
      LOG_LEVEL: 'warn',
      DATABASE_URL: h.appUrl,
      [HANDSHAKE_ENV]: '/tmp/h.json',
    });
  });

  it('E2G-06 the environment passes the configuration of the API itself (config.ts), with the URL of lsc_app and the port asked for', () => {
    const h = handshake();
    const config = loadConfig(apiEnvironment(h, '/tmp/h.json', 3456, { PATH: '/usr/bin' }));
    expect(config.DATABASE_URL).toBe(h.appUrl);
    expect(config.PORT).toBe(3456);
    expect(config.NODE_ENV).toBe('test');
    expect(config.KMS_PROVIDER).toBe('local');
  });
});

describe('the marker of the database', () => {
  const handshake = (): E2eHandshake => written() as E2eHandshake;
  const clientOf = (rows: { db: string | null; marker: string | null }[]) => {
    const calls: string[] = [];
    const client: MarkerClient = {
      query: async (sql: string) => {
        calls.push(sql);
        return { rows };
      },
    };
    return { client, calls };
  };

  it('E2G-07 a database that is the one of the handshake and carries the marker of its nonce passes, and the check only reads', async () => {
    const h = handshake();
    const c = clientOf([{ db: h.database, marker: markerOf(h.nonce) }]);
    await expect(verifyMarker(c.client, h)).resolves.toBeUndefined();
    expect(c.calls).toHaveLength(1);
    expect(c.calls[0]!.trimStart()).toMatch(/^SELECT /);
    expect(c.calls[0]).not.toMatch(/\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|COMMENT|GRANT)\b/i);
  });

  it('E2G-08 another database, no marker, another nonce, another kind of marker and an empty answer are all refused', async () => {
    const h = handshake();
    const refused = async (rows: { db: string | null; marker: string | null }[]) => {
      try {
        await verifyMarker(clientOf(rows).client, h);
      } catch (err) {
        expect(err).toBeInstanceOf(E2eGuardRefused);
        return (err as Error).message;
      }
      throw new Error('expected a refusal');
    };
    expect(await refused([{ db: 'lsc_dev', marker: markerOf(h.nonce) }])).toContain('another database');
    expect(await refused([{ db: h.database, marker: null }])).toContain('marker');
    expect(await refused([{ db: h.database, marker: markerOf('fedcba9876543210') }])).toContain('marker');
    expect(await refused([{ db: h.database, marker: 'a comment of somebody else' }])).toContain('marker');
    expect(await refused([{ db: h.database, marker: h.nonce }])).toContain('marker');
    expect(await refused([])).toContain('could not be identified');
  });

  it('E2G-09 the messages of the refusals carry no URL, password or secret', async () => {
    const h = handshake();
    for (const rows of [[{ db: 'lsc_dev', marker: null }], [{ db: h.database, marker: 'x' }], []]) {
      try {
        await verifyMarker(clientOf(rows).client, h);
      } catch (err) {
        const message = (err as Error).message;
        expect(message).not.toContain('pass');
        expect(message).not.toContain(h.secrets.JWT_SECRET);
        expect(message).not.toContain('postgres://');
      }
    }
  });

  it('E2G-10 importing the guard starts nothing: it is a module for a require, and it runs only as the entry of node', () => {
    // If the import at the top of this file had started the API, this process would have exited or listened.
    expect(typeof apiEnvironment).toBe('function');
    expect(typeof verifyMarker).toBe('function');
  });

  it('E2G-11 the guard starts the API with no argument, the worker with "worker", and refuses anything else', () => {
    expect(entryOf([])).toBe('main');
    expect(entryOf(['worker'])).toBe('worker');
    for (const argv of [['main'], ['worker', 'x'], ['--help'], ['']]) expect(() => entryOf(argv)).toThrow(E2eGuardRefused);
  });
});
