import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProposeWithAi } from '../src/modules/ai/application/ai';
import { AiProviders } from '../src/modules/ai/application/ports';
import type { BoundAiProviders } from '../src/modules/ai/infrastructure/providers';
import { TransactionRunner } from '../src/shared/application/transaction';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

interface Summary {
  plan: { code: string; ordersPerMonth: number | null; staffSeats: number | null; channels: number | null; priceVnd: string | null } | null;
  period: { from: string };
  usage: { orders: number; messagesSent: number; aiRequests: number };
  seats: { inUse: number; limit: number | null };
  channels: { inUse: number; limit: number | null };
  atLimit: string[];
  overLimit: string[];
}

describe('plans and usage metering (9.7, FR-BIL-1)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let customerId: string;
  let variantId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'bil');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Chị Lan' })).body as { id: string }).id;
    const sku = `B-${randomUUID().slice(0, 8)}`;
    variantId = (
      (
        await h
          .http()
          .post('/products')
          .set(bearer(owner))
          .send({ name: 'Áo', variants: [{ sku, price: '100000', sellableQty: 50 }] })
      ).body as { variants: { id: string }[] }
    ).variants[0]!.id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const summary = async (token = owner) => {
    const r = await h.http().get('/subscription').set(bearer(token));
    return { status: r.status, body: r.body as Summary };
  };
  const createOrder = () =>
    h
      .http()
      .post('/orders')
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ customerId, items: [{ variantId, quantity: 1 }] });
  /** Puts tenant A on a fresh plan with the given limits (plans and assignments are platform-side: admin here). */
  const assignPlan = async (limits: { orders?: number | null; seats?: number | null; channels?: number | null }) => {
    const code = `TEST_${randomUUID().slice(0, 8).toUpperCase().replace(/-/g, '')}`;
    const plan = (
      await admin.query<{ id: string }>('INSERT INTO subscription_plans (code, name, orders_per_month, staff_seats, channels) VALUES ($1, $1, $2, $3, $4) RETURNING id', [
        code,
        limits.orders ?? null,
        limits.seats ?? null,
        limits.channels ?? null,
      ])
    ).rows[0]!.id;
    await admin.query("UPDATE tenant_subscriptions SET status = 'ENDED', ended_at = now() WHERE tenant_id = $1 AND status = 'ACTIVE'", [world.a.id]);
    await admin.query('INSERT INTO tenant_subscriptions (tenant_id, plan_id) VALUES ($1, $2)', [world.a.id, plan]);
    return code;
  };

  it('BIL-01 every shop starts on the default plan (no limits, no price set); only analytics.read sees it', async () => {
    const s = await summary();
    expect(s.status).toBe(200);
    expect(s.body.plan).toEqual({ code: 'UNLIMITED', name: 'Nội bộ — không giới hạn', ordersPerMonth: null, staffSeats: null, channels: null, priceVnd: null });
    expect(s.body).toMatchObject({ seats: { inUse: 3, limit: null }, atLimit: [], overLimit: [] });
    const subs = await admin.query(
      "SELECT count(*)::int AS n FROM tenants t WHERE NOT EXISTS (SELECT 1 FROM tenant_subscriptions s WHERE s.tenant_id = t.id AND s.status = 'ACTIVE')",
    );
    expect(subs.rows[0].n).toBe(0); // every tenant, old and new, has an active subscription
    expect((await summary(staff)).status).toBe(403);
  });

  it('BIL-02 usage is metered once per source in the creating transaction, and reconciles with the source tables', async () => {
    const before = (await summary()).body.usage;
    const o = await createOrder();
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    await createOrder();
    const ai = h.app.get(ProposeWithAi);
    const run = () =>
      h.app
        .get(TransactionRunner)
        .inTenant({ tenantId: world.a.id }, (t) =>
          ai.extractOrderIntent(t, { tenantId: world.a.id }, { comment: 'chốt A12', knownNames: [], subject: { type: 'live_comment', id: randomUUID() } }),
        );
    await run(); // no provider: the rules-only path costs nothing and is not metered
    (h.app.get(AiProviders) as BoundAiProviders).simulator!.enqueue({
      kind: 'OK',
      output: { isOrder: true, liveCode: 'A12', quantity: 1, variantHint: null },
      confidence: 0.95,
      model: 'sim',
      inputTokens: 1,
      outputTokens: 1,
    });
    await run();
    const after = (await summary()).body;
    expect(after.usage.orders - before.orders).toBe(2);
    expect(after.usage.aiRequests - before.aiRequests).toBe(1);
    // Reconciliation: metered orders this month = orders created this month; one record per order.
    const created = await admin.query('SELECT count(*)::int AS n FROM orders WHERE tenant_id = $1 AND created_at >= $2', [world.a.id, after.period.from]);
    expect(after.usage.orders).toBe(created.rows[0].n);
    const dupes = await admin.query(
      'SELECT count(*)::int AS n FROM (SELECT source_ref FROM usage_records WHERE tenant_id = $1 GROUP BY metric, source_ref HAVING count(*) > 1) d',
      [world.a.id],
    );
    expect(dupes.rows[0].n).toBe(0);
    // The month is the Vietnamese calendar month.
    const vnMonth = await admin.query("SELECT (date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh') AS d");
    expect(new Date(after.period.from).getTime()).toBe((vnMonth.rows[0].d as Date).getTime());
    // Append-only for the application; tenant B's usage is not visible.
    const grants = await admin.query("SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee = 'lsc_app' AND table_name = 'usage_records'");
    expect(grants.rows.map((g: { privilege_type: string }) => g.privilege_type)).toEqual(['SELECT']);
  });

  it('BIL-03 channel and seat limits are hard: the API answers 409 and the database refuses one over the limit', async () => {
    const s0 = (await summary()).body;
    await assignPlan({ channels: s0.channels.inUse + 1, seats: s0.seats.inUse });
    const connect = (n: number) =>
      h
        .http()
        .post('/social-accounts')
        .set(bearer(owner))
        .send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}-${n}`, displayName: `Kênh ${n}` });
    expect((await connect(1)).status).toBe(201);
    const refused = await connect(2);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('PLAN_LIMIT_REACHED');
    await expect(
      admin.query("INSERT INTO social_accounts (tenant_id, platform, external_id, display_name, is_simulated) VALUES ($1, 'MANUAL', $2, 'x', false)", [
        world.a.id,
        `m-${randomUUID()}`,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    const u = (
      await admin.query<{ id: string }>("INSERT INTO users (email, display_name, password_hash) VALUES ($1, 'Thêm', 'x') RETURNING id", [
        `extra-${randomUUID().slice(0, 8)}@example.test`,
      ])
    ).rows[0]!.id;
    await expect(admin.query('INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)', [world.a.id, u])).rejects.toMatchObject({ code: '23514' });
    expect((await summary()).body).toMatchObject({ atLimit: ['staffSeats', 'channels'], overLimit: [] });
  });

  it('BIL-04 orders per month is soft: an order over the limit is still created; the shop and the summary show it', async () => {
    const used = (await summary()).body.usage.orders;
    const code = await assignPlan({ orders: used });
    const o = await createOrder();
    expect(o.status, JSON.stringify(o.body)).toBe(201); // never refused: a livestream order must not be lost
    const s = (await summary()).body;
    expect(s.plan?.code).toBe(code);
    expect(s.usage.orders).toBe(used + 1);
    expect(s.overLimit).toContain('ordersPerMonth');
  });
});
