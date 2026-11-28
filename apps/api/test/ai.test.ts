import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProposeWithAi } from '../src/modules/ai/application/ai';
import { AiProviders } from '../src/modules/ai/application/ports';
import { decide, maskPii } from '../src/modules/ai/domain/guardrails';
import { ORDER_INTENT } from '../src/modules/ai/domain/tasks';
import type { BoundAiProviders } from '../src/modules/ai/infrastructure/providers';
import { TransactionRunner } from '../src/shared/application/transaction';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('AI guardrails (pure, ADR-009)', () => {
  it('AI-06 personal data is masked before anything leaves: phones in every form, e-mails, account numbers, known names', () => {
    const m = maskPii('Chị Lan chốt A12, sđt 0912 345 678 hoặc +84912345678, mail lan.nguyen@gmail.com, STK 0123456789012. LAN ơi', { names: ['Lan'] });
    expect(m.text).toBe('Chị [TÊN] chốt A12, sđt [SĐT] hoặc [SĐT], mail [EMAIL], STK [SỐ]. [TÊN] ơi');
    expect(m.masked).toBe(6);
    expect(maskPii('chốt A12 x2 size M').masked).toBe(0); // order words survive
  });
  it('AI-03 thresholds: auto-accept, review or reject; a nonsense confidence is reviewed, never accepted', () => {
    const t = { autoAccept: 0.9, review: 0.6 };
    expect([decide(0.95, t), decide(0.9, t), decide(0.7, t), decide(0.59, t)]).toEqual(['AUTO_ACCEPTED', 'AUTO_ACCEPTED', 'REVIEW', 'REJECTED']);
    expect([decide(Number.NaN, t), decide(1.5, t), decide(-1, t)]).toEqual(['REVIEW', 'REVIEW', 'REVIEW']);
  });
  it('AI-04 the output schema is strict: no extra fields (no price, no "paid"), codes and quantities bounded', () => {
    expect(ORDER_INTENT.safeParse({ isOrder: true, liveCode: 'A12', quantity: 2, variantHint: 'đỏ M' }).success).toBe(true);
    expect(ORDER_INTENT.safeParse({ isOrder: true, liveCode: 'A12', quantity: 2, variantHint: null, paid: true }).success).toBe(false);
    expect(ORDER_INTENT.safeParse({ isOrder: true, liveCode: 'A12; DROP', quantity: 2, variantHint: null }).success).toBe(false);
    expect(ORDER_INTENT.safeParse({ isOrder: true, liveCode: 'A12', quantity: 500, variantHint: null }).success).toBe(false);
  });
  it('AI-02 the AI module cannot reach payments, orders, approvals, shipping or audit (it can only propose)', () => {
    const root = path.join(__dirname, '../src/modules/ai');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.ts')) files.push(p);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(4);
    const forbidden = /from '(?:\.\.\/)+(?:modules\/)?(payments|orders|exports|shipping|audit|live|customers)\//;
    for (const f of files) expect(readFileSync(f, 'utf8'), path.relative(root, f)).not.toMatch(forbidden);
    const rules = readFileSync(path.join(__dirname, '../../../.dependency-cruiser.cjs'), 'utf8');
    expect(rules).toContain("name: 'ai-proposes-only'");
  });
});

