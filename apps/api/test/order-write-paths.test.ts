import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiProviders } from '../src/modules/ai/application/ports';
import type { BoundAiProviders } from '../src/modules/ai/infrastructure/providers';
import { MarkStaleVersions } from '../src/modules/exports/application/versions';
import { ReencryptTenant } from '../src/modules/keys/application/reencrypt';
import { ApplyAiReview, type ReviewDecided } from '../src/modules/live/application/apply-ai-review';
import { OrderRepository } from '../src/modules/orders/application/ports';
import { RefreshOrderSummaries } from '../src/modules/orders/application/use-cases';
import { orderRef } from '../src/modules/payments/application/order-financials';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { CreateShipment } from '../src/modules/shipping/application/tracking';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { KeyManagement } from '../src/shared/application/keys';
import { isOutcomeUnknown, TransactionRunner, type Tx } from '../src/shared/application/transaction';
import { CANCELLED_THERE } from './support/changes';
import { approveAll, letConfirm, pendingScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { recordTransactions, type Statement } from './support/statements';
import { addShopMember, createWorld, type World } from './support/world';

/**
 * What every path that writes an order does to its two counters (ADR-016 §3.1, R-01): `version` goes up with every change,
 * `content_version` only when something changes that a snapshot freezes. Here through the API and the use cases; the rules of the
 * database behind it are in content-version.test.ts.
 */

/** Every source file of the API (its path from src/) and of the database package (from packages/), and its text without comments. */
const sources = [
  ['../src', ''],
  ['../../../packages/db/src', 'packages/db/src/'],
].flatMap(([dir, name]) => {
  const root = join(__dirname, dir!);
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith('.ts'))
    .map((f) => join(f.parentPath, f.name))
    .map((path) => ({
      file: name + path.slice(root.length + 1).replaceAll('\\', '/'),
      text: readFileSync(path, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/.*$/gm, ''),
    }));
});
/** How often each file matches, files without a match left out. */
const matching = (pattern: RegExp) => Object.fromEntries(sources.map((s) => [s.file, [...s.text.matchAll(pattern)].length] as const).filter(([, n]) => n > 0));

