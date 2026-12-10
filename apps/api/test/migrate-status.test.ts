/**
 * MIG-12..16: db:migrate:status reports where a migration run would go and what it would apply, and changes
 * nothing. Every case runs on its own empty database on the run's server. MIG-17, the command itself, moved to
 * migrate-cli.harness.ts (S3c), where it runs behind the execution barrier.
 */
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { migrationStatus } from '@lsc/db';
import { planRepositoryMigrations } from '../../../packages/db/src/plan';
import { migrateWithRunLock } from './support/migrate-with-lock';

const MIGRATIONS = join(__dirname, '../../../packages/db/migrations');
const created: string[] = [];

/**
 * Since 2026-12-10 the repository holds nothing (held.ts). MIG-13 and MIG-14 hold 0040 again for the test through
 * extraHeld, which can only add a hold, so that they still show how status reports a held file.
 */
const EXTRA_HELD = [
  { name: '0040_function_relation_qualification.sql', sha256: '018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98', reason: 'test' },
];

async function onDatabase<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** An empty database on the run's server; returns its admin URL and name. */
async function emptyDatabase(label: string): Promise<{ url: string; name: string }> {
  const name = `lsc_test_status_${label}_${randomBytes(6).toString('hex')}`;
  await onDatabase(inject('adminUrl'), (c) => c.query(`CREATE DATABASE ${name}`));
  created.push(name);
  const url = new URL(inject('adminUrl'));
  url.pathname = `/${name}`;
  return { url: url.toString(), name };
}

