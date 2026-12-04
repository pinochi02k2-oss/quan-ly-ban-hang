import pg from 'pg';
import { inject } from 'vitest';
import { migrate } from '@lsc/db';

/**
 * One key for every caller. It lies outside the 32-bit range, so it cannot equal a hashtext() key taken by the
 * application on the same database. The application also takes 64-bit hashtextextended() keys, which could equal
 * it only by chance.
 */
const MIGRATE_LOCK_KEY = '884100040001';

/**
 * migrate() from a test file, one caller at a time across the run.
 *
 * Before ADR-018 S4.3 every migrate() ran ALTER ROLE lsc_app, and roles are cluster-wide: two files migrating their
 * own databases at the same moment could fail with "tuple concurrently updated". migrate() no longer writes a role,
 * so that reason is gone; the lock is kept as it was (removing it is not part of S4). Advisory locks exist per
 * database, so the lock is always taken on the run's shared database, whatever database is being migrated. It is a
 * session lock held on its own connection for as long as migrate() runs.
 *
 * It fails closed: success is returned only if the same session can still release the lock after migrate(), which
 * a session lock allows only if it was held all along. Otherwise it throws, although migrate() may already have
 * committed. migrate() is neither interrupted when the lock is lost nor retried.
 *
 * global-setup.ts calls migrate() directly: it finishes before any test file starts.
 */
export async function migrateWithRunLock(targetAdminUrl: string, options: Parameters<typeof migrate>[1]): Promise<string[]> {
  const lock = new pg.Client({ connectionString: inject('adminUrl') });
  // The first sign that the connection, and with it the lock, is gone. The listener also keeps an idle
  // connection that the server drops from crashing the worker.
  let lost: Error | undefined;
  let closing = false;
  lock.on('error', (err) => {
    lost ??= err;
    console.warn(`migrate lock connection: ${err.message}`);
  });
  lock.on('end', () => {
    if (!closing) lost ??= new Error('the lock connection ended');
  });

  /** Releases the lock and returns why it cannot be said to have been held, if it cannot. Never throws. */
  const release = async (): Promise<Error | undefined> => {
    try {
      const { rows } = await lock.query<{ released: boolean }>('SELECT pg_advisory_unlock($1::bigint) AS released', [MIGRATE_LOCK_KEY]);
      if (rows[0]?.released !== true) return lost ?? new Error('pg_advisory_unlock reports that this session did not hold the lock');
      return lost;
    } catch (err) {
      return lost ?? (err as Error);
    }
  };

  try {
    // Inside the try, so that a client whose connect() failed is ended too.
    await lock.connect();
    await lock.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATE_LOCK_KEY]);

    let applied: string[];
    let unconfirmed: Error | undefined;
    try {
      applied = await migrate(targetAdminUrl, options);
    } finally {
      // Runs also when migrate() throws; release() cannot replace that error.
      unconfirmed = await release();
      if (unconfirmed) console.warn(`migrate lock not confirmed: ${unconfirmed.message}`);
    }
    // Reached only when migrate() succeeded.
    if (unconfirmed) {
      throw new Error(
        `migrate lock could not be confirmed as held for the whole of migrate(): ${unconfirmed.message}. ` +
          'migrate() itself finished, so its changes may be committed; it was not retried.',
        { cause: unconfirmed },
      );
    }
    return applied;
  } finally {
    // Closing the session releases the lock if it is somehow still held.
    closing = true;
    await lock.end().catch((err: Error) => console.warn(`migrate lock connection did not close cleanly: ${err.message}`));
  }
}
