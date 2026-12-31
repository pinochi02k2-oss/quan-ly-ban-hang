import { setTimeout as pause } from 'node:timers/promises';
import type pg from 'pg';

const LOCK_NOT_AVAILABLE = '55P03';

/**
 * What the database answers to a TRUNCATE. Before any trigger refuses it, the statement takes the table for itself alone, and with CASCADE one
 * after the other every table that refers to it. The other test files work in the same database at that moment: a transaction of theirs can
 * hold a table that it waits for, and want one that it has. PostgreSQL would break off one of the two after a second (`deadlock_timeout`), and
 * that can be theirs. So this one gives up long before that, and tries again.
 */
export async function truncateAnswer(pool: pg.Pool, tables: string): Promise<string> {
  const c = await pool.connect();
  try {
    for (let i = 0; i < 200; i++) {
      await c.query("BEGIN; SET LOCAL lock_timeout = '100ms'");
      const refusal = await c.query(`TRUNCATE ${tables}`).then(() => null, (e: pg.DatabaseError) => e);
      await c.query('ROLLBACK');
      if (refusal?.code !== LOCK_NOT_AVAILABLE) return refusal ? `${refusal.code} ${refusal.message}` : 'not refused';
      await pause(25);
    }
    throw new Error(`${tables}: never free`);
  } finally {
    c.release();
  }
}
