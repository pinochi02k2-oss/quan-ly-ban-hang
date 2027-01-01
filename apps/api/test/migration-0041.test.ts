/**
 * ONE-07 (ADR-016 R-14): the preflight of migration 0041 on a disposable database of its own.
 *
 * The database is migrated through the planner up to 0040, with 0041 held for this file only (extraHeld can only add
 * a hold). Each violation is then seeded and migrate() is run: it must stop with an error naming the check and the
 * count, and change nothing (0041 not recorded, no index, no constraint). The read-only `preflight0041` (the
 * `db:preflight-0041` command) must report the same. Last, with the data clean, migrate() applies 0041.
 *
 * Seeding: the violations cannot be made through the application, and most cannot be made at all once the
 * constraints exist. They are written as the superuser of this disposable database with session_replication_role =
 * replica (no triggers, no foreign-key checks); P3 also drops the waybill CHECK of 0027 first, because that CHECK
 * forbids the state the guard is there for. None of this touches the run's shared database.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { preflight0041 } from '@lsc/db';
import { dropDatabase } from './support/drop-database';
import { migrateWithRunLock } from './support/migrate-with-lock';

const NAME_0041 = '0041_one_live_submission_per_order.sql';
/** The reviewed file. If 0041 changes, this hash (and the review) must change with it. */
const SHA_0041 = '3a04d7814886a60edfddc41890af8e6290e71978f89d3d046c14ab1e6c2e4b66';
const HOLD_0041 = [{ name: NAME_0041, sha256: SHA_0041, reason: 'ONE-07: stop before 0041 to seed the preflight violations' }];
const HOLD_AFTER_0041 = [{ name: '0042_dedicated_carrier_roles.sql', sha256: '716ac01811949cf0109083a70e24eae49cdcbb8231c9e3c3326430bb1093ebda', reason: 'ONE-07: apply 0041 alone' }];

