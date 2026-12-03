/**
 * SCR-01..SCR-12: the SCRAM-SHA-256 verifier and the checks before it (ADR-018 D3, S4.3). No server. The final judge of
 * a verifier is PostgreSQL itself (provision-role.harness.ts); the vector here is the one of RFC 7677 section 3.
 */
import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkPassword, iterationsOfSetting, MAX_SUPPORTED_SCRAM_ITERATIONS, scramVerifier, ScramRefused, VERIFIER_PATTERN } from './scram.ts';

const b64 = (value: Buffer) => value.toString('base64');
const parts = (verifier: string) => {
  const match = /^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):(.+)$/.exec(verifier);
  if (!match) throw new Error('not a verifier');
  return { iterations: Number(match[1]), salt: match[2]!, stored: Buffer.from(match[3]!, 'base64'), server: Buffer.from(match[4]!, 'base64') };
};

describe('verifier', () => {
  it('SCR-01 the derivation of the RFC 7677 exchange (password "pencil", salt W22ZaJ0SNY7soEsUEjb6gQ==, 4096 iterations) gives its proof and its server signature', async () => {
    // The RFC password has 6 characters, which this project refuses, so the vector checks the steps by hand; SCR-03
    // then checks that scramVerifier takes the same steps for a password it accepts.
    const salt = Buffer.from('W22ZaJ0SNY7soEsUEjb6gQ==', 'base64');
    const { pbkdf2Sync } = await import('node:crypto');
    const salted = pbkdf2Sync('pencil', salt, 4096, 32, 'sha256');
    const clientKey = createHmac('sha256', salted).update('Client Key').digest();
    const storedKey = createHash('sha256').update(clientKey).digest();
    const serverKey = createHmac('sha256', salted).update('Server Key').digest();
    const authMessage =
      'n=user,r=rOprNGfwEbeRWgbNEkqO,' +
      'r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,' +
      'c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0';
    const signature = createHmac('sha256', storedKey).update(authMessage).digest();
    const proof = Buffer.from(clientKey.map((byte, index) => byte ^ signature[index]!));
    expect(b64(proof)).toBe('dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=');
    expect(b64(createHmac('sha256', serverKey).update(authMessage).digest())).toBe('6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=');
  });

  it('SCR-02 has the shape PostgreSQL stores, with the iterations and the salt it was given', async () => {
    const salt = Buffer.alloc(16, 7);
    const verifier = await scramVerifier('correct-horse-battery', 4096, salt);
    expect(verifier).toMatch(/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    expect(VERIFIER_PATTERN.test(verifier)).toBe(true);
    expect(parts(verifier)).toMatchObject({ iterations: 4096, salt: b64(salt) });
  });

  it('SCR-03 the stored key is the hash of the client key, derived from the password with the salt and the iterations', async () => {
    const salt = Buffer.alloc(16, 9);
    const password = 'abcdefghij!?';
    const { pbkdf2Sync } = await import('node:crypto');
    const salted = pbkdf2Sync(password, salt, 5000, 32, 'sha256');
    const expectedStored = createHash('sha256').update(createHmac('sha256', salted).update('Client Key').digest()).digest();
    const expectedServer = createHmac('sha256', salted).update('Server Key').digest();
    const verifier = parts(await scramVerifier(password, 5000, salt));
    expect(verifier.stored.equals(expectedStored)).toBe(true);
    expect(verifier.server.equals(expectedServer)).toBe(true);
  });

  it('SCR-04 uses the iterations it is given, and a random salt of 16 bytes each time', async () => {
    const one = parts(await scramVerifier('same-password-1', 1000));
    const two = parts(await scramVerifier('same-password-1', 1000));
    expect(one.iterations).toBe(1000);
    expect(Buffer.from(one.salt, 'base64')).toHaveLength(16);
    expect(one.salt).not.toBe(two.salt);
  });

  it('SCR-05 refuses iterations that are not a whole number from 1 to the cap, and a short salt, before deriving anything', async () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, MAX_SUPPORTED_SCRAM_ITERATIONS + 1]) {
      await expect(scramVerifier('long-enough-password', bad)).rejects.toBeInstanceOf(ScramRefused);
    }
    await expect(scramVerifier('long-enough-password', 4096, Buffer.alloc(8))).rejects.toBeInstanceOf(ScramRefused);
    await expect(scramVerifier('long-enough-password', MAX_SUPPORTED_SCRAM_ITERATIONS)).resolves.toMatch(/^SCRAM-SHA-256\$100000:/);
  });
});

