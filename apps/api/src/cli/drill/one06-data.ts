/**
 * ONE-06 on staging (ADR-016, founder decision D1 of 2026-12-20): the made-up data set of the restore drill, its
 * summary and its regression. The CLI is `one06-drill.ts`; the founder's steps are docs/STAGING_RUNBOOK.md §8.
 *
 * The generator writes at the CURRENT schema, with every trigger, foreign key and row-level check on, as the
 * application's guarded path allows (the same SQL shape as apps/api/test/restore-drill-one06.test.ts, which writes at
 * 0040). It is a platform tool: it connects as the superuser of DATABASE_ADMIN_URL, like the seed.
 *
 * Refusals (DrillRefused, exit 3), before anything is written:
 * - the label in deployment_environment is not one of ALLOWED_ENVIRONMENTS (`production`, another label, or none);
 * - the database holds a tenant that this generator did not make (slug not starting with DRILL_SLUG_PREFIX);
 * - the database already holds generated tenants (a second run is refused, never merged: the counts of one run are
 *   exact, so the drill can check them);
 * - a volume is out of range.
 * Audit: one `drill.data_generated` record per tenant, plus the membership records of addMember; the rows themselves
 * are written by this platform tool as the superuser, not through use cases, so they carry no audit record each.
 * Nothing it prints holds a secret: no connection string, no password (the users' passwords are random and kept
 * nowhere; nobody signs in as a drill user).
 */
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { addMember, createUser, provisionTenant } from '../../modules/tenancy/infrastructure/provisioning';

export const DRILL_SLUG_PREFIX = 'one06-drill-';
/** A transaction-level advisory lock: two generators on one database never both pass the checks. */
const LOCK_KEY = 'lsc.one06-drill.generate';

/** The one-off task has 1 GB: a tenant's frozen rows are sealed in memory, so a tenant stays at 50 000 orders at most. */
export const LIMITS = { tenants: { min: 1, max: 50 }, ordersPerTenant: { min: 20, max: 50_000 } } as const;
/** The only labels the generator writes under. 0011 seeds `development`; staging sets `staging` (runbook step 5). */
export const ALLOWED_ENVIRONMENTS = ['staging', 'development', 'test'] as const;
export const DEFAULT_VOLUMES = { tenants: 4, ordersPerTenant: 2_500 } as const;

/**
 * The carrier status of the main version's item at `position % 20` (null: approved but not sent). Every status an
 * API submission can leave behind while the R-13 switch is off. MANUAL_SUBMITTING is left out on purpose: it is a
 * File B placeholder, written only into a FILE_B version, and no version gets a channel until the switch is on.
 */
export const STATUS_BY_SLOT = [
  'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED', 'SUCCEEDED',
  'FAILED_FINAL', 'FAILED_FINAL',
  'FAILED_RETRYABLE', 'FAILED_RETRYABLE',
  'UNKNOWN_NEEDS_RECONCILIATION',
  'MANUAL_RECONCILIATION',
  'REQUESTING',
  null, null,
] as const;
export type CarrierStatus = Exclude<(typeof STATUS_BY_SLOT)[number], null>;

/**
 * An OPEN order hold (case 1, with its OPENED event) on each main-version order at `position % HOLD_EVERY === HOLD_SLOT`,
 * whose carrier row is FAILED_RETRYABLE (slot 13): a late waybill reported while the row waits. Written after the carrier
 * rows, since a hold refuses new ones (HD-3). It gives the hold list of PR #117 a realistic volume to be timed on.
 */
export const HOLD_EVERY = 100;
export const HOLD_SLOT = 13;

/** Orders of each small side batch (versions waiting, rejected, partly approved, superseded and stale). */
export const SIDE_ORDERS = 5;
/** Orders outside any export, per tenant: as many drafts as cancelled ones. */
export const LOOSE_ORDERS = { DRAFT: 5, CANCELLED: 5 } as const;

export class DrillRefused extends Error {
  constructor(
    readonly code: 'ENVIRONMENT' | 'FOREIGN_TENANTS' | 'ALREADY_GENERATED' | 'VOLUME',
    message: string,
  ) {
    super(message);
    this.name = 'DrillRefused';
  }
}

export interface Volumes {
  tenants: number;
  ordersPerTenant: number;
}

/** What seals the frozen rows: the application's own cipher and key ring, so the copy is read as the app reads it. */
export interface DrillSealer {
  /** Load (or create) the tenant's data key; runs outside the generator's transaction, after the tenant exists. */
  prepare(tenantId: string): Promise<void>;
  seal(tenantId: string, field: 'export.row' | 'shipping.pickup', plaintext: string): string;
}

export function parseVolumes(input: { tenants?: string | undefined; orders?: string | undefined }): Volumes {
  const read = (raw: string | undefined, fallback: number, name: string, range: { min: number; max: number }) => {
    if (raw === undefined || raw === '') return fallback;
    if (!/^\d+$/.test(raw)) throw new DrillRefused('VOLUME', `${name} must be a whole number`);
    const n = Number(raw);
    if (n < range.min || n > range.max) throw new DrillRefused('VOLUME', `${name} must be between ${range.min} and ${range.max}`);
    return n;
  };
  return {
    tenants: read(input.tenants, DEFAULT_VOLUMES.tenants, 'tenants', LIMITS.tenants),
    ordersPerTenant: read(input.orders, DEFAULT_VOLUMES.ordersPerTenant, 'orders per tenant', LIMITS.ordersPerTenant),
  };
}

