import 'reflect-metadata';
import { Writable } from 'node:stream';
import { Controller, Get, Logger, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/bootstrap';
import { currentTrace } from '../src/shared/application/trace-context';
import { loggingModule } from '../src/shared/infrastructure/observability/logging';

/** LOG-02: request lines written by the real logger and bootstrap, with no database. */
@Controller('customers')
class ProbeController {
  private readonly logger = new Logger('Probe');

  @Get()
  list() {
    this.logger.log('inside the handler'); // carries the request too
    return { items: [], trace: currentTrace() };
  }

  @Get('broken')
  broken() {
    throw new Error('simulated failure');
  }
}

interface Line {
  req?: { id?: string; method?: string; url?: string; query?: unknown; headers?: Record<string, string> };
  res?: { statusCode?: number };
  traceId?: string;
}

describe('request logs hold no query values (SECURITY_AND_PRIVACY §3.4)', () => {
  const PHONE = '0987123654';
  const NAME = 'Zoằng Thị Khuyết';
  let app: INestApplication;
  let text = '';
  const destination = new Writable({
    write(chunk: Buffer, _enc, cb) {
      text += chunk.toString('utf8');
      cb();
    },
  });

  beforeAll(async () => {
    const m = await Test.createTestingModule({ imports: [loggingModule({ level: 'trace', destination })], controllers: [ProbeController] }).compile();
    app = configureApp(m.createNestApplication({ logger: false }));
    await app.init();
  });
  afterAll(() => app?.close());
  beforeEach(() => {
    text = '';
  });

  const server = () => request(app.getHttpServer() as Parameters<typeof request>[0]);
  const get = (path: string) => server().get(`/api/v1${path}`).set('X-Request-Id', 'log-test-0001');
  const lines = () => text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line);
  const requestLines = () => lines().filter((l) => l.req);
  const expectClean = () => {
    expect(requestLines().length).toBeGreaterThan(0);
    for (const trace of [PHONE, PHONE.slice(1), NAME, encodeURIComponent(NAME), 'Khuy']) expect.soft(text).not.toContain(trace);
  };

  it.each([
    ['?phone=', `/customers?phone=${PHONE}`, 200, '/api/v1/customers', ['phone']],
    ['?q=', `/customers?q=${encodeURIComponent(NAME)}&limit=5`, 200, '/api/v1/customers', ['q', 'limit']],
    ['a repeated and a nested parameter', `/customers?phone=${PHONE}&phone=x&f[phone]=${PHONE}`, 200, '/api/v1/customers', ['phone', '[other]']],
    ['a value sent as a name', `/customers?${PHONE}`, 200, '/api/v1/customers', ['[other]']],
    ['a value cut by an unencoded &', '/customers?q=Zoang&Khuyet', 200, '/api/v1/customers', ['q', '[other]']],
    ['a server error', `/customers/broken?phone=${PHONE}`, 500, '/api/v1/customers/broken', ['phone']],
    ['an unknown route', `/nothing?phone=${PHONE}`, 404, '/api/v1/nothing', ['phone']],
  ] as const)('LOG-02 %s: the path and the parameter names are logged, never a value', async (_name, path, status, url, names) => {
    expect((await get(path)).status).toBe(status);
    expectClean();
    const done = requestLines().find((l) => l.res);
    expect.soft(done?.res?.statusCode).toBe(status);
    for (const l of requestLines()) expect.soft(l.req).toMatchObject({ id: 'log-test-0001', method: 'GET', url, query: names });
  });

  it('WRK-06 the server makes the trace id: a phone number sent as X-Request-Id stays the request id only, and the log line shows both', async () => {
    const answers = [await server().get('/api/v1/customers').set('X-Request-Id', PHONE), await get('/customers')];
    const traces = answers.map((a) => (a.body as { trace: { traceId: string; eventId: null } }).trace);
    for (const t of traces) expect(t).toEqual({ traceId: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/), eventId: null });
    expect(traces[0]!.traceId).not.toBe(traces[1]!.traceId);
    expect(requestLines().filter((l) => l.res).map((l) => [l.req!.id, l.traceId])).toEqual([
      [PHONE, traces[0]!.traceId],
      ['log-test-0001', traces[1]!.traceId],
    ]);
  });

  it('LOG-02 only listed headers are logged: a Referer or an unknown header never is', async () => {
    await get('/customers').set('Referer', `https://shop.example/customers?phone=${PHONE}`).set('X-Search', NAME.normalize('NFD').replace(/[^ -~]/g, '')).set('Authorization', 'Bearer very-secret').set('Cookie', 'session=very-secret').set('User-Agent', 'probe/1');
    expectClean();
    expect.soft(text).not.toContain('very-secret');
    const headers = requestLines()[0]!.req!.headers!;
    expect.soft(headers).toMatchObject({ 'user-agent': 'probe/1', authorization: '[REDACTED]' });
    for (const h of ['referer', 'x-search', 'cookie']) expect.soft(headers).not.toHaveProperty(h);
  });
});