describe('the write paths of an order (11.D steps 3 and 4: CV-01 to 03, 06 to 08, 16, 17, CNF-11, CNF-21; 11.E step E3: LCK-20)', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let social: string;
  let recorded: ReturnType<typeof recordTransactions>;

  type Answer = { status: number; body: Record<string, unknown> };
  const post = async (url: string, body: object = {}, token = owner): Promise<Answer> => {
    const r = await h.http().post(url).set(bearer(token)).set('Idempotency-Key', randomUUID()).send(body);
    return { status: r.status, body: r.body as Record<string, unknown> };
  };
  const ok = async (answer: Promise<Answer>) => {
    const r = await answer;
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    return r.body;
  };
  const idOf = async (answer: Promise<Answer>) => (await ok(answer)).id as string;
  /** The counter of the content, and the version. */
  const counters = async (id: string) => {
    const r = (await admin.query<{ c: number; v: number }>('SELECT content_version AS c, version AS v FROM orders WHERE id = $1', [id])).rows[0]!;
    return { content: r.c, version: r.v };
  };
  /** How far something moves the two counters of an order. */
  const moved = async (id: string, run: () => Promise<unknown>) => {
    const before = await counters(id);
    await run();
    const after = await counters(id);
    return { content: after.content - before.content, version: after.version - before.version };
  };
  /** An action of staff on an order or one of its lines, as the screen sends it: with the version it shows. */
  const act = (orderId: string, method: 'post' | 'patch', url: string, body: object = {}, token = owner) =>
    ok(
      counters(orderId)
        .then(({ version }) => h.http()[method](url).set(bearer(token)).set('If-Match', `"${version}"`).send(body))
        .then((r) => ({ status: r.status, body: r.body as Record<string, unknown> })),
    );
  const confirm = (orderId: string) => act(orderId, 'post', `/orders/${orderId}/confirm`, {}, staff);
  const product = async (sellableQty = 50) => {
    const sku = `AO-${randomUUID().slice(0, 8)}`;
    const p = (await ok(post('/products', { name: sku, variants: [{ sku, price: '200000', sellableQty }] }))) as { id: string; variants: { id: string }[] };
    return { id: p.id, variantId: p.variants[0]!.id };
  };
  const buyer = async () => {
    const customerId = await idOf(post('/customers', { displayName: 'Chị Hoa', phone: '0912345678' }));
    const address = (line: string) => idOf(post(`/customers/${customerId}/addresses`, { recipientName: 'Chị Hoa', phone: '0912345678', provinceCode: '01', wardCode: '00004', line }));
    return { customerId, addresses: [await address('5 Hàng Bài'), await address('12 Lý Thường Kiệt')] as [string, string] };
  };
  const shop = () => ({ tenantId: world.a.id, owner, staff, socialAccountId: social });
  /** A running livestream that sells these products under these codes. */
  const livestream = async (codes: Record<string, string>) => {
    const id = await idOf(post('/livestreams', { socialAccountId: social, title: 'Live' }));
    for (const [liveCode, productId] of Object.entries(codes)) await ok(post(`/livestreams/${id}/items`, { liveCode, productId }));
    await ok(post(`/livestreams/${id}/start`));
    return id;
  };
  /** Comments [author, text], the first one the oldest unless the minutes say otherwise. */
  const comments = (live: string, list: [author: string, text: string, minutesAgo?: number][]) =>
    ok(
      post(`/livestreams/${live}/comments/import`, {
        comments: list.map(([author, text, minutesAgo], i) => ({
          platformCommentId: randomUUID(),
          authorPlatformId: `${author}-${live}`,
          authorName: author,
          text,
          platformCreatedAt: new Date(Date.now() - (minutesAgo ?? 5) * 60_000 + i * 1000).toISOString(),
        })),
      }),
    );
  const orderOf = async (live: string, author: string) =>
    (await admin.query<{ id: string }>('SELECT o.id FROM orders o JOIN customer_identities i ON i.tenant_id = o.tenant_id AND i.customer_id = o.customer_id WHERE o.livestream_id = $1 AND i.platform_user_id = $2', [live, `${author}-${live}`])).rows[0]!.id;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'paths');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    await letConfirm(h, owner, world.a.staff.membershipId);
    social = await idOf(post('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' }));
    recorded = recordTransactions();
  });
  afterAll(async () => {
    recorded?.stop();
    await h?.close();
    await admin?.end();
  });

  it('CV-01 / CV-02 / CV-07 what staff do with an order: every change of its content counts once, the confirmation and a text that stays the same do not', async () => {
    const { customerId, addresses } = await buyer();
    const [first, second, scarce] = [await product(), await product(), await product(2)];
    const o = (await ok(post('/orders', { customerId, addressId: addresses[0], items: [{ variantId: first.variantId, quantity: 1 }, { variantId: second.variantId, quantity: 1 }] }))) as { id: string; items: { id: string }[] };
    expect(await counters(o.id), 'an order made by hand').toEqual({ content: 1, version: 1 });
    const line = o.items[0]!.id;
    const waiting = async () => (await admin.query<{ id: string }>("SELECT id FROM order_items WHERE order_id = $1 AND status = 'WAITLISTED'", [o.id])).rows[0]!.id;
    const typed = () => act(o.id, 'post', `/orders/${o.id}/address`, { recipientName: 'Chị Hoa', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '9 Hàng Mã' });
    const steps: [string, number, () => Promise<unknown>][] = [
      ['another address', 1, () => act(o.id, 'patch', `/orders/${o.id}`, { addressId: addresses[1] })],
      ['an address typed for the order', 1, typed],
      ['the shipping fee', 1, () => act(o.id, 'patch', `/orders/${o.id}`, { shippingFee: '30000' })],
      ['the discount', 1, () => act(o.id, 'patch', `/orders/${o.id}`, { orderDiscount: '10000' })],
      ['the notes', 1, () => act(o.id, 'patch', `/orders/${o.id}`, { notes: 'Giao buổi sáng' })],
      ['the same notes again', 0, () => act(o.id, 'patch', `/orders/${o.id}`, { notes: 'Giao buổi sáng' })],
      ['a line more', 1, () => act(o.id, 'post', `/orders/${o.id}/items`, { variantId: first.variantId, quantity: 1 })],
      ['a line more, of which there is not enough stock', 1, () => act(o.id, 'post', `/orders/${o.id}/items`, { variantId: scarce.variantId, quantity: 3 })],
      ['less of it, which is in stock', 1, async () => act(o.id, 'patch', `/order-items/${await waiting()}`, { quantity: 2 })],
      ['the quantity of a line', 1, () => act(o.id, 'patch', `/order-items/${line}`, { quantity: 3 })],
      ['the discount of a line', 1, () => act(o.id, 'patch', `/order-items/${line}`, { lineDiscount: '5000' })],
      ['the quantity and the discount of a line', 1, () => act(o.id, 'patch', `/order-items/${line}`, { quantity: 2, lineDiscount: '6000' })],
      ['a line less', 1, () => act(o.id, 'post', `/order-items/${line}/remove`)],
      ['the confirmation', 0, () => confirm(o.id)],
      ['the notes of a confirmed order', 1, () => act(o.id, 'patch', `/orders/${o.id}`, { notes: 'Giao buổi chiều' })],
      ['the cancellation', 1, () => act(o.id, 'post', `/orders/${o.id}/cancel`, { reason: 'Khách đổi ý' })],
    ];
    for (const [what, content, run] of steps) {
      expect([what, await moved(o.id, run)]).toEqual([what, { content, version: 1 }]);
      if (run === typed) expect(await moved(o.id, run), 'the same address typed again').toEqual({ content: 0, version: 0 });
    }
    // The screen does not show the counter.
    expect(JSON.stringify((await h.http().get(`/orders/${o.id}`).set(bearer(owner))).body)).not.toMatch(/contentVersion|content_version/);
  });

  it('CV-17 a path that changes a line and forgets the version fails at its commit: nothing is stored, and the next one works', async () => {
    const { customerId } = await buyer();
    const { variantId } = await product();
    const { id, items } = (await ok(post('/orders', { customerId, items: [{ variantId, quantity: 1 }] }))) as { id: string; items: { id: string }[] };
    const inShop = <T>(fn: (t: Tx) => Promise<T>) => h.app.get(TransactionRunner).inTenant({ tenantId: world.a.id }, fn);
    const orders = h.app.get(OrderRepository);
    const failed = await inShop((t) => orders.updateItem(t, items[0]!.id, { quantity: 9 })).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(failed).toMatchObject({ code: '23000', message: 'the lines of an order changed without its version' });
    expect(isOutcomeUnknown(failed), 'the server has answered: nothing was stored').toBe(false);
    expect((await admin.query<{ q: number }>('SELECT quantity AS q FROM order_items WHERE order_id = $1', [id])).rows).toEqual([{ q: 1 }]);
    expect(await moved(id, () => act(id, 'patch', `/order-items/${items[0]!.id}`, { quantity: 2 }))).toEqual({ content: 1, version: 1 });
  });

  it('CV-02 / CV-07 money, a check of the address and the summaries leave both counters alone', async () => {
    const { customerId, addresses } = await buyer();
    const { variantId } = await product();
    const id = await idOf(post('/orders', { customerId, addressId: addresses[0], items: [{ variantId, quantity: 2 }] }));
    const record = async (amount: string) => ((await ok(post(`/orders/${id}/payments`, { amount, method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() }, staff))).transaction as { id: string }).id;
    const steps: [string, () => Promise<unknown>][] = [
      ['a payment that is verified, and its refund', async () => {
        const payment = await record('100000');
        await ok(post(`/payments/${payment}/verify`, { evidenceRef: 'sk#1' }));
        await ok(post(`/payments/${payment}/refunds`, { amount: '50000', method: 'BANK_TRANSFER', occurredAt: new Date().toISOString(), reason: 'Khách trả bớt' }));
      }],
      ['a payment that is rejected', async () => ok(post(`/payments/${await record('70000')}/reject`, { reason: 'Không có trong sao kê' }))],
      ['a bank statement', async () => {
        const payments = async () => (await admin.query('SELECT 1 FROM payment_transactions WHERE order_id = $1', [id])).rowCount!;
        const before = await payments();
        await ok(post('/reconciliation/statements', { format: 'GENERIC_CSV', filename: 'sao-ke.csv', content: `date,amount,description,reference\n${new Date().toISOString()},300000,"LSC ${orderRef(id)}",FT-${randomUUID().slice(0, 8)}` }));
        expect(await payments(), 'the line names this order').toBe(before + 1);
      }],
      ['a check of the address', () => ok(post(`/orders/${id}/validate-address`))],
      ['the summaries after a policy', () => h.app.get(RefreshOrderSummaries).execute(world.a.id)],
    ];
    for (const [what, run] of steps) expect([what, await moved(id, run)]).toEqual([what, { content: 0, version: 0 }]);
  });

  it('CV-01 / CV-07 comments: the order they make starts with content 1 and version 2, and a batch counts once however many lines it adds', async () => {
    const live = await livestream({ A1: (await product()).id, B2: (await product()).id });
    await comments(live, [['Lan', 'chốt A1']]);
    const lan = await orderOf(live, 'Lan');
    expect(await counters(lan)).toEqual({ content: 1, version: 2 });
    await comments(live, [['Mai', 'chốt A1'], ['Mai', 'chốt B2']]);
    expect(await counters(await orderOf(live, 'Mai')), 'two comments in the batch that makes the order').toEqual({ content: 1, version: 3 });
    expect(await moved(lan, () => comments(live, [['Lan', 'chốt A1'], ['Lan', 'chốt B2'], ['Mai', 'chốt B2']]))).toEqual({ content: 1, version: 2 });
    // A comment that names two products goes to a person, who decides for one of them.
    await comments(live, [['Lan', 'A1 hay B2 nhỉ']]);
    const review = (await admin.query<{ id: string }>("SELECT r.id FROM review_queue_items r JOIN live_comments c ON c.id = r.comment_id WHERE c.livestream_id = $1 AND r.status = 'OPEN'", [live])).rows[0]!.id;
    const variantId = (await admin.query<{ v: string }>('SELECT variant_id AS v FROM order_items WHERE order_id = $1 LIMIT 1', [lan])).rows[0]!.v;
    expect(await moved(lan, () => ok(post(`/review-queue/${review}/resolve`, { action: 'CREATE_ITEM', variantId, quantity: 1 })))).toEqual({ content: 1, version: 1 });
    // One that the rules cannot read: the AI is not sure either, and a person accepts what it proposes.
    (h.app.get(AiProviders) as BoundAiProviders).simulator!.enqueue({ kind: 'OK', output: { isOrder: true, liveCode: 'A1', quantity: 1, variantHint: null }, confidence: 0.7, model: 'sim-1', inputTokens: 1, outputTokens: 1 });
    await comments(live, [['Lan', 'chốt Z9']]);
    const proposal = (await admin.query<{ id: string }>("SELECT parse_result->'ai'->>'reviewId' AS id FROM live_comments WHERE livestream_id = $1 AND raw_text = 'chốt Z9'", [live])).rows[0]!.id;
    await ok(post(`/ai-reviews/${proposal}/decide`, { decision: 'ACCEPT' }));
    const event = (await admin.query<{ payload: ReviewDecided }>("SELECT payload FROM outbox_events WHERE topic = 'ai.review_decided' AND payload->>'reviewId' = $1", [proposal])).rows[0]!.payload;
    expect(await moved(lan, async () => expect(await h.app.get(ApplyAiReview).execute(world.a.id, event)).toMatchObject({ applied: true }))).toEqual({ content: 1, version: 1 });
  });

  it('CV-01 / CV-07 a second order that a person opens because the first one takes nothing any more starts as every order does, and leaves the first one alone', async () => {
    const { id: productId, variantId } = await product();
    const live = await livestream({ A1: productId });
    await comments(live, [['Lan', 'chốt A1']]);
    const first = await orderOf(live, 'Lan');
    await act(first, 'post', `/orders/${first}/cancel`, { reason: 'Khách đổi ý' });
    await comments(live, [['Lan', 'chốt A1']]);
    const review = (await admin.query<{ id: string }>("SELECT r.id FROM review_queue_items r JOIN live_comments c ON c.id = r.comment_id WHERE c.livestream_id = $1 AND r.status = 'OPEN'", [live])).rows[0]!.id;
    let second!: string;
    const open = async () => (second = ((await ok(post(`/review-queue/${review}/resolve`, { action: 'CREATE_ITEM', variantId, quantity: 1, newOrder: true, note: 'khách đặt lại sau khi huỷ' }))).order as { id: string }).id);
    expect(await moved(first, open)).toEqual({ content: 0, version: 0 });
    expect(await counters(second)).toEqual({ content: 1, version: 2 });
    expect(await moved(second, () => comments(live, [['Lan', 'chốt A1']]))).toEqual({ content: 1, version: 1 });
  });

  it('CV-01 / CV-07 a consolidation that shares the stock again counts once for each order it changes, and leaves the others alone', async () => {
    const live = await livestream({ A1: (await product(1)).id, B2: (await product()).id });
    await comments(live, [['Late', 'chốt A1', 1]]);
    await comments(live, [['Early', 'chốt A1', 9], ['Other', 'chốt B2', 9]]);
    const [late, early, other] = [await orderOf(live, 'Late'), await orderOf(live, 'Early'), await orderOf(live, 'Other')];
    const lines = async () => (await admin.query<{ s: string }>('SELECT status AS s FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY array_position($1::uuid[], order_id)', [[late, early, other]])).rows.map((r) => r.s);
    expect(await lines()).toEqual(['ACTIVE', 'WAITLISTED', 'ACTIVE']);
    await ok(post(`/livestreams/${live}/end`));
    const before = [await counters(late), await counters(early), await counters(other)];
    await ok(post(`/livestreams/${live}/consolidate`));
    expect(await lines()).toEqual(['WAITLISTED', 'ACTIVE', 'ACTIVE']);
    const after = [await counters(late), await counters(early), await counters(other)];
    expect(after.map((a, i) => [a.content - before[i]!.content, a.version - before[i]!.version])).toEqual([[1, 1], [1, 1], [0, 0]]);
  });

  it('CV-07 / CV-08 an erasure counts for every order whose ship-to it replaces; a key rotation counts for none', async () => {
    const { customerId, addresses } = await buyer();
    const [withAddress, without] = [await idOf(post('/orders', { customerId, addressId: addresses[0], items: [] })), await idOf(post('/orders', { customerId, addressId: null, items: [] }))];
    const sealed = async () => (await admin.query<{ s: string }>('SELECT ship_address_enc AS s FROM orders WHERE id = $1', [withAddress])).rows[0]!.s;
    const old = await sealed();
    const rotate = async () => {
      const { keyId } = await h.app.get(KeyManagement).rotateDataKey(world.a.id);
      await h.app.get(ReencryptTenant).execute(world.a.id);
      expect(await sealed()).toMatch(new RegExp(`^v2\\.${keyId}\\.`));
    };
    expect(await moved(withAddress, rotate)).toEqual({ content: 0, version: 0 });
    expect(await sealed()).not.toBe(old);
    for (const id of [withAddress, without]) await act(id, 'post', `/orders/${id}/cancel`, { reason: 'Khách đổi ý' });
    const before = await counters(without);
    expect(await moved(withAddress, async () => expect((await ok(post(`/customers/${customerId}/dsr/erase`, { confirm: true }))).status).toBe('COMPLETED'))).toEqual({ content: 1, version: 1 });
    expect(await counters(without), 'an order without a ship-to holds nothing of the buyer').toEqual(before);
  });

  it('CV-03 a snapshot freezes the counter of the content, not the version; a confirmation by hand leaves it up to date', async () => {
    const s = await pendingScenario(h, admin, shop());
    const rows = (await admin.query<{ id: string; frozen: number }>('SELECT order_id AS id, order_version AS frozen FROM order_export_items WHERE version_id = $1', [s.versionId])).rows;
    const numbers = await Promise.all(Object.values(s.orders).map(async (id) => ({ frozen: rows.find((r) => r.id === id)?.frozen, ...(await counters(id)) })));
    // Paid, deposit, unpaid: made by a comment, and the first two then got an address.
    expect(numbers).toEqual([{ frozen: 2, content: 2, version: 3 }, { frozen: 2, content: 2, version: 3 }, { frozen: 1, content: 1, version: 2 }]);
    const recheck = () => h.app.get(MarkStaleVersions).execute({ tenantId: world.a.id, userId: null }, { orderId: s.orders.paid }, 'order changed');
    expect(await moved(s.orders.paid, () => confirm(s.orders.paid))).toEqual({ content: 0, version: 1 });
    expect(await recheck()).toEqual({ stale: 0, regenerated: 0 });
    await act(s.orders.paid, 'patch', `/orders/${s.orders.paid}`, { notes: 'Giao buổi sáng' });
    expect(await recheck()).toEqual({ stale: 1, regenerated: 1 });
  });

  it('CV-02 / CV-06 / CV-07 an approval confirms the order and leaves its content alone, so it is sent; one that was then changed and changed back is not: STALE_ITEM, zero calls', async () => {
    const account = (await ok(
      post('/shipping-accounts', { carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } }),
    )) as unknown as ShippingAccountRow;
    const submit = (approvalItemId: string) => h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId, shippingAccountId: account.id });
    const created = () => (h.app.get(CarrierAdapters).for(account) as SimulatedCarrier).calls.create;
    const { orders, versionId } = await pendingScenario(h, admin, shop());
    const unpaid = await counters(orders.unpaid);
    let items!: { id: string; orderId: string }[];
    expect(await moved(orders.paid, async () => (items = (await ok(approveAll(h, owner, versionId).then((r) => r))).items as typeof items))).toEqual({ content: 0, version: 1 });
    expect(await counters(orders.unpaid), 'it has no address, so it is not approved').toEqual(unpaid);
    const itemOf = (id: string) => items.find((i) => i.orderId === id)!.id;
    expect(await submit(itemOf(orders.paid))).toMatchObject({ outcome: 'SUCCEEDED' });
    const sent = created();
    for (const notes of ['Giao buổi sáng', null]) await act(orders.deposit, 'patch', `/orders/${orders.deposit}`, { notes });
    expect(await submit(itemOf(orders.deposit))).toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
    expect(created()).toBe(sent);
  });

  it('CV-07 / CNF-11 a change of an order that a carrier has counts once with its approval, whatever it holds, and so does the undo; a cancellation counts once at its end. Asking and writing down what the carrier did count for none', async () => {
    const account = (await ok(
      post('/shipping-accounts', { carrierCode: 'GHN', displayName: 'GHN mô phỏng 2', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } }),
    )) as unknown as ShippingAccountRow;
    const approver = await addShopMember(admin, world.a.id, 'approver', ['shop_manager']);
    await ok(post(`/members/${approver.membershipId}/dedicated-roles/grant`, { role: 'order_change_approver', reason: 'phụ trách duyệt thay đổi' }));
    const second = (await login(h, approver, world.a.slug)).accessToken;
    const { variantId } = await product();
    const lineOf = async (orderId: string, extra: boolean) => (await admin.query<{ id: string }>('SELECT id FROM order_items WHERE order_id = $1 AND (variant_id = $2) = $3', [orderId, variantId, extra])).rows[0]!.id;
    const beforeEnd = async (live: string) => {
      for (const { id } of (await admin.query<{ id: string }>('SELECT id FROM orders WHERE livestream_id = $1', [live])).rows) {
        await act(id, 'patch', `/order-items/${await lineOf(id, false)}`, { quantity: 2 });
        await act(id, 'post', `/orders/${id}/items`, { variantId, quantity: 1 });
      }
    };
    const { orders, versionId } = await pendingScenario(h, admin, { ...shop(), beforeEnd });
    const id = orders.deposit;
    const items = (await ok(approveAll(h, owner, versionId).then((r) => r))).items as { id: string; orderId: string }[];
    const send = async (orderId: string) => {
      const sent = await h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId: items.find((i) => i.orderId === orderId)!.id, shippingAccountId: account.id });
      if (sent.outcome !== 'SUCCEEDED') throw new Error(JSON.stringify(sent));
      await h.app.get(CreateShipment).execute({ tenantId: world.a.id, userId: null }, sent.resultId);
    };
    await send(id);

    const customer = (await admin.query<{ id: string }>('SELECT customer_id AS id FROM orders WHERE id = $1', [id])).rows[0]!.id;
    const addressId = await idOf(post(`/customers/${customer}/addresses`, { recipientName: 'Chị Hoa', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '12 Lý Thường Kiệt' }));
    let request!: string;
    const ask = async (body: object) => (request = await idOf(post(`/orders/${id}/change-requests`, { orderVersion: (await counters(id)).version, reason: 'khách nhắn xin đổi', ...body }, staff)));
    const approve = () => ok(post(`/order-change-requests/${request}/decision`, { decision: 'APPROVE' }, second));
    const lines = async () => [{ itemId: await lineOf(id, false), quantity: 1, lineDiscount: '5000' }, { itemId: await lineOf(id, true), remove: true }];
    const steps: [string, number, () => Promise<unknown>][] = [
      ['a request about everything', 0, async () => ask({ address: { addressId }, notes: 'Giao buổi sáng', shippingFee: '30000', orderDiscount: '10000', lines: await lines() })],
      ['its approval', 1, approve],
      ['the carrier did not change the goods', 0, () => ok(post(`/order-change-requests/${request}/outcomes`, { part: 'GOODS', outcome: 'FAILED', reason: 'REFUSED' }, staff))],
      ['a request to put them back', 0, () => ask({ undo: ['GOODS'] })],
      ['its approval', 1, approve],
      ['a request that is taken back', 0, async () => (await ask({ lines: [{ itemId: await lineOf(id, true), remove: true }] }), ok(post(`/order-change-requests/${request}/withdraw`, { reason: 'khách thôi không đổi nữa' }, staff)))],
    ];
    for (const [what, n, run] of steps) expect([what, await moved(id, run)]).toEqual([what, { content: n, version: n }]);

    const other = orders.paid;
    await send(other);
    const finance = await addShopMember(admin, world.a.id, 'finance', ['finance_reviewer']);
    const verifies = (await login(h, finance, world.a.slug)).accessToken;
    const paid = (await admin.query<{ id: string; amount: string }>('SELECT id, amount::text FROM payment_transactions WHERE order_id = $1', [other])).rows[0]!;
    const refund = async () => {
      const r = (await ok(post(`/payments/${paid.id}/refunds`, { amount: paid.amount, method: 'CASH', occurredAt: new Date().toISOString(), reason: 'trả lại tiền cho khách' }))) as { transaction: { id: string } };
      await ok(post(`/payments/${r.transaction.id}/verify`, { evidenceRef: 'phiếu chi 7' }, verifies));
    };
    const cancelled: [string, number, () => Promise<unknown>][] = [
      ['a request to cancel it', 0, async () => (request = await idOf(post(`/orders/${other}/cancellation-requests`, { orderVersion: (await counters(other)).version, reason: 'khách không mua nữa' }, staff)))],
      ['its approval', 0, approve],
      ['the parcel is cancelled at the carrier', 0, () => ok(post(`/order-change-requests/${request}/cancellation-outcomes`, CANCELLED_THERE, staff))],
      ['the money goes back', 0, refund],
      ['the end', 1, () => ok(post(`/order-change-requests/${request}/finish`, {}, staff))],
      ['the end again', 0, () => ok(post(`/order-change-requests/${request}/finish`, {}, staff))],
    ];
    for (const [what, n, run] of cancelled) expect([what, await moved(other, run)]).toEqual([what, { content: n, version: n }]);
  });

  describe('the list of the write paths is complete', () => {
    /** What a transaction did, by its audit entries. */
    const nameOf = (statements: readonly Statement[]) => {
      const entries = statements.filter((s) => /^INSERT INTO audit_logs\b/.test(s.text)).flatMap((s) => JSON.parse(s.params[0] as string) as { action: string }[]);
      return [...new Set(entries.map((e) => e.action))].sort().join(', ');
    };

    it('CV-07 the statements that write an order or a line, and the places that call them, are the ones tested above', () => {
      // A new entry here needs its row in the table of ADR-016 §3.1 (R-01), a step in a test above, and then a place in the list of the lock below.
      expect(matching(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO)\s+(ONLY\s+)?(public\.)?"?orders\b|orders_reseal_address\(/gi)).toEqual({
        'cli/drill/one06-data.ts': 1, // orders of the restore drill, on a database made for it
        'modules/keys/infrastructure/pg-sealed-columns.repository.ts': 1, // the key rotation
        'modules/orders/infrastructure/pg-order.repository.ts': 3, // insertOrder, updateOrder, confirmDrafts
        'modules/privacy/infrastructure/pg-privacy.repository.ts': 1, // the erasure
      });
      expect(matching(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO)\s+(ONLY\s+)?(public\.)?"?order_items\b/gi)).toEqual({ 'modules/orders/infrastructure/pg-order.repository.ts': 2 }); // addItem, updateItem
      // The table is put in at run time, so the lists above cannot see it: the other sealed columns of a key rotation (`orders` goes through its function).
      expect(matching(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO)\s+"?\$\{/gi)).toEqual({ 'modules/keys/infrastructure/pg-sealed-columns.repository.ts': 1 });
      expect(matching(/\.(insertOrder|updateOrder|confirmDrafts|bumpVersion|addItem|updateItem|setAllocation|ensureLiveDraft)\(/g)).toEqual({
        'modules/exports/application/approvals.ts': 1, // an approval: confirmDrafts
        'modules/live/application/comment-processor.ts': 3, // a comment, a review (also with a new order), an AI proposal: ensureLiveDraft, addItem, bumpVersion
        'modules/live/application/consolidation.ts': 2, // the stock shared again: setAllocation, bumpVersion
        'modules/orders/application/apply-change.ts': 3, // an approved change of an order that a carrier has: updateItem 2 (a line taken out, its discount), updateOrder 1
        'modules/orders/application/cancel.ts': 1, // the end of an order, by staff or by an approved request: updateOrder
        'modules/orders/application/enter-address.ts': 1, // an address typed for the order: updateOrder
        'modules/orders/application/order-service.ts': 10, // the shared parts: insertOrder 3, addItem 1, updateItem 5 (quantity 2, allocation 2, a line put back 1), updateOrder 1 (bumpVersion)
        'modules/orders/application/use-cases.ts': 10, // staff: create 2, update 1, add a line 2, change a line 2, remove a line 2, confirm 1
      });
    });

    it('CNF-11 nothing sets an order back to a draft: whatever sets the status of an order names another one', () => {
      const all = (pattern: RegExp) => sources.flatMap((s) => [...s.text.matchAll(pattern)].map((m) => m[1]));
      // The statements: updateOrder takes the status from its caller, confirmDrafts and the erasure name what they need.
      expect(all(/\bUPDATE orders SET\s[^;`"]*?\bstatus = (coalesce\(\$\d+|'\w+')/g).sort()).toEqual(["'CONFIRMED'", 'coalesce($12']);
      expect(all(/\.updateOrder\([^;]*?\bstatus: ([^,}\s]+)/g).sort()).toEqual(["'CANCELLED'", "'CONFIRMED'"]);
    });

    it('CNF-21 the statements that write a reservation or the stock, and the places that call them, are the ones tested above', () => {
      expect(matching(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO)\s+(ONLY\s+)?(public\.)?"?(stock_reservations|product_variants)\b/gi)).toEqual({
        'modules/catalog/infrastructure/pg-catalog.repository.ts': 4, // a new variant and its change by staff, both without an order; takeStock, returnStock
        'modules/orders/infrastructure/pg-order.repository.ts': 3, // a reservation: made, changed, released
      });
      expect(matching(/\.(takeStock|returnStock|createReservation|setReservationQuantity|releaseReservation)\(/g)).toEqual({
        'modules/orders/application/order-service.ts': 13, // the shared parts: addItem 2, changeQuantity 5, setAllocation 2, restoreLine 2, release 2
      });
      expect(matching(/\bservice\.(changeQuantity|release|restoreLine)\(/g)).toEqual({
        'modules/orders/application/apply-change.ts': 3, // an approved change: less of a line, no line, a line put back
        'modules/orders/application/cancel.ts': 1, // the end of an order
        'modules/orders/application/use-cases.ts': 2, // staff: change a line, remove a line
      });
      expect(matching(/\.(orderLine|laterOrderLine)\(/g)).toEqual({
        'modules/live/application/apply-ai-review.ts': 1, // a proposal of the AI that a person has accepted
        'modules/live/application/comment-processor.ts': 1, // a comment that the rules have read, or the AI
        'modules/live/application/use-cases.ts': 2, // a review: into an order that is there, or into a new one
      });
    });

    it('CNF-21 every transaction of the flows above that wrote a line, a reservation or stock had locked the order before, or had made it', async () => {
      const map = async (sql: string) => new Map((await admin.query<{ id: string; of: string }>(sql, [world.a.id])).rows.map((r) => [r.id, r.of]));
      const orderOfLine = await map('SELECT id, order_id AS of FROM order_items WHERE tenant_id = $1');
      const lineOfReservation = await map('SELECT id, order_item_id AS of FROM stock_reservations WHERE tenant_id = $1');
      const orders = (await admin.query<{ id: string; live: string | null; customer: string }>('SELECT id, livestream_id AS live, customer_id AS customer FROM orders WHERE tenant_id = $1', [world.a.id])).rows;
      /** The orders that a statement locks or makes. */
      const held = ({ text, params, rows }: Statement): string[] => {
        if (/^INSERT INTO orders\b/.test(text)) return rows.map((r) => r.id as string);
        if (!/\bFROM orders\b.*\bFOR (NO KEY )?UPDATE$/.test(text)) return [];
        if (/ WHERE id = \$1 /.test(text)) return [params[0] as string];
        if (/ WHERE id = ANY\(\$1::uuid\[\]\) /.test(text)) return params[0] as string[];
        if (/ WHERE livestream_id = \$1 /.test(text)) return orders.filter((o) => o.live === params[0] && (!params[1] || (params[1] as string[]).includes(o.customer))).map((o) => o.id);
        throw new Error(`which orders are these: ${text}`);
      };
      /** The order that a statement writes to; `stock` where the statement does not tell. */
      const written = ({ text, params }: Statement): string | undefined => {
        const id = params[0] as string;
        if (/^INSERT INTO order_items\b/.test(text)) return params[1] as string;
        if (/^UPDATE order_items\b/.test(text)) return orderOfLine.get(id);
        if (/^INSERT INTO stock_reservations\b/.test(text)) return orderOfLine.get(params[2] as string);
        if (/^UPDATE stock_reservations\b/.test(text)) return orderOfLine.get(lineOfReservation.get(id)!);
        return /^UPDATE product_variants SET sellable_qty\b/.test(text) ? 'stock' : undefined;
      };
      const paths = new Set<string>();
      for (const statements of recorded.committed) {
        const writes = statements.map(written);
        if (writes.every((w) => w === undefined)) continue;
        const locked = new Set<string>();
        for (const [i, s] of statements.entries()) {
          for (const id of held(s)) locked.add(id);
          // Stock is taken for the line that is written next, or given back for the one before.
          const order = writes[i] === 'stock' ? (writes.slice(i).find((w) => w && w !== 'stock') ?? writes.slice(0, i).findLast((w) => w && w !== 'stock')) : writes[i];
          if (writes[i]) expect(locked.has(order!), s.text).toBe(true);
        }
        paths.add(nameOf(statements));
      }
      expect([...paths].sort()).toEqual([
        'customer.created, order.item_added', // the first comment of a buyer
        'live.consolidated, order.stock_reallocated',
        'order.cancelled',
        'order.cancelled, order.change_ended', // an approved cancellation of an order that a carrier had
        'order.change_applied, order.change_approved', // a second person approves a change of an order that a carrier has
        'order.created',
        'order.item_added', // staff, or a comment of a buyer who has an order
        'order.item_added, review.resolved',
        'order.item_added, review.resolved_by_ai_proposal',
        'order.item_removed',
        'order.item_updated',
        'order.opened_later, review.resolved', // a person opens one more order for a buyer whose orders take nothing any more
      ]);
    });

    it('LOR-12 every transaction of the flows above took its locks in one order: webhook event, livestream, comments, orders, stock; and a review item only after its comment (ADR-023 §2, LO-3)', () => {
      const firstLock = (statements: readonly Statement[], table: string) => statements.findIndex(({ text }) => new RegExp(`^UPDATE ${table}\\b|\\bFROM ${table}\\b.*\\bFOR (NO KEY )?UPDATE( NOWAIT)?$`).test(text));
      const seen = new Set<string>();
      for (const statements of recorded.committed) {
        const at = Object.fromEntries(['webhook_events', 'livestreams', 'live_comments', 'orders', 'product_variants', 'review_queue_items'].map((t) => [t, firstLock(statements, t)])) as Record<string, number>;
        const order = [at.webhook_events!, at.livestreams!, at.live_comments!, at.orders!, at.product_variants!].filter((i) => i >= 0);
        expect(order, nameOf(statements)).toEqual(order.toSorted((a, b) => a - b));
        if (at.review_queue_items! >= 0) expect(at.live_comments, nameOf(statements)).toSatisfy((comment: number) => comment >= 0 && comment < at.review_queue_items!);
        if (at.live_comments! >= 0 && order.length > 1) seen.add(nameOf(statements));
      }
      expect([...seen].sort()).toEqual([
        '', // comments that lead to no line
        'customer.created, order.item_added',
        'live.consolidated',
        'live.consolidated, order.stock_reallocated',
        'order.item_added',
        'order.item_added, review.resolved',
        'order.item_added, review.resolved_by_ai_proposal',
        'order.opened_later, review.resolved',
        'privacy.customer_erased',
      ]);
    });

    it('LCK-20 every transaction of the flows above that wrote an order had asked before whether a carrier has it (step E3 of 11.E), except those that are named here', async () => {
      const orderOfLine = new Map((await admin.query<{ id: string; of: string }>('SELECT id, order_id AS of FROM order_items WHERE tenant_id = $1', [world.a.id])).rows.map((r) => [r.id, r.of]));
      const asksAbout = ({ text, params }: Statement) => (/ FROM carrier_batch_results .+ FROM late_waybill_adoptions .+ FROM order_holds /.test(text) ? ([params[0]].flat() as string[]) : []);
      const writes = ({ text, params }: Statement): string[] => {
        if (/^INSERT INTO order_items\b/.test(text)) return [params[1] as string];
        if (/^UPDATE order_items\b/.test(text)) return [orderOfLine.get(params[0] as string)!];
        return /^UPDATE orders\b|\borders_reseal_address\(/.test(text) ? ([params[0]].flat() as string[]) : [];
      };
      const [asking, others] = [new Set<string>(), new Set<string>()];
      for (const statements of recorded.committed) {
        const asked = new Set<string>();
        for (const s of statements) {
          for (const id of asksAbout(s)) asked.add(id);
          for (const id of writes(s)) (asked.has(id) ? asking : others).add(nameOf(statements));
        }
      }
      expect([...asking].sort()).toEqual([
        'customer.address_added, order.updated', // an address typed for the order
        'customer.created, order.item_added',
        'live.consolidated, order.stock_reallocated',
        'order.cancelled',
        'order.confirmed',
        'order.item_added',
        'order.item_added, review.resolved',
        'order.item_added, review.resolved_by_ai_proposal',
        'order.item_removed',
        'order.item_updated',
        'order.updated',
      ]);
      expect([...others].sort()).toEqual([
        '', // a key rotation: the same address under another key. Its entry has a transaction of its own
        'approval.decided, approval.item_rejected, order.confirmed', // confirms what it approves, and an order that a carrier has cannot be approved (ONE-01)
        'order.cancelled, order.change_ended', // a second person has approved it, and nothing is at the carrier any more
        'order.change_applied, order.change_approved', // a second person has approved it: the one way to change an order that a carrier has
        'order.created', // nobody can have it yet
        'order.opened_later, review.resolved', // the same: one more order of a buyer. It asks about the orders that were there before
        'privacy.customer_erased', // refused while an order or a request is open. What stays of an order that a carrier had: 11.I (LCK-14)
      ]);
    });

    it('CV-16 nothing that freezes or compares a snapshot also changes the content of an order', () => {
      const freezes = matching(/\b(builder|snapshots|gate|versions)\.(build|buildLocked|buildOrder|freeze|stillFresh|liveHash|nextItems)\(/g);
      // Without confirmDrafts: an approval compares the orders and confirms them, which is no change of their content.
      const changes = matching(/\.(insertOrder|updateOrder|bumpVersion|addItem|updateItem|setAllocation|ensureLiveDraft|openLater|orderLine|laterOrderLine|processPending|erase)\(/g);
      expect(Object.keys(freezes).length).toBeGreaterThan(2);
      expect(Object.keys(changes).length).toBeGreaterThan(4);
      expect(Object.keys(freezes).filter((f) => f in changes)).toEqual([]);
    });

    // An order keeps only the transaction that counted it last; what came before it is left to the test above.
    it('CV-16 no transaction of the flows above stored a snapshot of an order that it had counted itself', async () => {
      const both = await admin.query('SELECT e.order_id FROM order_export_items e JOIN orders o ON o.tenant_id = e.tenant_id AND o.id = e.order_id WHERE o.content_tx::xid = e.xmin AND o.tenant_id = $1', [world.a.id]);
      expect(both.rows).toEqual([]);
      const items = await admin.query('SELECT 1 FROM order_export_items WHERE tenant_id = $1', [world.a.id]);
      expect(items.rowCount).toBeGreaterThan(5);
    });
  });
});
