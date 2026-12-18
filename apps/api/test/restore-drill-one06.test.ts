/**
 * ONE-06 (ADR-016, restore drill), founder decision 2026-12-18: local run on a disposable database with made-up data.
 *
 * 1. A source database is migrated to 0040 (0041 held for this file only) and populated with every trigger and
 *    foreign key on (results are inserted in their final status, not through REQUESTING): several tenants,
 *    thousands of orders, export items, approval items and carrier results in SUCCEEDED (with shipments),
 *    FAILED_FINAL, FAILED_RETRYABLE and UNKNOWN_NEEDS_RECONCILIATION (not REQUESTING or MANUAL_RECONCILIATION).
 *    The orders that failed finally are exported again in a second batch and succeed there, the case the partial
 *    index of 0041 is for.
 * 2. The copy: CREATE DATABASE ... TEMPLATE, a file-level copy made by the server. pg_dump and pg_restore are not
 *    shipped with the embedded PostgreSQL 16.16 binaries, so the dump-and-restore tooling itself is not exercised
 *    here (a limit recorded in TEST_STRATEGY ONE-06).
 * 3. On the copy: preflight 0041 passes, 0041 then 0042 … the last migration apply (each timed), the existing rows
 *    satisfy the index and the foreign key (both valid), every row is still there unchanged, and db:preflight-o08
 *    reports the legacy FAILED_RETRYABLE rows as blocking, as ADR-016 C-4 intends.
 * 4. Regression on the migrated copy, through the API: a new version is dispatched and shipped (APR-06 path), a
 *    rerun reaches the carrier zero times (APR-05), and a legacy SUCCEEDED item submitted again answers
 *    alreadyDone with its old waybill and no carrier call (that answer comes before the approval and live-row
 *    checks). No legacy FAILED_RETRYABLE, FAILED_FINAL or UNKNOWN row goes through the application here.
 *    SHP-01/02/03 and the rest of APR-06 run in the regular suite on a database without legacy rows.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAdminUnits, preflight0041, preflightO08 } from '@lsc/db';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { NodePiiCipher } from '../src/shared/infrastructure/security/pii-cipher';
import { shippedScenario } from './support/flows';
import { bearer, createHarness, login, testConfig, type Harness } from './support/harness';
import { migrateWithRunLock } from './support/migrate-with-lock';
import { createWorld } from './support/world';

const HOLD_0041 = [{ name: '0041_one_live_submission_per_order.sql', sha256: '3a04d7814886a60edfddc41890af8e6290e71978f89d3d046c14ab1e6c2e4b66', reason: 'ONE-06: populate at 0040' }];
const HOLD_AFTER_0041 = [{ name: '0042_dedicated_carrier_roles.sql', sha256: '716ac01811949cf0109083a70e24eae49cdcbb8231c9e3c3326430bb1093ebda', reason: 'ONE-06: time 0041 alone' }];

const TENANTS = 4;
const ORDERS_PER_TENANT = 2_500;
/** Result status by position % 10: six successes, one final failure, one retryable, one unknown, one not sent. */
const STATUS_BY_SLOT = ['SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'FAILED_FINAL', 'FAILED_RETRYABLE', 'UNKNOWN_NEEDS_RECONCILIATION', null] as const;
const perTenant = (status: string | null) => (ORDERS_PER_TENANT / 10) * STATUS_BY_SLOT.filter((s) => s === status).length;
/** The last migration file, so the test needs no change when a migration is added. */
const LAST_MIGRATION = readdirSync(new URL('../../../packages/db/migrations/', import.meta.url))
  .filter((f) => /^\d{4}_.*\.sql$/.test(f))
  .sort()
  .at(-1);

/** Original columns only: later migrations may add columns, never change these. */
const FINGERPRINT = {
  orders: 'SELECT count(*)::int AS n, md5(string_agg(id::text || tenant_id::text || status, \',\' ORDER BY id)) AS h FROM orders',
  order_export_items: 'SELECT count(*)::int AS n, md5(string_agg(id::text || order_id::text || final_cod::text, \',\' ORDER BY id)) AS h FROM order_export_items',
  approval_items: 'SELECT count(*)::int AS n, md5(string_agg(id::text || export_item_id::text || outcome, \',\' ORDER BY id)) AS h FROM approval_items',
  carrier_batch_results: "SELECT count(*)::int AS n, md5(string_agg(id::text || order_id::text || status || coalesce(waybill, '-') || attempts::text, ',' ORDER BY id)) AS h FROM carrier_batch_results",
  shipments: 'SELECT count(*)::int AS n, md5(string_agg(id::text || result_id::text || waybill, \',\' ORDER BY id)) AS h FROM shipments',
} as const;

describe('ONE-06 restore drill: a populated copy at 0040 takes 0041 … the last migration', () => {
  const suffix = randomBytes(6).toString('hex');
  const source = `lsc_test_one06_src_${suffix}`;
  const copy = `lsc_test_one06_copy_${suffix}`;
  const urlOf = (base: string, db: string) => {
    const u = new URL(base);
    u.pathname = `/${db}`;
    return u.toString();
  };
  const sourceUrl = urlOf(inject('adminUrl'), source);
  const copyUrl = urlOf(inject('adminUrl'), copy);
  const copyAppUrl = urlOf(inject('appUrl'), copy);

  const onShared = async (sql: string) => {
    const c = new pg.Client({ connectionString: inject('adminUrl') });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  const fingerprints = async (url: string) => {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      const out = {} as Record<keyof typeof FINGERPRINT, { n: number; h: string }>;
      for (const table of Object.keys(FINGERPRINT) as (keyof typeof FINGERPRINT)[]) out[table] = (await c.query(FINGERPRINT[table])).rows[0];
      return out;
    } finally {
      await c.end();
    }
  };

  let before: Awaited<ReturnType<typeof fingerprints>>;
  /** A legacy SUCCEEDED item per tenant, to submit again after the migrations. */
  const legacy: { tenantId: string; approvalItemId: string; waybill: string }[] = [];
  const timings: Record<string, number> = {};

  beforeAll(async () => {
    await onShared(`CREATE DATABASE ${source}`);
    const applied = await migrateWithRunLock(sourceUrl, { stopBeforeHeld: true, extraHeld: HOLD_0041 });
    expect(applied.at(-1)).toBe('0040_function_relation_qualification.sql');

    const admin = new pg.Pool({ connectionString: sourceUrl, max: 2 });
    try {
      const started = Date.now();
      for (let t = 0; t < TENANTS; t++) await populateTenant(admin, t, suffix, legacy);
      timings.populate = Date.now() - started;
    } finally {
      await admin.end();
    }
    before = await fingerprints(sourceUrl);
    // The copy needs the source without connections.
    await onShared(`CREATE DATABASE ${copy} TEMPLATE ${source}`);
  }, 600_000);

  afterAll(async () => {
    console.info(`ONE-06 timings (ms): ${JSON.stringify(timings)}`);
    await onShared(`DROP DATABASE IF EXISTS ${copy} WITH (FORCE)`);
    await onShared(`DROP DATABASE IF EXISTS ${source} WITH (FORCE)`);
  });

  it('the copy holds the same rows as the source, and the source is at 0040 with legacy rows in every status', async () => {
    expect(await fingerprints(copyUrl)).toEqual(before);
    expect(before.orders.n).toBe(TENANTS * ORDERS_PER_TENANT);
    // Batch 1: every item but the unsent slot; batch 2: one SUCCEEDED row for each order that failed finally.
    expect(before.carrier_batch_results.n).toBe(TENANTS * (ORDERS_PER_TENANT - perTenant(null) + perTenant('FAILED_FINAL')));
    expect(before.shipments.n).toBe(TENANTS * (perTenant('SUCCEEDED') + perTenant('FAILED_FINAL')));
    const c = new pg.Client({ connectionString: sourceUrl });
    await c.connect();
    try {
      const twoRows = (
        await c.query(
          "SELECT count(*)::int AS n FROM (SELECT tenant_id, order_id FROM carrier_batch_results GROUP BY 1, 2 HAVING count(*) FILTER (WHERE status = 'FAILED_FINAL') = 1 AND count(*) FILTER (WHERE status <> 'FAILED_FINAL') = 1) d",
        )
      ).rows[0].n;
      expect(twoRows).toBe(TENANTS * perTenant('FAILED_FINAL'));
    } finally {
      await c.end();
    }
  });

  it('preflight 0041 passes on the copy; 0041 applies alone, then every later migration; nothing is left to apply', async () => {
    const p = await preflight0041(copyUrl);
    expect(Object.fromEntries(p.checks.map((c) => [c.id, c.count]))).toMatchObject({ P1: 0, P2: 0, P3: 0 });
    expect(p.passes).toBe(true);

    let t = Date.now();
    expect(await migrateWithRunLock(copyUrl, { stopBeforeHeld: true, extraHeld: HOLD_AFTER_0041 })).toEqual(['0041_one_live_submission_per_order.sql']);
    timings.migrate0041 = Date.now() - t;
    t = Date.now();
    const rest = await migrateWithRunLock(copyUrl, { stopBeforeHeld: true });
    timings.migrateRest = Date.now() - t;
    expect(rest[0]).toBe('0042_dedicated_carrier_roles.sql');
    expect(rest.at(-1)).toBe(LAST_MIGRATION);
    expect(await migrateWithRunLock(copyUrl, { stopBeforeHeld: true })).toEqual([]);
  }, 300_000);

  it('the existing rows satisfy the index and the foreign key (both valid), and no row changed', async () => {
    const c = new pg.Client({ connectionString: copyUrl });
    await c.connect();
    try {
      const idx = (await c.query("SELECT i.indisvalid, i.indisready FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid WHERE x.relname = 'carrier_batch_results_one_live_per_order'")).rows;
      expect(idx).toEqual([{ indisvalid: true, indisready: true }]);
      const fk = (await c.query("SELECT convalidated FROM pg_constraint WHERE conname = 'carrier_batch_results_export_item_order_fkey'")).rows;
      expect(fk).toEqual([{ convalidated: true }]);
      // On a legacy order with a FAILED_FINAL row and a live one: a further FAILED_FINAL row is outside the index, a
      // second live row is refused by it. Triggers and foreign keys are off for these probes (made-up references),
      // the unique index is not; both are rolled back.
      const order = (await c.query<{ tenant_id: string; order_id: string }>("SELECT tenant_id, order_id FROM carrier_batch_results WHERE status = 'FAILED_FINAL' LIMIT 1")).rows[0]!;
      const probe = async (status: string) => {
        await c.query('BEGIN');
        try {
          await c.query('SET LOCAL session_replication_role = replica');
          await c.query(
            `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
             VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), $2, gen_random_uuid(), 'GHN', $3, $4, 0, true)`,
            [order.tenant_id, order.order_id, `LSC-PROBE-${randomUUID()}`, status],
          );
          return 'inserted';
        } catch (e) {
          return { code: (e as { code?: string }).code, constraint: (e as { constraint?: string }).constraint };
        } finally {
          await c.query('ROLLBACK');
        }
      };
      expect(await probe('FAILED_FINAL')).toBe('inserted');
      expect(await probe('REQUESTING')).toEqual({ code: '23505', constraint: 'carrier_batch_results_one_live_per_order' });
    } finally {
      await c.end();
    }
    expect(await fingerprints(copyUrl)).toEqual(before);
  });

  it('db:preflight-o08 on the migrated copy counts every legacy FAILED_RETRYABLE row as blocking (ADR-016 C-4)', async () => {
    const r = await preflightO08(copyUrl);
    const counts = Object.fromEntries(r.checks.map((c) => [c.id, c.count]));
    expect(counts).toEqual({ O1: TENANTS * perTenant('FAILED_RETRYABLE'), O2: 0 });
    expect(r.passes).toBe(false);
  });

  it('regression on the migrated copy: dispatch and ship a new version, a rerun calls the carrier zero times (APR-05), a legacy success answers alreadyDone', async () => {
    await loadAdminUnits(copyUrl);
    const admin = new pg.Pool({ connectionString: copyUrl, max: 4 });
    let h: Harness | undefined;
    try {
      const world = await createWorld(admin, 'one06');
      h = await createHarness({ databaseUrl: copyAppUrl });
      const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
      const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
      const social = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
      const account = (
        await h
          .http()
          .post('/shipping-accounts')
          .set(bearer(owner))
          .send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
      ).body as ShippingAccountRow;
      const sim = h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;

      const shipped = await shippedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: social, shippingAccountId: account.id });
      expect(shipped.paid.waybill).toBeTruthy();
      expect(shipped.deposit.waybill).toBeTruthy();
      const calls = sim.calls.create;
      const again = await h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId: shipped.s.paid.id, shippingAccountId: account.id });
      expect(again).toMatchObject({ outcome: 'SUCCEEDED', alreadyDone: true, waybill: shipped.paid.waybill });
      expect(sim.calls.create).toBe(calls);

      // A legacy success: its own shipping account (made at 0040, simulated).
      const old = legacy[0]!;
      const oldAccount = (await admin.query<{ shipping_account_id: string }>('SELECT shipping_account_id FROM carrier_batch_results WHERE approval_item_id = $1', [old.approvalItemId])).rows[0]!.shipping_account_id;
      const legacyAgain = await h.app.get(SubmitApprovedItem).execute({ tenantId: old.tenantId, userId: null }, { approvalItemId: old.approvalItemId, shippingAccountId: oldAccount });
      expect(legacyAgain).toMatchObject({ outcome: 'SUCCEEDED', alreadyDone: true, waybill: old.waybill });
      expect(sim.calls.create).toBe(calls);
    } finally {
      await h?.close();
      await admin.end();
    }
  }, 180_000);
});

