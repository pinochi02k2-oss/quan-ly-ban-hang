import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const incoming = { headers: new Headers() };
vi.mock('next/headers', () => ({ cookies: () => Promise.resolve({ get: () => undefined }), headers: () => Promise.resolve(incoming.headers) }));

import { POST as login } from '../app/bff/login/route';
import { apiRaw } from './session';

/** RATE-07: whom the web names to the API, read from the calls that it really makes (STEP_13I_PLAN §3.1). */
const SECRET = randomUUID() + randomUUID();
const VISITOR = '198.51.100.7';
const EDGE = '10.0.0.5';
const HOST = 'shop.example.com';

const calls: Headers[] = [];
const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

beforeEach(() => {
  calls.length = 0;
  warned.mockClear();
  vi.stubEnv('WEB_API_SECRET', SECRET);
  vi.stubEnv('LSC_TRUSTED_PROXIES', '2');
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    calls.push(new Headers(init.headers));
    return Promise.resolve(new Response('{"code":"INVALID_CREDENTIALS"}', { status: 401 }));
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** What the API hears of a login, and of a page that is loaded, by a request with these headers. */
async function named(headers: Record<string, string>) {
  calls.length = 0;
  const all = new Headers({ host: HOST, origin: `https://${HOST}`, ...headers });
  incoming.headers = all;
  const res = await login(new NextRequest('http://0.0.0.0:3001/bff/login', { method: 'POST', headers: all, body: '{}' }));
  expect(res.status).toBe(401);
  await apiRaw('/api/v1/me');
  const said = calls.map((h) => [h.get('x-lsc-visitor'), h.get('x-lsc-web-proof')]);
  expect(said).toHaveLength(2);
  expect(said[0]).toEqual(said[1]);
  return said[0];
}
const NOBODY = [null, null];

describe('the web tells the API who the visitor is (RATE-07)', () => {
  it('names the address that our own proxies have added', async () => {
    expect(await named({ 'x-forwarded-for': `${VISITOR}, ${EDGE}` })).toEqual([VISITOR, SECRET]);
    expect(await named({ 'x-forwarded-for': `2001:db8::7,${EDGE}` })).toEqual(['2001:db8::7', SECRET]);
    expect(await named({ 'x-forwarded-for': `203.0.113.1 ,\t ${VISITOR}  ,   ${EDGE} ` })).toEqual([VISITOR, SECRET]);
  });

  it('an invented X-Forwarded-For changes nothing, however long it is', async () => {
    for (const invented of ['203.0.113.1', '203.0.113.1, 203.0.113.2, 203.0.113.3', 'unknown', ', ,', '203.0.113.1,'.repeat(300)]) {
      expect(await named({ 'x-forwarded-for': `${invented}, ${VISITOR}, ${EDGE}` })).toEqual([VISITOR, SECRET]);
    }
  });

  it('headers of the browser with the names that the web uses go nowhere', async () => {
    const own = { 'x-lsc-visitor': '203.0.113.1', 'x-lsc-web-proof': 'x'.repeat(40), 'x-real-ip': '203.0.113.1', forwarded: 'for=203.0.113.1' };
    expect(await named({ ...own, 'x-forwarded-for': `${VISITOR}, ${EDGE}` })).toEqual([VISITOR, SECRET]);
    expect(await named(own)).toEqual(NOBODY);
  });

  it.each([
    ['no header', {}],
    ['fewer entries than proxies', { 'x-forwarded-for': VISITOR }],
    ['a word instead of an address', { 'x-forwarded-for': `unknown, ${EDGE}` }],
    ['an address with a port', { 'x-forwarded-for': `${VISITOR}:443, ${EDGE}` }],
    ['an IPv6 address with a port', { 'x-forwarded-for': `[2001:db8::7]:443, ${EDGE}` }],
    ['two addresses without a comma', { 'x-forwarded-for': `203.0.113.1 ${VISITOR}, ${EDGE}` }],
    ['an empty entry', { 'x-forwarded-for': `, ${EDGE}` }],
  ])('names nobody: %s', async (_name, headers) => {
    expect(await named(headers as Record<string, string>)).toEqual(NOBODY);
  });

  it.each([
    ['WEB_API_SECRET', undefined],
    ['WEB_API_SECRET', ''],
    ['WEB_API_SECRET', 'x'.repeat(31)],
    ['LSC_TRUSTED_PROXIES', undefined],
    ['LSC_TRUSTED_PROXIES', ''],
    ['LSC_TRUSTED_PROXIES', '0'],
    ['LSC_TRUSTED_PROXIES', '-1'],
    ['LSC_TRUSTED_PROXIES', '2.5'],
    ['LSC_TRUSTED_PROXIES', 'two'],
    ['LSC_TRUSTED_PROXIES', '11'],
  ])('names nobody while %s is %j, and passes no proof on', async (name, value) => {
    vi.stubEnv(name, value);
    expect(await named({ 'x-forwarded-for': `${VISITOR}, ${EDGE}` })).toEqual(NOBODY);
  });

  it('says once that a setting is missing or senseless, without its value, and nothing when neither is set', async () => {
    const fresh = async () => {
      vi.resetModules();
      warned.mockClear();
      const { visitorHeaders } = await import('./visitor');
      for (let i = 0; i < 3; i++) expect(visitorHeaders(new Headers({ 'x-forwarded-for': `${VISITOR}, ${EDGE}` }))).toEqual({});
      return warned.mock.calls.map((c) => String(c[0]));
    };
    vi.stubEnv('LSC_TRUSTED_PROXIES', 'two');
    const lines = await fresh();
    expect(lines).toHaveLength(1);
    for (const text of [SECRET, VISITOR, EDGE, 'two']) expect(lines[0]).not.toContain(text);
    vi.stubEnv('LSC_TRUSTED_PROXIES', undefined);
    expect(await fresh()).toHaveLength(1);
    vi.stubEnv('WEB_API_SECRET', undefined);
    expect(await fresh()).toHaveLength(0); // development: nothing is set, and nothing is wrong
  });
});
