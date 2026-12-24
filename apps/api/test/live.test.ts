import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signSimulatedWebhook } from '../src/modules/integrations/infrastructure/adapters/facebook-page-sim/webhook-source';
import { ProcessWebhookEvent } from '../src/modules/live/application/use-cases';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { expectNotInAuditLog } from './support/typed-texts';
import { createWorld, type World } from './support/world';

interface ImportResult {
  outcomes: string[];
  ordered: number;
  review: number;
  noIntent: number;
}

describe('livestreams, comment intake and comment → order (FR-LIVE, FR-CMT-1..5)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let accountId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'live');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const acc = await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `manual-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' });
    accountId = (acc.body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** A live with codes: A12 (Đỏ-M ×2, Đỏ-L ×5) and B7 (single variant, `b7Stock` units). */
  const setup = async (b7Stock = 1, extra: object = {}) => {
    const sfx = randomUUID().slice(0, 6);
    const a12 = await h
      .http()
      .post('/products')
      .set(bearer(owner))
      .send({ name: `Áo A12 ${sfx}`, variants: [{ sku: `A12-DM-${sfx}`, attributes: { color: 'Đỏ', size: 'M' }, price: '150000', sellableQty: 2 }, { sku: `A12-DL-${sfx}`, attributes: { color: 'Đỏ', size: 'L' }, price: '150000', sellableQty: 5 }] });
    const b7 = await h.http().post('/products').set(bearer(owner)).send({ name: `Quần B7 ${sfx}`, variants: [{ sku: `B7-${sfx}`, price: '200000', sellableQty: b7Stock }] });
    const live = await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: accountId, title: `Live ${sfx}`, ...extra });
    expect(live.status, JSON.stringify(live.body)).toBe(201);
    const id = (live.body as { id: string }).id;
    expect((await h.http().post(`/livestreams/${id}/items`).set(bearer(owner)).send({ liveCode: 'a12', productId: (a12.body as { id: string }).id })).status).toBe(201);
    expect((await h.http().post(`/livestreams/${id}/items`).set(bearer(owner)).send({ liveCode: 'B7', productId: (b7.body as { id: string }).id })).status).toBe(201);
    const variants = (a12.body as { variants: { id: string; sku: string }[] }).variants;
    return {
      id,
      doM: variants.find((v) => v.sku.startsWith('A12-DM'))!.id,
      doL: variants.find((v) => v.sku.startsWith('A12-DL'))!.id,
      b7: (b7.body as { variants: { id: string }[] }).variants[0]!.id,
    };
  };
  const start = (id: string) => h.http().post(`/livestreams/${id}/start`).set(bearer(owner));
  const importComments = (id: string, body: object) => h.http().post(`/livestreams/${id}/comments/import`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send(body);
  const comment = (author: string, text: string, extra: object = {}) => ({ authorPlatformId: author, authorName: author, text, ...extra });
  const itemsOf = async (variantId: string) =>
    (await admin.query<{ status: string; comment: string }>('SELECT oi.status, lc.platform_comment_id AS comment FROM order_items oi JOIN live_comments lc ON lc.order_item_id = oi.id WHERE oi.variant_id = $1 ORDER BY lc.order_key', [variantId])).rows;

  it('LIVE-01 lifecycle: comments need a LIVE stream; ending emits livestream.ended', async () => {
    const live = await setup();
    const early = await importComments(live.id, { comments: [comment('u1', 'B7')] });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('LIVESTREAM_NOT_STARTED');
    expect((await start(live.id)).body.status).toBe('LIVE');
    expect((await start(live.id)).status).toBe(409);
    expect((await h.http().post(`/livestreams/${live.id}/items`).set(bearer(owner)).send({ liveCode: 'C1', productId: randomUUID() })).body.code).toBe('PRODUCT_NOT_SELLABLE');
    const ended = await h.http().post(`/livestreams/${live.id}/end`).set(bearer(owner));
    expect(ended.body.status).toBe('ENDED');
    expect((await admin.query("SELECT 1 FROM outbox_events WHERE topic = 'livestream.ended' AND payload->>'livestreamId' = $1", [live.id])).rowCount).toBe(1);
    expect((await importComments(live.id, { comments: [comment('u1', 'B7')] })).body.code).toBe('LIVESTREAM_ENDED');
  });

  it('CMT-02 stock goes to the earliest PLATFORM time, not the earliest arrival (FR-CMT-3, FR-PRD-2)', async () => {
    const live = await setup(1);
    await start(live.id);
    const t0 = Date.now() - 60_000;
    // Arrives first, but was written later on the platform.
    const res = await importComments(live.id, {
      comments: [
        comment('late-writer', 'chốt B7', { platformCommentId: `fb-late-${live.id}`, platformCreatedAt: new Date(t0 + 30_000).toISOString() }),
        comment('early-writer', 'B7', { platformCommentId: `fb-early-${live.id}`, platformCreatedAt: new Date(t0).toISOString() }),
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body as ImportResult).ordered).toBe(2);
    expect(await itemsOf(live.b7)).toEqual([
      { status: 'ACTIVE', comment: `fb-early-${live.id}` },
      { status: 'WAITLISTED', comment: `fb-late-${live.id}` },
    ]);
    const flags = await admin.query("SELECT DISTINCT ordering_source FROM live_comments WHERE livestream_id = $1", [live.id]);
    expect(flags.rows).toEqual([{ ordering_source: 'PLATFORM' }]);
  });

  it('CMT-01 a re-delivered comment is ignored; ORD-01 one draft order per customer per live, one item per comment', async () => {
    const live = await setup(5);
    await start(live.id);
    const c = comment('chi-lan', 'B7', { platformCommentId: `dup-${live.id}` });
    expect((await importComments(live.id, { comments: [c] })).body.outcomes).toEqual(['new']);
    expect((await importComments(live.id, { comments: [c] })).body).toMatchObject({ outcomes: ['duplicate'], ordered: 0 });
    await importComments(live.id, { comments: [comment('chi-lan', 'A12 đỏ L x2')] });
    const orders = await admin.query<{ id: string; n: number }>(
      "SELECT o.id, count(oi.*)::int AS n FROM orders o JOIN order_items oi ON oi.order_id = o.id WHERE o.livestream_id = $1 AND o.source = 'COMMENT' GROUP BY o.id",
      [live.id],
    );
    expect(orders.rows).toHaveLength(1);
    expect(orders.rows[0]!.n).toBe(2);
    const order = await h.http().get(`/orders/${orders.rows[0]!.id}`).set(bearer(owner));
    expect(order.body.financial.merchandiseTotal).toBe('500000'); // 200,000 + 2 × 150,000
    expect((await admin.query('SELECT 1 FROM live_comments WHERE platform_comment_id = $1', [`dup-${live.id}`])).rowCount).toBe(1);
  });

  it('CMT-03 editing an ordered comment never changes the order: the edit is recorded and goes to review', async () => {
    const live = await setup(5);
    await start(live.id);
    const id = `edit-${live.id}`;
    await importComments(live.id, { comments: [comment('anh-tung', 'B7', { platformCommentId: id })] });
    const edited = await importComments(live.id, { comments: [comment('anh-tung', 'B7 x3', { platformCommentId: id })] });
    expect(edited.body.outcomes).toEqual(['edited_after_order']);
    const items = await admin.query<{ quantity: number }>('SELECT oi.quantity FROM order_items oi JOIN live_comments lc ON lc.order_item_id = oi.id WHERE lc.platform_comment_id = $1', [id]);
    expect(items.rows).toEqual([{ quantity: 1 }]);
    const history = await admin.query('SELECT previous_text, new_text FROM live_comment_edits e JOIN live_comments c ON c.id = e.comment_id WHERE c.platform_comment_id = $1', [id]);
    expect(history.rows).toEqual([{ previous_text: 'B7', new_text: 'B7 x3' }]);
    const queue = (await h.http().get('/review-queue').set(bearer(owner))).body.items as { kind: string; comment: { platformCommentId: string } }[];
    expect(queue.some((q) => q.kind === 'COMMENT_EDITED' && q.comment.platformCommentId === id)).toBe(true);
  });

  it('PRS-07 an uncertain comment waits for a person; an edit that clears it up is re-parsed and the stale review closed', async () => {
    const live = await setup(5);
    await start(live.id);
    const id = `amb-${live.id}`;
    const first = await importComments(live.id, { comments: [comment('chi-mai', 'A12', { platformCommentId: id })] });
    expect(first.body).toMatchObject({ review: 1, ordered: 0 });
    const fixed = await importComments(live.id, { comments: [comment('chi-mai', 'A12 đỏ M', { platformCommentId: id })] });
    expect(fixed.body).toMatchObject({ outcomes: ['edited'], ordered: 1 });
    const reviews = await admin.query<{ status: string }>('SELECT r.status FROM review_queue_items r JOIN live_comments c ON c.id = r.comment_id WHERE c.platform_comment_id = $1', [id]);
    expect(reviews.rows).toEqual([{ status: 'DISMISSED' }]);
    expect(await itemsOf(live.doM)).toEqual([{ status: 'ACTIVE', comment: id }]);
  });

  it('REV-01 a reviewer creates the line the parser could not, or dismisses; a closed item cannot be resolved again', async () => {
    const live = await setup(5);
    await start(live.id);
    await importComments(live.id, { comments: [comment('rev-1', 'A12 đỏ', { platformCommentId: `r1-${live.id}` }), comment('rev-2', 'A12 B7', { platformCommentId: `r2-${live.id}` })] });
    const open = ((await h.http().get('/review-queue').set(bearer(owner))).body.items as { id: string; reasons: string[]; comment: { platformCommentId: string } }[]).filter((q) => q.comment.platformCommentId.endsWith(live.id));
    const ambiguous = open.find((q) => q.comment.platformCommentId === `r1-${live.id}`)!;
    expect(ambiguous.reasons).toEqual(['VARIANT_AMBIGUOUS']);
    const resolved = await h.http().post(`/review-queue/${ambiguous.id}/resolve`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ action: 'CREATE_ITEM', variantId: live.doL, quantity: 1 });
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    expect(resolved.body).toMatchObject({ status: 'RESOLVED', comment: { parseStatus: 'ORDERED' } });
    expect((await h.http().post(`/review-queue/${ambiguous.id}/resolve`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ action: 'DISMISS' })).body.code).toBe('REVIEW_ALREADY_CLOSED');
    const multi = open.find((q) => q.comment.platformCommentId === `r2-${live.id}`)!;
    const dismissed = await h.http().post(`/review-queue/${multi.id}/resolve`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ action: 'DISMISS', note: 'Khách hỏi giá' });
    expect(dismissed.body).toMatchObject({ status: 'DISMISSED', comment: { parseStatus: 'DISMISSED' } });
    await expectNotInAuditLog(admin, world.a.id, 'review_queue_items.resolution'); // SR-07
  });

  it('CMT-06 CSV paste: quoted fields, platform timestamps; a bad header is refused', async () => {
    const live = await setup(5);
    await start(live.id);
    const csv = ['comment_id,author_id,author_name,text,created_at', `c1-${live.id},u-1,"Nguyễn, Văn A","chốt B7, ship nhanh",2026-11-27T10:00:00Z`, `c2-${live.id},u-2,Trần B,"A12 đỏ size M ""gấp""",2026-11-27T10:00:05Z`].join('\r\n');
    const res = await importComments(live.id, { csv });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ outcomes: ['new', 'new'], ordered: 2 });
    const names = await admin.query<{ author_name: string }>('SELECT author_name FROM live_comments WHERE livestream_id = $1 ORDER BY order_key', [live.id]);
    expect(names.rows.map((r) => r.author_name)).toEqual(['Nguyễn, Văn A', 'Trần B']);
    expect((await importComments(live.id, { csv: 'who,what\nx,y' })).body.code).toBe('CSV_HEADER_INVALID');
  });

  it('CMT-05 concurrent intake on one live never oversells: the livestream lock serializes processing', async () => {
    const live = await setup(1);
    await start(live.id);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => importComments(live.id, { comments: [comment(`racer-${i}`, 'B7')] })));
    for (const r of results) expect(r.status, JSON.stringify(r.body)).toBe(200);
    const statuses = (await itemsOf(live.b7)).map((i) => i.status);
    expect(statuses.filter((s) => s === 'ACTIVE')).toHaveLength(1);
    expect(statuses.filter((s) => s === 'WAITLISTED')).toHaveLength(5);
    expect((await admin.query<{ q: number }>('SELECT sellable_qty AS q FROM product_variants WHERE id = $1', [live.b7])).rows[0]!.q).toBe(0);
  });

  it('WHK-01 a signed simulated webhook becomes a comment and an order line, exactly once', async () => {
    const secret = 'live-webhook-secret-0123456789';
    const pageId = `page-${randomUUID().slice(0, 8)}`;
    const acc = await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Page', simulated: true, webhookSecret: secret });
    const platformLiveId = `live-${randomUUID().slice(0, 8)}`;
    const b7 = await h.http().post('/products').set(bearer(owner)).send({ name: 'Webhook B7', variants: [{ sku: `WB7-${randomUUID().slice(0, 6)}`, price: '99000', sellableQty: 3 }] });
    const live = (await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: (acc.body as { id: string }).id, title: 'FB sim live', platformLiveId })).body as { id: string };
    await h.http().post(`/livestreams/${live.id}/items`).set(bearer(owner)).send({ liveCode: 'B7', productId: (b7.body as { id: string }).id });
    await start(live.id);
    const raw = JSON.stringify({
      eventId: randomUUID(),
      pageId,
      sentAt: new Date(h.clock.now()).toISOString(),
      type: 'live_comment',
      data: { liveId: platformLiveId, commentId: `fbc-${randomUUID()}`, authorId: 'psid-777', authorName: 'Lan Nguyen', text: 'B7 x2', createdAt: new Date(h.clock.now() - 2000).toISOString() },
    });
    const delivered = await h.http().post('/webhooks/facebook_page_sim').set('Content-Type', 'application/json').set('X-Sim-Signature-256', signSimulatedWebhook(raw, secret)).send(raw);
    expect(delivered.body.status).toBe('accepted');
    const processor = h.app.get(ProcessWebhookEvent);
    expect(await processor.execute(world.a.id, delivered.body.id as string)).toBe('processed');
    expect(await processor.execute(world.a.id, delivered.body.id as string)).toBe('skipped');
    const c = await admin.query<{ parse_status: string; is_simulated: boolean; ordering_source: string }>('SELECT parse_status, is_simulated, ordering_source FROM live_comments WHERE webhook_event_id = $1', [delivered.body.id]);
    expect(c.rows).toEqual([{ parse_status: 'ORDERED', is_simulated: true, ordering_source: 'PLATFORM' }]);
    const customer = await admin.query("SELECT 1 FROM customer_identities WHERE tenant_id = $1 AND platform = 'FACEBOOK_PAGE' AND platform_user_id = 'psid-777'", [world.a.id]);
    expect(customer.rowCount).toBe(1);
  });

  it('WHK-02 webhooks of one livestream processed concurrently never deadlock (the livestream is locked before the comment is inserted)', async () => {
    const secret = 'live-webhook-secret-concurrent-01';
    const pageId = `page-${randomUUID().slice(0, 8)}`;
    const acc = await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Page', simulated: true, webhookSecret: secret });
    const platformLiveId = `live-${randomUUID().slice(0, 8)}`;
    const p = await h.http().post('/products').set(bearer(owner)).send({ name: 'Webhook C9', variants: [{ sku: `WC9-${randomUUID().slice(0, 6)}`, price: '99000', sellableQty: 100 }] });
    const live = (await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: (acc.body as { id: string }).id, title: 'concurrent', platformLiveId })).body as { id: string };
    await h.http().post(`/livestreams/${live.id}/items`).set(bearer(owner)).send({ liveCode: 'C9', productId: (p.body as { id: string }).id });
    await start(live.id);
    const ids: string[] = [];
    for (let i = 0; i < 16; i++) {
      const raw = JSON.stringify({
        eventId: randomUUID(),
        pageId,
        sentAt: new Date(h.clock.now()).toISOString(),
        type: 'live_comment',
        data: { liveId: platformLiveId, commentId: `fbc-${randomUUID()}`, authorId: `psid-c-${i}`, authorName: `Khách ${i}`, text: 'C9', createdAt: new Date(h.clock.now() - 1000).toISOString() },
      });
      ids.push((await h.http().post('/webhooks/facebook_page_sim').set('Content-Type', 'application/json').set('X-Sim-Signature-256', signSimulatedWebhook(raw, secret)).send(raw)).body.id as string);
    }
    const processor = h.app.get(ProcessWebhookEvent);
    const outcomes = await Promise.all(ids.map((id) => processor.execute(world.a.id, id)));
    expect(outcomes).toEqual(Array.from({ length: 16 }, () => 'processed'));
    const n = await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM live_comments WHERE livestream_id = $1 AND parse_status = 'ORDERED'", [live.id]);
    expect(n.rows[0]!.n).toBe(16);
  });
});
