import { readdir } from 'node:fs/promises';
import pg from 'pg';
import { MIGRATIONS_DIR } from './migrate.ts';

export interface MigrationStatus {
  target: { host: string; port: number; database: string; user: string; serverVersion: string };
  /** Names recorded in public.schema_migrations. */
  applied: string[];
  /** Files migrate() would apply, in the order it would apply them. */
  pending: string[];
  /** Recorded names with no file in this working tree. */
  unknown: string[];
}

/**
 * Where a migration run would go and what it would apply. Changes nothing: one read-only transaction, no
 * schema_migrations created, no role touched. Not a check that applied files are unchanged.
 */
export async function migrationStatus(adminUrl: string): Promise<MigrationStatus> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('BEGIN TRANSACTION READ ONLY');
    // The same resolution as migrate(), whatever the connection or the role would say.
    await client.query('SET LOCAL search_path = public, pg_temp');
    const server = await client.query<{ database: string; user: string; version: string }>(
      `SELECT current_database() AS database, current_user AS user, current_setting('server_version') AS version`,
    );
    const table = await client.query<{ yes: boolean }>("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS yes");
    const applied = table.rows[0]?.yes
      ? (await client.query<{ name: string }>('SELECT name FROM public.schema_migrations ORDER BY name')).rows.map((r) => r.name)
      : [];
    await client.query('ROLLBACK');

    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
    const { database, user, version } = server.rows[0]!;
    return {
      target: { host: client.host, port: client.port, database, user, serverVersion: version },
      applied,
      pending: files.filter((f) => !applied.includes(f)),
      unknown: applied.filter((name) => !files.includes(name)),
    };
  } finally {
    await client.end();
  }
}
