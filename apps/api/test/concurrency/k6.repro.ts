import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConsolidateLivestream } from '../../src/modules/live/application/consolidation';
import { ImportComments, ResolveReviewItem } from '../../src/modules/live/application/use-cases';
import { ImportBankStatement } from '../../src/modules/payments/application/reconciliation';
import { orderRef } from '../../src/modules/payments/domain/vietqr';
import { assertTargetDatabase, auditChain, authFor, measure, read, report, runCycle, runTag, stock, taggedHarness, whenMeasured, type Measured } from '../support/concurrency';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld } from '../support/world';

/** K6b (CONS-1e), K6c (REC-1b), K6d (REC-1c): R and I only, on today's code. Each scenario has its own tenant. */
describe('K6 deadlock reproduction (R) and invariants (I)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let t1: Harness;
  let t2: Harness;
  const tag = runTag('k6');

  beforeAll(async () => {
    admin = adminPool();
    report('K6', { database: await assertTargetDatabase(admin), tag });
    h = await createHarness();
    t1 = await taggedHarness(`${tag}-T1`);
    t2 = await taggedHarness(`${tag}-T2`);
  });
  afterAll(async () => {
    await t2?.close();
    await t1?.close();
    await h?.close();
    await admin?.end();
  });

  const tenant = async (label: string) => {
    const world = await createWorld(admin, label);
    const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const shopAdmin = (await login(h, world.a.admin, world.a.slug)).accessToken;
    const accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `TEST-${randomUUID().slice(0, 8)}`, displayName: 'TEST page' })).body as { id: string }).id;
    return { world, owner, staff, shopAdmin, accountId, ownerAuth: await authFor(admin, world.a.id, world.a.owner) };
  };
  type T = Awaited<ReturnType<typeof tenant>>;
  const product = async (t: T, qty: number) => {
    const sku = `TEST-K6-${randomUUID().slice(0, 6)}`;
    const b = (await h.http().post('/products').set(bearer(t.owner)).send({ name: sku, variants: [{ sku, price: '100000', sellableQty: qty }] })).body as { id: string; variants: { id: string }[] };
    return { productId: b.id, variantId: b.variants[0]!.id };
  };
  const liveWith = async (t: T, code: string, productId: string) => {
    const live = ((await h.http().post('/livestreams').set(bearer(t.owner)).send({ socialAccountId: t.accountId, title: `TEST ${randomUUID().slice(0, 6)}` })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(t.owner)).send({ liveCode: code, productId });
    await h.http().post(`/livestreams/${live}/start`).set(bearer(t.owner));
    return live;
  };
  const importNow = async (t: T, live: string, cs: { platformCommentId: string; authorPlatformId: string; authorName: string; text: string; platformCreatedAt: Date }[]) => {
    const r = await h.http().post(`/livestreams/${live}/comments/import`).set(bearer(t.owner)).set('Idempotency-Key', randomUUID()).send({ comments: cs.map((c) => ({ ...c, platformCreatedAt: c.platformCreatedAt.toISOString() })) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const enableAutoVerify = async (t: T) => {
    const pv = await h.http().post('/policies/reconciliation/versions').set(bearer(t.shopAdmin)).send({ value: { autoMatchExactReference: true, autoVerifyExactMatch: true }, reason: 'TEST K6' });
    expect(pv.status, JSON.stringify(pv.body)).toBe(201);
    expect((await h.http().post(`/policy-versions/${(pv.body as { id: string }).id}/approve`).set(bearer(t.owner))).status).toBeLessThan(300);
  };

  type Stock = Measured<{ sellable: number; reserved: number }>;
  const conserved = (before: Stock, after: Stock): Measured<boolean> =>
    before.measured && after.measured
      ? { measured: true, value: before.value.sellable + before.value.reserved === after.value.sellable + after.value.reserved && after.value.sellable >= 0 }
      : { measured: false, error: { message: 'stock before or after was not measured' } };

  it('K6b CONS-1e: comment import holds the livestream and waits for comment C; review resolution holds C and waits for the livestream', async () => {
    const t = await tenant('k6b');
    const p = await product(t, 20);
    const live = await liveWith(t, 'K61', p.productId);
    const at = Date.now() - 600_000;
    const d = { platformCommentId: `TEST-D-${randomUUID()}`, authorPlatformId: `TEST-d-${randomUUID().slice(0, 6)}`, authorName: 'TEST d', text: 'K61', platformCreatedAt: new Date(at) };
    const c = { platformCommentId: `TEST-C-${randomUUID()}`, authorPlatformId: `TEST-c-${randomUUID().slice(0, 6)}`, authorName: 'TEST c', text: 'K61 x50', platformCreatedAt: new Date(at + 1000) };
    await importNow(t, live, [d]);
    await importNow(t, live, [c]);
    const rows = (await admin.query<{ id: string; platform_comment_id: string; parse_status: string }>('SELECT id, platform_comment_id, parse_status FROM live_comments WHERE platform_comment_id = ANY($1)', [[d.platformCommentId, c.platformCommentId]])).rows;
    const dId = rows.find((r) => r.platform_comment_id === d.platformCommentId)!.id;
    const cRow = rows.find((r) => r.platform_comment_id === c.platformCommentId)!;
    expect(cRow.parse_status).toBe('NEEDS_REVIEW');
    const reviewId = (await admin.query<{ id: string }>("SELECT id FROM review_queue_items WHERE comment_id = $1 AND status = 'OPEN' AND kind = 'COMMENT_PARSE'", [cRow.id])).rows[0]!.id;
    const orderIds = (await admin.query<{ id: string }>('SELECT id FROM orders WHERE tenant_id = $1 AND livestream_id = $2 ORDER BY id', [t.world.a.id, live])).rows.map((o) => o.id);
    const state = async (label: string) => ({
      audit: await auditChain(admin, t.world.a.id),
      stock: await measure(label, () => stock(admin, t.world.a.id, p.variantId)),
      items: await measure('Q-ITEMS', () => read.items(admin, t.world.a.id, orderIds)), // the orders of the live
      comments: await measure('Q-COMMENTS', () => read.comments(admin, t.world.a.id, [d.platformCommentId, c.platformCommentId])),
      review: await measure('Q-REVIEW', () => read.review(admin, t.world.a.id, cRow.id)), // T2 marker, with the line of C
      // T2 marker and invariant: the order line of C. T1 writes no row, so it has no marker.
      linesOfC: await measure('lines of C', () => read.count(admin, 'SELECT count(*) AS n FROM order_items WHERE tenant_id = $1 AND source_comment_id = $2', [t.world.a.id, cRow.id])),
    });
    const before = await state('I-STOCK before');
    const r = await runCycle(admin, tag, {
      tenantId: t.world.a.id,
      lock: async (s) => {
        expect((await s.query('SELECT id FROM live_comments WHERE id = $1 FOR UPDATE', [dId])).rowCount).toBe(1);
      },
      first: { name: 'T1', run: () => t1.app.get(ImportComments).execute(t.ownerAuth, live, [d, c]) },
      second: { name: 'T2', run: () => t2.app.get(ResolveReviewItem).execute(t.ownerAuth, reviewId, { action: 'CREATE_ITEM', variantId: p.variantId, quantity: 1 }) },
    });
    const after = await state('I-STOCK after');
    const stockConserved = conserved(before.stock, after.stock);
    report('K6b', { ...r, ids: { commentD: dId, commentC: cRow.id, reviewId, variantId: p.variantId, orders: orderIds }, markers: { T1: null, T2: 'linesOfC and review' }, before, after, stockConserved });
    whenMeasured(after.audit, (a) => expect(a.ok).toBe(true));
    whenMeasured(stockConserved, (ok) => expect(ok).toBe(true));
    whenMeasured(after.linesOfC, (n) => expect(n).toBeLessThanOrEqual(1));
  }, 120_000);

  it('K6c REC-1b: the import holds KEY SHARE on order hi and (after S rolls back) needs order lo; consolidation holds lo and waits for hi', async () => {
    const t = await tenant('k6c'); // default reconciliation policy: no automatic verification
    const p = await product(t, 1);
    const live = await liveWith(t, 'K62', p.productId);
    const t0 = Date.now() - 600_000;
    const late = `TEST-late-${randomUUID().slice(0, 6)}`;
    const early = `TEST-early-${randomUUID().slice(0, 6)}`;
    await importNow(t, live, [{ platformCommentId: `TEST-L-${randomUUID()}`, authorPlatformId: late, authorName: late, text: 'K62', platformCreatedAt: new Date(t0 + 30_000) }]);
    await importNow(t, live, [{ platformCommentId: `TEST-E-${randomUUID()}`, authorPlatformId: early, authorName: early, text: 'K62', platformCreatedAt: new Date(t0) }]);
    expect((await h.http().post(`/livestreams/${live}/end`).set(bearer(t.owner))).status).toBeLessThan(300);
    const orders = (await admin.query<{ id: string; status: string }>("SELECT o.id, oi.status FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.livestream_id = $1 ORDER BY o.id", [live])).rows;
    expect(orders.map((o) => o.status).sort()).toEqual(['ACTIVE', 'WAITLISTED']); // consolidation will change both orders
    const lo = orders[0]!.id;
    const hi = orders[1]!.id;
    const sfx = randomUUID().slice(0, 8);
    const now = new Date().toISOString();
    const content = ['date,amount,description,reference', `${now},51001,LSC ${orderRef(hi)},TEST-HI-${sfx}`, `${now},52002,LSC ${orderRef(lo)},TEST-LO-${sfx}`].join('\n');
    const file = `TEST-k6c-${sfx}.csv`;
    const state = async (label: string) => ({
      audit: await auditChain(admin, t.world.a.id),
      stock: await measure(label, () => stock(admin, t.world.a.id, p.variantId)),
      orders: await measure('Q-ORDER', () => read.orders(admin, t.world.a.id, [lo, hi])),
      items: await measure('Q-ITEMS', () => read.items(admin, t.world.a.id, [lo, hi])),
      payments: await measure('Q-PAY', () => read.payments(admin, t.world.a.id, [lo, hi])),
      recon: await measure('Q-RECON', () => read.recon(admin, t.world.a.id, [file])), // T1 marker
      consolidations: await measure('Q-CONS', () => read.consolidations(admin, t.world.a.id, live)), // T2 marker: a MANUAL run
      sRows: await measure('rows of S', () => read.count(admin, "SELECT count(*) AS n FROM reconciliation_runs WHERE tenant_id = $1 AND filename = 'TEST-S.csv'", [t.world.a.id])),
    });
    const before = await state('I-STOCK before');
    const r = await runCycle(admin, tag, {
      tenantId: t.world.a.id,
      lock: async (s) => {
        const run = await s.query<{ id: string }>(
          "INSERT INTO reconciliation_runs (tenant_id, source, format, filename, file_sha256, line_count, credit_count, proposed_count, duplicate_count, uploaded_by) VALUES ($1, 'BANK_STATEMENT', 'GENERIC_CSV', 'TEST-S.csv', $2, 1, 1, 0, 0, $3) RETURNING id",
          [t.world.a.id, randomBytes(32).toString('hex'), t.world.a.owner.id],
        );
        await s.query("INSERT INTO reconciliation_items (tenant_id, run_id, line_no, line_key, amount, occurred_at, description, status) VALUES ($1, $2, 1, $3, 1000, now(), 'TEST S uncommitted', 'UNMATCHED')", [
          t.world.a.id,
          run.rows[0]!.id,
          `ref:TEST-LO-${sfx}`,
        ]);
      },
      first: { name: 'T1', run: () => t1.app.get(ImportBankStatement).execute(t.ownerAuth, { format: 'GENERIC_CSV', filename: file, content }) },
      second: { name: 'T2', run: () => t2.app.get(ConsolidateLivestream).execute({ tenantId: t.world.a.id, userId: null }, live, 'MANUAL') },
    });
    const after = await state('I-STOCK after');
    const stockConserved = conserved(before.stock, after.stock);
    report('K6c', { ...r, ids: { lo, hi, livestream: live, file }, markers: { T1: 'recon', T2: 'consolidations: a MANUAL run' }, before, after, stockConserved });
    whenMeasured(after.audit, (a) => expect(a.ok).toBe(true));
    whenMeasured(stockConserved, (ok) => expect(ok).toBe(true));
    whenMeasured(after.sRows, (n) => expect(n).toBe(0)); // S rolled back, never committed
  }, 120_000);

  it('K6d REC-1c: import 1 holds audit and waits on the uncommitted line_key Y of import 2; import 2 holds Y and waits for audit', async () => {
    const t = await tenant('k6d');
    await enableAutoVerify(t);
    const w = await product(t, 20);
    const customerId = ((await h.http().post('/customers').set(bearer(t.owner)).send({ displayName: 'TEST K6d' })).body as { id: string }).id;
    const mk = async () => ((await h.http().post('/orders').set(bearer(t.owner)).set('Idempotency-Key', randomUUID()).send({ customerId, items: [{ variantId: w.variantId, quantity: 1 }] })).body as { id: string }).id;
    const op = await mk();
    const oq = await mk();
    const pay = async (orderId: string, amount: string) => {
      const r = await h.http().post(`/orders/${orderId}/payments`).set(bearer(t.staff)).set('Idempotency-Key', randomUUID()).send({ amount, method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return (r.body as { transaction: { id: string } }).transaction.id;
    };
    const paymentP = await pay(op, '61001');
    const paymentQ = await pay(oq, '62002');
    const sfx = randomUUID().slice(0, 8);
    const now = new Date().toISOString();
    const lineY = `${now},63003,TEST no order reference,TEST-Y-${sfx}`;
    const file1 = ['date,amount,description,reference', `${now},61001,LSC ${orderRef(op)},TEST-P-${sfx}`, lineY].join('\n');
    const file2 = ['date,amount,description,reference', lineY, `${now},62002,LSC ${orderRef(oq)},TEST-Q-${sfx}`].join('\n');
    const files = [`TEST-k6d-1-${sfx}.csv`, `TEST-k6d-2-${sfx}.csv`];
    const state = async () => ({
      audit: await auditChain(admin, t.world.a.id),
      payments: await measure('Q-PAY', () => read.payments(admin, t.world.a.id, [op, oq])),
      recon: await measure('Q-RECON', () => read.recon(admin, t.world.a.id, files)), // markers: the run of each file
      lineY: await measure('line Y', () => read.count(admin, 'SELECT count(*) AS n FROM reconciliation_items WHERE tenant_id = $1 AND line_key = $2', [t.world.a.id, `ref:TEST-Y-${sfx}`])),
    });
    const before = await state();
    const r = await runCycle(admin, tag, {
      tenantId: t.world.a.id,
      lock: async (s) => {
        expect((await s.query('SELECT id FROM payment_transactions WHERE id = $1 FOR UPDATE', [paymentQ])).rowCount).toBe(1);
      },
      first: { name: 'T2', run: () => t2.app.get(ImportBankStatement).execute(t.ownerAuth, { format: 'GENERIC_CSV', filename: files[1]!, content: file2 }) },
      second: { name: 'T1', run: () => t1.app.get(ImportBankStatement).execute(t.ownerAuth, { format: 'GENERIC_CSV', filename: files[0]!, content: file1 }) },
    });
    const after = await state();
    report('K6d', { ...r, ids: { paymentP, paymentQ, orderP: op, orderQ: oq, files }, markers: { T1: 'recon: files[0]', T2: 'recon: files[1]' }, before, after });
    whenMeasured(after.audit, (a) => expect(a.ok).toBe(true));
    whenMeasured(after.lineY, (n) => expect(n).toBeLessThanOrEqual(1));
  }, 120_000);
});
