import { randomUUID } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OpenApprovalRequest } from '../../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../../src/modules/exports/application/files';
import { SnapshotBuilder } from '../../src/modules/exports/application/snapshot-builder';
import { CreateBatchForRun, MarkStaleVersions } from '../../src/modules/exports/application/versions';
import type { FrozenItem } from '../../src/modules/exports/domain/snapshot';
import { signSimulatedWebhook } from '../../src/modules/integrations/infrastructure/adapters/facebook-page-sim/webhook-source';
import { ConsolidateLivestream } from '../../src/modules/live/application/consolidation';
import { ProcessWebhookEvent } from '../../src/modules/live/application/use-cases';
import { CustomerRepository } from '../../src/modules/customers/application/ports';
import { CustomerPii } from '../../src/modules/customers/application/use-cases';
import { orderRef } from '../../src/modules/payments/domain/vietqr';
import { PiiCipher } from '../../src/shared/application/pii';
import { TransactionRunner } from '../../src/shared/application/transaction';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld, type World } from '../support/world';

/**
 * NFR-2 / NFR-3 load tests (Phase 10.2). They run in their own CI job on a shared GitHub runner, so the
 * numbers are a regression baseline, not production capacity: the API, the "worker" and the load generator
 * share one Node process and one PostgreSQL. The figures go to the job summary with the machine size.
 */
const RATE = Number(process.env.LOAD_RATE ?? 50); // comments per second (NFR-2)
const SECONDS = Number(process.env.LOAD_SECONDS ?? 60);
const ORDERING_SHARE = 0.75;
const WORKERS = 4; // the worker's event-queue concurrency
const results: Record<string, unknown> = { machine: { cpus: cpus().length, model: cpus()[0]?.model, memGb: Math.round(totalmem() / 2 ** 30) }, rate: RATE, seconds: SECONDS };

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] ?? 0;
};

