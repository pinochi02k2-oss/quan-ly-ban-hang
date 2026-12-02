/**
 * MIG-04..07: migrate() sets the lsc_app password only when it creates the role; changing it afterwards is a
 * separate, explicit act. These record the statements through a stand-in client. MIG-08, which needs a PostgreSQL
 * server of its own (roles are cluster-wide, so changing the password on the run's server would break the
 * connections of other test files), is in app-role-password.harness.ts, on a disposable 16.16 server (S2c).
 */
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { ensureAppRole } from '@lsc/db';

function standIn(roleExists: boolean) {
  const statements: string[] = [];
  const client = {
    query: (sql: string) => {
      statements.push(sql);
      return Promise.resolve({ rowCount: sql.startsWith('SELECT') && roleExists ? 1 : 0 });
    },
    escapeLiteral: (value: string) => `'${value}'`,
  } as unknown as pg.Client;
  /** The statement that writes the role. */
  const written = () => statements.filter((s) => /^(CREATE|ALTER) ROLE/.test(s));
  return { client, statements, written };
}

const LEAST_PRIVILEGE = ['LOGIN', 'NOSUPERUSER', 'NOBYPASSRLS', 'NOCREATEDB', 'NOCREATEROLE', 'NOREPLICATION'];

describe('app role password', () => {
  it('MIG-04 a missing role is created with the password', async () => {
    const { client, written } = standIn(false);
    await ensureAppRole(client, 'first-password-123');
    expect(written()).toHaveLength(1);
    expect(written()[0]).toMatch(/^CREATE ROLE lsc_app .*PASSWORD 'first-password-123'$/);
  });

  it('MIG-05 an existing role keeps its password and gets its restrictions again', async () => {
    const { client, written } = standIn(true);
    await ensureAppRole(client, 'other-password-123');
    expect(written()).toHaveLength(1);
    expect(written()[0]).toMatch(/^ALTER ROLE lsc_app /);
    expect(written()[0]).not.toContain('PASSWORD');
    for (const attribute of LEAST_PRIVILEGE) expect(written()[0]!.split(' ')).toContain(attribute);
  });

  it('MIG-06 an existing role gets the password when the reset is asked for', async () => {
    const { client, written } = standIn(true);
    await ensureAppRole(client, 'reset-password-123', true);
    expect(written()).toHaveLength(1);
    expect(written()[0]).toMatch(/^ALTER ROLE lsc_app .*PASSWORD 'reset-password-123'$/);
  });

  it('MIG-07 a password shorter than 12 characters is refused before any statement', async () => {
    const { client, statements } = standIn(true);
    await expect(ensureAppRole(client, 'short')).rejects.toThrow(/at least 12 characters/);
    expect(statements).toEqual([]);
  });
});