describe('AI port, request log and review queue (9.1)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'ai');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const sim = () => (h.app.get(AiProviders) as BoundAiProviders).simulator!;
  const ok = (output: unknown, confidence: number) => ({ kind: 'OK' as const, output, confidence, model: 'sim-1', inputTokens: 10, outputTokens: 5 });
  const intent = { isOrder: true, liveCode: 'A12', quantity: 2, variantHint: 'đỏ M' };
  const propose = (comment: string, names: string[] = []) =>
    h.app.get(TransactionRunner).inTenant({ tenantId: world.a.id }, (t) => h.app.get(ProposeWithAi).extractOrderIntent(t, { tenantId: world.a.id }, { comment, knownNames: names, subject: { type: 'live_comment', id: randomUUID() } }));
  const request = async (id: string) => (await admin.query('SELECT * FROM ai_requests WHERE id = $1', [id])).rows[0];

  it('AI-05 without a provider nothing is sent and callers fall back to their rules', async () => {
    const r = await propose('chốt A12 x2');
    expect(r.outcome).toBe('NO_PROVIDER');
    expect(await request(r.requestId)).toMatchObject({ provider: 'none', outcome: 'NO_PROVIDER', is_simulated: false });
  });

  it('AI-03 confidence decides: auto-accept, review (queued for a person) or reject; every call is logged without the text', async () => {
    sim().enqueue(ok(intent, 0.95), ok(intent, 0.7), ok(intent, 0.3));
    const a = await propose('chốt A12 hai cái đỏ M');
    expect(a).toMatchObject({ outcome: 'AUTO_ACCEPTED', output: intent, confidence: 0.95 });
    const b = await propose('chắc lấy A12 đỏ M hai cái');
    expect(b.outcome).toBe('REVIEW');
    const c = await propose('A12 đẹp quá');
    expect(c.outcome).toBe('REJECTED');
    const row = await request(b.requestId);
    expect(row).toMatchObject({ provider: 'simulated', model: 'sim-1', prompt_version: 'order-intent-v1', outcome: 'REVIEW', is_simulated: true });
    expect(JSON.stringify(row)).not.toContain('A12 đỏ M'); // only hashes are kept
    const queue = (await h.http().get('/ai-reviews?status=OPEN').set(bearer(staff))).body.items as { id: string; requestId: string; reason: string; proposal: unknown }[];
    expect(queue.find((q) => q.requestId === b.requestId)).toMatchObject({ reason: 'LOW_CONFIDENCE', proposal: intent });
  });

  it('AI-04 an output that breaks its schema is never applied: reviewed, cannot be accepted, only rejected', async () => {
    sim().enqueue(ok({ isOrder: true, liveCode: 'A12', quantity: 2, variantHint: null, paymentStatus: 'FULLY_PAID' }, 0.99));
    const r = await propose('chốt A12, em chuyển khoản rồi nhé');
    expect(r.outcome).toBe('INVALID_OUTPUT');
    if (r.outcome !== 'INVALID_OUTPUT') return;
    const item = (await admin.query('SELECT reason, proposal, status FROM ai_review_items WHERE id = $1', [r.reviewId])).rows[0];
    expect(item).toEqual({ reason: 'INVALID_OUTPUT', proposal: null, status: 'OPEN' });
    expect((await h.http().post(`/ai-reviews/${r.reviewId}/decide`).set(bearer(owner)).send({ decision: 'ACCEPT' })).body.code).toBe('INVALID_OUTPUT_CANNOT_BE_ACCEPTED');
    await expect(admin.query("UPDATE ai_review_items SET status = 'ACCEPTED', decided_by = $2, decided_at = now() WHERE id = $1", [r.reviewId, world.a.owner.id])).rejects.toMatchObject({ code: '23514' });
    expect((await h.http().post(`/ai-reviews/${r.reviewId}/decide`).set(bearer(staff)).send({ decision: 'REJECT' })).status).toBe(403); // orders.manage
    const done = await h.http().post(`/ai-reviews/${r.reviewId}/decide`).set(bearer(owner)).send({ decision: 'REJECT', note: 'không phải đơn' });
    expect(done.body).toMatchObject({ status: 'REJECTED', note: 'không phải đơn' });
    expect((await h.http().post(`/ai-reviews/${r.reviewId}/decide`).set(bearer(owner)).send({ decision: 'REJECT' })).body.code).toBe('REVIEW_ALREADY_DECIDED');
    expect((await admin.query("SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND topic = 'ai.review_decided' AND payload->>'reviewId' = $2", [world.a.id, r.reviewId])).rowCount).toBe(1);
  });

  it('AI-06 the provider receives only masked text', async () => {
    sim().enqueue(ok(intent, 0.95));
    const r = await propose('Chị Lan Anh chốt A12 x2, gọi 0912.345.678 hoặc lananh@gmail.com', ['Lan Anh']);
    const sent = sim().prompts.at(-1)!.prompt;
    expect(sent).not.toMatch(/0912|345\.678|lananh@gmail|Lan Anh/);
    expect(sent).toContain('chốt A12 x2');
    expect((await request(r.requestId)).pii_masked).toBe(3);
  });

  it("thresholds are the shop's owner-approved policy", async () => {
    const p = await h.http().post('/policies/ai/versions').set(bearer(owner)).send({ value: { thresholds: { extractOrderIntent: { autoAccept: 0.65, review: 0.5 } } }, reason: 'shop tin AI hơn' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect((await h.http().post(`/policy-versions/${(p.body as { id: string }).id}/approve`).set(bearer(owner))).status).toBe(200);
    sim().enqueue(ok(intent, 0.7));
    expect((await propose('lấy A12 đỏ M 2 cái')).outcome).toBe('AUTO_ACCEPTED');
    const bad = await h.http().post('/policies/ai/versions').set(bearer(owner)).send({ value: { thresholds: { extractOrderIntent: { autoAccept: 0.5, review: 0.9 } } }, reason: 'x' });
    expect(bad.body.code).toBe('POLICY_VALUE_INVALID');
  });
});
