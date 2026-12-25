import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { ShippingAccountRow } from '../../src/modules/shipping/application/ports';
import { execIn } from '../../../../packages/db/src/docker-provider';
import { deliver, shippedScenario } from '../support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { clearTransactionNumbers } from '../support/operations-sql';
import { createWorld, type World } from '../support/world';

/**
 * BKP-01 restore drill (Phase 10.4, DEPLOYMENT_AND_OPERATIONS §5). A logical backup (`pg_dump -Fc`) of a
 * database holding a full shop day is restored into a new database with the server's own tools (the container
 * of this run, so client and server versions match; its identity comes from the global setup through vitest
 * `provide`, not from the environment, and is checked before every command: ADR-018 D8.1). The restored copy must be the same system:
 * migrations, every table's row count, every shop's audit chain, RLS, and — through the application running on
 * the restored copy — every order's money recomputed by the calculator equal to what was stored. Before the application starts, the
 * step for a dump in another server is done (§5: the transaction numbers of the orders, 0063). The copy is on the same server, where
 * it is not needed, but does no harm.
 * PITR / WAL archiving (RPO ≤ 5 min) belongs to the hosting and is not provable here.
 */
const container = inject('pgToolsContainer');

// The Windows provider has no container, so there is no pg_dump of the server's own version to run: the drill is
// skipped there, and the reason is said. On any other platform a missing container is a failure, never a skip: a
// drill that silently does not run proves nothing (ADR-018 proposal, "never skips on CI").
if (!container && process.platform === 'win32') {
  console.warn('BKP-01 skipped: this run uses the Windows provider, which has no container to run pg_dump in (run it with vitest.docker.config.ts --mode load, or on CI)');
}
if (!container && process.platform !== 'win32') {
  describe('BKP-01 backup and restore drill', () => {
    it('BKP-01 needs the container of this run, and the global setup handed over none', () => {
      throw new Error('BKP-01 cannot run: no container was provided by the global setup, and this platform has no reason to skip the restore drill');
    });
  });
}

