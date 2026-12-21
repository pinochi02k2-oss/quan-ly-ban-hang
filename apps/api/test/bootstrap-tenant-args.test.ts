/**
 * BST-06 (docs/STAGING_RUNBOOK.md §6.1): the arguments of `bootstrap-tenant.js`, checked by zod before anything is
 * reached. No database: only the parser runs (the module opens no connection).
 */
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BootstrapUsageError, PASSWORD_ENV, parseBootstrapArgs } from '../src/cli/bootstrap/bootstrap-tenant-core';

// Made at run time: no literal password in the source (the secret scan refuses one, fixture or not).
const PASSWORD = randomBytes(18).toString('base64url');
const ENV = { [PASSWORD_ENV]: PASSWORD };
const ARGS = ['--slug', 'shop-dau-tien', '--name', 'Shop Đầu Tiên', '--owner-email', ' Owner@Example.COM ', '--owner-name', ' Nguyễn Văn A '];
const without = (flag: string) => {
  const i = ARGS.indexOf(flag);
  return [...ARGS.slice(0, i), ...ARGS.slice(i + 2)];
};
const withValue = (flag: string, value: string) => ARGS.map((a, i) => (ARGS[i - 1] === flag ? value : a));
const refusal = (argv: readonly string[], env: Record<string, string | undefined> = ENV): string => {
  try {
    parseBootstrapArgs(argv, env);
  } catch (err) {
    expect(err).toBeInstanceOf(BootstrapUsageError);
    return (err as Error).message;
  }
  throw new Error('expected a refusal');
};

describe('the arguments of bootstrap-tenant (BST-06)', () => {
  it('BST-06 valid arguments: e-mail trimmed and lower-cased, names trimmed, password from the environment', () => {
    expect(parseBootstrapArgs(ARGS, ENV)).toEqual({ slug: 'shop-dau-tien', name: 'Shop Đầu Tiên', ownerEmail: 'owner@example.com', ownerName: 'Nguyễn Văn A', password: PASSWORD });
    // Order does not matter.
    expect(parseBootstrapArgs([...ARGS.slice(4), ...ARGS.slice(0, 4)], ENV).slug).toBe('shop-dau-tien');
  });

  it('BST-06 each flag is required, once', () => {
    for (const flag of ['--slug', '--name', '--owner-email', '--owner-name']) expect(refusal(without(flag))).toContain(`missing ${flag}`);
    expect(refusal([...ARGS, '--slug', 'other'])).toBe('--slug given twice');
    expect(refusal([...ARGS, '--slug'])).toMatch(/^unknown or incomplete argument at position 9/);
  });

  it('BST-06 an unknown argument is refused without echoing it, and the password is never an argument', () => {
    const secret = `postgres://postgres:${randomBytes(9).toString('hex')}@db:5432/lsc`;
    const m = refusal([...ARGS, '--database-url', secret]);
    expect(m).not.toContain(secret);
    expect(m).not.toContain('--database-url');
    expect(refusal([...ARGS, '--password', PASSWORD])).not.toContain(PASSWORD);
  });

  it('BST-06 slug, name and owner name follow the database limits', () => {
    for (const slug of ['A-shop', '-shop', 'x', 'shop_1', 'shop.1', 'a'.repeat(64), 'shop dau']) expect(refusal(withValue('--slug', slug))).toMatch(/^slug:/);
    expect(parseBootstrapArgs(withValue('--slug', `a${'-'.repeat(62)}`), ENV).slug).toHaveLength(63);
    expect(refusal(withValue('--name', '   '))).toBe('name must not be empty');
    expect(refusal(withValue('--name', 'n'.repeat(201)))).toBe('name: at most 200 characters');
    expect(refusal(withValue('--owner-name', ''))).toBe('owner-name must not be empty');
    expect(refusal(withValue('--owner-name', 'n'.repeat(201)))).toBe('owner-name: at most 200 characters');
  });

  it('BST-06 an invalid e-mail is refused without echoing it', () => {
    for (const email of ['not-an-email', 'a@', '@example.com', 'a b@example.com']) {
      const m = refusal(withValue('--owner-email', email));
      expect(m).toBe('owner-email is not an e-mail address');
      expect(m).not.toContain(email);
    }
    expect(refusal(withValue('--owner-email', `${'a'.repeat(250)}@x.vn`))).toContain('owner-email: at most 254 characters');
  });

  it('BST-06 the password: required, 16 to 1024 characters, no surrounding white space; never echoed', () => {
    expect(refusal(ARGS, {})).toBe(`${PASSWORD_ENV} must be set (from Secrets Manager; never an argument)`);
    expect(refusal(ARGS, { [PASSWORD_ENV]: PASSWORD.slice(0, 15) })).toBe(`${PASSWORD_ENV} must have at least 16 characters`);
    expect(refusal(ARGS, { [PASSWORD_ENV]: 'p'.repeat(1025) })).toBe(`${PASSWORD_ENV} must have at most 1024 characters`);
    const padded = ` ${PASSWORD} `;
    const m = refusal(ARGS, { [PASSWORD_ENV]: padded });
    expect(m).toBe(`${PASSWORD_ENV} must not start or end with white space`);
    expect(m).not.toContain(PASSWORD);
  });
});
