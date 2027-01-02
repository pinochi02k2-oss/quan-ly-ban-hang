import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAdminUnits } from '@lsc/db';
import { CANCELLED_THERE, failed, openChangeShop, type ChangeShop } from './support/changes';
import { dropDatabase } from './support/drop-database';
import { createHarness, type Harness } from './support/harness';
import { migrateWithRunLock } from './support/migrate-with-lock';

const NAME = '0066_order_cancellations.sql';
/** The reviewed file. If 0066 changes, this hash (and the review) must change with it. */
const sha256 = 'f19e85300c6375ec08100559e8bd288c1e46704271fdb30a3b72646a8fe51913';
const HOLD = [{ name: NAME, sha256, reason: 'a shop with sent orders before 0066' }];

/**
 * Step E2 of 11.E on a shop at work: a database of its own is migrated to 0065, and the application makes orders that a carrier has, with
 * parcels in several states and a change that was applied. Then 0066 comes. What the new rules refuse: change-request-schema.test.ts.
 */
describe('migration 0066 on a shop with sent orders', { timeout: 120_000 }, () => {
  const database = `lsc_test_m0066_${randomBytes(6).toString('hex')}`;
  const urlOf = (base: string) => {
    const u = new URL(base);
    u.pathname = `/${database}`;
    return u.toString();
  };
  const [adminUrl, appUrl] = [urlOf(inject('adminUrl')), urlOf(inject('appUrl'))];
  let db: pg.Pool;
  let h: Harness;
  let x: ChangeShop;
  type Order = Awaited<ReturnType<ChangeShop['sent']>>;
  let onItsWay: Order;
  let waiting: Order;
  let cancelledByCarrier: Order;
  let change: string;

  beforeAll(async () => {
    const c = new pg.Client({ connectionString: inject('adminUrl') });
    await c.connect();
    await c.query(`CREATE DATABASE ${database}`).finally(() => c.end());
    expect((await migrateWithRunLock(adminUrl, { stopBeforeHeld: true, extraHeld: HOLD })).at(-1)).toBe('0065_order_change_requests.sql');
    await loadAdminUnits(adminUrl);
    db = new pg.Pool({ connectionString: adminUrl, max: 4 });
    // The application of today names two columns that come with 0066, a table that comes with 0067 and the columns and a grant of 0070. Until then they are empty.
    const closing = ['closed_live_cod', 'closed_cod_sent', 'closed_cod_accepted'];
    const exceptions = ['shipment_exceptions', 'carrier_result_exceptions'];
    for (const table of exceptions) await db.query(`ALTER TABLE ${table} ${closing.map((c) => `ADD COLUMN ${c} numeric(19,0)`).join(', ')}; GRANT UPDATE (detail) ON ${table} TO lsc_app`);
    await db.query('CREATE TABLE later_orders (tenant_id uuid, order_id uuid, original_order_id uuid, no int, review_item_id uuid, created_by uuid, created_at timestamptz); GRANT SELECT ON later_orders TO lsc_app');
    await db.query('ALTER TABLE shipments ADD COLUMN end_unconfirmed_since timestamptz; GRANT UPDATE (end_unconfirmed_since) ON shipments TO lsc_app; ALTER TABLE order_change_request_events ADD COLUMN parcel_end text');
    h = await createHarness({ databaseUrl: appUrl });
    x = await openChangeShop(h, db, 'm66');
    onItsWay = await x.sent('CREATED', 'deposit');
    change = await x.applied(onItsWay.id, { notes: 'Giao buổi tối', orderDiscount: '5000' });
    await x.recorded(change, { part: 'NOTES', ...failed('REFUSED') });
    await x.carrierSays((await x.parcelOf(onItsWay.id)).id, ['picked_up', 'in_transit', 'returned']); // the last one does not fit and opens an exception
    waiting = await x.sent('CREATED', 'unpaid');
    cancelledByCarrier = await x.sent('CREATED', 'unpaid');
    await x.carrierSays((await x.parcelOf(cancelledByCarrier.id)).id, ['cancelled']);
    for (const o of [onItsWay, waiting, cancelledByCarrier]) await x.work(o.id);
    await db.query('ALTER TABLE shipments DROP COLUMN end_unconfirmed_since; ALTER TABLE order_change_request_events DROP COLUMN parcel_end; DROP TABLE later_orders');
    for (const table of exceptions) await db.query(`ALTER TABLE ${table} ${closing.map((c) => `DROP COLUMN ${c}`).join(', ')}; REVOKE UPDATE (detail) ON ${table} FROM lsc_app`);
  }, 300_000);
  afterAll(async () => {
    await h?.close();
    await db?.end();
    await dropDatabase(database);
  });

  /** Every row of every shop, without the two new columns and those of 0070. */
  const rows = async () => {
    const tables = (await db.query<{ name: string }>("SELECT table_name AS name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND column_name = 'tenant_id' ORDER BY 1")).rows;
    const all: Record<string, string> = {};
    for (const { name } of tables)
      all[name] = (await db.query<{ is: string }>(`SELECT count(*) || ' ' || coalesce(md5(string_agg(r, '' ORDER BY r)), '-') AS is FROM (SELECT (to_jsonb(t) - ARRAY['end_unconfirmed_since', 'parcel_end', 'closed_live_cod', 'closed_cod_sent', 'closed_cod_accepted', 'evidence_storage_key'])::text AS r FROM ${name} t) q`)).rows[0]!.is;
    return all;
  };

  it('no row changes, and no end from before is marked: it was the carrier who reported it', async () => {
    const before = await rows();
    for (const table of ['shipments', 'shipment_events', 'shipment_exceptions', 'order_change_requests', 'order_change_request_events', 'notifications']) expect(before[table], table).toMatch(/^[1-9]/);
    expect((await migrateWithRunLock(adminUrl, { stopBeforeHeld: false }))[0]).toBe(NAME);
    expect(await rows()).toMatchObject(before); // later migrations bring new tables
    expect((await db.query('SELECT 1 FROM shipments WHERE end_unconfirmed_since IS NOT NULL UNION ALL SELECT 1 FROM order_change_request_events WHERE parcel_end IS NOT NULL')).rowCount).toBe(0);
    expect(await migrateWithRunLock(adminUrl, { stopBeforeHeld: false })).toEqual([]);
  });

  it('orders from before can then be cancelled by request, and a change from before goes on', async () => {
    const id = await x.cancelling(waiting.id);
    expect(await x.portal(id, CANCELLED_THERE)).toMatchObject({ status: 200, body: { status: 'APPLIED' } });
    expect(await x.parcelOf(waiting.id)).toMatchObject({ status: 'CANCELLED', marked: expect.any(Date) as Date });
    const ended = await x.cancelAsked(cancelledByCarrier.id);
    expect(await x.decide(ended)).toMatchObject({ status: 200, body: { status: 'APPLIED' } });
    expect(await x.parcelOf(cancelledByCarrier.id)).toMatchObject({ status: 'CANCELLED', marked: null });
    expect(await x.carrierSays((await x.parcelOf(cancelledByCarrier.id)).id, ['picked_up'])).toMatchObject({ status: 'CANCELLED', outcomes: { INVALID_TRANSITION: 1 } });
    for (const o of [waiting, cancelledByCarrier]) expect((await x.orderNow(o.id)).status).toBe('CANCELLED');

    expect((await x.askCancel(onItsWay.id)).body).toMatchObject({ code: 'CANCEL_NOT_POSSIBLE_AFTER_PICKUP' });
    expect(await x.decide(await x.asked(onItsWay.id, { undo: ['NOTES'] }))).toMatchObject({ status: 200, body: { status: 'APPLIED' } });
    await x.recorded(change, { part: 'MONEY', outcome: 'SUCCEEDED', codOnPortal: (await x.orderNow(onItsWay.id)).cod });
  });
});