describe('password', () => {
  it('SCR-06 accepts printable ASCII from "!" to "~" of 12 or more characters', () => {
    for (const ok of ['abcdefghijkl', '!"#$%&\'()*+,-./', '~~~~~~~~~~~~', 'A1b2C3d4E5f6!@#$']) expect(() => checkPassword(ok)).not.toThrow();
  });

  it('SCR-07 refuses a short password, a space, a control character, a non-ASCII character and what is not a string', () => {
    const bad: unknown[] = ['short', 'elevenchars', 'has a space in it', 'tab\tinside-the-password', 'new\nline-in-password', 'café-café-café', 'pässword-pässword', '', undefined, null, 12345678901234, ['a'.repeat(12)]];
    for (const value of bad) expect(() => checkPassword(value), String(value)).toThrow(ScramRefused);
  });

  it('SCR-08 the refusal never carries the password', () => {
    const secret = 'sec ret-with-a-space-ZZ9';
    let message = '';
    try {
      checkPassword(secret);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('ZZ9');
    expect(message).not.toContain('sec');
  });
});

describe('scram_iterations of the server', () => {
  const row = (setting: unknown, source: unknown = 'default', context: unknown = 'user') => ({ setting, source, context });

  it('SCR-09 takes the number from the default, the configuration file (ALTER SYSTEM included) and the command line', () => {
    expect(iterationsOfSetting(row('4096', 'default'))).toBe(4096);
    expect(iterationsOfSetting(row('10000', 'configuration file'))).toBe(10000);
    expect(iterationsOfSetting(row('8192', 'command line'))).toBe(8192);
    expect(iterationsOfSetting(row('100000', 'configuration file'))).toBe(100000);
  });

  it('SCR-10 refuses every other source, and any source that is not text', () => {
    for (const source of ['global', 'database', 'user', 'database user', 'client', 'session', 'override', 'environment variable', 'interactive', 'test', 'something new', '', undefined, null, 5]) {
      // An object of its own: a default parameter would turn `undefined` into 'default'.
      expect(() => iterationsOfSetting({ setting: '4096', source, context: 'user' }), String(source)).toThrow(ScramRefused);
    }
  });

  it('SCR-11 refuses a number that is not a positive whole number, and one above 100,000, and never lowers it', () => {
    for (const setting of ['0', '-5', '4096.5', '', ' 4096', '4096 ', '1e3', 'abc', undefined, null, 4096, '12345678901']) {
      expect(() => iterationsOfSetting(row(setting)), String(setting)).toThrow(ScramRefused);
    }
    expect(() => iterationsOfSetting(row('100001'))).toThrow(/at most 100000/);
    expect(() => iterationsOfSetting(row('2147483647'))).toThrow(ScramRefused);
    for (const bad of [undefined, null, 'x', 7, []]) expect(() => iterationsOfSetting(bad)).toThrow(ScramRefused);
  });

  it('SCR-12 the text of a refusal is bounded: a very long source is cut', () => {
    const long = 'x'.repeat(5000);
    try {
      iterationsOfSetting(row('4096', long, long));
    } catch (error) {
      expect((error as Error).message.length).toBeLessThan(400);
      return;
    }
    throw new Error('expected a refusal');
  });
});

describe('what scramVerifier checks for itself, and what it says (R4)', () => {
  it('SCR-13 a password that is not usable is refused by scramVerifier itself, whoever calls it', async () => {
    for (const bad of ['short', 'has a space in it!', 'caf\u00e9-caf\u00e9-caf\u00e9', '', undefined, null, 123456789012]) {
      await expect(scramVerifier(bad, 4096), String(bad)).rejects.toBeInstanceOf(ScramRefused);
    }
  });

  it('SCR-14 one iteration is a whole number from 1 to the cap, and the refusals say what the limits are', async () => {
    await expect(scramVerifier('long-enough-password', 1)).resolves.toMatch(/^SCRAM-SHA-256\$1:/);
    await expect(scramVerifier('long-enough-password', 2)).resolves.toMatch(/^SCRAM-SHA-256\$2:/);
    await expect(scramVerifier('long-enough-password', 0)).rejects.toThrow('the number of iterations must be a whole number from 1 to 100000');
    await expect(scramVerifier('long-enough-password', 100001)).rejects.toThrow('the number of iterations must be a whole number from 1 to 100000');
    await expect(scramVerifier('long-enough-password', 4096, Buffer.alloc(15))).rejects.toThrow('the salt must be at least 16 bytes');
    await expect(scramVerifier('long-enough-password', 4096, Buffer.alloc(16))).resolves.toMatch(/^SCRAM-SHA-256\$4096:/);
    expect(new ScramRefused('x').name).toBe('ScramRefused');
  });

  it('SCR-15 the refusals about the setting of the server say what is wrong, with the source and the context shown as text, cut at 40', () => {
    const say = (row: unknown) => {
      try {
        iterationsOfSetting(row);
      } catch (error) {
        return (error as Error).message;
      }
      return undefined;
    };
    expect(say({ setting: 'abc', source: 'default', context: 'user' })).toBe('scram_iterations could not be read as a positive whole number from the server');
    expect(say({ setting: '4096', source: 5, context: 'user' })).toBe(
      'scram_iterations is set by "(not text)" (context "user"), not by the configuration of the server (default, configuration file or command line); a verifier built on it would not match the other logins',
    );
    expect(say({ setting: '4096', source: 'session', context: 7 })).toContain('(context "(not text)")');
    const long = say({ setting: '4096', source: 'x'.repeat(60), context: 'y'.repeat(60) })!;
    expect(long).toContain(`"${'x'.repeat(40)}"`);
    expect(long).not.toContain('x'.repeat(41));
    expect(long).toContain(`"${'y'.repeat(40)}"`);
    expect(say({ setting: '100001', source: 'default', context: 'user' })).toBe(
      'the server asks for 100001 SCRAM iterations; this project supports at most 100000, the limit of node-postgres, above which the application could not log in. Nothing was lowered or raised',
    );
  });
});
