import 'reflect-metadata';
import type { INestApplication, Provider, Type } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import request from 'supertest';
import { expect, inject } from 'vitest';
import { AppModule } from '../../src/app.module';
import { base32Decode, totp } from '../../src/auth/totp';
import { configureApp } from '../../src/bootstrap';
import { loadConfig, type AppConfig } from '../../src/config';
import type { TestUser } from './world';

export function testConfig(): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: inject('appUrl'),
    JWT_SECRET: `test-jwt-secret-${'x'.repeat(32)}`,
    TOTP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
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
  http: () => ReturnType<typeof request>;
  close: () => Promise<void>;
}

export async function createHarness(opts: { controllers?: Type[]; providers?: Provider[] } = {}): Promise<Harness> {
  const clock = new TestClock();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule.register(testConfig(), { totpClock: clock.now }), DiscoveryModule],
    controllers: opts.controllers ?? [],
    providers: opts.providers ?? [],
  }).compile();
  const app = configureApp(moduleRef.createNestApplication({ logger: false }));
  await app.init();
  return { app, clock, http: () => request(app.getHttpServer()), close: () => app.close() };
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