describe('load: NFR-2 comment ingestion, NFR-3 Excel files and bank statements', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let liveId: string;

  /** NFR-3 needs shippable orders: the ordering authors are known customers with a default address (one
   *  transaction through the repository; not timed). Their comments then land in orders with an address. */
  const seedCustomers = async (n: number) => {
    const repo = h.app.get(CustomerRepository);
    const pii = h.app.get(CustomerPii);
    const cipher = h.app.get(PiiCipher);
    const tenantId = world.a.id;
    await h.app.get(TransactionRunner).inTenant({ tenantId }, async (t) => {
      for (let i = 0; i < n; i++) {
        if (i % 4 === 3) continue; // chit-chat authors stay unknown
        const name = `Khách ${i}`;
        const id = await repo.createCustomer(t, { tenantId, displayName: name, phone: null, note: null, createdBy: null });
        await repo.linkIdentity(t, { tenantId, customerId: id, platform: 'FACEBOOK_PAGE', platformUserId: `psid-${i}`, displayName: name });
        await repo.addAddress(t, {
          tenantId,
          customerId: id,
          recipientName: name,
          phone: pii.sealPhone(tenantId, 'address.phone', '0912345678'),
          provinceCode: '01',
          districtCode: null,
          wardCode: '00004',
          lineEnc: cipher.seal(tenantId, 'address.line', `${i} Hàng Bài`),
          isDefault: true,
        });
      }
    });
  };

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'load');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    const summary = `### Load test (Phase 10.2)\n\n\`\`\`json\n${JSON.stringify(results, null, 2)}\n\`\`\`\n`;
    writeFileSync('load-results.json', JSON.stringify(results, null, 2));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
    await h?.close();
    await admin?.end();
  });

  it(`LOAD-01 NFR-2: ${RATE} comments/s for ${SECONDS} s through signed webhooks — p95 < 300 ms, nothing lost, processing keeps up`, async () => {
    const secret = `load-secret-${randomUUID()}`;
    const pageId = `page-${randomUUID().slice(0, 8)}`;
    const acc = (
      await h
        .http()
        .post('/social-accounts')
        .set(bearer(owner))
        .send({ platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Load page', simulated: true, webhookSecret: secret })
    ).body as { id: string };
    const platformLiveId = `live-${randomUUID().slice(0, 8)}`;
    const product = (
      await h
        .http()
        .post('/products')
        .set(bearer(owner))
        .send({ name: 'Áo tải', variants: [{ sku: `LD-${randomUUID().slice(0, 6)}`, price: '150000', sellableQty: 100_000 }] })
    ).body as { id: string };
    liveId = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: acc.id, title: 'Load live', platformLiveId })).body as { id: string }).id;
    await h.http().post(`/livestreams/${liveId}/items`).set(bearer(owner)).send({ liveCode: 'A12', productId: product.id });
    await h.http().post(`/livestreams/${liveId}/start`).set(bearer(owner));

    const total = RATE * SECONDS;
    await seedCustomers(total);
    const latencies: number[] = [];
    const statuses: Record<string, number> = {};
    const queue: string[] = [];
    let ingestDone = false;
    const processed: { at: number; outcome: string }[] = [];
    const processor = h.app.get(ProcessWebhookEvent);
    const worker = async () => {
      for (;;) {
        const id = queue.shift();
        if (id) {
          const outcome = await processor.execute(world.a.id, id);
          processed.push({ at: performance.now(), outcome });
        } else if (ingestDone) return;
        else await new Promise((r) => setTimeout(r, 5));
      }
    };
    const workers = Array.from({ length: WORKERS }, () => worker());

    const send = async (i: number) => {
      const ordering = i % 4 !== 3; // 75 % orders, 25 % chit-chat
      const raw = JSON.stringify({
        eventId: randomUUID(),
        pageId,
        sentAt: new Date().toISOString(),
        type: 'live_comment',
        data: {
          liveId: platformLiveId,
          commentId: `c-${i}-${randomUUID()}`,
          authorId: `psid-${i}`,
          authorName: `Khách ${i}`,
          text: ordering ? `A12 x${1 + (i % 3)}` : 'đẹp quá shop ơi',
          createdAt: new Date().toISOString(),
        },
      });
      const t0 = performance.now();
      const r = await h.http().post('/webhooks/facebook_page_sim').set('Content-Type', 'application/json').set('X-Sim-Signature-256', signSimulatedWebhook(raw, secret)).send(raw);
      latencies.push(performance.now() - t0);
      const key = `${r.status}:${(r.body as { status?: string }).status ?? r.body?.code ?? ''}`;
      statuses[key] = (statuses[key] ?? 0) + 1;
      if (r.status === 200 && r.body.status === 'accepted') queue.push(r.body.id as string);
    };

    // Open loop: one request every 1000/RATE ms whatever the answers do (a slow server cannot slow the load down).
    const started = performance.now();
    const inflight: Promise<void>[] = [];
    for (let i = 0; i < total; i++) {
      const due = started + (i * 1000) / RATE;
      const wait = due - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      inflight.push(send(i));
    }
    await Promise.all(inflight);
    const ingestEnd = performance.now();
    ingestDone = true;
    await Promise.all(workers);
    const drained = performance.now();

    const outcomes = processed.reduce<Record<string, number>>((m, p) => ({ ...m, [p.outcome]: (m[p.outcome] ?? 0) + 1 }), {});
    const stored = await admin.query<{ s: string; n: number }>('SELECT parse_status AS s, count(*)::int AS n FROM live_comments WHERE livestream_id = $1 GROUP BY parse_status', [
      liveId,
    ]);
    const byStatus = Object.fromEntries(stored.rows.map((r) => [r.s, r.n]));
    Object.assign(results, {
      load01: {
        sent: total,
        achievedRatePerS: +(total / ((ingestEnd - started) / 1000)).toFixed(1),
        latencyMs: { p50: +pct(latencies, 50).toFixed(1), p95: +pct(latencies, 95).toFixed(1), p99: +pct(latencies, 99).toFixed(1), max: +Math.max(...latencies).toFixed(1) },
        statuses,
        processedOutcomes: outcomes,
        processingRatePerS: +(processed.length / ((drained - started) / 1000)).toFixed(1),
        backlogDrainSeconds: +((drained - ingestEnd) / 1000).toFixed(1),
        commentsByParseStatus: byStatus,
      },
    });

    expect(statuses, 'every webhook accepted (no 429, no 5xx)').toEqual({ '200:accepted': total });
    expect(pct(latencies, 95), 'p95 webhook latency').toBeLessThan(300);
    expect(outcomes).toEqual({ processed: total });
    expect(
      Object.values(byStatus).reduce((a, b) => a + b, 0),
      'zero loss: every comment stored',
    ).toBe(total);
    expect(byStatus.PENDING ?? 0, 'every comment processed').toBe(0);
    expect(byStatus.ORDERED, 'every ordering comment became an order line').toBe(Math.ceil(total * ORDERING_SHARE));
    expect((drained - ingestEnd) / 1000, 'the backlog drains within 30 s of the last comment').toBeLessThan(30);
  });

  it('LOAD-02 NFR-3: File A and File B for 2,000+ orders in < 60 s', async () => {
    const actor = { tenantId: world.a.id, userId: null };
    await h.http().post(`/livestreams/${liveId}/end`).set(bearer(owner));
    const t0 = performance.now();
    const run = await h.app.get(ConsolidateLivestream).execute(actor, liveId, 'LIVESTREAM_ENDED');
    const { batch } = await h.app.get(CreateBatchForRun).execute(actor, { runId: run.id, livestreamId: liveId });
    const t1 = performance.now();
    const files = await h.app.get(GenerateExportFiles).execute(actor, batch.currentVersionId!);
    const t2 = performance.now();
    const orders = (await admin.query<{ n: number }>('SELECT order_count AS n FROM order_export_versions WHERE id = $1', [batch.currentVersionId])).rows[0]!.n;
    const sizes = await admin.query<{ kind: string; bytes: number }>(
      'SELECT f.kind, s.byte_size AS bytes FROM export_files f JOIN stored_files s ON s.tenant_id = f.tenant_id AND s.storage_key = f.storage_key WHERE f.version_id = $1',
      [batch.currentVersionId],
    );
    Object.assign(results, {
      load02: { orders, consolidateAndVersionSeconds: +((t1 - t0) / 1000).toFixed(1), filesSeconds: +((t2 - t1) / 1000).toFixed(1), files: sizes.rows, generated: files },
    });
    expect(orders).toBeGreaterThanOrEqual(2000);
    expect(sizes.rows.length).toBeGreaterThanOrEqual(2); // File A and at least one File B
    const rows = Object.fromEntries(files.files.map((f) => [f.kind, f.rowCount]));
    expect(rows.SHOP_SUMMARY, 'File A rows').toBeGreaterThanOrEqual(2000);
    expect(rows.CARRIER_IMPORT, 'File B rows (shippable orders)').toBeGreaterThanOrEqual(2000);
    expect((t2 - t1) / 1000, 'File A/B generation time').toBeLessThan(60);
  });

  it('LOAD-03 an order or payment event re-checks the unchanged version of 2,000+ orders in < 3 s', async () => {
    // The worker does this for every such event while it holds the batch. A bank statement import sends one per payment.
    const orderId = (await admin.query<{ id: string }>('SELECT id FROM orders WHERE livestream_id = $1 ORDER BY id LIMIT 1', [liveId])).rows[0]!.id;
    const rebuild = vi.spyOn(h.app.get(SnapshotBuilder), 'build');
    const t0 = performance.now();
    const outcome = await h.app.get(MarkStaleVersions).execute({ tenantId: world.a.id, userId: null }, { orderId }, 'load test');
    const seconds = (performance.now() - t0) / 1000;
    const rebuilt = await Promise.all(rebuild.mock.results.map((r) => r.value as Promise<FrozenItem[]>));
    rebuild.mockRestore();
    Object.assign(results, { load03: { orders: rebuilt[0]?.length, recheckSeconds: +seconds.toFixed(2) } });
    expect(rebuilt, 'one rebuild').toHaveLength(1);
    expect(rebuilt[0]!.length, 'of the whole livestream').toBeGreaterThanOrEqual(2000);
    expect(outcome, 'nothing changed: the version stays').toEqual({ stale: 0, regenerated: 0 });
    expect(seconds, 'one re-check').toBeLessThan(3);
  });

  it('LOAD-05 a decision approves a version of 2,000+ orders and confirms them in < 5 s', async () => {
    const version = (
      await admin.query<{ id: string; hash: string }>('SELECT v.id, v.content_hash AS hash FROM order_export_batches b JOIN order_export_versions v ON v.id = b.current_version_id WHERE b.livestream_id = $1', [liveId])
    ).rows[0]!;
    await h.app.get(OpenApprovalRequest).execute({ tenantId: world.a.id, userId: null }, version.id);
    const t0 = performance.now();
    const decided = await h
      .http()
      .post(`/export-versions/${version.id}/approval-decisions`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ decision: 'APPROVE_ALL', contentHashSeen: version.hash });
    const seconds = (performance.now() - t0) / 1000;
    expect(decided.status, JSON.stringify(decided.body).slice(0, 300)).toBe(201);
    const approved = (decided.body as { items: { outcome: string }[] }).items.filter((i) => i.outcome === 'APPROVED').length;
    const confirmed = (await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE livestream_id = $1 AND status = 'CONFIRMED'", [liveId])).rows[0]!.n;
    Object.assign(results, { load05: { approved, confirmed, decisionSeconds: +seconds.toFixed(2) } });
    expect(approved).toBeGreaterThanOrEqual(2000);
    expect(confirmed).toBe(approved);
    expect(seconds, 'one decision').toBeLessThan(5);
  });

  it('LOAD-04 a bank statement of 10,000 lines in a shop of 20,000 orders: < 15 s when the lines name orders, < 5 s when they do not', async () => {
    const LINES = 10_000;
    const shop = world.b;
    await admin.query("INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) SELECT $1, $2, id FROM roles WHERE tenant_id = $1 AND code = 'finance_reviewer'", [shop.id, shop.staff.membershipId]);
    const importer = (await login(h, shop.staff, shop.slug)).accessToken;
    const orders = await admin.query<{ id: string }>(
      `WITH p AS (SELECT c.id AS customer, v.id AS variant FROM customers c, product_variants v WHERE c.tenant_id = $1 AND v.tenant_id = $1 LIMIT 1),
            o AS (INSERT INTO orders (tenant_id, customer_id, source) SELECT $1, customer, 'MANUAL' FROM p, generate_series(1, 20000) RETURNING id),
            i AS (INSERT INTO order_items (tenant_id, order_id, variant_id, sku, product_name, quantity, unit_price) SELECT $1, o.id, variant, 'AO', 'Áo', 1, 150000 FROM o, p)
       SELECT id FROM o`,
      [shop.id],
    );
    // Payments recorded by hand so far, and the statistics of that time: the first large statement of a shop.
    await admin.query(
      `INSERT INTO payment_transactions (tenant_id, order_id, customer_id, amount, method, type, purpose, occurred_at, evidence_ref, recorded_by)
       SELECT tenant_id, id, customer_id, 70000, 'BANK_TRANSFER', 'PAYMENT', 'DEPOSIT', now(), 'by hand', $2 FROM orders WHERE tenant_id = $1 LIMIT 300`,
      [shop.id, shop.admin.id],
    );
    await admin.query('ANALYZE orders, payment_transactions, reconciliation_items');
    const load04: Record<string, unknown> = { orders: orders.rows.length };
    Object.assign(results, { load04 });
    const at = new Date().toISOString();
    const statement = async (kind: string, lines: string[]) => {
      const t0 = performance.now();
      const res = await h
        .http()
        .post('/reconciliation/statements')
        .set(bearer(importer))
        .set('Idempotency-Key', randomUUID())
        .send({ format: 'GENERIC_CSV', filename: 'sao-ke.csv', content: ['date,amount,description,reference', ...lines].join('\n') });
      const seconds = +((performance.now() - t0) / 1000).toFixed(2);
      expect(res.status, JSON.stringify(res.body).slice(0, 500)).toBe(201);
      load04[kind] = { lines: lines.length, seconds };
      return { seconds, proposed: (res.body as { run: { proposedCount: number } }).run.proposedCount };
    };
    const naming = (from: number, n: number, key: string) => orders.rows.slice(from, from + n).map((o, i) => `${at},50000,CK LSC ${orderRef(o.id)} CAM ON,${key}${i}`);

    // No order has an open payment, so every line records one.
    const named = await statement('namingOrders', naming(0, LINES, 'N'));
    // The same amount, and all those payments belong to the lines of the first statement.
    const unnamed = await statement('withoutReference', Array.from({ length: LINES }, (_, i) => `${at},50000,CHUYEN TIEN,U${i}`));
    // With the policy each verified line still takes its own few statements (the audit chain is written one by one): recorded, not limited.
    const [admins, owners] = [await login(h, shop.admin, shop.slug), await login(h, shop.owner, shop.slug)];
    const policy = await h.http().post('/policies/reconciliation/versions').set(bearer(admins.accessToken)).send({ value: { autoMatchExactReference: true, autoVerifyExactMatch: true }, reason: 'Load test' });
    expect((await h.http().post(`/policy-versions/${(policy.body as { id: string }).id}/approve`).set(bearer(owners.accessToken))).status).toBe(200);
    const verified = await statement('autoVerified', naming(LINES, 1000, 'V'));

    expect([named.proposed, unnamed.proposed, verified.proposed]).toEqual([LINES, 0, 1000]);
    expect(named.seconds, 'lines that name orders').toBeLessThan(15);
    expect(unnamed.seconds, 'lines without a reference').toBeLessThan(5);
  });
});
