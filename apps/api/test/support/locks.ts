import type pg from 'pg';
import { expect, onTestFinished } from 'vitest';
import { z } from 'zod';
import type { Tx } from '../../src/shared/application/transaction';
import { queryOne } from '../../src/shared/infrastructure/db/sql';

/** Forced interleavings on the test database: one transaction holds a row while others come to wait for it. */
export function lockProbe(admin: pg.Pool) {
  return {
    /** Runs `during` while another transaction holds what `lock` selects, then commits that transaction. */
    holding: async (lock: string, id: string, during: (holder: number, tx: pg.PoolClient) => Promise<void>, strength: 'UPDATE' | 'KEY SHARE' = 'UPDATE'): Promise<void> => {
      const tx = await admin.connect();
      try {
        await tx.query('BEGIN');
        expect((await tx.query(`${lock} = $1 FOR ${strength}`, [id])).rowCount).toBe(1);
        await during((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid, tx);
        await tx.query('COMMIT');
      } finally {
        await tx.query('ROLLBACK').catch(() => undefined);
        tx.release();
      }
    },
    /** The backend that waits for a lock of backend `pid`. */
    waitsFor: async (pid: number): Promise<number> => {
      for (const deadline = Date.now() + 15_000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 10))) {
        const waiter = (await admin.query<{ pid: number }>('SELECT pid FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [pid])).rows[0];
        if (waiter) return waiter.pid;
      }
      throw new Error(`nobody waits for backend ${pid}`);
    },
    /** Advisory locks a backend holds; the only one the transactions under test know is the audit lock of the shop. */
    auditLocks: async (pid: number) => (await admin.query("SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND granted", [pid])).rowCount,
    /** Whether nobody has locked the row. */
    isFree: (table: 'orders' | 'product_variants' | 'messages', id: string): Promise<boolean> =>
      admin.query(`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE NOWAIT`, [id]).then(
        () => true,
        (e: { code?: string }) => {
          if (e.code !== '55P03') throw e;
          return false;
        },
      ),
  };
}

/**
 * Stops the next call of `method` of a singleton of the running app after it did its work, inside its transaction, until `release()`,
 * or until `fail(e)`: then it ends with that error instead. `pid` is the backend that then holds the locks. Calls after it run as they
 * are; `when` leaves out calls that are not the one meant. At the end of the test all of this is over in any case: a test that fails must not
 * leave locks behind for which the next ones would wait.
 */
export function holdNext<T extends object>(target: T, method: keyof T & string, when: (args: unknown[]) => boolean = () => true) {
  const original = target[method] as unknown as (...args: unknown[]) => Promise<unknown>;
  let release!: () => void;
  let fail!: (e: unknown) => void;
  const released = new Promise<void>((resolve, reject) => ((release = resolve), (fail = reject)));
  released.catch(() => undefined);
  let reached!: (pid: number) => void;
  let failed!: (e: unknown) => void;
  const pid = new Promise<number>((resolve, reject) => ((reached = resolve), (failed = reject)));
  const restore = () => Reflect.deleteProperty(target, method); // the method of the class shows again
  Object.defineProperty(target, method, {
    configurable: true,
    value: async (...args: unknown[]) => {
      if (!when(args)) return original.apply(target, args);
      restore();
      try {
        const out = await original.apply(target, args);
        reached((await queryOne(args[0] as Tx, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid);
        await released;
        return out;
      } catch (e) {
        failed(e);
        throw e;
      }
    },
  });
  const go = () => (restore(), release());
  onTestFinished(go);
  return { pid, release: go, fail: (e: unknown) => (restore(), fail(e)) };
}
