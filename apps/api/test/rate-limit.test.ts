import { randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totp } from '../src/shared/infrastructure/security/totp';
import { RedisRateLimiter } from '../src/shared/infrastructure/rate-limiters';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('rate limiting and lockout (SECURITY_AND_PRIVACY §3.1)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rate');
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const loginAs = (email: string, password: string, tenant: string) => h.http().post('/auth/login').send({ email, password, tenant });

  it('RATE-01 an account is locked after 10 failed logins, even for the correct password; other accounts are unaffected', async () => {
    const victim = world.b.staff;
    for (let i = 0; i < 10; i++) {
      expect((await loginAs(victim.email, `wrong-password-${i}`, world.b.slug)).status).toBe(401);
    }
    const locked = await loginAs(victim.email, victim.password, world.b.slug);
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('RATE_LIMITED');
    expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
    // email casing does not bypass the lock
    expect((await loginAs(victim.email.toUpperCase(), victim.password, world.b.slug)).status).toBe(429);
    expect((await loginAs(world.a.staff.email, world.a.staff.password, world.a.slug)).status).toBe(200);
  });

  it('RATE-02 at most 5 wrong MFA codes; then even the correct code is refused', async () => {
    const owner = world.a.owner;
    await login(h, owner, world.a.slug); // enrolls TOTP
    const first = await loginAs(owner.email, owner.password, world.a.slug);
    expect(first.body.status).toBe('mfa_required');
    for (let i = 0; i < 5; i++) {
      const r = await h.http().post('/auth/login/mfa').send({ mfaToken: first.body.mfaToken, code: '000000' });
      expect(r.status).toBe(401);
    }
    h.clock.advance(30_000);
    const right = await h.http().post('/auth/login/mfa').send({ mfaToken: first.body.mfaToken, code: totp(owner.totpSecret!, h.clock.now()) });
    expect(right.status).toBe(429);
    expect(right.body.code).toBe('RATE_LIMITED');
  });

  it('RATE-03 a route-level limit (refresh: 60/min per IP) returns 429 with Retry-After', async () => {
    for (let i = 0; i < 60; i++) {
      expect((await h.http().post('/auth/refresh').send({ refreshToken: `garbage-${i}` })).status).toBe(401);
    }
    const r = await h.http().post('/auth/refresh').send({ refreshToken: 'garbage-final' });
    expect(r.status).toBe(429);
    expect(r.headers['retry-after']).toBeDefined();
  });

  it('RATE-05 behind the web every visitor has their own limit: logins, MFA codes and refreshes', async () => {
    const secret = randomBytes(32).toString('base64');
    const web = await createHarness({ config: { WEB_API_SECRET: secret } });
    try {
      const routes: [string, number, (i: number) => object][] = [
        ['/auth/login', 50, (i) => ({ email: `nobody-${i}-${randomBytes(4).toString('hex')}@example.test`, password: 'wrong', tenant: world.b.slug })],
        ['/auth/login/mfa', 30, () => ({ mfaToken: 'garbage', code: '000000' })],
        ['/auth/refresh', 60, (i) => ({ refreshToken: `garbage-${i}` })],
      ];
      for (const [path, limit, body] of routes) {
        const send = async (i: number, visitor: string, proof = secret) => (await web.http().post(path).set({ 'X-LSC-Visitor': visitor, 'X-LSC-Web-Proof': proof }).send(body(i))).status;
        for (let i = 0; i < limit; i++) expect(await send(i, '198.51.100.7'), `${path} ${i}`).toBe(401);
        expect(await send(limit, '198.51.100.7'), path).toBe(429);
        expect(await send(limit + 1, '203.0.113.9'), path).toBe(401);
        // Without the right proof an address changes nothing: this is the counter of the connection, which has room.
        expect(await send(limit + 2, '198.51.100.7', randomBytes(32).toString('base64')), path).toBe(401);
      }
    } finally {
      await web.close();
    }
  });

  it('STP-10 the enrolment routes are limited to 30 calls per minute per user, not per IP; other users are unaffected', async () => {
    const tokenOf = async (email: string, password: string, slug: string) => {
      const r = await loginAs(email, password, slug);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.accessToken).toBeDefined();
      return r.body.accessToken as string;
    };
    const first = await tokenOf(world.b.owner.email, world.b.owner.password, world.b.slug);
    for (let i = 0; i < 30; i++) {
      expect((await h.http().post('/auth/mfa/enroll').set(bearer(first))).status).toBe(200);
    }
    const over = await h.http().post('/auth/mfa/enroll').set(bearer(first));
    expect(over.status).toBe(429);
    expect(over.body.code).toBe('RATE_LIMITED');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    // same client IP, another user: not limited
    const other = await tokenOf(world.a.staff.email, world.a.staff.password, world.a.slug);
    expect((await h.http().post('/auth/mfa/enroll').set(bearer(other))).status).not.toBe(429);
  });
});

describe.skipIf(!process.env.TEST_REDIS_URL)('Redis rate limiter (shared across instances)', () => {
  it('RATE-04 counts across separate clients, expires the window, and resets', async () => {
    const a = new Redis(process.env.TEST_REDIS_URL!);
    const b = new Redis(process.env.TEST_REDIS_URL!);
    const prefix = `rl-test-${randomBytes(4).toString('hex')}:`;
    const la = new RedisRateLimiter(a, prefix);
    const lb = new RedisRateLimiter(b, prefix);
    try {
      expect((await la.hit('k', 2, 30)).allowed).toBe(true);
      expect((await lb.hit('k', 2, 30)).allowed).toBe(true); // other API instance, same counter
      const third = await la.hit('k', 2, 30);
      expect(third).toMatchObject({ allowed: false, count: 3 });
      expect(third.retryAfterSeconds).toBeGreaterThan(0);
      expect(third.retryAfterSeconds).toBeLessThanOrEqual(30);
      await lb.reset('k');
      expect((await la.hit('k', 2, 30)).count).toBe(1);
    } finally {
      la.onModuleDestroy();
      lb.onModuleDestroy();
    }
  });
});
