import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { deliver, shippedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

type Counts = Record<string, number>;

/**
 * DSH-01: every dashboard figure reconciles with the source tables (queried independently here, tenant by
 * tenant) and the money with the calculator (summed from each order's live financial view).
 */
describe('shop dashboard (9.6, FR-ANA-1)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'dsh');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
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
    // A real-looking day: a livestream, three customers (paid, deposit, unpaid), approval, dispatch, one delivery.
    const r = await shippedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId, shippingAccountId: account.id });
    await deliver(h, { owner, shippingAccountId: account.id }, r.paid);
    // A customer with two negative events, to appear on the risk watch list.
    const customer = (await admin.query<{ customer_id: string }>('SELECT customer_id FROM orders WHERE id = $1', [r.s.orders.unpaid])).rows[0]!.customer_id;
    for (const kind of ['DELIVERY_FAILED', 'RETURNED'])
      await admin.query(
        "INSERT INTO customer_risk_events (tenant_id, customer_id, kind, source_type, source_ref, reason, occurred_at) VALUES ($1, $2, $3, 'SHIPMENT', $4, 'x', now() - interval '2 days')",
        [world.a.id, customer, kind, `shipment:${randomUUID()}`],
      );
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const get = (token = owner, q = '') => h.http().get(`/dashboard${q}`).set(bearer(token));
  const counts = async (sql: string, params: unknown[]): Promise<Counts> =>
    Object.fromEntries((await admin.query<{ k: string; n: number }>(sql, params)).rows.map((x) => [x.k, x.n]));
  const scalar = async (sql: string, params: unknown[]): Promise<string> => String((await admin.query<{ v: string | number }>(sql, params)).rows[0]!.v);

  it('DSH-01 every figure equals an independent count of the shop’s own source tables (tenant B never counted)', async () => {
    const res = await get();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const d = res.body as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- a JSON body compared field by field
    const P = [world.a.id, d.period.from, d.period.to];
    const inP = (col: string) => `tenant_id = $1 AND ${col} >= $2 AND ${col} <= $3`;
    expect(d.live.sessionsByStatus).toEqual(await counts(`SELECT status AS k, count(*)::int AS n FROM livestreams WHERE ${inP('created_at')} GROUP BY status`, P));
    expect(d.live.comments).toBe(Number(await scalar(`SELECT count(*)::int AS v FROM live_comments WHERE ${inP('received_at')}`, P)));
    expect(d.live.commentsByParseStatus).toEqual(
      await counts(`SELECT parse_status AS k, count(*)::int AS n FROM live_comments WHERE ${inP('received_at')} GROUP BY parse_status`, P),
    );
    expect(d.orders.byStatus).toEqual(await counts(`SELECT status AS k, count(*)::int AS n FROM orders WHERE ${inP('created_at')} GROUP BY status`, P));
    expect(d.orders.addressMissing).toBe(
      Number(await scalar(`SELECT count(*)::int AS v FROM orders WHERE status <> 'CANCELLED' AND ship_address_enc IS NULL AND ${inP('created_at')}`, P)),
    );
    expect(d.exports.versionsByStatus).toEqual(await counts(`SELECT status AS k, count(*)::int AS n FROM order_export_versions WHERE ${inP('generated_at')} GROUP BY status`, P));
    expect(d.exports.awaitingApproval).toBe(
      Number(await scalar("SELECT count(*)::int AS v FROM order_export_versions WHERE tenant_id = $1 AND status = 'PENDING_APPROVAL'", [world.a.id])),
    );
    expect(d.shipping.carrierResultsByStatus).toEqual(
      await counts(`SELECT status AS k, count(*)::int AS n FROM carrier_batch_results WHERE ${inP('created_at')} GROUP BY status`, P),
    );
    expect(d.shipping.shipmentsByStatus).toEqual(await counts(`SELECT status AS k, count(*)::int AS n FROM shipments WHERE ${inP('created_at')} GROUP BY status`, P));
    expect(d.shipping.deliveredCod).toBe(await scalar(`SELECT coalesce(sum(cod_amount), 0)::text AS v FROM shipments WHERE status = 'DELIVERED' AND ${inP('created_at')}`, P));
    expect(d.shipping.openExceptionsByKind).toEqual(
      await counts("SELECT kind AS k, count(*)::int AS n FROM (SELECT kind, tenant_id, status FROM shipment_exceptions UNION ALL SELECT kind, tenant_id, status FROM carrier_result_exceptions) x WHERE tenant_id = $1 AND status = 'OPEN' GROUP BY kind", [world.a.id]),
    );
    expect(d.ai.openReviews).toBe(Number(await scalar("SELECT count(*)::int AS v FROM ai_review_items WHERE tenant_id = $1 AND status = 'OPEN'", [world.a.id])));
    // The scenario is really there (the figures are not trivially empty).
    expect(d.live.sessionsByStatus.ENDED).toBeGreaterThanOrEqual(1);
    expect((d.orders.byStatus.DRAFT ?? 0) + (d.orders.byStatus.CONFIRMED ?? 0)).toBeGreaterThanOrEqual(3);
    expect(d.shipping.shipmentsByStatus.DELIVERED).toBe(1);
    expect(d.orders.fullyPaid).toBeGreaterThanOrEqual(1);
    // Tenant B's seeded rows (a shipment, an export version, an AI review, an exception…) are not in A's figures.
    expect(d.ai.openReviews).toBe(0);
  });

  it('DSH-02 the money reconciles with the calculator: COD and outstanding equal the sums of each open order’s live financial view', async () => {
    const d = (await get()).body as {
      period: { from: string; to: string };
      orders: { codTotal: string; outstandingTotal: string; fullyPaid: number; byPaymentStatus: Counts };
    };
    const ids = (
      await admin.query<{ id: string }>("SELECT id FROM orders WHERE tenant_id = $1 AND status <> 'CANCELLED' AND created_at >= $2 AND created_at <= $3", [
        world.a.id,
        d.period.from,
        d.period.to,
      ])
    ).rows.map((x) => x.id);
    let cod = 0n;
    let outstanding = 0n;
    const byStatus: Counts = {};
    for (const id of ids) {
      const f = ((await h.http().get(`/orders/${id}`).set(bearer(owner))).body as { financial: { finalCod: string; outstandingMerchandise: string; paymentStatus: string } })
        .financial;
      cod += BigInt(f.finalCod);
      outstanding += BigInt(f.outstandingMerchandise);
      byStatus[f.paymentStatus] = (byStatus[f.paymentStatus] ?? 0) + 1;
    }
    expect(d.orders.codTotal).toBe(cod.toString());
    expect(d.orders.outstandingTotal).toBe(outstanding.toString());
    expect(d.orders.byPaymentStatus).toEqual(byStatus);
    expect(d.orders.fullyPaid).toBe(byStatus.FULLY_PAID ?? 0);
    expect(d.orders.codTotal).toMatch(/^\d+$/); // a decimal string, never a float
  });

  it('DSH-03 the risk watch lists customers scored by the risk rules (two negatives ⇒ at least MEDIUM), with suggestions only', async () => {
    const d = (await get()).body as { riskWatch: { level: string; suggestions: string[] }[] };
    expect(d.riskWatch.length).toBeGreaterThanOrEqual(1);
    expect(['MEDIUM', 'HIGH']).toContain(d.riskWatch[0]!.level);
    expect(JSON.stringify(d.riskWatch)).not.toMatch(/fraud|lừa/i);
  });

  it('reading is permissioned and audited; a bad period is refused', async () => {
    expect((await get(staff)).status).toBe(403); // order staff have no analytics.read
    const before = Number(await scalar("SELECT count(*)::int AS v FROM audit_logs WHERE tenant_id = $1 AND action = 'analytics.dashboard_read'", [world.a.id]));
    expect((await get()).status).toBe(200);
    expect(Number(await scalar("SELECT count(*)::int AS v FROM audit_logs WHERE tenant_id = $1 AND action = 'analytics.dashboard_read'", [world.a.id]))).toBe(before + 1);
    expect((await get(owner, '?from=2026-11-20T00:00:00Z&to=2026-11-01T00:00:00Z')).body.code).toBe('PERIOD_INVALID');
    expect((await get(owner, '?from=2024-01-01T00:00:00Z&to=2026-11-01T00:00:00Z')).body.code).toBe('PERIOD_TOO_LONG');
  });
});