describe('migration 0041: preflight (ONE-07) and the read-only check db:preflight-0041', () => {
  const name = `lsc_test_m0041_${randomBytes(6).toString('hex')}`;
  let url: string;
  let db: pg.Pool;

  const onShared = async (sql: string) => {
    const c = new pg.Client({ connectionString: inject('adminUrl') });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };

  beforeAll(async () => {
    await onShared(`CREATE DATABASE ${name}`);
    const u = new URL(inject('adminUrl'));
    u.pathname = `/${name}`;
    url = u.toString();
    const applied = await migrateWithRunLock(url, { stopBeforeHeld: true, extraHeld: HOLD_0041 });
    expect(applied.at(-1)).toBe('0040_function_relation_qualification.sql');
    db = new pg.Pool({ connectionString: url, max: 2 });
  }, 180_000);
  afterAll(async () => {
    await db?.end();
    await dropDatabase(name);
  });

  /** Runs `work` as the superuser with triggers and foreign-key checks off, in one transaction. */
  const seed = async (work: (c: pg.PoolClient) => Promise<void>) => {
    const c = await db.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL session_replication_role = replica');
      await work(c);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  };
  const clear = () =>
    seed(async (c) => {
      await c.query('DELETE FROM carrier_batch_results');
      await c.query('DELETE FROM order_export_items');
      await c.query('DELETE FROM shipments');
    });

  const tenant = randomUUID();
  /** A carrier row with every reference made up (no foreign key is checked while seeding). */
  const result = (c: pg.PoolClient, p: { orderId: string; exportItemId?: string; status: string; waybill?: string | null; attempts?: number }) =>
    c.query(
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, cod_accepted, waybill, attempts, is_simulated)
       VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), $2, $3, gen_random_uuid(), 'GHN', $4, $5, 0, $6, $7, $8, true)`,
      [tenant, p.exportItemId ?? randomUUID(), p.orderId, `LSC-${randomUUID()}`, p.status, p.status === 'SUCCEEDED' ? 0 : null, p.waybill ?? null, p.attempts ?? 1],
    );
  const exportItem = (c: pg.PoolClient, id: string, orderId: string) =>
    c.query(
      `INSERT INTO order_export_items (tenant_id, id, version_id, position, order_id, order_version, order_ref, merchandise_total, verified_deposits, net_verified_paid, outstanding_merchandise, final_cod,
                                       payment_status, blocks_submission, calc_version, address_result, exception_codes, reason_codes, row_enc, item_hash)
       VALUES ($1, $2, gen_random_uuid(), 1, $3, 1, 'REF', 0, 0, 0, 0, 0, 'PAID', false, 'FIN-1', 'VALID', '{}', '{}', 'v1.x', repeat('a', 64))`,
      [tenant, id, orderId],
    );

  /** Nothing of 0041 is there: not recorded, no index, no constraint. */
  const untouched = async () => {
    const recorded = await db.query('SELECT 1 FROM schema_migrations WHERE name = $1', [NAME_0041]);
    const objects = await db.query(
      `SELECT (SELECT count(*) FROM pg_class WHERE relname = 'carrier_batch_results_one_live_per_order')::int
            + (SELECT count(*) FROM pg_constraint WHERE conname IN ('carrier_batch_results_export_item_order_fkey', 'order_export_items_tenant_id_order_key'))::int AS n`,
    );
    return { recorded: recorded.rowCount, objects: objects.rows[0].n as number };
  };
  const counts = async () => Object.fromEntries((await preflight0041(url)).checks.map((c) => [c.id, c.count]));
  /** 0041 only: later migrations (0042 onward) are held for this file, so the run stops right after 0041. */
  const migrate0041 = () => migrateWithRunLock(url, { stopBeforeHeld: true, extraHeld: HOLD_AFTER_0041 });

  it('P1 two live rows for one order: the migration stops naming P1 and the count, and changes nothing', async () => {
    await clear();
    await seed(async (c) => {
      const order = randomUUID();
      await result(c, { orderId: order, status: 'REQUESTING' });
      await result(c, { orderId: order, status: 'UNKNOWN_NEEDS_RECONCILIATION' });
      await result(c, { orderId: order, status: 'FAILED_FINAL' }); // not live: not counted
      const other = randomUUID();
      await result(c, { orderId: other, status: 'SUCCEEDED', waybill: `W-${randomUUID()}` });
      await result(c, { orderId: other, status: 'FAILED_FINAL' });
    });
    expect(await counts()).toMatchObject({ P1: 1, P2: 0, P3: 0 });
    expect((await preflight0041(url)).passes).toBe(false);
    await expect(migrate0041()).rejects.toThrow(/0041 preflight P1 failed: 1 order\(s\) have more than one live carrier_batch_results row/);
    expect(await untouched()).toEqual({ recorded: 0, objects: 0 });
  }, 60_000);

  it('P2 a row whose order_id differs from its export item: the migration stops naming P2 and the count, and changes nothing', async () => {
    await clear();
    await seed(async (c) => {
      for (let i = 0; i < 2; i++) {
        const item = randomUUID();
        await exportItem(c, item, randomUUID());
        await result(c, { orderId: randomUUID(), exportItemId: item, status: 'REQUESTING' });
      }
    });
    expect(await counts()).toMatchObject({ P1: 0, P2: 2, P3: 0 });
    await expect(migrate0041()).rejects.toThrow(/0041 preflight P2 failed: 2 carrier_batch_results row\(s\) have an order_id that differs from their export item/);
    expect(await untouched()).toEqual({ recorded: 0, objects: 0 });
  }, 60_000);

  it('P3 FAILED_FINAL with a waybill (impossible under the CHECK of 0027, which is dropped here): the migration stops naming P3, and changes nothing', async () => {
    await clear();
    const check = (await db.query<{ conname: string }>("SELECT conname FROM pg_constraint WHERE conrelid = 'carrier_batch_results'::regclass AND pg_get_constraintdef(oid) LIKE '%status = ''SUCCEEDED''::text) = (waybill IS NOT NULL)%'")).rows;
    expect(check).toHaveLength(1);
    await db.query(`ALTER TABLE carrier_batch_results DROP CONSTRAINT ${check[0]!.conname}`);
    await seed(async (c) => {
      await result(c, { orderId: randomUUID(), status: 'FAILED_FINAL', waybill: `W-${randomUUID()}` });
    });
    expect(await counts()).toMatchObject({ P1: 0, P2: 0, P3: 1 });
    await expect(migrate0041()).rejects.toThrow(/0041 preflight P3 failed: 1 FAILED_FINAL carrier_batch_results row\(s\) have a waybill/);
    expect(await untouched()).toEqual({ recorded: 0, objects: 0 });
  }, 60_000);

  it('P5 and P6 are listed only: with them and clean data the migration applies 0041, and the preflight passes', async () => {
    await clear();
    await seed(async (c) => {
      const order = randomUUID();
      const item = randomUUID();
      await exportItem(c, item, order);
      await result(c, { orderId: order, exportItemId: item, status: 'FAILED_FINAL', attempts: 3 }); // P5
      const item2 = randomUUID();
      await exportItem(c, item2, order);
      await result(c, { orderId: order, exportItemId: item2, status: 'SUCCEEDED', waybill: `W-${randomUUID()}` }); // one live row: fine
      for (let i = 0; i < 2; i++) {
        await c.query(
          `INSERT INTO shipments (tenant_id, result_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated)
           VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), $2, gen_random_uuid(), 'GHN', $3, 0, true)`,
          [tenant, order, `S-${randomUUID()}`],
        ); // P6
      }
    });
    const before = await preflight0041(url);
    expect(Object.fromEntries(before.checks.map((c) => [c.id, c.count]))).toEqual({ P1: 0, P2: 0, P3: 0, P5: 1, P6: 1 });
    expect(before.passes).toBe(true);
    expect(await migrate0041()).toEqual([NAME_0041]);
    expect(await untouched()).toEqual({ recorded: 1, objects: 3 });
    // The index is partial: FAILED_FINAL rows are outside it.
    const def = (await db.query("SELECT pg_get_indexdef('carrier_batch_results_one_live_per_order'::regclass) AS d")).rows[0].d as string;
    expect(def).toMatch(/UNIQUE INDEX .* \(tenant_id, order_id\) WHERE \(status <> 'FAILED_FINAL'::text\)/);
  }, 120_000);
});
