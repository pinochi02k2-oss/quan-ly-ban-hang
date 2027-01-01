import 'reflect-metadata';
import type { INestApplication, Provider, Type } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { DestinationStream } from 'pino';
import request from 'supertest';
import { expect, inject } from 'vitest';
import { AppModule } from '../../src/app.module';
import { base32Decode, totp } from '../../src/shared/infrastructure/security/totp';
import { configureApp } from '../../src/bootstrap';
import { loadConfig, type AppConfig } from '../../src/config';
import type { TestUser } from './world';

export function testConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: inject('appUrl'),
    LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'silent',
    JWT_SECRET: `test-jwt-secret-${'x'.repeat(32)}`,
    TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    PII_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString('base64'),
    PII_HMAC_KEY: Buffer.alloc(32, 9).toString('base64'),
    CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 10).toString('base64'),
    // The KMS simulator, so rotation paths are testable (KMS-02/03).
    KMS_PROVIDER: 'simulated',
    // ADR-015: the simulated write-once anchor store, outside the repository.
    AUDIT_ANCHOR_DIR: join(tmpdir(), 'lsc-test-audit-anchors'),
  });
}

export const adminPool = () => new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
export const appPool = () => new pg.Pool({ connectionString: inject('appUrl'), max: 8 });

/** Controllable clock for TOTP so tests can move between 30-second steps. */
export class TestClock {
  t = Date.now();
  now = () => this.t;
  advance(ms: number) {
    this.t += ms;
  }
}

export interface Harness {
  app: INestApplication;
  clock: TestClock;
  /** HTTP client rooted at the API prefix (/api/v1). */
  http: () => ApiClient;
  close: () => Promise<void>;
}

type Agent = ReturnType<typeof request>;
export interface ApiClient {
  get: (path: string) => ReturnType<Agent['get']>;
  post: (path: string) => ReturnType<Agent['post']>;
  put: (path: string) => ReturnType<Agent['put']>;
  patch: (path: string) => ReturnType<Agent['patch']>;
  delete: (path: string) => ReturnType<Agent['delete']>;
}
const PREFIX = '/api/v1';
function apiClient(agent: Agent): ApiClient {
  return {
    get: (p) => agent.get(PREFIX + p),
    post: (p) => agent.post(PREFIX + p),
    put: (p) => agent.put(PREFIX + p),
    patch: (p) => agent.patch(PREFIX + p),
    delete: (p) => agent.delete(PREFIX + p),
  };
}

export async function createHarness(
  opts: { controllers?: Type[]; providers?: Provider[]; logDestination?: DestinationStream; logLevel?: string; databaseUrl?: string; databasePoolMax?: number; config?: Partial<AppConfig> } = {},
): Promise<Harness> {
  const clock = new TestClock();
  const moduleRef = await Test.createTestingModule({
    imports: [
      AppModule.register({ ...testConfig(), ...(opts.logLevel ? { LOG_LEVEL: opts.logLevel as AppConfig['LOG_LEVEL'] } : {}), ...(opts.databaseUrl ? { DATABASE_URL: opts.databaseUrl } : {}), ...opts.config }, {
        clock: clock.now,
        logDestination: opts.logDestination,
        databasePoolMax: opts.databasePoolMax,
      }),
      DiscoveryModule,
    ],
    controllers: opts.controllers ?? [],
    providers: opts.providers ?? [],
  }).compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false, rawBody: true }));
  await app.init();
  const server = app.getHttpServer() as Parameters<typeof request>[0];
  return { app, clock, http: () => apiClient(request(server)), close: () => app.close() };
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

export interface Tokens {
  accessToken: string;
  refreshToken: string;
}

/** Logs in through the real HTTP flow, completing 2FA enrollment or challenge as required. */
export async function login(h: Harness, user: TestUser, tenantSlug: string): Promise<Tokens> {
  const res = await h.http().post('/auth/login').send({ email: user.email, password: user.password, tenant: tenantSlug });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  if (res.body.status === 'ok') return res.body;

  if (res.body.status === 'mfa_enrollment_required') {
    const enroll = await h.http().post('/auth/mfa/enroll').set(bearer(res.body.accessToken));
    expect(enroll.status, JSON.stringify(enroll.body)).toBe(200);
    user.totpSecret = base32Decode(enroll.body.secret);
    h.clock.advance(30_000);
    const act = await h
      .http()
      .post('/auth/mfa/activate')
      .set(bearer(res.body.accessToken))
      .send({ code: totp(user.totpSecret, h.clock.now()) });
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    return act.body;
  }

  expect(res.body.status).toBe('mfa_required');
  if (!user.totpSecret) throw new Error(`${user.email} has 2FA but the test has no secret`);
  h.clock.advance(30_000);
  const mfa = await h
    .http()
    .post('/auth/login/mfa')
    .send({ mfaToken: res.body.mfaToken, code: totp(user.totpSecret, h.clock.now()) });
  expect(mfa.status, JSON.stringify(mfa.body)).toBe(200);
  return mfa.body;
}
