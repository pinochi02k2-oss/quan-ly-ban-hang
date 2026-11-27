import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Minimal HS256 JWT. Rejects any other alg (including "none"), bad signatures, expired tokens and
 * audience/type mismatches. Returns the raw claims; callers validate their shape with Zod.
 */
const HEADER = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function sign(input: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(input).digest();
}

export function signJwt(claims: Record<string, unknown>, secret: string): string {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${HEADER}.${body}.${sign(`${HEADER}.${body}`, secret).toString('base64url')}`;
}

export function verifyJwt(
  token: string,
  secret: string,
  expect: { aud: string; typ: string },
  nowSeconds = Math.floor(Date.now() / 1000),
): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, b, s] = parts as [string, string, string];
  try {
    const header: unknown = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    if (!isRecord(header) || header.alg !== 'HS256') return null;
    const given = Buffer.from(s, 'base64url');
    const expected = sign(`${h}.${b}`, secret);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const claims: unknown = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
    if (!isRecord(claims)) return null;
    if (typeof claims.exp !== 'number' || claims.exp <= nowSeconds) return null;
    if (claims.aud !== expect.aud || claims.typ !== expect.typ) return null;
    return claims;
  } catch {
    return null;
  }
}