/** The main version's items by carrier status (null: not sent), for positions 1 … ordersPerTenant. */
export function slotCounts(ordersPerTenant: number): Map<CarrierStatus | null, number> {
  const out = new Map<CarrierStatus | null, number>();
  for (let pos = 1; pos <= ordersPerTenant; pos++) {
    const s = STATUS_BY_SLOT[pos % STATUS_BY_SLOT.length]!;
    out.set(s, (out.get(s) ?? 0) + 1);
  }
  return out;
}

/** The exact counts one generator run leaves, for the tests and for the drill report. */
export function expectedCounts(v: Volumes) {
  const slots = slotCounts(v.ordersPerTenant);
  const n = (s: CarrierStatus | null) => slots.get(s) ?? 0;
  const t = v.tenants;
  const side = SIDE_ORDERS;
  return {
    tenants: t,
    // The main batch, the side batches (waiting, rejected, partly approved, superseded/stale), the loose ones.
    orders: t * (v.ordersPerTenant + 4 * side + LOOSE_ORDERS.DRAFT + LOOSE_ORDERS.CANCELLED),
    carrierResultsByStatus: {
      SUCCEEDED: t * (n('SUCCEEDED') + n('FAILED_FINAL')),
      FAILED_FINAL: t * n('FAILED_FINAL'),
      FAILED_RETRYABLE: t * n('FAILED_RETRYABLE'),
      UNKNOWN_NEEDS_RECONCILIATION: t * n('UNKNOWN_NEEDS_RECONCILIATION'),
      MANUAL_RECONCILIATION: t * n('MANUAL_RECONCILIATION'),
      REQUESTING: t * n('REQUESTING'),
    } satisfies Record<CarrierStatus, number>,
    shipments: t * (n('SUCCEEDED') + n('FAILED_FINAL')),
    openReconciliationRequests: t * n('MANUAL_RECONCILIATION'),
    openHolds: t * Math.floor((v.ordersPerTenant - HOLD_SLOT + HOLD_EVERY) / HOLD_EVERY),
    exportVersionsByStatus: {
      PARTIALLY_SUBMITTED: t,
      SUBMITTED: t,
      PENDING_APPROVAL: t,
      REJECTED: t,
      PARTIALLY_APPROVED: t,
      SUPERSEDED: t,
      STALE: t,
      GENERATED: t,
    },
    approvalItemsByOutcome: {
      APPROVED: t * (v.ordersPerTenant + n('FAILED_FINAL') + 3),
      REJECTED: t * (side + 2),
    },
    /**
     * db:preflight-o08 O1 counts FAILED_RETRYABLE rows without a marker created BEFORE 0048 was applied. Every row here is
     * written at the current schema, after 0048, so O1 is 0 and the preflight passes (the legacy case, rows from before
     * 0048, is the local drill's: apps/api/test/restore-drill-one06.test.ts).
     */
    preflightO08Blocking: 0,
  };
}

/** The same server and credentials, another database. */
export function onDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

/**
 * The regression runs SubmitApprovedItem and a rolled-back probe, so it runs only on a copy: --database is required and
 * must differ from the database of the task's own DATABASE_ADMIN_URL. Returns the refusal, or null. Never echoes a value.
 */
export function regressionTargetProblem(adminUrl: string, database: string | undefined): string | null {
  if (database === undefined) return 'regression needs --database NAME: the restored copy, never the task\'s own database';
  if (new URL(adminUrl).pathname.slice(1) === database) return 'regression refuses the database of DATABASE_ADMIN_URL itself: name the restored copy';
  return null;
}

/** The deployment label must be one of ALLOWED_ENVIRONMENTS. */
async function checkEnvironment(db: pg.ClientBase | pg.Pool): Promise<string> {
  const env = (await db.query<{ environment: string }>('SELECT environment FROM public.deployment_environment')).rows;
  if (env.length !== 1) throw new DrillRefused('ENVIRONMENT', `deployment_environment must hold exactly one row (found ${env.length})`);
  const environment = env[0]!.environment;
  if (!(ALLOWED_ENVIRONMENTS as readonly string[]).includes(environment)) {
    throw new DrillRefused('ENVIRONMENT', `the database is labelled ${environment === 'production' ? 'production' : 'with another label'}: the drill tools work only under ${ALLOWED_ENVIRONMENTS.join(', ')}`);
  }
  return environment;
}

/** Refuses a production database, a database without a label, or one holding tenants this generator did not make. */
export async function checkTarget(db: pg.ClientBase): Promise<{ environment: string }> {
  const environment = await checkEnvironment(db);
  const tenants = (
    await db.query<{ foreign: number; generated: number }>(
      'SELECT count(*) FILTER (WHERE NOT starts_with(slug, $1))::int AS foreign, count(*) FILTER (WHERE starts_with(slug, $1))::int AS generated FROM public.tenants',
      [DRILL_SLUG_PREFIX],
    )
  ).rows[0]!;
  if (tenants.foreign > 0) throw new DrillRefused('FOREIGN_TENANTS', `the database holds ${tenants.foreign} tenant(s) that the drill generator did not make: it writes only into a database without real shops`);
  if (tenants.generated > 0) throw new DrillRefused('ALREADY_GENERATED', `the database already holds ${tenants.generated} generated tenant(s); a second run is refused so that the counts stay exact`);
  return { environment };
}

