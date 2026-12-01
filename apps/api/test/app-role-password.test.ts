/**
 * MIG-04..08: migrate() sets the lsc_app password only when it creates the role; changing it afterwards is a
 * separate, explicit act. MIG-04..07 record the statements through a stand-in client. MIG-08 uses its own
 * PostgreSQL server: roles are cluster-wide, so changing the password on the run's server would break the
 * connections of other test files.
 */
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureAppRole, migrate, startEmbeddedPostgres, type EmbeddedPostgresHandle } from '@lsc/db';

const password = () => `test-role-${randomBytes(12).toString('hex')}`;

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

  describe('against a server of its own', () => {
    let dataDir: string;
    let server: EmbeddedPostgresHandle | undefined;
    let adminUrl: string;

    beforeAll(async () => {
      dataDir = await mkdtemp(path.join(os.tmpdir(), 'lsc-pg-role-'));
      server = await startEmbeddedPostgres({ dataDir });
      await server.createDatabase('role');
      adminUrl = server.adminUrl('role');
    }, 120_000);

    afterAll(async () => {
      await server?.stop();
      await rm(dataDir, { recursive: true, force: true });
    });

    /** 'ok', or the SQLSTATE of the refused login. */
    async function login(secret: string): Promise<string> {
      const url = new URL(adminUrl);
      url.username = 'lsc_app';
      url.password = secret;
      const client = new pg.Client({ connectionString: url.toString() });
      try {
        await client.connect();
      } catch (err) {
        return (err as { code?: string }).code ?? (err as Error).message;
      }
      await client.end();
      return 'ok';
    }

    async function asAdmin<T extends pg.QueryResultRow>(sql: string) {
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      try {
        return (await client.query<T>(sql)).rows;
      } finally {
        await client.end();
      }
    }

    it('MIG-08 migrate() leaves an existing password alone unless the reset is asked for', async () => {
      const first = password();
      const second = password();
      await migrate(adminUrl, { appPassword: first });
      expect(await login(first)).toBe('ok');

      await asAdmin('ALTER ROLE lsc_app BYPASSRLS');
      expect(await migrate(adminUrl, { appPassword: second })).toEqual([]);
      expect(await login(first), 'the first password after a second migrate()').toBe('ok');
      expect(await login(second), 'the second password after a second migrate()').toBe('28P01');
      expect(await asAdmin<{ rolbypassrls: boolean }>("SELECT rolbypassrls FROM pg_roles WHERE rolname = 'lsc_app'")).toEqual([{ rolbypassrls: false }]);

      await migrate(adminUrl, { appPassword: second, resetAppPassword: true });
      expect(await login(second)).toBe('ok');
      expect(await login(first)).toBe('28P01');
    }, 180_000);
  });
});
