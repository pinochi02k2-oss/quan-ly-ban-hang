import { readFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import type pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateOpenApiJson, OPENAPI_FILE } from '../src/cli/openapi';
import { listRoutes } from './support/cross-tenant';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

class Capture extends Writable {
  lines: string[] = [];
  override _write(chunk: Buffer, _enc: string, cb: () => void) {
    this.lines.push(...chunk.toString('utf8').split('\n').filter(Boolean));
    cb();
  }
  get text() {
    return this.lines.join('\n');
  }
}

describe('structured logging, request IDs and error format', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  const logs = new Capture();

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'obs');
    h = await createHarness({ logDestination: logs, logLevel: 'info' });
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  it('LOG-01 secrets and PII never reach the logs; request lines carry requestId and tenant/user ids', async () => {
    const s = await login(h, world.a.staff, world.a.slug);
    await h.http().get('/me').set(bearer(s.accessToken)).set('Cookie', 'session=very-secret-cookie');
    await h.http().post('/auth/login').send({ email: world.a.staff.email, password: 'wrong-password-123', tenant: world.a.slug });

    const text = logs.text;
    expect(logs.lines.length).toBeGreaterThan(0);
    for (const secret of [s.accessToken, s.refreshToken, world.a.staff.password, 'wrong-password-123', 'very-secret-cookie', world.a.staff.email]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('[REDACTED]');
    const meLine = logs.lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => (l.req as { url?: string } | undefined)?.url === '/api/v1/me');
    expect(meLine).toMatchObject({ tenantId: world.a.id, userId: world.a.staff.id });
    expect(typeof (meLine?.req as { id?: unknown }).id).toBe('string');
  });

  it('ERR-01 errors are RFC 9457 problem+json with a stable code and the request id', async () => {
    const res = await h.http().get('/members').set('X-Request-Id', 'test-request-0001');
    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.headers['x-request-id']).toBe('test-request-0001');
    expect(res.body).toMatchObject({ status: 401, code: 'UNAUTHENTICATED', requestId: 'test-request-0001' });
  });

  it('ERR-02 unknown routes and validation failures use the same format; no stack traces leak', async () => {
    const unknown = await h.http().get('/does-not-exist');
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe('NOT_FOUND');
    const invalid = await h.http().post('/auth/login').send({ email: 'not-an-email' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.code).toBe('VALIDATION_FAILED');
    expect(invalid.body.errors.length).toBeGreaterThan(0);
    expect(JSON.stringify(invalid.body)).not.toMatch(/at \w+ \(|\.ts:\d+/);
  });

  it('health stays outside the API prefix for load balancers', async () => {
    const res = await request(h.app.getHttpServer() as Parameters<typeof request>[0]).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('OpenAPI document (ADR-007)', () => {
  it('API-01 the committed docs/api/openapi.json matches the code (drift check)', async () => {
    const generated = await generateOpenApiJson();
    const committed = readFileSync(OPENAPI_FILE, 'utf8');
    expect(committed, 'Run `npm run openapi` and commit docs/api/openapi.json').toBe(generated);
  });

  it('API-02 every application route is documented', async () => {
    const h = await createHarness();
    try {
      const doc = JSON.parse(await generateOpenApiJson()) as { paths: Record<string, Record<string, unknown>> };
      for (const r of listRoutes(h.app)) {
        const path = r.path === '/health' ? '/health' : `/api/v1${r.path.replace(/:(\w+)/g, '{$1}')}`;
        expect(doc.paths[path]?.[r.method.toLowerCase()], `${r.method} ${path}`).toBeDefined();
      }
    } finally {
      await h.close();
    }
  });
});
