/**
 * Migration 0063 on shops that already work (ADR-016 §3.1, R-06; ADR-016 T-5; Phase 12, step 3 of 11.D). A database of its own is
 * migrated to 0062, with 0063 held for this file (extraHeld can only add a hold). The build before 0063 works on it: the data of the
 * restore drill with lines added, and a shop with one version that waits for its approval and one that is approved. Then 0063 is
 * applied and the build of today goes on with what it finds.
 *
 * The older build is the application of today with two things put back: it freezes and compares `version`, not `content_version`
 * (snapshot-builder.ts), and an approval does not confirm the orders (that came with step 4). The other statements are the same.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAdminUnits } from '@lsc/db';
import { sealerFrom } from '../src/cli/drill/app-bindings';
import { generateDrillData } from '../src/cli/drill/one06-data';
import { MarkStaleVersions } from '../src/modules/exports/application/versions';
import { OrderRepository, type OrderRow } from '../src/modules/orders/application/ports';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { dropDatabase } from './support/drop-database';
import { approveAll, approvedScenario, pendingScenario } from './support/flows';
import { bearer, createHarness, login, type Harness } from './support/harness';
import { migrateWithRunLock } from './support/migrate-with-lock';
import { clearTransactionNumbers } from './support/operations-sql';
import { createWorld, type World } from './support/world';

const NAME = '0063_order_content_version.sql';
/** The reviewed file. If 0063 changes, this hash (and the review) must change with it. */
const sha256 = 'e903356f1fb1d2549e1da466941ad0d1bdc286ce49cb45c464844c5e2393f646';
const HOLD = [{ name: NAME, sha256, reason: 'CV-04: a shop at work before 0063' }];

/** What 0063 changes: the columns and constraints of both tables, their triggers, the rights on them and the functions of the schema. */
const SCHEMA = `
  SELECT 'column' AS kind, table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '-') AS what
    FROM information_schema.columns WHERE table_schema = 'public' AND table_name IN ('orders', 'order_items')
  UNION ALL SELECT 'constraint', conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid IN ('orders'::regclass, 'order_items'::regclass)
  UNION ALL SELECT 'trigger', pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid IN ('orders'::regclass, 'order_items'::regclass) AND NOT tgisinternal
  UNION ALL SELECT 'table right', table_name || ' ' || grantee || ' ' || privilege_type FROM information_schema.role_table_grants WHERE table_name IN ('orders', 'order_items')
  UNION ALL SELECT 'column right', table_name || '.' || column_name || ' ' || grantee || ' ' || privilege_type FROM information_schema.column_privileges WHERE table_name IN ('orders', 'order_items')
  UNION ALL SELECT 'function', oid::regprocedure::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace
  UNION ALL SELECT 'migration', name FROM schema_migrations
  ORDER BY 1, 2`;

type Build = { h: Harness; owner: string; staff: string };

