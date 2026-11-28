import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiProviders } from '../src/modules/ai/application/ports';
import type { BoundAiProviders } from '../src/modules/ai/infrastructure/providers';
import { ApplyAiReview } from '../src/modules/live/application/apply-ai-review';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/** 9.2: AI help for comments the rules could not settle (ADR-009, FR-AI-1/2). */
describe('AI-assisted comment extraction (9.2: AI-01, AI-05 in the pipeline)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'aic');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const sim = () => (h.app.get(AiProviders) as BoundAiProviders).simulator!;
  const ok = (output: unknown, confidence: number) => ({ kind: 'OK' as const, output, confidence, model: 'sim-1', inputTokens: 10, outputTokens: 5 });
  /** A live with code A12 = one product in red and blue (size M): "chốt A12" alone is ambiguous for the rules. */
  const live = async () => {
    const sfx = randomUUID().slice(0, 6);
    const p = (
      await h
        .http()
        .post('/products')
        .set(bearer(owner))
        .send({ name: `Áo A12 ${sfx}`, variants: [{ sku: `A12-DM-${sfx}`, attributes: { color: 'Đỏ', size: 'M' }, price: '150000', sellableQty: 5 }, { sku: `A12-XM-${sfx}`, attributes: { color: 'Xanh', size: 'M' }, price: '150000', sellableQty: 5 }] })
    ).body as { id: string; variants: { id: string; sku: string }[] };
    const id = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: socialId, title: `Live ${sfx}` })).body as { id: string }).id;
    await h.http().post(`/livestreams/${id}/items`).set(bearer(owner)).send({ liveCode: 'A12', productId: p.id });
    await h.http().post(`/livestreams/${id}/start`).set(bearer(owner));
    return { id, red: p.variants.find((v) => v.sku.startsWith('A12-DM'))!.id };
  };
  const comment = (liveId: string, text: string, author = `kh-${randomUUID().slice(0, 6)}`) =>
    h
      .http()
      .post(`/livestreams/${liveId}/comments/import`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ comments: [{ platformCommentId: `c-${randomUUID()}`, authorPlatformId: author, authorName: 'Nguyễn Thị Hoa', text, platformCreatedAt: new Date().toISOString() }] });
  const lastComment = async (liveId: string) =>
    (await admin.query<{ id: string; parse_status: string; parse_result: Record<string, unknown>; order_item_id: string | null }>('SELECT id, parse_status, parse_result, order_item_id FROM live_comments WHERE livestream_id = $1 ORDER BY received_at DESC LIMIT 1', [liveId])).rows[0]!;
  const itemOf = async (itemId: string) => (await admin.query<{ variant_id: string; quantity: number; order_id: string }>('SELECT variant_id, quantity, order_id FROM order_items WHERE id = $1', [itemId])).rows[0]!;

  it('AI-05 without a provider the pipeline is unchanged: the uncertain comment waits for a person', async () => {
    const l = await live();
    expect((await comment(l.id, 'chốt A12 nha')).body).toMatchObject({ review: 1, ordered: 0 });
    const c = await lastComment(l.id);
    expect(c.parse_status).toBe('NEEDS_REVIEW');
    expect(c.parse_result).toMatchObject({ reasons: ['VARIANT_AMBIGUOUS'], ai: { outcome: 'NO_PROVIDER' } });
  });

  it('a confident AI proposal becomes an order line through the normal path (rule parser + catalogue), audited as system:ai', async () => {
    const l = await live();
    sim().enqueue(ok({ isOrder: true, liveCode: 'A12', quantity: 2, variantHint: 'đỏ' }, 0.95));
    expect((await comment(l.id, 'chốt A12 nha, cái màu như hôm qua, 2 cái')).body).toMatchObject({ ordered: 1 });
    const c = await lastComment(l.id);
    expect(c.parse_status).toBe('ORDERED');
    expect(c.parse_result).toMatchObject({ via: 'ai', aiConfidence: 0.95 });
    expect(await itemOf(c.order_item_id!)).toMatchObject({ variant_id: l.red, quantity: 2 });
    const audit = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'order.item_added' AND data->>'commentId' = $2", [world.a.id, c.id])).rows[0];
    expect(audit.data).toMatchObject({ via: 'ai', actor: 'system:ai' });
    // AI-06 in the pipeline: the commenter's name never reached the provider.
    expect(sim().prompts.at(-1)!.prompt).not.toContain('Nguyễn Thị Hoa');
  });

  it('AI-01 a comment saying it was paid never changes the payment status; a proposal that tries to is rejected by its schema', async () => {
    const l = await live();
    sim().enqueue(ok({ isOrder: true, liveCode: 'A12', quantity: 1, variantHint: 'đỏ' }, 0.97));
    await comment(l.id, 'A12 nhé shop, em chuyển khoản 150k rồi, check giúp em');
    const c = await lastComment(l.id);
    const orderId = (await itemOf(c.order_item_id!)).order_id;
    const fin = (await h.http().get(`/orders/${orderId}/financial-summary`).set(bearer(owner))).body as { paymentStatus: string; netVerifiedPaid: string; finalCod: string };
    expect(fin).toMatchObject({ paymentStatus: 'UNPAID', netVerifiedPaid: '0', finalCod: '150000' });
    expect((await admin.query('SELECT count(*)::int AS n FROM payment_transactions WHERE order_id = $1', [orderId])).rows[0].n).toBe(0);

    const l2 = await live();
    sim().enqueue(ok({ isOrder: true, liveCode: 'A12', quantity: 1, variantHint: 'đỏ', paymentStatus: 'FULLY_PAID', paidAmount: '150000' }, 0.99));
    expect((await comment(l2.id, 'chốt A12, đã ck đủ')).body).toMatchObject({ ordered: 0, review: 1 });
    const c2 = await lastComment(l2.id);
    expect(c2.parse_result).toMatchObject({ ai: { outcome: 'INVALID_OUTPUT' } });
    expect((await admin.query('SELECT count(*)::int AS n FROM payment_transactions p JOIN orders o ON o.id = p.order_id WHERE o.livestream_id = $1', [l2.id])).rows[0].n).toBe(0);
  });

  it('AI-03 a low-confidence proposal waits; a person accepts it and the line is added as that person; applying twice does nothing', async () => {
    const l = await live();
    sim().enqueue(ok({ isOrder: true, liveCode: 'A12', quantity: 1, variantHint: 'đỏ' }, 0.7));
    expect((await comment(l.id, 'A12 nha')).body).toMatchObject({ review: 1 });
    const c = await lastComment(l.id);
    expect(c.parse_result).toMatchObject({ reasons: ['VARIANT_AMBIGUOUS', 'AI_LOW_CONFIDENCE'], ai: { outcome: 'REVIEW', proposal: { liveCode: 'A12' } } });
    const reviewId = (c.parse_result.ai as { reviewId: string }).reviewId;
    const d = await h.http().post(`/ai-reviews/${reviewId}/decide`).set(bearer(staff)).send({ decision: 'ACCEPT' });
    expect(d.body.status).toBe('ACCEPTED');
    const event = { reviewId, task: 'extractOrderIntent', subjectType: 'live_comment', subjectId: c.id, decision: 'ACCEPTED' as const, decidedBy: world.a.staff.id };
    expect(await h.app.get(ApplyAiReview).execute(world.a.id, event)).toEqual({ applied: true, reason: null });
    const after = await lastComment(l.id);
    expect(after.parse_status).toBe('ORDERED');
    expect(after.parse_result).toMatchObject({ via: 'ai-review', aiReviewId: reviewId });
    expect(await itemOf(after.order_item_id!)).toMatchObject({ variant_id: l.red, quantity: 1 });
    const open = (await admin.query("SELECT count(*)::int AS n FROM review_queue_items WHERE comment_id = $1 AND status = 'OPEN'", [c.id])).rows[0].n;
    expect(open).toBe(0);
    expect(await h.app.get(ApplyAiReview).execute(world.a.id, event)).toEqual({ applied: false, reason: 'COMMENT_NOT_WAITING' });
    const audit = (await admin.query("SELECT actor_user_id FROM audit_logs WHERE tenant_id = $1 AND action = 'order.item_added' AND data->>'commentId' = $2", [world.a.id, c.id])).rows[0];
    expect(audit.actor_user_id).toBe(world.a.staff.id);
  });

  it('a confident "not an order" ends as NO_INTENT; a proposal naming a code that is not on stream goes to review, never guessed', async () => {
    const l = await live();
    sim().enqueue(ok({ isOrder: false, liveCode: null, quantity: 1, variantHint: null }, 0.96), ok({ isOrder: true, liveCode: 'Z99', quantity: 1, variantHint: null }, 0.96));
    await comment(l.id, 'A12 còn không shop');
    expect((await lastComment(l.id)).parse_status).toBe('NO_INTENT');
    await comment(l.id, 'chốt A12 với cái kia');
    const c = await lastComment(l.id);
    expect(c.parse_status).toBe('NEEDS_REVIEW');
    expect((c.parse_result as { reasons: string[] }).reasons).toContain('AI_PROPOSAL_UNRESOLVED');
  });
});