export interface GenerateReport {
  runId: string;
  environment: string;
  volumes: Volumes;
  tenants: { slug: string; ms: number }[];
  ms: number;
}

/**
 * Makes `v.tenants` tenants. The checks and every tenant's provisioning run under one advisory lock; each tenant's
 * data is one transaction (a tenant without its data is possible only after a crash between the two, and the next
 * run is then refused as ALREADY_GENERATED).
 */
export async function generateDrillData(admin: pg.Pool, sealer: DrillSealer, v: Volumes, log: (line: string) => void = () => undefined): Promise<GenerateReport> {
  const started = Date.now();
  const runId = randomBytes(4).toString('hex');
  const lock = await admin.connect();
  const report: GenerateReport = { runId, environment: '', volumes: v, tenants: [], ms: 0 };
  try {
    // A session lock on its own connection: it covers the checks and every tenant, and goes with the connection.
    const got = (await lock.query<{ ok: boolean }>('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [LOCK_KEY])).rows[0]!.ok;
    if (!got) throw new DrillRefused('ALREADY_GENERATED', 'another drill generator is running on this database');
    report.environment = (await checkTarget(lock)).environment;
    for (let t = 0; t < v.tenants; t++) {
      const t0 = Date.now();
      const slug = `${DRILL_SLUG_PREFIX}${runId}-${t}`;
      await populateTenant(admin, sealer, { slug, runId, index: t, ordersPerTenant: v.ordersPerTenant });
      report.tenants.push({ slug, ms: Date.now() - t0 });
      log(JSON.stringify({ step: 'tenant', slug, ms: Date.now() - t0 }));
    }
  } finally {
    await lock.query('SELECT pg_advisory_unlock_all()').catch(() => undefined);
    lock.release();
  }
  report.ms = Date.now() - started;
  return report;
}

/** Made-up but plausible names and addresses: deterministic, so two runs of the same volumes look alike. */
const SURNAMES = ['Nguyễn', 'Trần', 'Lê', 'Phạm', 'Hoàng', 'Huỳnh', 'Phan', 'Vũ', 'Võ', 'Đặng'];
const GIVEN = ['An', 'Bình', 'Châu', 'Dũng', 'Giang', 'Hà', 'Khánh', 'Linh', 'Minh', 'Ngọc', 'Phương', 'Quân', 'Thảo', 'Trang', 'Vy'];
const PRODUCTS = [
  ['Áo thun', 'AO-THUN-M'],
  ['Váy hoa', 'VAY-HOA-S'],
  ['Quần jean', 'QJ-30'],
  ['Son môi', 'SON-03'],
  ['Kem chống nắng', 'KCN-50'],
] as const;

function frozenRow(pos: number, orderRef: string) {
  const [product, variant] = PRODUCTS[pos % PRODUCTS.length]!;
  return {
    orderRef,
    customerName: `${SURNAMES[pos % SURNAMES.length]} ${GIVEN[pos % GIVEN.length]}`,
    phone: `09${String(10_000_000 + ((pos * 7_919) % 89_999_999)).padStart(8, '0')}`,
    provinceCode: '01',
    provinceName: 'Hà Nội',
    districtCode: '001',
    wardCode: '00004',
    wardName: 'Phúc Xá',
    addressLine: `${1 + (pos % 200)} Hàng Bài`,
    products: [product],
    variants: [variant],
    quantities: [1 + (pos % 3)],
    deliveryNotes: pos % 7 === 0 ? 'Gọi trước khi giao' : '',
    shippingPreference: 'STANDARD',
  };
}

interface TenantPlan {
  slug: string;
  runId: string;
  index: number;
  ordersPerTenant: number;
}

async function populateTenant(admin: pg.Pool, sealer: DrillSealer, p: TenantPlan): Promise<void> {
  const tag = `${p.runId}-${p.index}`;
  const password = () => `Pw-${randomBytes(18).toString('base64url')}`; // kept nowhere: nobody signs in as a drill user
  const ownerId = await createUser(admin, { email: `one06-drill-owner-${tag}@example.test`, displayName: `Chủ shop drill ${tag}`, password: password() });
  const tenantId = await provisionTenant(admin, { slug: p.slug, name: `ONE-06 drill ${tag}`, ownerUserId: ownerId });
  const staffId = await createUser(admin, { email: `one06-drill-staff-${tag}@example.test`, displayName: `Nhân viên drill ${tag}`, password: password() });
  await addMember(admin, { tenantId, userId: staffId, roleCodes: ['order_staff'], change: { principal: 'system:seed', reasonCode: 'SEED', source: `one06-drill:${p.runId}` } });
  // The data key is created and committed by the key ring itself, before the data transaction (ADR-014).
  await sealer.prepare(tenantId);

  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await populateInTransaction(c, sealer, tenantId, ownerId, p);
    await c.query(
      `INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, data) VALUES ($1::uuid, NULL, 'drill.data_generated', 'tenant', $1::text, $2::jsonb)`,
      [tenantId, JSON.stringify({ via: 'one06-drill', runId: p.runId, ordersPerTenant: p.ordersPerTenant })],
    );
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

async function populateInTransaction(c: pg.PoolClient, sealer: DrillSealer, tenantId: string, ownerId: string, p: TenantPlan): Promise<void> {
  const tag = `${p.runId}-${p.index}`;
  const one = async (sql: string, params: unknown[]) => (await c.query<{ id: string }>(sql, params)).rows[0]!.id;

  const customer = await one("INSERT INTO customers (tenant_id, display_name) VALUES ($1, 'Khách drill') RETURNING id", [tenantId]);
  const pickupEnc = sealer.seal(tenantId, 'shipping.pickup', JSON.stringify({ name: 'Kho drill', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2' }));
  const shipping = await one(
    "INSERT INTO shipping_accounts (tenant_id, carrier_code, display_name, is_simulated, pickup_enc, pickup_province, pickup_ward, created_by) VALUES ($1, 'GHN', 'GHN mô phỏng (drill)', true, $2, '01', '00004', $3) RETURNING id",
    [tenantId, pickupEnc, ownerId],
  );
  const social = await one("INSERT INTO social_accounts (tenant_id, platform, external_id, display_name, is_simulated) VALUES ($1, 'MANUAL', $2, 'Trang drill', false) RETURNING id", [tenantId, `drill-${tag}`]);
  const live = await one("INSERT INTO livestreams (tenant_id, social_account_id, title) VALUES ($1, $2, 'Live drill') RETURNING id", [tenantId, social]);

  const newOrders = async (count: number, status: 'DRAFT' | 'CONFIRMED' | 'CANCELLED') =>
    (
      await c.query<{ id: string }>(
        // A cancelled order carries its time and reason (CHECK: CANCELLED = cancelled_at set).
        `INSERT INTO orders (tenant_id, customer_id, source, notes, status, cancelled_at, cancel_reason)
         SELECT $1::uuid, $2::uuid, 'MANUAL', 'drill', $4::text, CASE WHEN $4::text = 'CANCELLED' THEN now() END, CASE WHEN $4::text = 'CANCELLED' THEN 'Drill: khách huỷ đơn' END
           FROM generate_series(1, $3::int) RETURNING id`,
        [tenantId, customer, count, status],
      )
    ).rows.map(
      (r) => r.id,
    );

  let runNo = 0;
  /** A completed consolidation run and its export batch. */
  const batchOf = async () => {
    runNo++;
    const run = await one("INSERT INTO consolidation_runs (tenant_id, livestream_id, run_no, trigger, status, completed_at) VALUES ($1, $2, $3, 'MANUAL', 'COMPLETED', now()) RETURNING id", [tenantId, live, runNo]);
    return one('INSERT INTO order_export_batches (tenant_id, livestream_id, run_id) VALUES ($1, $2, $3) RETURNING id', [tenantId, live, run]);
  };
  /** Version `versionNo` of the batch, made current, with one frozen item per order (sealed one by one). */
  const versionOf = async (batch: string, versionNo: number, orderIds: string[]) => {
    const version = await one(
      "INSERT INTO order_export_versions (tenant_id, batch_id, version_no, content_hash, calc_version, order_count, order_ids) VALUES ($1, $2, $3, repeat('c', 64), 'FIN-1', 0, '{}') RETURNING id",
      [tenantId, batch, versionNo],
    );
    await c.query('UPDATE order_export_batches SET current_version_id = $2 WHERE id = $1', [batch, version]);
    const rows = orderIds.map((_, i) => sealer.seal(tenantId, 'export.row', JSON.stringify(frozenRow(i + 1, `DRILL-${runNo}-${i + 1}`))));
    await c.query(
      `INSERT INTO order_export_items (tenant_id, version_id, position, order_id, order_version, order_ref, merchandise_total, verified_deposits, net_verified_paid, outstanding_merchandise, final_cod,
                                       payment_status, blocks_submission, calc_version, address_result, exception_codes, reason_codes, row_enc, item_hash)
       SELECT $1, $2, o.pos, o.id, 1, 'DRILL-' || $5::int || '-' || o.pos, 500000, 200000, 200000, 300000, 300000, 'PARTIALLY_PAID', false, 'FIN-1', 'VALID', '{}', '{}', r.enc, repeat('e', 64)
         FROM unnest($3::uuid[]) WITH ORDINALITY AS o(id, pos)
         JOIN unnest($4::text[]) WITH ORDINALITY AS r(enc, pos) ON r.pos = o.pos`,
      [tenantId, version, orderIds, rows, runNo],
    );
    return version;
  };
  const setStatus = (version: string, ...statuses: string[]) =>
    statuses.reduce<Promise<unknown>>((prev, s) => prev.then(() => c.query('UPDATE order_export_versions SET status = $2 WHERE id = $1', [version, s])), Promise.resolve());
  /**
   * The owner's decision on a version waiting for approval; `approved(position)` says which items are approved (the
   * others are rejected with a reason). REJECT_VERSION rejects every item.
   */
  const decide = async (batch: string, version: string, versionNo: number, decision: 'APPROVE_ALL' | 'APPROVE_SELECTED' | 'REJECT_VERSION', approved: (pos: number) => boolean) => {
    const request = await one('INSERT INTO order_approval_requests (tenant_id, batch_id, version_id) VALUES ($1, $2, $3) RETURNING id', [tenantId, batch, version]);
    const resulting = decision === 'APPROVE_ALL' ? 'APPROVED' : decision === 'APPROVE_SELECTED' ? 'PARTIALLY_APPROVED' : 'REJECTED';
    const id = await one(
      `INSERT INTO approval_decisions (tenant_id, request_id, export_batch_id, export_version_id, version_no, decision, resulting_status, reason, approved_by, actor_kind, sod_waived, content_hash_seen, financial_snapshot, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'shop_user', false, repeat('c', 64), '{}', $10) RETURNING id`,
      [tenantId, request, batch, version, versionNo, decision, resulting, decision === 'REJECT_VERSION' ? 'Drill: sai địa chỉ' : null, ownerId, `drill-${tag}-${runNo}-${versionNo}`],
    );
    const positions = (await c.query<{ id: string; order_id: string; position: number }>('SELECT id, order_id, position FROM order_export_items WHERE version_id = $1 ORDER BY position', [version])).rows;
    await c.query(
      `INSERT INTO approval_items (tenant_id, decision_id, version_id, export_item_id, order_id, outcome, reason)
       SELECT $1, $2, $3, u.item, u.ord, u.outcome, CASE WHEN u.outcome = 'REJECTED' THEN 'Drill: khách huỷ' END
         FROM unnest($4::uuid[], $5::uuid[], $6::text[]) AS u(item, ord, outcome)`,
      [tenantId, id, version, positions.map((r) => r.id), positions.map((r) => r.order_id), positions.map((r) => (decision !== 'REJECT_VERSION' && approved(r.position) ? 'APPROVED' : 'REJECTED'))],
    );
    await c.query("UPDATE order_approval_requests SET status = 'DECIDED', closed_at = now() WHERE id = $1", [request]);
    await setStatus(version, resulting);
    return id;
  };

  /**
   * One carrier row per approved item of the decision, status by `slots[position % slots.length]` (none for null),
   * with the error codes and markers the application writes, a shipment per success, and the system request that a
   * move to MANUAL_RECONCILIATION opens in the same transaction (O-13).
   */
  const results = async (decision: string, slots: readonly (string | null)[]) => {
    await c.query(
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code,
                                          status, cod_sent, cod_accepted, waybill, last_error_code, attempts, is_simulated, uncertain_at, last_sent_at, lease_until, created_by)
       SELECT $1, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $3, 'GHN', 'LSC-' || ai.export_item_id,
              s.status, e.final_cod,
              CASE WHEN s.status = 'SUCCEEDED' THEN e.final_cod END,
              CASE WHEN s.status = 'SUCCEEDED' THEN 'DRILL' || upper(substr(md5(ai.id::text), 1, 12)) END,
              CASE WHEN s.status = 'FAILED_FINAL' THEN 'SIM_REJECTED'
                   WHEN s.status = 'FAILED_RETRYABLE' AND e.position % 2 = 0 THEN 'HTTP_503'
                   WHEN s.status = 'FAILED_RETRYABLE' THEN 'ABSENT_AFTER_UNKNOWN'
                   WHEN s.status = 'UNKNOWN_NEEDS_RECONCILIATION' THEN 'TIMEOUT'
                   WHEN s.status = 'MANUAL_RECONCILIATION' THEN 'LOOKUP_LIMIT_REACHED' END,
              CASE WHEN s.status IN ('FAILED_RETRYABLE', 'MANUAL_RECONCILIATION') THEN 2 ELSE 1 END,
              true,
              CASE WHEN s.status IN ('UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION') OR (s.status = 'FAILED_RETRYABLE' AND e.position % 2 = 1) THEN now() END,
              now(),
              CASE WHEN s.status = 'REQUESTING' THEN now() - interval '1 hour' END,
              $5
         FROM approval_items ai
         JOIN order_export_items e ON e.tenant_id = ai.tenant_id AND e.id = ai.export_item_id
         JOIN (SELECT ord - 1 AS slot, st AS status FROM unnest($4::text[]) WITH ORDINALITY AS u(st, ord)) s ON s.slot = e.position % cardinality($4::text[])
        WHERE ai.decision_id = $2 AND ai.outcome = 'APPROVED' AND s.status IS NOT NULL`,
      [tenantId, decision, shipping, slots, ownerId],
    );
    await c.query(
      `INSERT INTO shipments (tenant_id, result_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated)
       SELECT tenant_id, id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_accepted, true
         FROM carrier_batch_results WHERE decision_id = $1 AND status = 'SUCCEEDED'`,
      [decision],
    );
    await c.query(
      `INSERT INTO carrier_reconciliation_requests (tenant_id, result_id, requested_by, reason)
       SELECT tenant_id, id, NULL, 'Drill: lookups exhausted, the carrier outcome needs a person' FROM carrier_batch_results WHERE decision_id = $1 AND status = 'MANUAL_RECONCILIATION'`,
      [decision],
    );
  };

  // 1. The main batch: every order approved; one carrier row per item by STATUS_BY_SLOT; partly submitted.
  const mainOrders = await newOrders(p.ordersPerTenant, 'CONFIRMED');
  const mainBatch = await batchOf();
  const mainVersion = await versionOf(mainBatch, 1, mainOrders);
  await setStatus(mainVersion, 'PENDING_APPROVAL');
  const first = await decide(mainBatch, mainVersion, 1, 'APPROVE_ALL', () => true);
  await results(first, STATUS_BY_SLOT);
  await setStatus(mainVersion, 'SUBMITTING', 'PARTIALLY_SUBMITTED');

  // 2. The case 0041 is there for: the orders that failed finally are exported again in a second batch and succeed
  //    there, so each has a FAILED_FINAL row (outside the partial index) and a live row (inside it).
  const failedFinally = (await c.query<{ order_id: string }>("SELECT order_id FROM carrier_batch_results WHERE decision_id = $1 AND status = 'FAILED_FINAL' ORDER BY order_id", [first])).rows.map((r) => r.order_id);
  const againBatch = await batchOf();
  const againVersion = await versionOf(againBatch, 1, failedFinally);
  await setStatus(againVersion, 'PENDING_APPROVAL');
  const second = await decide(againBatch, againVersion, 1, 'APPROVE_ALL', () => true);
  await results(second, ['SUCCEEDED']);
  await setStatus(againVersion, 'SUBMITTING', 'SUBMITTED');

  // 3. Side batches, SIDE_ORDERS new orders each: a version waiting for approval (request OPEN), a rejected version,
  //    a partly approved one (three items approved, not sent yet), and a batch whose versions were superseded, then
  //    went stale, and whose current version is freshly generated.
  const waiting = await batchOf();
  await setStatus(await versionOf(waiting, 1, await newOrders(SIDE_ORDERS, 'CONFIRMED')), 'PENDING_APPROVAL');
  const waitingVersion = (await c.query<{ id: string }>('SELECT current_version_id AS id FROM order_export_batches WHERE id = $1', [waiting])).rows[0]!.id;
  await c.query('INSERT INTO order_approval_requests (tenant_id, batch_id, version_id) VALUES ($1, $2, $3)', [tenantId, waiting, waitingVersion]);

  const rejected = await batchOf();
  const rejectedVersion = await versionOf(rejected, 1, await newOrders(SIDE_ORDERS, 'CONFIRMED'));
  await setStatus(rejectedVersion, 'PENDING_APPROVAL');
  await decide(rejected, rejectedVersion, 1, 'REJECT_VERSION', () => false);

  const partial = await batchOf();
  const partialVersion = await versionOf(partial, 1, await newOrders(SIDE_ORDERS, 'CONFIRMED'));
  await setStatus(partialVersion, 'PENDING_APPROVAL');
  await decide(partial, partialVersion, 1, 'APPROVE_SELECTED', (pos) => pos <= 3);

  const churn = await batchOf();
  const churnOrders = await newOrders(SIDE_ORDERS, 'CONFIRMED');
  await setStatus(await versionOf(churn, 1, churnOrders), 'SUPERSEDED');
  await setStatus(await versionOf(churn, 2, churnOrders), 'STALE');
  await versionOf(churn, 3, churnOrders);

  // 4. Open holds, after every carrier row (HD-3 refuses a new carrier row while a hold is OPEN).
  await c.query(
    `WITH h AS (
       INSERT INTO order_holds (tenant_id, order_id)
       SELECT $1::uuid, e.order_id FROM order_export_items e WHERE e.tenant_id = $1::uuid AND e.version_id = $2::uuid AND e.position % $3::int = $4::int
       RETURNING tenant_id, id)
     INSERT INTO order_hold_events (tenant_id, hold_id, case_no, kind, actor_user_id, reason, detail)
     SELECT tenant_id, id, 1, 'OPENED', $5::uuid, 'Drill: a late waybill was reported', '{"source":"one06-drill"}' FROM h`,
    [tenantId, mainVersion, HOLD_EVERY, HOLD_SLOT, ownerId],
  );

  // 5. Orders outside any export.
  await newOrders(LOOSE_ORDERS.DRAFT, 'DRAFT');
  await newOrders(LOOSE_ORDERS.CANCELLED, 'CANCELLED');
}

/** Row fingerprints over columns no later migration may change, plus counts by status and of the schema objects. */
const FINGERPRINT = {
  tenants: "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || slug, ',' ORDER BY id), '')) AS h FROM tenants",
  users: "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || email, ',' ORDER BY id), '')) AS h FROM users",
  orders: "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || tenant_id::text || status, ',' ORDER BY id), '')) AS h FROM orders",
  order_export_versions: "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || batch_id::text || status, ',' ORDER BY id), '')) AS h FROM order_export_versions",
  order_export_items: "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || order_id::text || final_cod::text || row_enc, ',' ORDER BY id), '')) AS h FROM order_export_items",
  approval_items: "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || export_item_id::text || outcome, ',' ORDER BY id), '')) AS h FROM approval_items",
  carrier_batch_results:
    "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || order_id::text || status || coalesce(waybill, '-') || attempts::text, ',' ORDER BY id), '')) AS h FROM carrier_batch_results",
  carrier_reconciliation_requests: "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || result_id::text || status, ',' ORDER BY id), '')) AS h FROM carrier_reconciliation_requests",
  order_holds: "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || order_id::text || state || case_no::text, ',' ORDER BY id), '')) AS h FROM order_holds",
  shipments: "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || result_id::text || waybill, ',' ORDER BY id), '')) AS h FROM shipments",
  audit_logs: "SELECT count(*)::int AS n, md5(coalesce(string_agg(tenant_id::text || seq::text || hash, ',' ORDER BY tenant_id, seq), '')) AS h FROM audit_logs",
  tenant_data_keys: "SELECT count(*)::int AS n, md5(coalesce(string_agg(id::text || wrapped_key, ',' ORDER BY id), '')) AS h FROM tenant_data_keys",
  schema_migrations: "SELECT count(*)::int AS n, md5(coalesce(string_agg(name, ',' ORDER BY name), '')) AS h FROM schema_migrations",
} as const;

const BY_STATUS = {
  orders: 'SELECT status AS k, count(*)::int AS n FROM orders GROUP BY 1',
  order_export_versions: 'SELECT status AS k, count(*)::int AS n FROM order_export_versions GROUP BY 1',
  approval_items: 'SELECT outcome AS k, count(*)::int AS n FROM approval_items GROUP BY 1',
  carrier_batch_results: 'SELECT status AS k, count(*)::int AS n FROM carrier_batch_results GROUP BY 1',
} as const;

/** What a dump and restore must carry over: user tables, indexes (all valid), constraints (all validated), triggers, policies. */
const SCHEMA_OBJECTS = {
  tables: "SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND c.relkind IN ('r', 'p')",
  indexes: "SELECT count(*)::int AS n FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public'",
  invalidIndexes: "SELECT count(*)::int AS n FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND NOT (i.indisvalid AND i.indisready)",
  constraints: "SELECT count(*)::int AS n FROM pg_constraint k JOIN pg_namespace s ON s.oid = k.connamespace WHERE s.nspname = 'public'",
  unvalidatedConstraints: "SELECT count(*)::int AS n FROM pg_constraint k JOIN pg_namespace s ON s.oid = k.connamespace WHERE s.nspname = 'public' AND NOT k.convalidated",
  triggers: "SELECT count(*)::int AS n FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND NOT g.tgisinternal",
  disabledTriggers: "SELECT count(*)::int AS n FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND NOT g.tgisinternal AND g.tgenabled = 'D'",
  policies: "SELECT count(*)::int AS n FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public'",
  rlsTables: "SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace WHERE s.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity",
  functions: "SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace WHERE s.nspname = 'public'",
} as const;

export interface DrillSummary {
  fingerprints: Record<keyof typeof FINGERPRINT, { n: number; h: string }>;
  byStatus: Record<keyof typeof BY_STATUS, Record<string, number>>;
  schema: Record<keyof typeof SCHEMA_OBJECTS, number>;
  /** sha256 of the three parts above: two databases with the same digest hold the same rows and schema objects. */
  digest: string;
  ms: number;
}

/** Read-only. Runs on the source and on the restored copy; the drill compares the two digests. */
export async function summarize(admin: pg.ClientBase): Promise<DrillSummary> {
  const started = Date.now();
  const fingerprints = {} as DrillSummary['fingerprints'];
  for (const [k, sql] of Object.entries(FINGERPRINT) as [keyof typeof FINGERPRINT, string][]) fingerprints[k] = (await admin.query<{ n: number; h: string }>(sql)).rows[0]!;
  const byStatus = {} as DrillSummary['byStatus'];
  for (const [k, sql] of Object.entries(BY_STATUS) as [keyof typeof BY_STATUS, string][]) {
    byStatus[k] = Object.fromEntries((await admin.query<{ k: string; n: number }>(sql)).rows.sort((a, b) => a.k.localeCompare(b.k)).map((r) => [r.k, r.n]));
  }
  const schema = {} as DrillSummary['schema'];
  for (const [k, sql] of Object.entries(SCHEMA_OBJECTS) as [keyof typeof SCHEMA_OBJECTS, string][]) schema[k] = (await admin.query<{ n: number }>(sql)).rows[0]!.n;
  const digest = createHash('sha256').update(JSON.stringify({ fingerprints, byStatus, schema })).digest('hex');
  return { fingerprints, byStatus, schema, digest, ms: Date.now() - started };
}

export interface RegressionCheck {
  id: string;
  ok: boolean;
  detail: string;
}

/** The application pieces the regression uses, taken from the Nest context (CLI) or the test harness. */
export interface RegressionApp {
  /** Count the orders visible as lsc_app inside one tenant's transaction (row-level security). */
  ordersVisibleTo(tenantId: string): Promise<{ visible: number; otherTenants: number }>;
  /** Open a sealed frozen row as the application does (data keys loaded from the restored tenant_data_keys). */
  openRow(tenantId: string, sealed: string): Promise<string>;
  /** SubmitApprovedItem for an item that already succeeded: must answer alreadyDone with the old waybill. */
  submitAgain(tenantId: string, approvalItemId: string, shippingAccountId: string): Promise<{ outcome: string; alreadyDone: boolean; waybill: string | null }>;
}

/**
 * The regression on the restored copy. Read-only apart from what the checks roll back. Each generated tenant: row-level
 * security, frozen rows that open, an already shipped item that is never sent again; the whole database: the audit
 * chains verify, the one-live-row index refuses a second live row (rolled back), indexes and constraints are valid.
 */
export async function regression(admin: pg.Pool, app: RegressionApp): Promise<RegressionCheck[]> {
  await checkEnvironment(admin);
  const checks: RegressionCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) => checks.push({ id, ok, detail });

  const tenants = (
    await admin.query<{ id: string; slug: string; orders: number }>(
      'SELECT t.id, t.slug, (SELECT count(*)::int FROM orders o WHERE o.tenant_id = t.id) AS orders FROM tenants t WHERE starts_with(t.slug, $1) ORDER BY t.slug',
      [DRILL_SLUG_PREFIX],
    )
  ).rows;
  add('R0-generated-tenants', tenants.length > 0, `${tenants.length} generated tenant(s)`);

  for (const t of tenants) {
    const seen = await app.ordersVisibleTo(t.id);
    add(`R1-rls:${t.slug}`, seen.visible === t.orders && seen.otherTenants === 0, `lsc_app sees ${seen.visible} of ${t.orders} orders, ${seen.otherTenants} of other tenants`);

    const item = (await admin.query<{ row_enc: string }>('SELECT e.row_enc FROM order_export_items e WHERE e.tenant_id = $1 ORDER BY e.id LIMIT 1', [t.id])).rows[0];
    let opened = false;
    try {
      opened = item !== undefined && typeof (JSON.parse(await app.openRow(t.id, item.row_enc)) as { orderRef?: unknown }).orderRef === 'string';
    } catch {
      opened = false; // the reason may name key material: only the outcome is reported
    }
    add(`R2-frozen-row-opens:${t.slug}`, opened, opened ? 'a frozen row opens with the restored data key' : 'a frozen row did not open');

    const done = (
      await admin.query<{ approval_item_id: string; shipping_account_id: string; waybill: string; updated_at: string }>(
        "SELECT approval_item_id, shipping_account_id, waybill, updated_at::text FROM carrier_batch_results WHERE tenant_id = $1 AND status = 'SUCCEEDED' ORDER BY id LIMIT 1",
        [t.id],
      )
    ).rows[0];
    if (!done) {
      add(`R3-already-done:${t.slug}`, false, 'no SUCCEEDED row');
    } else {
      // A refusal path would write an audit or outbox row: both counts are compared too, not only the carrier row.
      const written = async () =>
        (await admin.query<{ n: string }>('SELECT ((SELECT count(*) FROM audit_logs WHERE tenant_id = $1) + (SELECT count(*) FROM outbox_events WHERE tenant_id = $1))::text AS n', [t.id])).rows[0]!.n;
      const before = await written();
      const again = await app.submitAgain(t.id, done.approval_item_id, done.shipping_account_id);
      const after = (await admin.query<{ updated_at: string }>('SELECT updated_at::text FROM carrier_batch_results WHERE tenant_id = $1 AND approval_item_id = $2', [t.id, done.approval_item_id])).rows[0];
      const nothingWritten = (await written()) === before;
      const ok = again.outcome === 'SUCCEEDED' && again.alreadyDone && again.waybill === done.waybill && after?.updated_at === done.updated_at && nothingWritten;
      add(`R3-already-done:${t.slug}`, ok, `outcome ${again.outcome}, alreadyDone ${again.alreadyDone}, same waybill ${again.waybill === done.waybill}, row unchanged ${after?.updated_at === done.updated_at}, no audit or outbox row ${nothingWritten}`);
    }
  }

  const chains = (await admin.query<{ slug: string; ok: boolean }>('SELECT t.slug, v.ok FROM tenants t CROSS JOIN LATERAL audit_verify_chain(t.id) v ORDER BY t.slug')).rows;
  const broken = chains.filter((r) => !r.ok).map((r) => r.slug);
  add('R4-audit-chains', broken.length === 0, broken.length === 0 ? `${chains.length} chain(s) intact` : `broken: ${broken.join(', ')}`);

  // A second live row for an order that already has one is refused by the index of 0041. Triggers and foreign keys
  // are off for this probe only (made-up references); the unique index is not. Rolled back either way.
  const live = (await admin.query<{ tenant_id: string; order_id: string }>("SELECT tenant_id, order_id FROM carrier_batch_results WHERE status = 'SUCCEEDED' ORDER BY id LIMIT 1")).rows[0];
  if (!live) {
    add('R5-one-live-row', false, 'no live row to probe');
  } else {
    const c = await admin.connect();
    let outcome = 'inserted';
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL session_replication_role = replica');
      await c.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
         VALUES ($1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), $2, gen_random_uuid(), 'GHN', 'LSC-PROBE-' || gen_random_uuid(), 'REQUESTING', 0, true)`,
        [live.tenant_id, live.order_id],
      );
    } catch (e) {
      outcome = (e as { constraint?: string }).constraint ?? 'refused (other)';
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      c.release();
    }
    add('R5-one-live-row', outcome === 'carrier_batch_results_one_live_per_order', `a second live row: ${outcome}`);
  }

  const sc = await admin.connect();
  let s: DrillSummary;
  try {
    s = await summarize(sc);
  } finally {
    sc.release();
  }
  add('R6-indexes-valid', s.schema.invalidIndexes === 0, `${s.schema.indexes} index(es), ${s.schema.invalidIndexes} invalid`);
  add('R7-constraints-validated', s.schema.unvalidatedConstraints === 0, `${s.schema.constraints} constraint(s), ${s.schema.unvalidatedConstraints} not validated`);
  add('R8-triggers-enabled', s.schema.disabledTriggers === 0, `${s.schema.triggers} trigger(s), ${s.schema.disabledTriggers} disabled`);
  return checks;
}
