import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAdminUnits } from '@lsc/db';
import { dropDatabase } from './support/drop-database';
import { migrateWithRunLock } from './support/migrate-with-lock';
import { createWorld, type World } from './support/world';

const NAME = '0070_cod_exception_closing.sql';
/** The reviewed file. If 0070 changes, this hash (and the review) must change with it. */
const sha256 = 'e6c45049a63b39724cb75dc7a7822cdf5242a481fc71999e12efe31d7542d285';

/**
 * Step 13.F (STEP_13F_PLAN §8): 0070 on a shop that already has exceptions about the COD. The one parcel and the one carrier row are those of
 * shop B of the test world; the exceptions are written as the release before 0070 left them.
 */
describe('migration 0070 on a shop with exceptions about the COD', { timeout: 120_000 }, () => {
  const name = `lsc_test_m0070_${randomBytes(6).toString('hex')}`;
  const urlOf = (base: string) => {
    const u = new URL(base);
    u.pathname = `/${name}`;
    return u.toString();
  };
  const adminUrl = urlOf(inject('adminUrl'));
  let db: pg.Pool;
  let world: World;
  let shipment: string;
  let result: string;

  beforeAll(async () => {
    const c = new pg.Client({ connectionString: inject('adminUrl') });
    await c.connect();
    await c.query(`CREATE DATABASE ${name}`).finally(() => c.end());
    expect((await migrateWithRunLock(adminUrl, { stopBeforeHeld: true, extraHeld: [{ name: NAME, sha256, reason: 'a shop with exceptions before 0070' }] })).at(-1)).toBe('0069_job_schedules.sql');
    await loadAdminUnits(adminUrl);
    db = new pg.Pool({ connectionString: adminUrl, max: 4 });
    world = await createWorld(db, 'm70');
    const parcel = (await db.query<{ id: string; result: string }>('SELECT id, result_id AS result FROM shipments WHERE tenant_id = $1', [world.b.id])).rows[0]!;
    [shipment, result] = [parcel.id, parcel.result];
    await db.query('DELETE FROM carrier_result_exceptions');
  }, 300_000);
  afterAll(async () => {
    await db?.end();
    await dropDatabase(name);
  });

  /** The statements of the release before 0070, which still run while the new one is rolled out. */
  const onParcel = async (kind: string, detail: object, key: string) =>
    (
      await db.query<{ id: string }>(
        'INSERT INTO shipment_exceptions (tenant_id, shipment_id, kind, detail, dedupe_key) VALUES ($1, $2, $3, $4::jsonb, $5) ON CONFLICT (tenant_id, shipment_id, dedupe_key) DO NOTHING RETURNING id',
        [world.b.id, shipment, kind, JSON.stringify(detail), key],
      )
    ).rows[0]?.id;
  const onRow = async (key: string, minutesAgo: number) =>
    (
      await db.query<{ id: string }>(
        `INSERT INTO carrier_result_exceptions (tenant_id, result_id, order_id, kind, detail, dedupe_key, created_at)
         SELECT tenant_id, id, order_id, 'POST_SUBMISSION_FINANCIAL_CHANGE', '{"liveFinalCod":"7"}', $2, now() - make_interval(mins => $3) FROM carrier_batch_results WHERE id = $1 RETURNING id`,
        [result, key, minutesAgo],
      )
    ).rows[0]!.id;
  const resolve = (id: string) => db.query("UPDATE shipment_exceptions SET status = 'RESOLVED', resolution = 'gọi hãng rồi', resolved_by = $2, resolved_at = now() WHERE id = $1 AND status = 'OPEN'", [id, world.b.owner.id]);
  const statusOf = async (table: string, id: string) => (await db.query<{ status: string }>(`SELECT status FROM ${table} WHERE id = $1`, [id])).rows[0]!.status;

  it('stops and changes nothing while a parcel has two open ones of a kind; after a person closed the older one, every other one keeps its place', async () => {
    const older = (await onParcel('POST_SUBMISSION_FINANCIAL_CHANGE', { carrierCod: '0', liveFinalCod: '5' }, 'COD:5'))!;
    const newer = (await onParcel('POST_SUBMISSION_FINANCIAL_CHANGE', { carrierCod: '0', liveFinalCod: '6' }, 'COD:6'))!;
    const mismatch = (await onParcel('CARRIER_COD_MISMATCH', { codSent: '4', codAccepted: '0' }, 'COD_MISMATCH'))!;
    const [first, last] = [await onRow('COD:1', 2), await onRow('COD:2', 1)];
    const run = () => migrateWithRunLock(adminUrl, { stopBeforeHeld: false });
    await expect(run()).rejects.toThrow('0070: 1 parcel(s) have several open exceptions');
    expect((await db.query('SELECT 1 FROM schema_migrations WHERE name = $1', [NAME])).rowCount).toBe(0);
    expect([await statusOf('shipment_exceptions', older), await statusOf('carrier_result_exceptions', first)]).toEqual(['OPEN', 'OPEN']);

    await resolve(older);
    await resolve(mismatch);
    expect((await run())[0]).toBe(NAME);
    const closed = async (id: string) =>
      (await db.query('SELECT status, closed_live_cod::text AS live, closed_cod_sent::text AS sent, closed_cod_accepted::text AS accepted, evidence_storage_key AS file FROM shipment_exceptions WHERE id = $1', [id])).rows[0];
    const at = (await db.query<{ sent: string; accepted: string }>('SELECT r.cod_sent::text AS sent, s.cod_amount::text AS accepted FROM shipments s JOIN carrier_batch_results r ON r.id = s.result_id WHERE s.id = $1', [shipment])).rows[0]!;
    expect(await closed(older)).toEqual({ status: 'RESOLVED', live: '5', ...at, file: null });
    expect(await closed(mismatch)).toEqual({ status: 'RESOLVED', live: '4', ...at, file: null });
    expect(await closed(newer)).toEqual({ status: 'OPEN', live: null, sent: null, accepted: null, file: null });
    expect([await statusOf('carrier_result_exceptions', first), await statusOf('carrier_result_exceptions', last)]).toEqual(['MERGED', 'OPEN']);
    expect(await run()).toEqual([]);
  });

  it('a worker of the release before still opens an exception of the tracking; it cannot open a second one about the COD, or close one without a file', async () => {
    expect(await onParcel('INVALID_TRANSITION', { from: 'CREATED', to: 'DELIVERED' }, 'INVALID:CREATED->DELIVERED')).toBeTruthy();
    await expect(onParcel('POST_SUBMISSION_FINANCIAL_CHANGE', { carrierCod: '0', liveFinalCod: '8' }, 'COD:8')).rejects.toMatchObject({ code: '23505' }); // its event is tried again, by the new release
    const open = (await db.query<{ id: string; kind: string }>("SELECT id, kind FROM shipment_exceptions WHERE shipment_id = $1 AND status = 'OPEN'", [shipment])).rows;
    await expect(resolve(open.find((x) => x.kind === 'POST_SUBMISSION_FINANCIAL_CHANGE')!.id)).rejects.toMatchObject({ code: '23000' });
    await resolve(open.find((x) => x.kind === 'INVALID_TRANSITION')!.id);
    await expect(db.query("UPDATE carrier_result_exceptions SET status = 'MERGED' WHERE status = 'OPEN'")).rejects.toMatchObject({ code: '23000' });
  });
});
