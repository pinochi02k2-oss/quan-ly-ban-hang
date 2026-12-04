import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ImportComments } from '../../src/modules/live/application/use-cases';
import { AddOrderItem, UpdateOrder } from '../../src/modules/orders/application/use-cases';
import { ImportBankStatement } from '../../src/modules/payments/application/reconciliation';
import { RecordPayment } from '../../src/modules/payments/application/use-cases';
import { orderRef } from '../../src/modules/payments/domain/vietqr';
import type { AuthContext } from '../../src/shared/domain/auth-context';
import { Money } from '../../src/shared/domain/money';
import { assertTargetDatabase, auditChain, authFor, measure, read, report, runCycle, runTag, stock, taggedHarness, whenMeasured, type CycleResult, type Measured, type Session } from '../support/concurrency';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld, type World } from '../support/world';

/** K4a–K4d (CONS-1a, CONS-1b, CONS-1c, REC-1a): R and I only, on today's code. One tenant for everything. */
describe('K4 deadlock reproduction (R) and invariants (I)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let t1: Harness;
  let t2: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let shopAdmin: string;
  let ownerAuth: AuthContext;
  let staffAuth: AuthContext;
  let accountId: string;
  const tag = runTag('k4');

  beforeAll(async () => {
    admin = adminPool();
    report('K4', { database: await assertTargetDatabase(admin), tag });
    world = await createWorld(admin, 'k4');
    h = await createHarness();
    t1 = await taggedHarness(`${tag}-T1`);
    t2 = await taggedHarness(`${tag}-T2`);
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    shopAdmin = (await login(h, world.a.admin, world.a.slug)).accessToken;
    ownerAuth = await authFor(admin, world.a.id, world.a.owner);
    staffAuth = await authFor(admin, world.a.id, world.a.staff);
    accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `TEST-${randomUUID().slice(0, 8)}`, displayName: 'TEST page' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await t2?.close();
    await t1?.close();
    await h?.close();
    await admin?.end();
  });

  const product = async (label: string) => {
    const sku = `TEST-${label}-${randomUUID().slice(0, 6)}`;
    const r = await h.http().post('/products').set(bearer(owner)).send({ name: sku, variants: [{ sku, price: '100000', sellableQty: 20 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const b = r.body as { id: string; variants: { id: string }[] };
    return { productId: b.id, variantId: b.variants[0]!.id };
  };
  const liveWith = async (items: { code: string; productId: string }[]) => {
    const live = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: accountId, title: `TEST ${randomUUID().slice(0, 6)}` })).body as { id: string }).id;
    for (const i of items) expect((await h.http().post(`/livestreams/${live}/items`).set(bearer(owner)).send({ liveCode: i.code, productId: i.productId })).status).toBe(201);
    await h.http().post(`/livestreams/${live}/start`).set(bearer(owner));
    return live;
  };
  let clock = Date.now() - 3_600_000;
  const comment = (author: string, text: string) => ({ platformCommentId: `TEST-${randomUUID()}`, authorPlatformId: author, authorName: author, text, platformCreatedAt: new Date((clock += 1000)) });
  const importNow = async (live: string, cs: ReturnType<typeof comment>[]) => {
    const r = await h.http().post(`/livestreams/${live}/comments/import`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ comments: cs.map((c) => ({ ...c, platformCreatedAt: c.platformCreatedAt.toISOString() })) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const draftOf = async (live: string, author: string) =>
    (await admin.query<{ id: string }>("SELECT id FROM orders WHERE livestream_id = $1 AND source = 'COMMENT' AND source_ref = 'live:' || $1 || ':' || (SELECT customer_id FROM customer_identities WHERE platform_user_id = $2)", [live, author])).rows[0]!.id;
  const version = async (orderId: string) => ((await h.http().get(`/orders/${orderId}`).set(bearer(owner))).body as { version: number }).version;
  const lockSummary = (orderId: string) => async (s: Session) => {
    const r = await s.query('SELECT order_id FROM order_payment_summaries WHERE order_id = $1 FOR UPDATE', [orderId]);
    expect(r.rowCount).toBe(1);
  };
  const stockOf = (label: string, variantId: string) => measure(label, () => stock(admin, world.a.id, variantId));
  const comments = (cs: { platformCommentId: string }[]) => measure('Q-COMMENTS', () => read.comments(admin, world.a.id, cs.map((c) => c.platformCommentId)));
  const itemsPerComment = (cs: { platformCommentId: string }[]) => measure('itemsPerComment', () => read.itemsPerComment(admin, world.a.id, cs.map((c) => c.platformCommentId)));
  const items = (orderIds: string[]) => measure('Q-ITEMS', () => read.items(admin, world.a.id, orderIds));
  const orders = (orderIds: string[]) => measure('Q-ORDER', () => read.orders(admin, world.a.id, orderIds));
  const audit = () => auditChain(admin, world.a.id);
  type Stock = Measured<{ sellable: number; reserved: number }>;
  const conserved = (before: Stock, after: Stock): Measured<boolean> =>
    before.measured && after.measured
      ? { measured: true, value: before.value.sellable + before.value.reserved === after.value.sellable + after.value.reserved && after.value.sellable >= 0 }
      : { measured: false, error: { message: 'stock before or after was not measured' } };
  const atMostOneLine = (m: Awaited<ReturnType<typeof itemsPerComment>>) => whenMeasured(m, (rs) => expect(rs.every((x) => Number(x.n) <= 1)).toBe(true));
  const record = (scenario: string, r: CycleResult, extra: Record<string, unknown>) => report(scenario, { ...r, ...extra });

  it('K4a CONS-1a: comment processing holds audit and waits for order B; an edit of B holds B and waits for audit', async () => {
    const x = await product('K4A');
    const live = await liveWith([{ code: 'K41', productId: x.productId }]);
    const a1 = `TEST-a1-${randomUUID().slice(0, 6)}`;
    const a2 = `TEST-a2-${randomUUID().slice(0, 6)}`;
    await importNow(live, [comment(a1, 'K41'), comment(a2, 'K41')]);
    const orderA = await draftOf(live, a1);
    const orderB = await draftOf(live, a2);
    const vB = await version(orderB);
    const batch = [comment(a1, 'K41'), comment(a2, 'K41')];
    const state = async (label: string) => ({
      audit: await audit(),
      stock: await stockOf(label, x.variantId),
      comments: await comments(batch), // T1 marker
      itemsPerNewComment: await itemsPerComment(batch),
      items: await items([orderA, orderB]),
      orders: await orders([orderA, orderB]), // T2 marker: the note of B
    });
    const before = await state('I-STOCK before');
    const r = await runCycle(admin, tag, {
      tenantId: world.a.id,
      lock: lockSummary(orderB),
      first: { name: 'T2', run: () => t2.app.get(UpdateOrder).execute(ownerAuth, orderB, vB, { notes: 'TEST K4a' }) },
      second: { name: 'T1', run: () => t1.app.get(ImportComments).execute(ownerAuth, live, batch) },
    });
    const after = await state('I-STOCK after');
    const stockConserved = conserved(before.stock, after.stock);
    record('K4a', r, { ids: { orderA, orderB, comments: batch.map((c) => c.platformCommentId) }, markers: { T1: 'comments', T2: 'orders: notes of orderB = TEST K4a' }, before, after, stockConserved });
    whenMeasured(after.audit, (a) => expect(a.ok).toBe(true));
    whenMeasured(stockConserved, (ok) => expect(ok).toBe(true));
    atMostOneLine(after.itemsPerNewComment);
  }, 90_000);

  const k4b = async (scenario: string, variantB2: boolean) => {
    const x = await product(`${scenario}X`);
    const v = await product(`${scenario}V`);
    const w = await product(`${scenario}W`);
    const live = await liveWith([
      { code: 'K42', productId: x.productId },
      { code: 'K43', productId: v.productId },
    ]);
    const a1 = `TEST-a1-${randomUUID().slice(0, 6)}`;
    const a2 = `TEST-a2-${randomUUID().slice(0, 6)}`;
    await importNow(live, [comment(a1, 'K42'), comment(a2, 'K42')]);
    const batch = [comment(a1, 'K42'), comment(a2, 'K43')];
    let lockOrder: string;
    let secondTx: () => Promise<unknown>;
    let otherComments: ReturnType<typeof comment>[] = [];
    if (!variantB2) {
      const customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'TEST K4b' })).body as { id: string }).id;
      const c = await h.http().post('/orders').set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ customerId, items: [{ variantId: w.variantId, quantity: 1 }] });
      expect(c.status, JSON.stringify(c.body)).toBe(201);
      lockOrder = (c.body as { id: string }).id;
      const vC = await version(lockOrder);
      secondTx = () => t2.app.get(AddOrderItem).execute(ownerAuth, lockOrder, vC, { variantId: v.variantId, quantity: 1, lineDiscount: Money.zero(), sourceCommentId: null });
    } else {
      const live2 = await liveWith([{ code: 'K44', productId: v.productId }]);
      const a3 = `TEST-a3-${randomUUID().slice(0, 6)}`;
      await importNow(live2, [comment(a3, 'K44')]);
      lockOrder = await draftOf(live2, a3);
      const other = [comment(a3, 'K44')];
      otherComments = other;
      secondTx = () => t2.app.get(ImportComments).execute(ownerAuth, live2, other);
    }
    const drafts = [await draftOf(live, a1), await draftOf(live, a2)];
    const state = async (label: string) => ({
      audit: await audit(),
      stock: await stockOf(label, v.variantId),
      comments: await comments(batch), // T1 marker
      itemsPerNewComment: await itemsPerComment(batch),
      draftItems: await items(drafts),
      items: await items([lockOrder]), // T2 marker of K4b1: a line of V on order C
      order: await orders([lockOrder]),
      otherComments: variantB2 ? await comments(otherComments) : null, // T2 marker of K4b2
    });
    const before = await state('I-STOCK before');
    const r = await runCycle(admin, tag, {
      tenantId: world.a.id,
      lock: lockSummary(lockOrder),
      first: { name: 'T2', run: secondTx },
      second: { name: 'T1', run: () => t1.app.get(ImportComments).execute(ownerAuth, live, batch) },
    });
    const after = await state('I-STOCK after');
    const stockConserved = conserved(before.stock, after.stock);
    record(scenario, r, {
      ids: { lockOrder, drafts, variantV: v.variantId, comments: batch.map((c) => c.platformCommentId), otherComments: otherComments.map((c) => c.platformCommentId) },
      markers: { T1: 'comments', T2: variantB2 ? 'otherComments' : 'items: a line of variantV' },
      before,
      after,
      stockConserved,
    });
    whenMeasured(after.audit, (a) => expect(a.ok).toBe(true));
    whenMeasured(stockConserved, (ok) => expect(ok).toBe(true));
    atMostOneLine(after.itemsPerNewComment);
  };

  it('K4b1 CONS-1b: comment processing holds audit and waits for variant V; an item add on another order holds V and waits for audit', () => k4b('K4b1', false), 90_000);
  it('K4b2 CONS-1b: the same, with the other side processing comments of another livestream of the same tenant', () => k4b('K4b2', true), 90_000);

  it('K4c CONS-1c: comment processing holds variant V and waits for order B; an item add on B holds B and waits for V', async () => {
    const v = await product('K4CV');
    const x = await product('K4CX');
    const live = await liveWith([
      { code: 'K45', productId: v.productId },
      { code: 'K46', productId: x.productId },
    ]);
    const a1 = `TEST-a1-${randomUUID().slice(0, 6)}`;
    const a2 = `TEST-a2-${randomUUID().slice(0, 6)}`;
    await importNow(live, [comment(a1, 'K46'), comment(a2, 'K46')]);
    const orderA = await draftOf(live, a1);
    const orderB = await draftOf(live, a2);
    const vB = await version(orderB);
    const batch = [comment(a1, 'K45'), comment(a2, 'K46')];
    const state = async (label: string) => ({
      audit: await audit(),
      stock: await stockOf(label, v.variantId),
      comments: await comments(batch), // T1 marker
      itemsPerNewComment: await itemsPerComment(batch),
      items: await items([orderA, orderB]), // T2 marker: on B a line of V with no source comment
      orders: await orders([orderA, orderB]),
    });
    const before = await state('I-STOCK before');
    const r = await runCycle(admin, tag, {
      tenantId: world.a.id,
      lock: lockSummary(orderA),
      first: { name: 'T1', run: () => t1.app.get(ImportComments).execute(ownerAuth, live, batch) },
      second: { name: 'T2', run: () => t2.app.get(AddOrderItem).execute(ownerAuth, orderB, vB, { variantId: v.variantId, quantity: 1, lineDiscount: Money.zero(), sourceCommentId: null }) },
    });
    const after = await state('I-STOCK after');
    const stockConserved = conserved(before.stock, after.stock);
    record('K4c', r, {
      ids: { orderA, orderB, variantV: v.variantId, comments: batch.map((c) => c.platformCommentId) },
      markers: { T1: 'comments', T2: 'items: on orderB a line of variantV with no source comment' },
      before,
      after,
      stockConserved,
      note: 'audit is not part of this cycle; auditBeforeRelease shows who held it',
    });
    whenMeasured(after.audit, (a) => expect(a.ok).toBe(true));
    whenMeasured(stockConserved, (ok) => expect(ok).toBe(true));
    atMostOneLine(after.itemsPerNewComment);
  }, 90_000);

  it('K4d REC-1a: the statement import holds audit (auto-verified line 1) and waits for KEY SHARE on order B; a payment on B holds B and waits for audit', async () => {
    const pv = await h.http().post('/policies/reconciliation/versions').set(bearer(shopAdmin)).send({ value: { autoMatchExactReference: true, autoVerifyExactMatch: true }, reason: 'TEST K4d' });
    expect(pv.status, JSON.stringify(pv.body)).toBe(201);
    expect((await h.http().post(`/policy-versions/${(pv.body as { id: string }).id}/approve`).set(bearer(owner))).status).toBeLessThan(300);
    const w = await product('K4D');
    const customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'TEST K4d' })).body as { id: string }).id;
    const mk = async () => ((await h.http().post('/orders').set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ customerId, items: [{ variantId: w.variantId, quantity: 1 }] })).body as { id: string }).id;
    const orderA = await mk();
    const orderB = await mk();
    const amountP = '41001';
    const p = await h.http().post(`/orders/${orderA}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount: amountP, method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const paymentP = (p.body as { transaction: { id: string } }).transaction.id;
    const now = new Date().toISOString();
    const sfx = randomUUID().slice(0, 8);
    const content = ['date,amount,description,reference', `${now},${amountP},LSC ${orderRef(orderA)},TEST-P-${sfx}`, `${now},42002,LSC ${orderRef(orderB)},TEST-B-${sfx}`].join('\n');
    const file = `TEST-k4d-${sfx}.csv`;
    const state = async () => ({
      audit: await audit(),
      payments: await measure('Q-PAY', () => read.payments(admin, world.a.id, [orderA, orderB])), // T2 marker: 43003 on B
      recon: await measure('Q-RECON', () => read.recon(admin, world.a.id, [file])), // T1 marker: the run of the file
    });
    const before = await state();
    const r = await runCycle(admin, tag, {
      tenantId: world.a.id,
      lock: lockSummary(orderB),
      first: {
        name: 'T2',
        run: () => t2.app.get(RecordPayment).execute(staffAuth, orderB, { amount: Money.parse('43003'), method: 'CASH', purpose: 'DEPOSIT', provider: 'MANUAL', providerRef: null, occurredAt: new Date(), evidenceRef: null, note: null }),
      },
      second: { name: 'T1', run: () => t1.app.get(ImportBankStatement).execute(ownerAuth, { format: 'GENERIC_CSV', filename: file, content }) },
    });
    const after = await state();
    record('K4d', r, { ids: { orderA, orderB, paymentP, file }, markers: { T1: 'recon', T2: 'payments: amount 43003 on orderB' }, before, after });
    whenMeasured(after.audit, (a) => expect(a.ok).toBe(true));
  }, 90_000);
});
