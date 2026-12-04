import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLog } from '../../src/modules/audit/application/audit-log.port';
import { signSimulatedWebhook } from '../../src/modules/integrations/infrastructure/adapters/facebook-page-sim/webhook-source';
import { ProcessWebhookEvent } from '../../src/modules/live/application/use-cases';
import { TransactionRunner } from '../../src/shared/application/transaction';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld, type World } from '../support/world';

/**
 * Failure recovery under real connection loss (Phase 10.3). The database server terminates the application's
 * connections while comments are being processed — what a restart, a failover or a network cut does. This runs
 * in the load job, alone: terminating every `lsc_app` backend would disturb test files running in parallel.
 */
const EVENTS = 400;
const STOCK = 5000;

describe('recovery: database connections lost mid-work', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  const terminateApp = async () =>
    (
      await admin.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM (SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'lsc_app' AND datname = current_database()) t",
      )
    ).rows[0]!.n;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rec');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  it('FAIL-01 comments processed while connections are killed: every event exactly once, no duplicate line, stock and audit chain intact', async () => {
    const secret = `rec-secret-${randomUUID()}`;
    const pageId = `page-${randomUUID().slice(0, 8)}`;
    const acc = (
      await h
        .http()
        .post('/social-accounts')
        .set(bearer(owner))
        .send({ platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Rec page', simulated: true, webhookSecret: secret })
    ).body as { id: string };
    const platformLiveId = `live-${randomUUID().slice(0, 8)}`;
    const product = (
      await h
        .http()
        .post('/products')
        .set(bearer(owner))
        .send({ name: 'Áo phục hồi', variants: [{ sku: `RC-${randomUUID().slice(0, 6)}`, price: '120000', sellableQty: STOCK }] })
    ).body as {
      id: string;
      variants: { id: string }[];
    };
    const live = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: acc.id, title: 'Recovery live', platformLiveId })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(owner)).send({ liveCode: 'R1', productId: product.id });
    await h.http().post(`/livestreams/${live}/start`).set(bearer(owner));

    const queue: string[] = [];
    for (let i = 0; i < EVENTS; i++) {
      const raw = JSON.stringify({
        eventId: randomUUID(),
        pageId,
        sentAt: new Date().toISOString(),
        type: 'live_comment',
        data: { liveId: platformLiveId, commentId: `rc-${i}`, authorId: `rc-psid-${i}`, authorName: `Khách ${i}`, text: `R1 x${1 + (i % 2)}`, createdAt: new Date().toISOString() },
      });
      const r = await h.http().post('/webhooks/facebook_page_sim').set('Content-Type', 'application/json').set('X-Sim-Signature-256', signSimulatedWebhook(raw, secret)).send(raw);
      expect(r.body.status).toBe('accepted');
      queue.push(r.body.id as string);
    }

    // Chaos: kill the app's connections every 150 ms while 4 consumers work; a failed event goes back to the
    // queue, as the outbox would redeliver it.
    const processor = h.app.get(ProcessWebhookEvent);
    const outcomes: Record<string, number> = {};
    let errors = 0;
    let killed = 0;
    let chaos = true;
    const chaosLoop = (async () => {
      while (chaos) {
        killed += await terminateApp();
        await new Promise((r) => setTimeout(r, 150));
      }
    })();
    const attempts = new Map<string, number>();
    const worker = async () => {
      for (;;) {
        const id = queue.shift();
        if (!id) return;
        attempts.set(id, (attempts.get(id) ?? 0) + 1);
        try {
          const o = await processor.execute(world.a.id, id);
          outcomes[o] = (outcomes[o] ?? 0) + 1;
        } catch {
          errors++;
          if ((attempts.get(id) ?? 0) < 50) queue.push(id);
        }
      }
    };
    const stopChaos = setTimeout(() => (chaos = false), 4000);
    await Promise.all(Array.from({ length: 4 }, () => worker()));
    clearTimeout(stopChaos);
    chaos = false;
    await chaosLoop;

    const ordered = await admin.query<{ n: number; q: number }>(
      "SELECT count(*)::int AS n, coalesce(sum(oi.quantity), 0)::int AS q FROM live_comments lc JOIN order_items oi ON oi.id = lc.order_item_id WHERE lc.livestream_id = $1 AND lc.parse_status = 'ORDERED'",
      [live],
    );
    const items = await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.livestream_id = $1', [live]);
    const stock = (await admin.query<{ q: number }>('SELECT sellable_qty AS q FROM product_variants WHERE id = $1', [product.variants[0]!.id])).rows[0]!.q;
    const events = await admin.query<{ s: string; n: number }>(
      'SELECT w.status AS s, count(*)::int AS n FROM webhook_events w JOIN live_comments lc ON lc.webhook_event_id = w.id WHERE lc.livestream_id = $1 GROUP BY w.status',
      [live],
    );
    const chain = await h.app.get(TransactionRunner).inTenant({ tenantId: world.a.id }, (t) => h.app.get(AuditLog).verifyCurrentTenant(t));
    const summary = {
      events: EVENTS,
      killedConnections: killed,
      transientErrors: errors,
      outcomes,
      orderedComments: ordered.rows[0]!.n,
      orderItems: items.rows[0]!.n,
      stockLeft: stock,
      auditChain: chain.ok,
    };
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Recovery test (Phase 10.3)\n\n\`\`\`json\n${JSON.stringify(summary, null, 2)}\n\`\`\`\n`);

    expect(killed, 'the chaos really killed connections').toBeGreaterThan(0);
    expect(errors, 'and work really failed mid-way').toBeGreaterThan(0);
    expect(outcomes.processed, 'every event processed in the end').toBe(EVENTS);
    expect(ordered.rows[0]!.n, 'one order line per comment').toBe(EVENTS);
    expect(items.rows[0]!.n, 'no duplicate or orphan line from a rolled-back attempt').toBe(EVENTS);
    expect(stock, 'stock = initial − every reserved unit, nothing lost or double-counted').toBe(STOCK - ordered.rows[0]!.q);
    expect(Object.fromEntries(events.rows.map((r) => [r.s, r.n]))).toEqual({ processed: EVENTS });
    expect(chain.ok, 'the audit chain verifies after the chaos').toBe(true);
  });

  it('FAIL-02 every idle connection dropped by the server: the process survives and the next requests succeed', async () => {
    expect((await h.http().get('/subscription').set(bearer(owner))).status).toBe(200); // warm the pool
    expect(await terminateApp()).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 300)); // idle clients receive the termination and are discarded
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await h.http().get('/subscription').set(bearer(owner))).status);
    expect(statuses).toEqual(Array.from({ length: 10 }, () => 200));
  });
});
