import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { sameOrigin } from './bff';
import { isSameOrigin } from './same-origin';

const PUBLIC = 'shop.example.com';

describe('requests that change something come from a page of this address (WEB-ORIGIN)', () => {
  it('takes a page of the same address, whatever address the server itself runs on', () => {
    // Staging, 2027-01-01: behind a load balancer the server knows itself as 0.0.0.0:3001, and every login was refused.
    const request = new NextRequest('http://0.0.0.0:3001/bff/login', { method: 'POST', headers: { origin: `https://${PUBLIC}`, host: PUBLIC } });
    expect(sameOrigin(request)).toBe(true);
  });

  it('refuses a page of another site, also when it names the address in a header of its own', () => {
    const from = (headers: Record<string, string>) => sameOrigin(new NextRequest(`https://${PUBLIC}/bff/login`, { method: 'POST', headers: { host: PUBLIC, ...headers } }));
    expect(from({ origin: 'https://evil.example' })).toBe(false);
    expect(from({ origin: 'https://evil.example', 'x-forwarded-host': 'evil.example' })).toBe(false);
    expect(from({ referer: `https://${PUBLIC}/login` })).toBe(false); // no Origin at all
  });

  it.each([
    [`https://${PUBLIC}`, PUBLIC, true],
    [`https://${PUBLIC}`, PUBLIC.toUpperCase(), true],
    [`https://${PUBLIC}:8443`, `${PUBLIC}:8443`, true],
    [`https://${PUBLIC}:8443`, PUBLIC, false],
    [`https://app.${PUBLIC}`, PUBLIC, false],
    [`https://${PUBLIC}.evil.example`, PUBLIC, false],
    [`https://${PUBLIC}@evil.example`, PUBLIC, false],
    [`https://${PUBLIC}/`, PUBLIC, false],
    ['null', PUBLIC, false],
    ['null', 'null', false],
    ['', '', false],
    [null, PUBLIC, false],
    [`https://${PUBLIC}`, null, false],
  ])('from %s to %s: %s', (origin, host, same) => {
    expect(isSameOrigin(origin, host)).toBe(same);
  });

  it('takes an address without encryption on this machine only', () => {
    for (const host of ['localhost:3001', '127.0.0.1:3001', '[::1]:3001']) expect(isSameOrigin(`http://${host}`, host)).toBe(true);
    expect(isSameOrigin(`http://${PUBLIC}`, PUBLIC)).toBe(false);
    expect(isSameOrigin('http://localhost.evil.example', 'localhost.evil.example')).toBe(false);
    expect(isSameOrigin('ftp://localhost', 'localhost')).toBe(false);
  });
});