/**
 * One tenant at 0040, written as the application's guarded path allows (triggers and foreign keys on): an owner, a
 * customer, a simulated shipping account, a livestream with a consolidation run, one export version with
 * ORDERS_PER_TENANT orders, approved in full, and one carrier result per item by STATUS_BY_SLOT.
 */
async function populateTenant(admin: pg.Pool, t: number, suffix: string, legacy: { tenantId: string; approvalItemId: string; waybill: string }[]) {
  const sfx = `${suffix}-${t}`;
  const ownerId = await createUser(admin, { email: `one06-owner-${sfx}@example.test`, displayName: `Owner ${sfx}`, password: `Pw-${randomBytes(9).toString('base64url')}` });
  const tenantId = await provisionTenant(admin, { slug: `one06-${sfx}`, name: `ONE-06 ${sfx}`, ownerUserId: ownerId });
  const one = async (sql: string, params: unknown[]) => (await admin.query<{ id: string }>(sql, params)).rows[0]!.id;

  const customer = await one("INSERT INTO customers (tenant_id, display_name) VALUES ($1, 'Drill customer') RETURNING id", [tenantId]);
  const shipping = await one(
    "INSERT INTO shipping_accounts (tenant_id, carrier_code, display_name, is_simulated, pickup_enc, pickup_province, pickup_ward, created_by) VALUES ($1, 'GHN', 'Drill shipping', true, 'v1.x', '01', '00004', $2) RETURNING id",
    [tenantId, ownerId],
  );
  const social = await one("INSERT INTO social_accounts (tenant_id, platform, external_id, display_name, is_simulated) VALUES ($1, 'MANUAL', $2, 'Drill page', false) RETURNING id", [tenantId, `drill-${sfx}`]);
  const live = await one("INSERT INTO livestreams (tenant_id, social_account_id, title) VALUES ($1, $2, 'Drill live') RETURNING id", [tenantId, social]);
  // The frozen row, sealed as the application sealed it before data keys (v1, the test's static PII key): the same
  // text for every item of the tenant, since the AAD names only the tenant and the field.
  const config = testConfig();
  const rowEnc = new NodePiiCipher(config.PII_ENCRYPTION_KEY, config.PII_HMAC_KEY).seal(
    tenantId,
    'export.row',
    JSON.stringify({
      orderRef: 'DRILL',
      customerName: 'Drill customer',
      phone: '0912345678',
      provinceCode: '01',
      provinceName: 'Hà Nội',
      districtCode: '001',
      wardCode: '00004',
      wardName: 'Phúc Xá',
      addressLine: '5 Hàng Bài',
      products: ['Áo'],
      variants: ['AO-1'],
      quantities: [1],
      deliveryNotes: '',
      shippingPreference: 'STANDARD',
    }),
  );

  /**
   * A consolidation run, its batch and version 1 with one export item per order (new orders when `orderIds` is
   * null), approved in full by the owner. Returns the decision.
   */
  const approvedVersion = async (runNo: number, orderIds: string[] | null) => {
    const run = await one("INSERT INTO consolidation_runs (tenant_id, livestream_id, run_no, trigger, status, completed_at) VALUES ($1, $2, $3, 'MANUAL', 'COMPLETED', now()) RETURNING id", [tenantId, live, runNo]);
    const batch = await one('INSERT INTO order_export_batches (tenant_id, livestream_id, run_id) VALUES ($1, $2, $3) RETURNING id', [tenantId, live, run]);
    const version = await one(
      "INSERT INTO order_export_versions (tenant_id, batch_id, version_no, content_hash, calc_version, order_count, order_ids) VALUES ($1, $2, 1, repeat('c', 64), 'FIN-1', 0, '{}') RETURNING id",
      [tenantId, batch],
    );
    await admin.query('UPDATE order_export_batches SET current_version_id = $2 WHERE id = $1', [batch, version]);
    if (orderIds === null) {
      orderIds = (await admin.query<{ id: string }>("INSERT INTO orders (tenant_id, customer_id, source, notes) SELECT $1, $2, 'MANUAL', 'drill' FROM generate_series(1, $3::int) RETURNING id", [tenantId, customer, ORDERS_PER_TENANT])).rows.map((r) => r.id);
    }
    await admin.query(
      `INSERT INTO order_export_items (tenant_id, version_id, position, order_id, order_version, order_ref, merchandise_total, verified_deposits, net_verified_paid, outstanding_merchandise, final_cod,
                                       payment_status, blocks_submission, calc_version, address_result, exception_codes, reason_codes, row_enc, item_hash)
       SELECT $1, $2, o.pos, o.id, 1, 'DRILL-' || o.pos, 500000, 200000, 200000, 300000, 300000, 'PARTIALLY_PAID', false, 'FIN-1', 'VALID', '{}', '{}', $4, repeat('e', 64)
         FROM unnest($3::uuid[]) WITH ORDINALITY AS o(id, pos)`,
      [tenantId, version, orderIds, rowEnc],
    );
    await admin.query("UPDATE order_export_versions SET status = 'PENDING_APPROVAL' WHERE id = $1", [version]);
    const request = await one('INSERT INTO order_approval_requests (tenant_id, batch_id, version_id) VALUES ($1, $2, $3) RETURNING id', [tenantId, batch, version]);
    const decision = await one(
      "INSERT INTO approval_decisions (tenant_id, request_id, export_batch_id, export_version_id, version_no, decision, resulting_status, approved_by, actor_kind, sod_waived, content_hash_seen, financial_snapshot, idempotency_key) VALUES ($1, $2, $3, $4, 1, 'APPROVE_ALL', 'APPROVED', $5, 'shop_user', false, repeat('c', 64), '{}', $6) RETURNING id",
      [tenantId, request, batch, version, ownerId, `drill-${sfx}-${runNo}`],
    );
    await admin.query(
      "INSERT INTO approval_items (tenant_id, decision_id, version_id, export_item_id, order_id, outcome) SELECT $1, $2, $3, e.id, e.order_id, 'APPROVED' FROM order_export_items e WHERE e.version_id = $3",
      [tenantId, decision, version],
    );
    await admin.query("UPDATE order_approval_requests SET status = 'DECIDED', closed_at = now() WHERE id = $1", [request]);
    await admin.query("UPDATE order_export_versions SET status = 'APPROVED' WHERE id = $1", [version]);
    return decision;
  };

  /**
   * One result per approved item, with the status `slots[position % 10]` (none for null), the error codes the
   * application wrote before 0048 (SIM_REJECTED, HTTP_503 from a 5xx, ABSENT_AFTER_UNKNOWN from a lookup), and a shipment for each
   * success.
   */
  const results = async (decision: string, slots: readonly (string | null)[]) => {
    await admin.query(
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code,
                                          status, cod_sent, cod_accepted, waybill, last_error_code, attempts, is_simulated)
       SELECT $1, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $3, 'GHN', 'LSC-' || ai.export_item_id,
              s.status, e.final_cod,
              CASE WHEN s.status = 'SUCCEEDED' THEN e.final_cod END,
              CASE WHEN s.status = 'SUCCEEDED' THEN 'DRILL' || upper(substr(md5(ai.id::text), 1, 12)) END,
              CASE WHEN s.status = 'FAILED_FINAL' THEN 'SIM_REJECTED'
                   WHEN s.status = 'FAILED_RETRYABLE' AND (e.position / 10) % 2 = 0 THEN 'HTTP_503'
                   WHEN s.status = 'FAILED_RETRYABLE' THEN 'ABSENT_AFTER_UNKNOWN' END,
              1, true
         FROM approval_items ai
         JOIN order_export_items e ON e.tenant_id = ai.tenant_id AND e.id = ai.export_item_id
         JOIN (SELECT ord - 1 AS slot, st AS status FROM unnest($4::text[]) WITH ORDINALITY AS u(st, ord)) s ON s.slot = e.position % 10
        WHERE ai.decision_id = $2 AND s.status IS NOT NULL`,
      [tenantId, decision, shipping, slots],
    );
    await admin.query(
      `INSERT INTO shipments (tenant_id, result_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated)
       SELECT tenant_id, id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_accepted, true
         FROM carrier_batch_results WHERE decision_id = $1 AND status = 'SUCCEEDED'`,
      [decision],
    );
  };

  const first = await approvedVersion(1, null);
  await results(first, STATUS_BY_SLOT);
  // The case 0041 is there for: the orders whose first item failed finally are exported again in a second batch and
  // succeed there, so each has a FAILED_FINAL row (outside the partial index) and a live row (inside it).
  const failedFinally = (await admin.query<{ order_id: string }>("SELECT order_id FROM carrier_batch_results WHERE decision_id = $1 AND status = 'FAILED_FINAL' ORDER BY order_id", [first])).rows.map((r) => r.order_id);
  const second = await approvedVersion(2, failedFinally);
  await results(second, Array(10).fill('SUCCEEDED'));

  const sample = (await admin.query<{ approval_item_id: string; waybill: string }>("SELECT approval_item_id, waybill FROM carrier_batch_results WHERE decision_id = $1 AND status = 'SUCCEEDED' ORDER BY approval_item_id LIMIT 1", [first])).rows[0]!;
  legacy.push({ tenantId, approvalItemId: sample.approval_item_id, waybill: sample.waybill });
}
