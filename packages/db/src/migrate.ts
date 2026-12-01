import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/** Least-privilege runtime role. NOSUPERUSER, NOBYPASSRLS, not the owner of any table. */
export const APP_ROLE = 'lsc_app';

export const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

/**
 * Creates lsc_app with the password, or restates its restrictions. An existing password is changed only with
 * resetPassword: the API and the worker log in with their own copy (DATABASE_URL), so rewriting it on every
 * migration could lock them out.
 */
export async function ensureAppRole(client: pg.Client, appPassword: string, resetPassword = false): Promise<void> {
  if (!appPassword || appPassword.length < 12) {
    throw new Error('APP_DB_PASSWORD must be at least 12 characters');
  }
  const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [APP_ROLE]);
  const pw = client.escapeLiteral(appPassword);
  const attrs = 'LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION';
  if (exists.rowCount === 0) {
    await client.query(`CREATE ROLE ${APP_ROLE} ${attrs} PASSWORD ${pw}`);
  } else if (resetPassword) {
    await client.query(`ALTER ROLE ${APP_ROLE} ${attrs} PASSWORD ${pw}`);
  } else {
    await client.query(`ALTER ROLE ${APP_ROLE} ${attrs}`);
  }
}

export interface MigrateOptions {
  appPassword: string;
  /** Also change the password of an existing lsc_app. Default: leave it. */
  resetAppPassword?: boolean;
  log?: (message: string) => void;
}

/** Applies pending SQL migrations in filename order, each in its own transaction. */
export async function migrate(adminUrl: string, opts: MigrateOptions): Promise<string[]> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    // Unqualified names in the runner and in every migration mean public, whatever the connection, the role or
    // the server would say. Otherwise a schema ahead of public gets its own empty schema_migrations.
    await client.query('SET search_path = public, pg_temp');
    await ensureAppRole(client, opts.appPassword, opts.resetAppPassword);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const done = new Set(
      (await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name),
    );
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
      applied.push(file);
      opts.log?.(`applied ${file}`);
    }
  } finally {
    await client.end();
  }
  return applied;
}