describe.skipIf(!container)('BKP-01 backup and restore drill', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let restoredAdmin: pg.Pool | undefined;
  let restoredHarness: Harness | undefined;
  const source = new URL(inject('adminUrl'));
  const sourceDb = source.pathname.slice(1);
  const restoredDb = `${sourceDb}_restored`;
  // Every command goes through the checked handle: label and system identifier are read back first.
  const docker = (...args: string[]) => execIn(container!, args);

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'bkp');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const socialId = (
      (
        await h
          .http()
          .post('/social-accounts')
          .set(bearer(owner))
          .send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })
      ).body as { id: string }
    ).id;
    const account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({
          carrierCode: 'GHN',
          displayName: 'GHN mô phỏng',
          simulated: true,
          pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' },
        })
    ).body as ShippingAccountRow;
    const r = await shippedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId, shippingAccountId: account.id });
    await deliver(h, { owner, shippingAccountId: account.id }, r.paid);
  });
  afterAll(async () => {
    await restoredHarness?.close();
    await restoredAdmin?.end();
    await h?.close();
    await admin?.end();
    try {
      await docker('dropdb', '-U', 'postgres', '--if-exists', '--force', restoredDb);
      await docker('rm', '-f', '/tmp/bkp01.dump');
    } catch {
      // best effort
    }
  });

  it('BKP-01 restore: same migrations, same rows, audit chains verify, RLS holds, money recomputes to the stored values', async () => {
    const t0 = performance.now();
    await docker('pg_dump', '-U', 'postgres', '-Fc', '-f', '/tmp/bkp01.dump', sourceDb);
    const t1 = performance.now();
    await docker('createdb', '-U', 'postgres', restoredDb);
    await docker('pg_restore', '-U', 'postgres', '--exit-on-error', '-d', restoredDb, '/tmp/bkp01.dump');
    const t2 = performance.now();
    const dumpBytes = Number((await docker('stat', '-c', '%s', '/tmp/bkp01.dump')).trim());

    const restoredUrl = new URL(source.toString());
    restoredUrl.pathname = `/${restoredDb}`;
    restoredAdmin = new pg.Pool({ connectionString: restoredUrl.toString(), max: 2 });

    // 1. Migrations.
    const migrations = async (p: pg.Pool) => (await p.query<{ v: string }>('SELECT name AS v FROM schema_migrations ORDER BY 1')).rows.map((x) => x.v);
    expect(await migrations(restoredAdmin)).toEqual(await migrations(admin));

    // 2. Every table, every row.
    const tables = (await admin.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((x) => x.t);
    const counts = async (p: pg.Pool) => {
      const out: Record<string, number> = {};
      for (const t of tables) out[t] = (await p.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0]!.n;
      return out;
    };
    const sourceCounts = await counts(admin);
    expect(await counts(restoredAdmin)).toEqual(sourceCounts);
    expect(sourceCounts.orders).toBeGreaterThan(0);
    expect(sourceCounts.audit_logs).toBeGreaterThan(0);

    // 3. Every shop's audit chain.
    const tenants = (await restoredAdmin.query<{ id: string }>('SELECT id FROM tenants')).rows.map((x) => x.id);
    for (const id of tenants) {
      const v = (await restoredAdmin.query<{ ok: boolean; reason: string | null }>('SELECT ok, reason FROM audit_verify_chain($1)', [id])).rows[0]!;
      expect(v, `audit chain of tenant ${id}`).toMatchObject({ ok: true });
    }

    // 4. The transaction numbers of the old server are cleared, and nothing else of the orders changes.
    const numbers = async () =>
      (await restoredAdmin!.query<{ stored: number; rest: string }>("SELECT count(content_tx)::int AS stored, md5(string_agg((to_jsonb(o) - 'content_tx')::text, ',' ORDER BY o.id)) AS rest FROM orders o")).rows[0]!;
    const before = await numbers();
    expect(before.stored).toBeGreaterThan(0);
    await restoredAdmin.query(clearTransactionNumbers());
    expect(await numbers()).toEqual({ ...before, stored: 0 });

    // 5. RLS still isolates on the restored copy (the app role sees nothing without a tenant).
    const appUrl = new URL(inject('appUrl'));
    appUrl.pathname = `/${restoredDb}`;
    const app = new pg.Client({ connectionString: appUrl.toString() });
    await app.connect();
    try {
      expect((await app.query<{ n: number }>('SELECT count(*)::int AS n FROM orders')).rows[0]!.n).toBe(0);
    } finally {
      await app.end();
    }

    // 6. The application on the restored copy: every order of the shop recomputes to its stored summary, and
    //    sealed personal data still opens (the order view decrypts its ship-to address).
    restoredHarness = await createHarness({ databaseUrl: appUrl.toString() });
    const orders = (
      await restoredAdmin.query<{ id: string; final_cod: string; payment_status: string; has_address: boolean }>(
        'SELECT o.id, s.final_cod::text, s.payment_status, o.ship_address_enc IS NOT NULL AS has_address FROM orders o JOIN order_payment_summaries s ON s.order_id = o.id WHERE o.tenant_id = $1',
        [world.a.id],
      )
    ).rows;
    expect(orders.length).toBeGreaterThan(0);
    let withAddress = 0;
    for (const o of orders) {
      const r = await restoredHarness.http().get(`/orders/${o.id}`).set(bearer(owner)); // the session was restored too
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const v = r.body as { financial: { finalCod: string; paymentStatus: string }; shipTo: { line: string } | null };
      expect(v.financial.finalCod, `order ${o.id} COD`).toBe(o.final_cod);
      expect(v.financial.paymentStatus).toBe(o.payment_status);
      if (o.has_address) {
        expect(v.shipTo?.line).toBeTruthy();
        withAddress++;
      }
    }
    expect(withAddress).toBeGreaterThan(0);

    const result = {
      dumpSeconds: +((t1 - t0) / 1000).toFixed(2),
      restoreSeconds: +((t2 - t1) / 1000).toFixed(2),
      dumpBytes,
      tables: tables.length,
      rows: Object.values(sourceCounts).reduce((a, b) => a + b, 0),
      tenantsVerified: tenants.length,
      ordersRecomputed: orders.length,
    };
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Restore drill BKP-01 (Phase 10.4)\n\n\`\`\`json\n${JSON.stringify(result, null, 2)}\n\`\`\`\n`);
    // RTO target 4 h: the restore itself is a tiny part of it on this data size; the figure is recorded.
    expect(result.restoreSeconds).toBeLessThan(4 * 3600);
  });
});