describe('migration 0063 on shops at work (CV-04, CV-09, CV-10)', { timeout: 120_000 }, () => {
  const database = `lsc_test_m0063_${randomBytes(6).toString('hex')}`;
  const urlOf = (base: string) => {
    const u = new URL(base);
    u.pathname = `/${database}`;
    return u.toString();
  };
  const [adminUrl, appUrl] = [urlOf(inject('adminUrl')), urlOf(inject('appUrl'))];
  const onShared = async (sql: string) => {
    const c = new pg.Client({ connectionString: inject('adminUrl') });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  const timings: Record<string, number> = {};
  let db: pg.Pool;
  let world: World;
  let social: string;
  let account: ShippingAccountRow;
  const running: Harness[] = [];

  /** The application on this database, as the build of today or as the one before 0063. */
  const start = async (build: 'older' | 'today'): Promise<Build> => {
    const h = await createHarness({ databaseUrl: appUrl });
    running.push(h);
    if (build === 'older') {
      const orders = h.app.get(OrderRepository);
      const [one, many, approved] = [orders.getOrder.bind(orders), orders.livestreamOrders.bind(orders), orders.lockForDecision.bind(orders)];
      const older = (o: OrderRow): OrderRow => ({ ...o, contentVersion: o.version });
      orders.getOrder = async (...args) => {
        const o = await one(...args);
        return o && older(o);
      };
      orders.livestreamOrders = async (...args) => (await many(...args)).map(older);
      orders.lockForDecision = async (...args) => (await approved(...args)).map(older);
      orders.confirmDrafts = (_tx, ids) => Promise.resolve(ids.length);
    }
    h.clock.advance(running.length * 600_000); // a one-time code is accepted once, and every start signs in again
    return { h, owner: (await login(h, world.a.owner, world.a.slug)).accessToken, staff: (await login(h, world.a.staff, world.a.slug)).accessToken };
  };
  const stop = async () => {
    for (const h of running) await h.close().catch(() => undefined);
  };
  const shopOf = (b: Build) => ({ tenantId: world.a.id, owner: b.owner, staff: b.staff, socialAccountId: social });
  const actor = () => ({ tenantId: world.a.id, userId: null });
  const submit = (b: Build, approvalItemId: string) => b.h.app.get(SubmitApprovedItem).execute(actor(), { approvalItemId, shippingAccountId: account.id });
  const calls = (b: Build) => (b.h.app.get(CarrierAdapters).for(account) as SimulatedCarrier).calls.create;
  const recheck = (b: Build, orderId: string) => b.h.app.get(MarkStaleVersions).execute(actor(), { orderId }, 'order changed');
  const approve = async (b: Build, versionId: string) => {
    const r = await approveAll(b.h, b.owner, versionId);
    return [r.status, (r.body as { code?: string }).code];
  };
  const notes = async (b: Build, orderId: string, text: string) => {
    const { version } = (await db.query<{ version: number }>('SELECT version FROM orders WHERE id = $1', [orderId])).rows[0]!;
    expect((await b.h.http().patch(`/orders/${orderId}`).set(bearer(b.owner)).set('If-Match', `"${version}"`).send({ notes: text })).status).toBe(200);
  };
  const currentVersion = async (batchId: string) => (await db.query<{ id: string }>('SELECT current_version_id AS id FROM order_export_batches WHERE id = $1', [batchId])).rows[0]!.id;
  type Scenario = Awaited<ReturnType<typeof pendingScenario>>;
  /** For each order of a version (by default the first one of the batch): the number in the snapshot, and the two counters of the order now. */
  const numbers = async (s: Scenario, versionId = s.versionId) => {
    const rows = (
      await db.query<{ id: string; numbers: number[] }>('SELECT o.id, ARRAY[e.order_version, o.content_version, o.version] AS numbers FROM order_export_items e JOIN orders o ON o.id = e.order_id WHERE e.version_id = $1', [versionId])
    ).rows;
    return Object.fromEntries(Object.entries(s.orders).map(([buyer, id]) => [buyer, rows.find((r) => r.id === id)?.numbers]));
  };
  const schema = async () => (await db.query<{ kind: string; what: string }>(SCHEMA)).rows.map((r) => `${r.kind}: ${r.what}`);

  /** Made by the build before 0063, on the schema before it. */
  let waiting: Scenario & { hash: string };
  let waitingToo: Scenario;
  let approved: Awaited<ReturnType<typeof approvedScenario>>;

  beforeAll(async () => {
    await onShared(`CREATE DATABASE ${database}`);
    const applied = await migrateWithRunLock(adminUrl, { stopBeforeHeld: true, extraHeld: HOLD });
    expect(applied.at(-1)).toBe('0062_policy_heads.sql');
    await loadAdminUnits(adminUrl);
    db = new pg.Pool({ connectionString: adminUrl, max: 4 });
    // The statement that reads an order names the column. Before 0063 it stands for `version`. The orders of a buyer are read with a table of 0067, empty here.
    await db.query('ALTER TABLE orders ADD COLUMN content_version int GENERATED ALWAYS AS (version) STORED');
    await db.query('CREATE TABLE later_orders (tenant_id uuid, order_id uuid, original_order_id uuid, no int, review_item_id uuid, created_by uuid, created_at timestamptz); GRANT SELECT ON later_orders TO lsc_app');
    const drill = await createHarness({ databaseUrl: appUrl });
    try {
      const t = Date.now();
      await generateDrillData(db, sealerFrom(drill.app as unknown as INestApplicationContext), { tenants: 4, ordersPerTenant: 2_500 });
      timings.drill = Date.now() - t;
    } finally {
      await drill.close();
    }
    // The drill has no lines.
    await db.query("INSERT INTO products (tenant_id, name) SELECT id, 'Áo drill' FROM tenants");
    await db.query("INSERT INTO product_variants (tenant_id, product_id, sku, price, sellable_qty) SELECT tenant_id, id, 'AO-DRILL', 150000, 100 FROM products");
    await db.query(
      "INSERT INTO order_items (tenant_id, order_id, variant_id, sku, product_name, quantity, unit_price) SELECT o.tenant_id, o.id, v.id, v.sku, 'Áo drill', 1, 150000 FROM orders o JOIN product_variants v ON v.tenant_id = o.tenant_id CROSS JOIN generate_series(1, 2)",
    );

    world = await createWorld(db, 'm63');
    const b = await start('older');
    social = ((await b.h.http().post('/social-accounts').set(bearer(b.owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    account = (
      await b.h
        .http()
        .post('/shipping-accounts')
        .set(bearer(b.owner))
        .send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
    const s = await pendingScenario(b.h, db, shopOf(b));
    waiting = { ...s, hash: ((await b.h.http().get(`/export-versions/${s.versionId}`).set(bearer(b.owner))).body as { contentHash: string }).contentHash };
    waitingToo = await pendingScenario(b.h, db, shopOf(b));
    approved = await approvedScenario(b.h, db, shopOf(b));
    // The application is stopped for 0063.
    await stop();
    await db.query('ALTER TABLE orders DROP COLUMN content_version; DROP TABLE later_orders');
  }, 300_000);

  afterAll(async () => {
    console.info(`migration 0063 timings (ms): ${JSON.stringify(timings)}`);
    await stop();
    await db?.end();
    await dropDatabase(database);
  });

  it('CV-10 a migration that fails in its last statements leaves the schema, the rights and the history as they were', async () => {
    const before = await schema();
    await db.query('CREATE FUNCTION order_items_counted() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$'); // the last function of 0063
    await expect(migrateWithRunLock(adminUrl, { stopBeforeHeld: false })).rejects.toThrow(/order_items_counted/);
    await db.query('DROP FUNCTION order_items_counted()');
    expect(await schema()).toEqual(before);
    expect(before.filter((s) => s.includes('content_'))).toEqual([]);
  });

  it('CV-04 / CV-10 every order starts with its version as the count, no line is counted yet, and nothing else of them changes', async () => {
    const rows = async (columns: string) =>
      (await db.query(`SELECT (SELECT count(*)::int FROM orders) AS orders, (SELECT count(*)::int FROM order_items) AS lines, (SELECT md5(string_agg(o::text, ',' ORDER BY o.id)) FROM (SELECT ${columns} FROM orders) o) AS h`)).rows[0];
    const own = (await db.query<{ c: string }>("SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'orders'")).rows[0]!.c;
    const before = await rows(own);
    const t = Date.now();
    expect((await migrateWithRunLock(adminUrl, { stopBeforeHeld: false }))[0]).toBe(NAME);
    timings.migration = Date.now() - t;
    expect(await rows(own)).toEqual(before);
    expect(before.orders).toBeGreaterThan(10_000);
    expect(before.lines).toBeGreaterThan(20_000);
    const versions = (await db.query<{ v: number }>('SELECT DISTINCT version AS v FROM orders ORDER BY 1')).rows.map((r) => r.v);
    expect(versions).toEqual([1, 2, 3]);
    expect((await db.query('SELECT 1 FROM orders WHERE content_version <> version OR content_tx IS NOT NULL')).rowCount).toBe(0);
    expect((await db.query('SELECT 1 FROM order_items WHERE content_tx IS NOT NULL')).rowCount).toBe(0);
  });

  it('CV-04 what waited is approved as the approver saw it, what was approved is sent, and the next change is noticed', async () => {
    const today = await start('today');
    expect(await today.h.app.get(MarkStaleVersions).execute(actor(), { all: true }, 'policy activated')).toEqual({ stale: 0, regenerated: 0 });
    const r = await today.h
      .http()
      .post(`/export-versions/${waiting.versionId}/approval-decisions`)
      .set(bearer(today.owner))
      .set('Idempotency-Key', randomUUID())
      .send({ decision: 'APPROVE_ALL', contentHashSeen: waiting.hash });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await submit(today, approved.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    await notes(today, waiting.orders.paid, 'Giao buổi sáng');
    expect(await recheck(today, waiting.orders.paid)).toEqual({ stale: 1, regenerated: 1 });
  });

  it('CV-09 the older build works on the new schema as before: comments, addresses, payments, export, approval and submission', async () => {
    const older = await start('older');
    const s = await approvedScenario(older.h, db, shopOf(older));
    expect(await numbers(s)).toEqual({ paid: [3, 2, 3], deposit: [3, 2, 3], unpaid: [2, 1, 2] }); // it freezes `version`
    expect(await recheck(older, s.orders.paid)).toEqual({ stale: 0, regenerated: 0 });
    expect(await submit(older, s.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    await notes(older, s.orders.deposit, 'Giao buổi sáng');
    expect(await submit(older, s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
  });

  it('CV-09 a snapshot of the older build, read by the build of today: refused when its number is not the count, valid when it is', async () => {
    const [older, today] = [await start('older'), await start('today')];
    // Orders made from comments after 0063: their two counters differ from the start.
    const s = await pendingScenario(older.h, db, shopOf(older));
    expect(await approve(today, s.versionId)).toEqual([409, 'STALE_VERSION']);
    expect(await recheck(today, s.orders.paid)).toEqual({ stale: 1, regenerated: 1 });
    expect(await numbers(s, await currentVersion(s.batchId))).toEqual({ paid: [2, 2, 3], deposit: [2, 2, 3], unpaid: [1, 1, 2] }); // made again with the count
    // Orders from before 0063 whose counters are still equal.
    const again = await older.h.http().post(`/export-batches/${waitingToo.batchId}/regenerate`).set(bearer(older.staff)).set('Idempotency-Key', randomUUID());
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await numbers(waitingToo, await currentVersion(waitingToo.batchId))).toEqual({ paid: [3, 3, 3], deposit: [3, 3, 3], unpaid: [2, 2, 2] });
    expect(await recheck(today, waitingToo.orders.paid)).toEqual({ stale: 0, regenerated: 0 });
  });

  it('CV-09 where the number of such a snapshot fits by chance, the content itself is compared: a changed order is not sent', async () => {
    const [older, today] = [await start('older'), await start('today')];
    const s = await approvedScenario(older.h, db, shopOf(older));
    await notes(older, s.orders.deposit, 'Giao buổi sáng');
    expect((await numbers(s)).deposit).toEqual([3, 3, 4]); // frozen by the older build, and the count after one more change
    const before = calls(today);
    expect(await submit(today, s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
    expect(calls(today)).toBe(before);
  });

  it('R-06 going back to the older build: what the build of today froze for an order made from a comment is refused, and made again', async () => {
    const [older, today] = [await start('older'), await start('today')];
    const s = await pendingScenario(today.h, db, shopOf(today));
    expect(await approve(older, s.versionId)).toEqual([409, 'STALE_VERSION']);
    expect(await recheck(older, s.orders.paid)).toEqual({ stale: 1, regenerated: 1 });
    expect(await recheck(older, s.orders.paid)).toEqual({ stale: 0, regenerated: 0 });
  });

  it('CV-21 a dump in another server: the statements of the operations document clear every transaction number, nothing else, and the next change counts', async () => {
    const today = await start('today');
    const s = await pendingScenario(today.h, db, shopOf(today));
    const state = async () => {
      const of = (table: string) => `(SELECT count(content_tx)::int FROM ${table}) AS "${table} with a number", (SELECT md5(string_agg((to_jsonb(r) - 'content_tx')::text, ',' ORDER BY r.id)) FROM ${table} r) AS ${table}`;
      return (await db.query<Record<string, unknown>>(`SELECT ${of('orders')}, ${of('order_items')}`)).rows[0]!;
    };
    const before = await state();
    expect(before['orders with a number']).toBeGreaterThan(10);
    expect(before['order_items with a number']).toBeGreaterThan(10);
    await db.query(clearTransactionNumbers());
    expect(await state()).toEqual({ ...before, 'orders with a number': 0, 'order_items with a number': 0 });
    expect(await recheck(today, s.orders.paid)).toEqual({ stale: 0, regenerated: 0 });
    await notes(today, s.orders.paid, 'Giao buổi sáng');
    expect((await numbers(s)).paid).toEqual([2, 3, 4]);
  });
});
