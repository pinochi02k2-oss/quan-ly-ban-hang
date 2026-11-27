import { describe, expect, it } from 'vitest';
import { signJwt, verifyJwt } from '../src/shared/infrastructure/security/jwt';
import { hashPassword, verifyPassword } from '../src/shared/infrastructure/security/password';
import { SecretBox } from '../src/shared/infrastructure/security/secretbox';
import { base32Decode, base32Encode, totp, verifyTotp } from '../src/shared/infrastructure/security/totp';

describe('TOTP (RFC 6238 test vectors, SHA-1)', () => {
  const secret = Buffer.from('12345678901234567890', 'ascii');
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('T=%i -> %s', (t, expected) => {
    expect(totp(secret, t * 1000, 8)).toBe(expected);
  });

  it('accepts ±1 step of drift and nothing beyond', () => {
    const now = 1_700_000_000_000;
    const code = totp(secret, now);
    expect(verifyTotp(secret, code, now + 30_000)).not.toBeNull();
    expect(verifyTotp(secret, code, now + 90_000)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now)).toBeNull();
  });

  it('base32 round-trips (RFC 4648 vector)', () => {
    expect(base32Encode(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32Decode('MZXW6YTBOI').toString()).toBe('foobar');
  });
});

describe('JWT', () => {
  const secret = 'a'.repeat(40);
  const now = Math.floor(Date.now() / 1000);
  const claims = { typ: 'access', aud: 'lsc-api', iat: now, exp: now + 60, sub: 'u' };
  it('verifies its own tokens and rejects expired / wrong audience / wrong type', () => {
    expect(verifyJwt(signJwt(claims, secret), secret, { aud: 'lsc-api', typ: 'access' })).toMatchObject({ sub: 'u' });
    expect(verifyJwt(signJwt({ ...claims, exp: now - 1 }, secret), secret, { aud: 'lsc-api', typ: 'access' })).toBeNull();
    expect(verifyJwt(signJwt(claims, secret), secret, { aud: 'other', typ: 'access' })).toBeNull();
    expect(verifyJwt(signJwt(claims, secret), secret, { aud: 'lsc-api', typ: 'mfa' })).toBeNull();
    expect(verifyJwt(signJwt(claims, secret), 'b'.repeat(40), { aud: 'lsc-api', typ: 'access' })).toBeNull();
  });
});

describe('password hashing', () => {
  it('verifies the right password only and salts every hash', async () => {
    const h1 = await hashPassword('correct horse battery');
    const h2 = await hashPassword('correct horse battery');
    expect(h1).not.toBe(h2);
    expect(await verifyPassword('correct horse battery', h1)).toBe(true);
    expect(await verifyPassword('wrong horse battery', h1)).toBe(false);
    expect(await verifyPassword('x', 'garbage')).toBe(false);
  });
});

describe('SecretBox', () => {
  const box = new SecretBox(Buffer.alloc(32, 1).toString('base64'));
  it('round-trips and is bound to its associated data', () => {
    const sealed = box.seal(Buffer.from('seed'), 'totp:user-1');
    expect(box.open(sealed, 'totp:user-1').toString()).toBe('seed');
    expect(() => box.open(sealed, 'totp:user-2')).toThrow();
  });
});
