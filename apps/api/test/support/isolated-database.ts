import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { inject } from 'vitest';
import { loadAdminUnits } from '@lsc/db';
import { dropDatabase } from './drop-database';
import { migrateWithRunLock } from './migrate-with-lock';

export interface IsolatedDatabase {
  adminUrl: string;
  appUrl: string;
  /** Close every pool on this database first; remaining connections are terminated. */
  drop: () => Promise<void>;
}

/**
 * A second, fully migrated database on the run's PostgreSQL server, for a test file whose subject reads
 * database-wide state (e.g. outbox_claim() takes any tenant's events). Built like the shared one in
 * global-setup.ts.
 *
 * Roles are cluster-wide. global-setup.ts provisioned lsc_app once (provision.ts); migrate() only checks that it meets
 * the role policy and writes no role. Callers still go through the run lock, kept as it was.
 */
export async function createIsolatedDatabase(label: string): Promise<IsolatedDatabase> {
  const name = `lsc_test_${label}_${randomBytes(6).toString('hex')}`;
  const onSharedDatabase = async (sql: string) => {
    const client = new pg.Client({ connectionString: inject('adminUrl') });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  };
  const withDatabase = (url: string) => {
    const u = new URL(url);
    u.pathname = `/${name}`;
    return u.toString();
  };
  const adminUrl = withDatabase(inject('adminUrl'));
  const appUrl = withDatabase(inject('appUrl'));
  const drop = () => dropDatabase(name);

  await onSharedDatabase(`CREATE DATABASE ${name}`);
  try {
    // stopBeforeHeld: up to the migration before the held one, like the shared database (ADR-018 D1).
    await migrateWithRunLock(adminUrl, { stopBeforeHeld: true });
    await loadAdminUnits(adminUrl);
  } catch (err) {
    await drop().catch(() => {}); // the setup error is the one to report
    throw err;
  }
  return { adminUrl, appUrl, drop };
}