const files = async () => (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort();
/** Every migration that comes before a held one: migrate() with stopBeforeHeld, so a held migration is never applied. */
const migrateBeforeHeld = (url: string) =>
  migrateWithRunLock(url, { stopBeforeHeld: true, extraHeld: EXTRA_HELD });

/**
 * The names and SQL of the migrations a run with stopBeforeHeld would apply on an empty database, from the planner,
 * which never lists a held one: the way for a test to apply migrations by hand without being able to reach 0040.
 */
const plannedBeforeHeld = async () => {
  const names = await files();
  const read = await Promise.all(names.map(async (name) => ({ name, bytes: await readFile(join(MIGRATIONS, name)) })));
  const plan = planRepositoryMigrations(read, { applied: [], databaseHasObjects: false }, { stopBeforeHeld: true, extraHeld: EXTRA_HELD });
  if (plan.status !== 'stopped_before_held') throw new Error(`unexpected plan ${plan.status}`);
  return plan.apply;
};
const heldNames = EXTRA_HELD.map((h) => h.name);
/** The held file and every file after it (0041 since 11.B.1): what a database stopped before the held one lacks. */
const fromHeld = async () => (await files()).filter((f) => f >= heldNames[0]!);
const beforeHeld = async () => (await files()).filter((f) => f < heldNames[0]!);

/** Relations, functions and types of schema public, and the rows recorded as applied. */
const footprint = (url: string) =>
  onDatabase(url, async (c) => {
    const objects = await c.query<{ n: number }>(
      `SELECT ((SELECT count(*) FROM pg_class WHERE relnamespace = 'public'::regnamespace)
             + (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace)
             + (SELECT count(*) FROM pg_type WHERE typnamespace = 'public'::regnamespace))::int AS n`,
    );
    const table = await c.query<{ yes: boolean }>("SELECT to_regclass('public.schema_migrations') IS NOT NULL AS yes");
    const rows = table.rows[0]?.yes ? await c.query('SELECT name, applied_at FROM public.schema_migrations ORDER BY name') : { rows: [] };
    return { objects: objects.rows[0]?.n, applied: rows.rows };
  });

describe('migration status (db:migrate:status)', () => {
  afterAll(async () => {
    for (const name of created) await onDatabase(inject('adminUrl'), (c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
  });

  it('MIG-12 an empty database: every file is pending, and nothing is created', async () => {
    const { url } = await emptyDatabase('empty');
    const before = await footprint(url);

    const status = await migrationStatus(url);

    expect(status.applied).toEqual([]);
    expect(status.pending).toEqual(await files());
    expect(status.unknown).toEqual([]);
    expect(await footprint(url)).toEqual(before);
  });

  it('MIG-13 a database migrated up to the held file: only the held file and the files after it are pending, and the target is the one connected to', async () => {
    const { url, name } = await emptyDatabase('full');
    await migrateBeforeHeld(url);
    const server = await onDatabase(url, (c) => c.query<{ u: string; v: string }>("SELECT current_user AS u, current_setting('server_version') AS v"));

    const status = await migrationStatus(url, { extraHeld: EXTRA_HELD });

    expect(status.applied).toEqual(await beforeHeld());
    expect(status.pending).toEqual(await fromHeld());
    expect(status.target).toMatchObject({
      host: new URL(url).hostname,
      port: Number(new URL(url).port || 5432),
      database: name,
      user: server.rows[0]?.u,
      serverVersion: server.rows[0]?.v,
    });
  }, 120_000);

  it('MIG-14 a database one file behind the held one: that file and the held file are pending, and stay unapplied', async () => {
    const { url } = await emptyDatabase('behind');
    const planned = await plannedBeforeHeld(); // never contains a held migration, whatever files are added later
    const behind = planned.slice(0, -1);
    // All but the last of them, applied by hand the way migrate() records them; lsc_app already exists for this run.
    await onDatabase(url, async (c) => {
      await c.query('CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
      for (const migration of behind) {
        await c.query('BEGIN');
        await c.query(migration.sql);
        await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migration.name]);
        await c.query('COMMIT');
      }
    });
    const before = await footprint(url);

    const status = await migrationStatus(url, { extraHeld: EXTRA_HELD });

    expect(status.held.pending).toEqual(heldNames);
    expect(status.pending).toEqual([planned.at(-1)!.name, ...(await fromHeld())]);
    expect(status.applied).toEqual(behind.map((m) => m.name));
    expect(await footprint(url)).toEqual(before);
  }, 120_000);

  it('MIG-14b without extraHeld nothing is held: a database at 0039 has 0040 and the later files pending, and a run would apply them', async () => {
    const { url } = await emptyDatabase('released');
    await migrateBeforeHeld(url);

    const status = await migrationStatus(url);

    expect(status.held).toEqual({ pending: [], recorded: [] });
    expect(status.pending).toEqual(await fromHeld());
    expect(status.outcomes.default).toEqual({ result: 'would_apply', files: await fromHeld() });
  }, 120_000);

  it('MIG-15 a schema ahead of public and a search_path in the URL do not change what is read', async () => {
    const { url } = await emptyDatabase('stray');
    await onDatabase(url, async (c) => {
      await c.query('CREATE TABLE public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
      await c.query("INSERT INTO public.schema_migrations (name) VALUES ('0001_foundation.sql')");
      await c.query('CREATE SCHEMA mig_stray');
      await c.query('CREATE TABLE mig_stray.schema_migrations (name text PRIMARY KEY)');
    });
    const redirected = new URL(url);
    redirected.searchParams.set('options', '-c search_path=mig_stray');

    const status = await migrationStatus(redirected.toString());

    expect(status.applied).toEqual(['0001_foundation.sql']);
    expect(status.pending).toEqual((await files()).slice(1));
  });

  it('MIG-16 a recorded name with no file is reported', async () => {
    const { url } = await emptyDatabase('unknown');
    await onDatabase(url, async (c) => {
      await c.query('CREATE TABLE public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
      await c.query("INSERT INTO public.schema_migrations (name) VALUES ('9999_not_in_the_repository.sql')");
    });

    const status = await migrationStatus(url);

    expect(status.unknown).toEqual(['9999_not_in_the_repository.sql']);
    expect(status.applied).toEqual(['9999_not_in_the_repository.sql']);
  });

});
