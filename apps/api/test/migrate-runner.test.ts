/**
 * MIG-01..03: migrate() must resolve unqualified names to schema public, whatever search_path the connection
 * would otherwise have. Without that, a schema ahead of public receives a second, empty schema_migrations and
 * every migration is applied again into it.
 */
import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { HELD_MIGRATIONS } from '../../../packages/db/src/held';
import { migrateWithRunLock } from './support/migrate-with-lock';

const MIGRATIONS = join(__dirname, '../../../packages/db/migrations');
const created: string[] = [];

async function onDatabase<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** An empty database on the run's server; returns its admin URL. */
async function emptyDatabase(label: string): Promise<string> {
  const name = `lsc_test_mig_${label}_${randomBytes(6).toString('hex')}`;
  await onDatabase(inject('adminUrl'), (c) => c.query(`CREATE DATABASE ${name}`));
  created.push(name);
  const url = new URL(inject('adminUrl'));
  url.pathname = `/${name}`;
  return url.toString();
}

/** The migrations a run applies: every file before the held one (ADR-018 D1; a held migration is never applied). */
const files = async () =>
  (await readdir(MIGRATIONS))
    .filter((f) => f.endsWith('.sql') && !HELD_MIGRATIONS.some((held) => held.name === f))
    .sort();

/** The outcome as a value, so a failing migrate() is compared and not thrown past the assertions. */
const run = (adminUrl: string) =>
  migrateWithRunLock(adminUrl, { appPassword: decodeURIComponent(new URL(inject('appUrl')).password), stopBeforeHeld: true }).then(
    (applied) => ({ applied }),
    (err: Error) => ({ error: err.message }),
  );

/** Relations, functions and types that live in the schema. */
const objectsIn = (adminUrl: string, schema: string) =>
  onDatabase(adminUrl, async (c) => {
    const { rows } = await c.query<{ n: number }>(
      `SELECT ((SELECT count(*) FROM pg_class WHERE relnamespace = n.oid)
             + (SELECT count(*) FROM pg_proc WHERE pronamespace = n.oid)
             + (SELECT count(*) FROM pg_type WHERE typnamespace = n.oid))::int AS n
         FROM pg_namespace n WHERE n.nspname = $1`,
      [schema],
    );
    return rows[0]?.n;
  });

const recorded = (adminUrl: string) =>
  onDatabase(adminUrl, async (c) => {
    const { rows } = await c.query<{ name: string }>('SELECT name FROM public.schema_migrations ORDER BY name');
    return rows.map((r) => r.name);
  });

/** A schema named after the admin role: the default search_path puts it ahead of public. */
const createRoleNamedSchema = (adminUrl: string) =>
  onDatabase(adminUrl, async (c) => {
    const { rows } = await c.query<{ u: string }>('SELECT current_user AS u');
    const schema = rows[0]!.u;
    await c.query(`CREATE SCHEMA ${c.escapeIdentifier(schema)}`);
    return schema;
  });

describe('migration runner name resolution', () => {
  afterAll(async () => {
    for (const name of created) await onDatabase(inject('adminUrl'), (c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
  });

  it('MIG-01 a schema named after the admin role receives nothing from a first migration', async () => {
    const adminUrl = await emptyDatabase('first');
    const stray = await createRoleNamedSchema(adminUrl);

    expect(await run(adminUrl)).toEqual({ applied: await files() });
    expect(await objectsIn(adminUrl, stray), 'objects in the stray schema').toBe(0);
    expect(await recorded(adminUrl)).toEqual(await files());
  }, 120_000);

  it('MIG-02 a schema created after migrating does not make migrate() start over', async () => {
    const adminUrl = await emptyDatabase('again');
    expect(await run(adminUrl)).toEqual({ applied: await files() });
    const stray = await createRoleNamedSchema(adminUrl);

    expect(await run(adminUrl)).toEqual({ applied: [] });
    expect(await objectsIn(adminUrl, stray), 'objects in the stray schema').toBe(0);
  }, 120_000);

  it('MIG-03 a search_path given in the connection URL does not redirect the migrations', async () => {
    const adminUrl = await emptyDatabase('url');
    await onDatabase(adminUrl, (c) => c.query('CREATE SCHEMA mig_stray'));
    const url = new URL(adminUrl);
    url.searchParams.set('options', '-c search_path=mig_stray');
    // Precondition: the URL really changes where unqualified names go.
    const seen = await onDatabase(url.toString(), (c) => c.query<{ s: string }>('SELECT current_schema() AS s'));
    expect(seen.rows[0]?.s).toBe('mig_stray');

    expect(await run(url.toString())).toEqual({ applied: await files() });
    expect(await objectsIn(adminUrl, 'mig_stray'), 'objects in the stray schema').toBe(0);
    expect(await recorded(adminUrl)).toEqual(await files());
  }, 120_000);
});
