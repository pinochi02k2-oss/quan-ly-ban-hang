/**
 * MIG-09..11: the check of db:verify-migrations for function bodies that still name a table renamed by
 * migration 0006. Runs on its own database, because it adds functions to schema public.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findStaleFunctions } from '@lsc/db';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';

describe('stale table names in function bodies', () => {
  let database: IsolatedDatabase | undefined;
  let admin: pg.Client;

  beforeAll(async () => {
    database = await createIsolatedDatabase('stale');
    admin = new pg.Client({ connectionString: database.adminUrl });
    await admin.connect();
  }, 120_000);

  afterAll(async () => {
    await admin?.end();
    await database?.drop();
  });

  const add = (name: string, body: string) => admin.query(`CREATE FUNCTION public.${name}() RETURNS void LANGUAGE plpgsql AS $$ BEGIN ${body} END $$`);

  it('MIG-11 the migrated schema has no stale reference', async () => {
    expect(await findStaleFunctions(admin)).toEqual([]);
  });

  it('MIG-09 a body naming a renamed table is reported, for each of the old names', async () => {
    for (const table of ['memberships', 'membership_roles', 'audit_events', 'outbox']) await add(`stale_${table}`, `PERFORM 1 FROM ${table};`);
    expect(await findStaleFunctions(admin)).toEqual(['stale_audit_events', 'stale_membership_roles', 'stale_memberships', 'stale_outbox']);
  });

  it('MIG-10 longer names that only contain an old name are not reported', async () => {
    await add('current_names', 'PERFORM 1 FROM outbox_events; PERFORM audit_events_chain, tenant_memberships;');
    expect(await findStaleFunctions(admin)).not.toContain('current_names');
  });
});
