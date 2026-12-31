import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signSimulatedWebhook } from '../src/modules/integrations/infrastructure/adapters/facebook-page-sim/webhook-source';
import { ProcessWebhookEvent } from '../src/modules/live/application/use-cases';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

interface Product {
  id: string;
  variants: { id: string; sku: string }[];
}

/** 11.F part 1 (ADR-016 §3.3 point 7): what a review item may be resolved to, and the Idempotency-Key of the route. */
describe('review items accept only allowed variants (11.F part 1)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let accountId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rvw');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const product = async (name: string, variants: { key: string; attributes?: Record<string, string> }[]) => {
    const sfx = randomUUID().slice(0, 6);
    const r = await h.http().post('/products').set(bearer(owner)).send({ name: `${name} ${sfx}`, variants: variants.map((v) => ({ sku: `${v.key}-${sfx}`, ...(v.attributes ? { attributes: v.attributes } : {}), price: '150000', sellableQty: 5 })) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const p = r.body as Product;
    return { id: p.id, variant: (key: string) => p.variants.find((v) => v.sku.startsWith(`${key}-`))!.id };
  };
  const addCode = async (liveId: string, liveCode: string, productId: string) => {
    const r = await h.http().post(`/livestreams/${liveId}/items`).set(bearer(owner)).send({ liveCode, productId });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  };
  /** A livestream with A12 (red M, red L, blue M) and B7 (one variant); C1 exists in the shop but not in the livestream. */
  const setup = async (extra: object = {}) => {
    const a12 = await product('Áo A12', [
      { key: 'RM', attributes: { color: 'Đỏ', size: 'M' } },
      { key: 'RL', attributes: { color: 'Đỏ', size: 'L' } },
      { key: 'BM', attributes: { color: 'Xanh', size: 'M' } },
    ]);
    const b7 = await product('Quần B7', [{ key: 'B7' }]);
    const c1 = await product('Váy C1', [{ key: 'C1' }]);
    const live = await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: accountId, title: 'Live', ...extra });
    expect(live.status, JSON.stringify(live.body)).toBe(201);
    const id = (live.body as { id: string }).id;
    await addCode(id, 'A12', a12.id);
    await addCode(id, 'B7', b7.id);
    return { id, a12, b7, c1, redM: a12.variant('RM'), redL: a12.variant('RL'), blueM: a12.variant('BM'), b7v: b7.variant('B7'), c1v: c1.variant('C1') };
  };
  const start = (id: string) => h.http().post(`/livestreams/${id}/start`).set(bearer(owner));
  const openItem = async (commentId: string) => {
    const r = await admin.query<{ id: string; reasons: string[] }>("SELECT r.id, r.reasons FROM review_queue_items r JOIN live_comments c ON c.id = r.comment_id WHERE r.tenant_id = $1 AND c.platform_comment_id = $2 AND r.status = 'OPEN' AND r.kind = 'COMMENT_PARSE'", [world.a.id, commentId]);
    expect(r.rows).toHaveLength(1);
    return r.rows[0]!;
  };
  /** Imports one comment and returns the review item it opened. */
  const review = async (liveId: string, text: string, author = `u-${randomUUID().slice(0, 8)}`) => {
    const platformCommentId = `c-${randomUUID()}`;
    const r = await h.http().post(`/livestreams/${liveId}/comments/import`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ comments: [{ platformCommentId, authorPlatformId: author, authorName: author, text }] });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ review: 1 });
    return { ...(await openItem(platformCommentId)), platformCommentId, author };
  };
  const send = (id: string, body: object, key: string = randomUUID()) => h.http().post(`/review-queue/${id}/resolve`).set(bearer(owner)).set('Idempotency-Key', key).send(body).then((r) => r);
  const choose = (id: string, variantId: string, key?: string) => send(id, { action: 'CREATE_ITEM', variantId, quantity: 1 }, key);
  const refusal = (r: { status: number; body: { code?: string; meta?: unknown } }) => [r.status, r.body.code, r.body.meta];
  const refusedBy = (allowed: string) => [409, 'REVIEW_VARIANT_NOT_ALLOWED', { allowed }];
  const n = async (sql: string, params: unknown[]) => (await admin.query<{ n: number }>(`SELECT count(*)::int AS n ${sql}`, params)).rows[0]!.n;
  /** Everything a resolution may write in the shop. */
  const footprint = async () => {
    const out: Record<string, unknown> = {};
    for (const table of ['audit_logs', 'outbox_events', 'customers', 'orders', 'order_items', 'stock_reservations']) out[table] = await n(`FROM ${table} WHERE tenant_id = $1`, [world.a.id]);
    out.stock = (await admin.query('SELECT sum(sellable_qty)::int AS s FROM product_variants WHERE tenant_id = $1', [world.a.id])).rows[0];
    out.items = (await admin.query('SELECT id, status FROM review_queue_items WHERE tenant_id = $1 ORDER BY id', [world.a.id])).rows;
    out.comments = (await admin.query('SELECT id, parse_status FROM live_comments WHERE tenant_id = $1 ORDER BY id', [world.a.id])).rows;
    return out;
  };
  const archive = async (variantId: string) => {
    const r = await admin.query("UPDATE product_variants SET status = 'archived' WHERE id = $1", [variantId]);
    expect(r.rowCount).toBe(1);
  };

  it('RVW-01 with candidates: another variant of the product, another product of the lineup or another shop\'s variant is refused and nothing is written; a candidate is accepted', async () => {
    const live = await setup();
    await start(live.id);
    const item = await review(live.id, 'A12 đỏ');
    expect(item.reasons).toEqual(['VARIANT_AMBIGUOUS']);
    const before = await footprint();
    for (const v of [live.blueM, live.b7v, live.c1v, world.bEntities.variant[0]!, randomUUID()]) expect(refusal(await choose(item.id, v)), v).toEqual(refusedBy('CANDIDATES'));
    expect(await footprint()).toEqual(before);
    const ok = await choose(item.id, live.redL);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ id: item.id, status: 'RESOLVED', comment: { parseStatus: 'ORDERED' } });
    expect((await admin.query('SELECT variant_id FROM order_items WHERE id = $1', [ok.body.comment.orderItemId])).rows).toEqual([{ variant_id: live.redL }]);
  });

  it('RVW-01 without candidates: a variant outside the lineup is refused and nothing is written; one inside is accepted, also after the livestream has ended', async () => {
    const live = await setup();
    await start(live.id);
    const item = await review(live.id, 'A12 B7');
    expect(item.reasons).toEqual(['MULTIPLE_ITEMS']);
    await h.http().post(`/livestreams/${live.id}/end`).set(bearer(owner));
    const before = await footprint();
    for (const v of [live.c1v, world.bEntities.variant[0]!, randomUUID()]) expect(refusal(await choose(item.id, v)), v).toEqual(refusedBy('LINEUP'));
    expect(await footprint()).toEqual(before);
    await archive(live.b7v); // in the lineup, but no longer for sale (D-2)
    expect(await choose(item.id, live.b7v)).toMatchObject({ status: 409, body: { code: 'VARIANT_NOT_SELLABLE' } });
    expect((await choose(item.id, live.blueM)).body.status).toBe('RESOLVED');
  });

  it('RVW-04 the route needs an Idempotency-Key; a repeat replays the first answer; the same key for another item is a conflict that leaves it open', async () => {
    const live = await setup();
    await start(live.id);
    const [a, b] = [await review(live.id, 'A12 đỏ'), await review(live.id, 'A12 đỏ')];
    const bare = await h.http().post(`/review-queue/${a.id}/resolve`).set(bearer(owner)).send({ action: 'DISMISS' });
    expect([bare.status, bare.body.code]).toEqual([400, 'IDEMPOTENCY_KEY_REQUIRED']);
    const key = randomUUID();
    const first = await choose(a.id, live.redM, key);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await choose(a.id, live.redM, key);
    expect([again.status, again.headers['idempotent-replayed'], again.body]).toEqual([200, 'true', first.body]);
    expect((await choose(a.id, live.redL, key)).body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await choose(b.id, live.redM, key)).body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await choose(a.id, live.redM)).body.code).toBe('REVIEW_ALREADY_CLOSED');
    expect((await openItem(b.platformCommentId)).id).toBe(b.id);
    expect((await send(b.id, { action: 'DISMISS' })).body.status).toBe('DISMISSED');
    expect(await n('FROM order_items WHERE variant_id = $1', [live.redM])).toBe(1);
  });

  it.each([['one key', true], ['different keys', false]])('RVW-04 concurrent resolutions with %s create one line, one audit row and one reservation', async (_name, sameKey) => {
    const live = await setup();
    await start(live.id);
    const item = await review(live.id, 'A12 đỏ');
    const key = randomUUID();
    const all = await Promise.all(Array.from({ length: 6 }, () => choose(item.id, live.redM, sameKey ? key : randomUUID())));
    for (const r of all) expect(r.status === 200 || ['IDEMPOTENCY_IN_PROGRESS', 'REVIEW_ALREADY_CLOSED'].includes(r.body.code as string), JSON.stringify(r.body)).toBe(true);
    expect(all.filter((r) => r.status === 200 && !r.headers['idempotent-replayed'])).toHaveLength(1);
    expect(await n('FROM order_items WHERE variant_id = $1', [live.redM])).toBe(1);
    expect(await n("FROM audit_logs WHERE tenant_id = $1 AND action = 'review.resolved' AND entity_id = $2", [world.a.id, item.id])).toBe(1);
    expect((await admin.query('SELECT sellable_qty FROM product_variants WHERE id = $1', [live.redM])).rows).toEqual([{ sellable_qty: 4 }]);
  });

  it('RVW-05 an archived candidate is VARIANT_NOT_SELLABLE; when every candidate is archived the lineup still does not open', async () => {
    const live = await setup();
    await start(live.id);
    const item = await review(live.id, 'A12 đỏ');
    await archive(live.redM);
    expect(await choose(item.id, live.redM)).toMatchObject({ status: 409, body: { code: 'VARIANT_NOT_SELLABLE' } });
    await archive(live.redL);
    expect(await choose(item.id, live.redL)).toMatchObject({ status: 409, body: { code: 'VARIANT_NOT_SELLABLE' } });
    for (const v of [live.blueM, live.b7v]) expect(refusal(await choose(item.id, v))).toEqual(refusedBy('CANDIDATES'));
    expect((await send(item.id, { action: 'DISMISS' })).body.status).toBe('DISMISSED');
  });

  it('RVW-06 the stored idempotent answers hold no buyer name, comment text, phone number or note', async () => {
    const live = await setup();
    await start(live.id);
    const [a, b] = [await review(live.id, 'A12 đỏ 0901234567', 'buyer-rvw06-a'), await review(live.id, 'A12 đỏ 0901234567', 'buyer-rvw06-b')];
    const keys = [randomUUID(), randomUUID()];
    expect((await choose(a.id, live.redM, keys[0])).status).toBe(200);
    expect((await send(b.id, { action: 'DISMISS', note: 'gọi 0901234567' }, keys[1])).status).toBe(200);
    const stored = (await admin.query<{ body: string }>('SELECT response_body::text AS body FROM idempotency_keys WHERE key = ANY($1)', [keys])).rows;
    expect(stored).toHaveLength(2);
    for (const s of stored) expect(s.body).not.toMatch(/buyer-rvw06|0901234567|A12/);
  });

  it('RVW-07 no candidates: a code added while live makes an unknown code resolvable', async () => {
    const live = await setup();
    await start(live.id);
    const item = await review(live.id, 'chốt C1');
    expect(item.reasons).toEqual(['UNKNOWN_CODE']);
    expect(refusal(await choose(item.id, live.c1v))).toEqual(refusedBy('LINEUP'));
    await addCode(live.id, 'C1', live.c1.id);
    expect((await choose(item.id, live.c1v)).body.status).toBe('RESOLVED');
  });

  it('RVW-07 a comment received before the livestream started has no parse result: the lineup applies', async () => {
    const secret = 'review-webhook-secret-0123456789';
    const pageId = `page-${randomUUID().slice(0, 8)}`;
    const platformLiveId = `live-${randomUUID().slice(0, 8)}`;
    const acc = await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Page', simulated: true, webhookSecret: secret });
    expect(acc.status, JSON.stringify(acc.body)).toBe(201);
    const live = await setup({ socialAccountId: (acc.body as { id: string }).id, platformLiveId });
    const commentId = `fbc-${randomUUID()}`;
    const raw = JSON.stringify({
      eventId: randomUUID(),
      pageId,
      sentAt: new Date(h.clock.now()).toISOString(),
      type: 'live_comment',
      data: { liveId: platformLiveId, commentId, authorId: 'psid-early', authorName: 'Khách sớm', text: 'B7', createdAt: new Date(h.clock.now() - 2000).toISOString() },
    });
    const delivered = await h.http().post('/webhooks/facebook_page_sim').set('Content-Type', 'application/json').set('X-Sim-Signature-256', signSimulatedWebhook(raw, secret)).send(raw);
    expect(delivered.body.status, JSON.stringify(delivered.body)).toBe('accepted');
    expect(await h.app.get(ProcessWebhookEvent).execute(world.a.id, delivered.body.id as string)).toBe('processed');
    const item = await openItem(commentId);
    expect(item.reasons).toEqual(['LIVESTREAM_NOT_LIVE']);
    expect(refusal(await choose(item.id, live.c1v))).toEqual(refusedBy('LINEUP'));
    expect((await choose(item.id, live.b7v)).body.status).toBe('RESOLVED');
  });

  it('RVW-08 a sure parse refused because the order was cancelled: outside the lineup not allowed, inside ORDER_NOT_DRAFT; dismissing works', async () => {
    const live = await setup();
    await start(live.id);
    const author = `u-${randomUUID().slice(0, 8)}`;
    const ordered = await h.http().post(`/livestreams/${live.id}/comments/import`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ comments: [{ authorPlatformId: author, authorName: author, text: 'B7' }] });
    expect(ordered.body).toMatchObject({ ordered: 1 });
    const order = (await admin.query<{ id: string; version: number }>('SELECT id, version FROM orders WHERE livestream_id = $1', [live.id])).rows[0]!;
    const cancelled = await h.http().post(`/orders/${order.id}/cancel`).set(bearer(owner)).set('If-Match', `"${order.version}"`).send({ reason: 'khách huỷ' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    const item = await review(live.id, 'B7', author);
    expect(item.reasons).toEqual(['ORDER_NOT_DRAFT']);
    expect(refusal(await choose(item.id, live.c1v))).toEqual(refusedBy('LINEUP'));
    expect((await choose(item.id, live.b7v)).body.code).toBe('ORDER_NOT_DRAFT');
    expect((await send(item.id, { action: 'DISMISS' })).body.status).toBe('DISMISSED');
  });
});
