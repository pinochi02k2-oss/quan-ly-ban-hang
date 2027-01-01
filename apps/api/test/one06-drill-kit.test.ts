/**
 * ONE-06 staging kit (founder decision D1, 2026-12-20; docs/STAGING_RUNBOOK.md §8): the drill data generator, its
 * summary and its regression, on disposable databases at the CURRENT schema. The dump and restore themselves run on
 * the staging database host (pg_dump and pg_restore are not shipped with the embedded PostgreSQL); here the copy is a
 * server-side CREATE DATABASE ... TEMPLATE, enough to check that the summary and the regression read a copy as the
 * drill expects.
 *
 * DRL-01 the counts of one run are exact, every carrier status an API submission can leave (R-13 off) is present,
 *        every export version status and both approval outcomes too; preflights 0041 and O-08 pass on it.
 * DRL-02 a second run is refused (ALREADY_GENERATED) and changes nothing.
 * DRL-03 a database labelled production, or without a label, is refused before anything is written.
 * DRL-04 a database holding a tenant the generator did not make is refused.
 * DRL-05 the copy has the source's digest and the regression passes on it.
 * DRL-06 the volumes are bounded.
 * DRL-07 the regression needs --database and refuses the task's own database; onDatabase changes only the name.
 * DRL-08 the regression refuses a database labelled production before any check.
 * DRL-09 the list-timing script of runbook §8.4b runs as lsc_app inside one tenant (no psql here: its statements are
 *        sent one by one).
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { INestApplicationContext } from '@nestjs/common';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { preflight0041, preflightO08 } from '@lsc/db';
import { regressionAppFrom, sealerFrom } from '../src/cli/drill/app-bindings';
import { checkTarget, DrillRefused, expectedCounts, generateDrillData, onDatabase, parseVolumes, regression, regressionTargetProblem, STATUS_BY_SLOT, summarize, type Volumes } from '../src/cli/drill/one06-data';
import { createUser, provisionTenant } from '../src/modules/tenancy/infrastructure/provisioning';
import { dropDatabase } from './support/drop-database';
import { createHarness, type Harness } from './support/harness';
import { migrateWithRunLock } from './support/migrate-with-lock';

const VOLUMES: Volumes = { tenants: 2, ordersPerTenant: 60 };

describe('ONE-06 staging kit: drill data generator, summary and regression', () => {
  const suffix = randomBytes(6).toString('hex');
  const empty = `lsc_test_one06kit_empty_${suffix}`;
  const source = `lsc_test_one06kit_src_${suffix}`;
  const foreign = `lsc_test_one06kit_foreign_${suffix}`;
  const copy = `lsc_test_one06kit_copy_${suffix}`;
  const urlOf = (base: string, db: string) => {
    const u = new URL(base);
    u.pathname = `/${db}`;
    return u.toString();
  };
  const onShared = async (sql: string) => {
    const c = new pg.Client({ connectionString: inject('adminUrl') });
    await c.connect();
    try {
      await c.query(sql);
    } finally {
      await c.end();
    }
  };
  const withClient = async <T>(db: string, fn: (c: pg.Client) => Promise<T>) => {
    const c = new pg.Client({ connectionString: urlOf(inject('adminUrl'), db) });
    await c.connect();
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  };
  const asApp = (h: Harness) => h.app as unknown as INestApplicationContext;

  let summarySource: Awaited<ReturnType<typeof summarize>>;

  beforeAll(async () => {
    // One migrated empty database, used as the template of the others (each needs it without connections).
    await onShared(`CREATE DATABASE ${empty}`);
    await migrateWithRunLock(urlOf(inject('adminUrl'), empty), { stopBeforeHeld: true });
    await onShared(`CREATE DATABASE ${source} TEMPLATE ${empty}`);
    await onShared(`CREATE DATABASE ${foreign} TEMPLATE ${empty}`);
  }, 300_000);

  afterAll(async () => {
    for (const db of [copy, foreign, source, empty]) await dropDatabase(db);
  });

  it('DRL-01/02/03: exact counts and every status; a second run and a production label are refused and change nothing', async () => {
    const admin = new pg.Pool({ connectionString: urlOf(inject('adminUrl'), source), max: 4 });
    const h = await createHarness({ databaseUrl: urlOf(inject('appUrl'), source) });
    try {
      const report = await generateDrillData(admin, sealerFrom(asApp(h)), VOLUMES);
      expect(report.tenants).toHaveLength(VOLUMES.tenants);
      expect(report.environment).toBe('development');

      const want = expectedCounts(VOLUMES);
      const c = await admin.connect();
      try {
        summarySource = await summarize(c);
      } finally {
        c.release();
      }
      const s = summarySource;
      expect(s.fingerprints.tenants.n).toBe(want.tenants);
      expect(s.fingerprints.orders.n).toBe(want.orders);
      expect(s.byStatus.carrier_batch_results).toEqual(Object.fromEntries(Object.entries(want.carrierResultsByStatus).sort(([a], [b]) => a.localeCompare(b))));
      // Every status an API submission can leave while R-13 is off; MANUAL_SUBMITTING (File B) cannot exist yet.
      const statuses = new Set(STATUS_BY_SLOT.filter((x) => x !== null));
      expect(statuses.size).toBe(6);
      for (const st of statuses) expect(s.byStatus.carrier_batch_results[st]).toBeGreaterThan(0);
      expect(s.byStatus.order_export_versions).toEqual(want.exportVersionsByStatus);
      expect(s.byStatus.approval_items).toEqual(want.approvalItemsByOutcome);
      expect(s.byStatus.orders).toEqual({ CANCELLED: 5 * VOLUMES.tenants, CONFIRMED: want.orders - 10 * VOLUMES.tenants, DRAFT: 5 * VOLUMES.tenants });
      expect(s.fingerprints.shipments.n).toBe(want.shipments);
      expect(s.fingerprints.carrier_reconciliation_requests.n).toBe(want.openReconciliationRequests);
      // Open holds, each on an order whose main row is FAILED_RETRYABLE, each with one OPENED event.
      expect(s.fingerprints.order_holds.n).toBe(want.openHolds);
      expect(want.openHolds).toBeGreaterThan(0);
      const holds = (
        await admin.query<{ n: number; retryable: number; events: number }>(
          `SELECT count(*)::int AS n,
                  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM carrier_batch_results r WHERE r.tenant_id = h.tenant_id AND r.order_id = h.order_id AND r.status = 'FAILED_RETRYABLE'))::int AS retryable,
                  (SELECT count(*)::int FROM order_hold_events e WHERE e.kind = 'OPENED') AS events
             FROM order_holds h WHERE h.state = 'OPEN'`,
        )
      ).rows[0]!;
      expect(holds).toEqual({ n: want.openHolds, retryable: want.openHolds, events: want.openHolds });
      expect(s.fingerprints.tenant_data_keys.n).toBe(VOLUMES.tenants);
      // Each order that failed finally has a FAILED_FINAL row and a live one (the case of 0041).
      const twoRows = (
        await admin.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM (SELECT tenant_id, order_id FROM carrier_batch_results GROUP BY 1, 2 HAVING count(*) FILTER (WHERE status = 'FAILED_FINAL') = 1 AND count(*) FILTER (WHERE status <> 'FAILED_FINAL') = 1) d",
        )
      ).rows[0]!.n;
      expect(twoRows).toBe(want.carrierResultsByStatus.FAILED_FINAL);
      // The frozen rows are sealed with the application's data keys (v2), not with the static key.
      const sealedWith = (await admin.query<{ v: string }>("SELECT DISTINCT split_part(row_enc, '.', 1) AS v FROM order_export_items")).rows.map((r) => r.v);
      expect(sealedWith).toEqual(['v2']);

      const p41 = await preflight0041(urlOf(inject('adminUrl'), source));
      expect(p41.passes).toBe(true);
      const o08 = await preflightO08(urlOf(inject('adminUrl'), source));
      expect(Object.fromEntries(o08.checks.map((x) => [x.id, x.count]))).toEqual({ O1: want.preflightO08Blocking, O2: 0 });
      expect(o08.passes).toBe(true);

      // DRL-02: a second run is refused before it writes anything.
      await expect(generateDrillData(admin, sealerFrom(asApp(h)), VOLUMES)).rejects.toMatchObject({ code: 'ALREADY_GENERATED' });
      // DRL-03: a production label is refused first.
      await admin.query("UPDATE deployment_environment SET environment = 'production'");
      try {
        await expect(generateDrillData(admin, sealerFrom(asApp(h)), VOLUMES)).rejects.toMatchObject({ code: 'ENVIRONMENT' });
      } finally {
        await admin.query("UPDATE deployment_environment SET environment = 'development'");
      }
      const c2 = await admin.connect();
      try {
        expect((await summarize(c2)).digest).toBe(summarySource.digest);
      } finally {
        c2.release();
      }
    } finally {
      await h.close();
      await admin.end();
    }
  }, 300_000);

  it('DRL-03: a database without a deployment label, or with a label outside staging/development/test, is refused', async () => {
    const labelled = (rows: { environment: string }[]) => ({ query: async () => ({ rows }) }) as unknown as pg.ClientBase;
    await expect(checkTarget(labelled([]))).rejects.toMatchObject({ code: 'ENVIRONMENT' });
    for (const environment of ['production', 'prod', 'Production', '']) await expect(checkTarget(labelled([{ environment }]))).rejects.toMatchObject({ code: 'ENVIRONMENT' });
  });

  it('DRL-04: a database holding a tenant the generator did not make is refused, and nothing is added', async () => {
    await withClient(foreign, async (c) => {
      const owner = await createUser(c, { email: `real-${suffix}@example.test`, displayName: 'Real owner', password: `Pw-${randomBytes(9).toString('base64url')}` });
      await provisionTenant(c, { slug: `real-shop-${suffix}`, name: 'Real shop', ownerUserId: owner });
      await expect(checkTarget(c)).rejects.toBeInstanceOf(DrillRefused);
      await expect(checkTarget(c)).rejects.toMatchObject({ code: 'FOREIGN_TENANTS' });
      expect((await c.query<{ n: number }>('SELECT count(*)::int AS n FROM tenants')).rows[0]!.n).toBe(1);
    });
  });

  it('DRL-09: the list-timing script of runbook §8.4b runs as lsc_app inside one tenant and reads the open holds', async () => {
    const script = readFileSync(new URL('../../../infra/staging/one06-list-timing.sql', import.meta.url), 'utf8');
    const tenant = (await withClient(source, async (c) => (await c.query<{ id: string }>("SELECT id FROM tenants WHERE starts_with(slug, 'one06-drill-') ORDER BY slug LIMIT 1")).rows[0]!.id));
    // psql meta-commands out, the variable in (a UUID read above), then statement by statement as psql would send them.
    const sql = script
      .split('\n')
      .filter((l) => !l.startsWith('\\') && !l.startsWith('--'))
      .join('\n')
      .replaceAll(":'tenant'", `'${tenant}'`);
    const statements = sql.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean);
    expect(statements[0]).toBe('BEGIN READ ONLY');
    expect(statements.at(-1)).toMatch(/^ROLLBACK;?$/);
    await withClient(source, async (c) => {
      const out = [];
      for (const st of statements) out.push(await c.query<Record<string, unknown>>(st));
      // The scale line: as lsc_app inside the tenant, only this tenant's open holds (one generated tenant's share).
      const scale = out[3]!.rows[0] as { open_holds: string };
      expect(Number(scale.open_holds)).toBe(expectedCounts(VOLUMES).openHolds / VOLUMES.tenants);
      // Both EXPLAIN ANALYZE plans came back.
      expect(out.filter((r) => r.rows.some((row) => typeof row['QUERY PLAN'] === 'string'))).toHaveLength(2);
    });
  });

  it('DRL-05: a copy of the populated database has the same digest, and the regression passes on it', async () => {
    await onShared(`CREATE DATABASE ${copy} TEMPLATE ${source}`);
    const admin = new pg.Pool({ connectionString: urlOf(inject('adminUrl'), copy), max: 4 });
    const h = await createHarness({ databaseUrl: urlOf(inject('appUrl'), copy) });
    try {
      const c = await admin.connect();
      try {
        expect((await summarize(c)).digest).toBe(summarySource.digest);
      } finally {
        c.release();
      }
      const checks = await regression(admin, regressionAppFrom(asApp(h)));
      expect(checks.filter((x) => !x.ok)).toEqual([]);
      // R0 + per tenant R1, R2, R3 + R4 … R8.
      expect(checks).toHaveLength(1 + 3 * VOLUMES.tenants + 5);
      // The regression changed no row.
      const c2 = await admin.connect();
      try {
        expect((await summarize(c2)).digest).toBe(summarySource.digest);
      } finally {
        c2.release();
      }
    } finally {
      await h.close();
      await admin.end();
    }
  }, 180_000);

  it('DRL-07: the regression runs only on a named copy, never on the database of DATABASE_ADMIN_URL; onDatabase changes only the name', () => {
    const url = 'postgres://postgres:s3cret@db.internal:5432/lsc?sslmode=no-verify';
    expect(regressionTargetProblem(url, undefined)).toMatch(/needs --database/);
    expect(regressionTargetProblem(url, 'lsc')).toMatch(/refuses the database of DATABASE_ADMIN_URL/);
    expect(regressionTargetProblem(url, 'lsc_drill_copy')).toBeNull();
    for (const p of [regressionTargetProblem(url, undefined), regressionTargetProblem(url, 'lsc')]) expect(p).not.toContain('s3cret');
    const out = new URL(onDatabase(url, 'lsc_drill_copy'));
    expect([out.pathname, out.hostname, out.port, out.username, out.password, out.search]).toEqual(['/lsc_drill_copy', 'db.internal', '5432', 'postgres', 's3cret', '?sslmode=no-verify']);
  });

  it('DRL-08: the regression refuses a copy labelled production before it runs a check', async () => {
    const admin = new pg.Pool({ connectionString: urlOf(inject('adminUrl'), foreign), max: 1 });
    try {
      await admin.query("UPDATE deployment_environment SET environment = 'production'");
      const never = () => Promise.reject(new Error('the regression must not reach the application'));
      await expect(regression(admin, { ordersVisibleTo: never, openRow: never, submitAgain: never })).rejects.toMatchObject({ code: 'ENVIRONMENT' });
    } finally {
      await admin.query("UPDATE deployment_environment SET environment = 'development'");
      await admin.end();
    }
  });

  it('DRL-06: the volumes are bounded; the defaults are four tenants of 2 500 orders', () => {
    expect(parseVolumes({})).toEqual({ tenants: 4, ordersPerTenant: 2_500 });
    expect(parseVolumes({ tenants: '10', orders: '20000' })).toEqual({ tenants: 10, ordersPerTenant: 20_000 });
    for (const bad of [{ tenants: '0' }, { tenants: '51' }, { orders: '19' }, { orders: '50001' }, { orders: '1e3' }, { tenants: '-1' }]) {
      expect(() => parseVolumes(bad)).toThrow(DrillRefused);
    }
  });
});
