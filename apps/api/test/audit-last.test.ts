import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AiProviders } from '../src/modules/ai/application/ports';
import type { BoundAiProviders } from '../src/modules/ai/infrastructure/providers';
import { AuditLog, type AuditEventInput } from '../src/modules/audit/application/audit-log.port';
import { PgAuditLog } from '../src/modules/audit/infrastructure/pg-audit-log';
import { CustomerRepository } from '../src/modules/customers/application/ports';
import { signSimulatedWebhook } from '../src/modules/integrations/infrastructure/adapters/facebook-page-sim/webhook-source';
import { ApplyAiReview } from '../src/modules/live/application/apply-ai-review';
import { ProcessWebhookEvent } from '../src/modules/live/application/use-cases';
import { AutoSendMessage } from '../src/modules/messaging/application/messaging';
import { MessagingRepository } from '../src/modules/messaging/application/ports';
import { OrderService } from '../src/modules/orders/application/order-service';
import { OrderRepository } from '../src/modules/orders/application/ports';
import { RefreshOrderSummaries } from '../src/modules/orders/application/use-cases';
import { MONEY_POLICIES, PolicyReader, PolicyRepository } from '../src/modules/policies/application/policies';
import { POLICY_DEFAULTS } from '../src/modules/policies/domain/policies';
import type { Tx } from '../src/shared/application/transaction';
import { Db } from '../src/shared/infrastructure/db/db';
import { execute, queryOne } from '../src/shared/infrastructure/db/sql';
import { adminPool, appPool, bearer, createHarness, login, testConfig, type Harness } from './support/harness';
import { holdNext, lockProbe } from './support/locks';
import { createWorld } from './support/world';

interface Answer {
  status: number;
  body: Record<string, unknown>;
}
const VARIANT = 'SELECT 1 FROM product_variants WHERE id';
const pidOf = async (t: Tx) => (await queryOne(t, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid;
/** A step of one side that the other side waits for. */
const signal = () => {
  let give!: () => void;
  const given = new Promise<void>((r) => (give = r));
  return { give, given };
};
/** 'done' when the call answers while the other side is still open, 'waits' when it does not. */
const soon = (call: Promise<unknown>) => Promise.race([call.then(() => 'done'), new Promise<string>((r) => setTimeout(() => r('waits'), 5_000))]);

/** ADR-023, LO-1: a transaction keeps its audit entries and writes them just before its commit. */
describe('audit entries are written last (LOR-01 to 03, 05)', { timeout: 30_000 }, () => {
  const admin: pg.Pool = adminPool();
  const app: pg.Pool = appPool();
  const { holding, waitsFor, auditLocks } = lockProbe(admin);
  const db = new Db(testConfig());
  const log = new PgAuditLog();
  let tenantId: string;
  let variant: string;
  beforeAll(async () => {
    tenantId = (await createWorld(admin, 'last')).a.id;
    const product = (await admin.query<{ id: string }>("INSERT INTO products (tenant_id, name) VALUES ($1, 'Áo') RETURNING id", [tenantId])).rows[0]!.id;
    variant = (await admin.query<{ id: string }>('INSERT INTO product_variants (tenant_id, product_id, sku, price) VALUES ($1, $2, $3, 99000) RETURNING id', [tenantId, product, `V-${randomUUID().slice(0, 8)}`])).rows[0]!.id;
  });
  afterAll(async () => {
    await db.onModuleDestroy();
    await app?.end();
    await admin?.end();
  });

  const entry = (entityId: string, action = 'test.entry', data: Record<string, unknown> = {}): AuditEventInput => ({ tenantId, actorUserId: null, action, entityType: 'test', entityId, data });
  const inShop = <T>(fn: (t: Tx) => Promise<T>) => db.inTenant({ tenantId }, fn);
  /** The entries about these things, in the order of the chain. */
  const written = async (...entities: string[]) =>
    (await admin.query<{ action: string; entity: string; seq: number }>('SELECT action, entity_id AS entity, seq::int AS seq FROM audit_logs WHERE tenant_id = $1 AND entity_id = ANY($2) ORDER BY seq', [tenantId, entities])).rows;
  const actions = async (...entities: string[]) => (await written(...entities)).map((e) => e.action);

  it('LOR-01 a transaction that has recorded an entry and then waits for a row does not hold the audit lock of the shop; the entry is there after its commit', async () => {
    const entity = randomUUID();
    let waiting!: Promise<void>;
    await holding(VARIANT, variant, async (holder) => {
      waiting = inShop(async (t) => {
        await log.record(t, entry(entity));
        await execute(t, 'SELECT 1 FROM product_variants WHERE id = $1 FOR UPDATE', [variant]);
      });
      expect(await auditLocks(await waitsFor(holder))).toBe(0);
      expect(await actions(entity)).toEqual([]);
    });
    await waiting;
    expect(await actions(entity)).toEqual(['test.entry']);
  });

  it('LOR-02 a transaction does not wait for the entries of another one; the entries of each stand together in the order of the calls, those of the first to commit first, and the chain is whole', async () => {
    const [first, second] = [randomUUID(), randomUUID()];
    const [recorded, go] = [signal(), signal()];
    const slow = inShop(async (t) => {
      await log.record(t, entry(first, 'test.first_a'));
      await log.record(t, entry(first, 'test.first_b'));
      recorded.give();
      await go.given;
      await log.record(t, entry(first, 'test.first_c'));
    });
    await recorded.given;
    const quick = inShop(async (t) => {
      await log.record(t, entry(second, 'test.second_a'));
      await log.record(t, entry(second, 'test.second_b'));
    });
    try {
      expect(await soon(quick)).toBe('done');
    } finally {
      go.give();
      await Promise.all([slow, quick]);
    }
    expect(await actions(first, second)).toEqual(['test.second_a', 'test.second_b', 'test.first_a', 'test.first_b', 'test.first_c']);

    const many = Array.from({ length: 8 }, () => randomUUID());
    const steps = ['test.step_a', 'test.step_b', 'test.step_c'];
    await Promise.all(
      many.map((e) =>
        inShop(async (t) => {
          for (const step of steps) {
            await log.record(t, entry(e, step));
            await pidOf(t); // something in between, so the transactions really mix
          }
        }),
      ),
    );
    const rows = await written(...many);
    for (const e of many) {
      const mine = rows.filter((r) => r.entity === e);
      expect(mine.map((r) => r.action)).toEqual(steps);
      expect(mine.map((r) => r.seq - mine[0]!.seq)).toEqual([0, 1, 2]);
    }
    expect(await inShop((t) => log.verifyCurrentTenant(t))).toMatchObject({ ok: true });
  });

  it('LOR-02 an entry holds what was handed over at the call, not what the caller made of it before the commit', async () => {
    const [entity, data] = [randomUUID(), { note: 'at the call' }];
    await inShop(async (t) => {
      await log.record(t, entry(entity, 'test.entry', data));
      data.note = 'changed later';
    });
    expect((await admin.query("SELECT data->>'note' AS note FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2", [tenantId, entity])).rows).toEqual([{ note: 'at the call' }]);
  });

  it('LOR-03 an entry the database refuses: nothing of the transaction is stored and the error names the action; after a rollback the next transaction on the same connection gets none of the old entries and loses none of its own', async () => {
    const own = new Db(testConfig()); // its connections are used by this test only
    try {
      const [refused, undone, next] = [randomUUID(), randomUUID(), randomUUID()];
      const pids: number[] = [];
      const run = (id: string, data: Record<string, unknown>, end?: Error) =>
        own.inTenant({ tenantId }, async (t) => {
          pids.push(await pidOf(t));
          await execute(t, "INSERT INTO customers (tenant_id, id, display_name) VALUES ($1, $2, 'LOR-03')", [tenantId, id]);
          await log.record(t, entry(id, 'test.fine'));
          await log.record(t, entry(id, 'test.refused', data));
          if (end) throw end;
        });
      const withNul = `a${String.fromCharCode(0)}b`; // no jsonb value can hold it
      await expect(run(refused, { note: withNul })).rejects.toMatchObject({ code: '22P05', message: expect.stringContaining('test.refused') });
      await expect(run(undone, {}, new Error('the use case failed'))).rejects.toThrow('the use case failed');
      await run(next, {});
      expect(new Set(pids).size).toBe(1);
      expect(await actions(refused, undone, next)).toEqual(['test.fine', 'test.refused']);
      expect((await admin.query<{ id: string }>('SELECT id FROM customers WHERE id = ANY($1)', [[refused, undone, next]])).rows.map((r) => r.id)).toEqual([next]);
    } finally {
      await own.onModuleDestroy();
    }
  });

  it('LOR-05 after the end of a transaction an entry and a statement are refused, also while its entries are written; an entry without a transaction of Db is refused', async () => {
    const entity = randomUUID();
    let t!: Tx;
    const late = () => log.record(t, entry(entity));
    const refusedAfterEnd = async () => {
      await expect(late()).rejects.toThrow('ended');
      await expect(execute(t, 'SELECT 1')).rejects.toThrow('ended');
    };
    await inShop((x) => Promise.resolve(void (t = x)));
    await refusedAfterEnd();
    await expect(inShop((x) => ((t = x), Promise.reject(new Error('undone'))))).rejects.toThrow('undone');
    await refusedAfterEnd();

    let during!: Promise<string>;
    await inShop(async (x) => {
      t = x;
      await log.record(x, entry(entity, 'test.kept'));
      // Comes while the entry above is on its way to the database: too late, and never lost without a word.
      during = new Promise((r) => setImmediate(r)).then(late).then(
        () => 'recorded',
        (e: unknown) => (e as Error).message,
      );
    });
    expect(await during).toContain('ended');
    expect(await actions(entity)).toEqual(['test.kept']);

    const client = await app.connect();
    try {
      for (const other of [client, { query: () => Promise.resolve({ rows: [], rowCount: 0 }) }]) await expect(log.record(other as unknown as Tx, entry(entity))).rejects.toThrow('transaction of Db');
    } finally {
      client.release();
    }
  });
});

/**
 * ADR-023 §2, "Three gaps": before LO-1, the early audit lock kept these pairs apart. Each interleaving is forced: one side stops
 * while it holds its locks, and the other one must come to wait, or must not.
 */
describe('the gaps that the early audit lock covered (LOR-06 to 08, 10, 11)', { timeout: 90_000 }, () => {
  const admin: pg.Pool = adminPool();
  const { holding, waitsFor, isFree } = lockProbe(admin);
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** A shop for each test: an approved policy cannot be taken back. */
  const shop = async () => {
    const { a } = await createWorld(admin, 'gaps');
    const owner = (await login(h, a.owner, a.slug)).accessToken;
    const send = (method: 'post' | 'patch', url: string, body: object, version?: unknown): Promise<Answer> => {
      const r = h.http()[method](url).set(bearer(owner)).set('Idempotency-Key', randomUUID());
      if (version !== undefined) void r.set('If-Match', `"${String(version)}"`);
      return r.send(body).then((x) => ({ status: x.status, body: x.body as Record<string, unknown> }));
    };
    const post = (url: string, body: object = {}, version?: unknown) => send('post', url, body, version);
    const ok = async (answer: Promise<Answer>) => {
      const r = await answer;
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
      return r.body;
    };
    const idOf = async (answer: Promise<Answer>) => (await ok(answer)).id as string;
    const secret = randomUUID();
    const pageId = `page-${randomUUID().slice(0, 8)}`;
    const account = await idOf(post('/social-accounts', { platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Page', simulated: true, webhookSecret: secret }));
    /** A running livestream. A code has one variant, or two that a comment does not tell apart. */
    const live = async (codes: Record<string, 1 | 2>) => {
      const platformLiveId = `live-${randomUUID().slice(0, 8)}`;
      const id = await idOf(post('/livestreams', { socialAccountId: account, title: 'Live', platformLiveId }));
      const variants: Record<string, string> = {};
      for (const [code, n] of Object.entries(codes)) {
        const sku = `${code}-${randomUUID().slice(0, 6)}`;
        const colors = ['Đỏ', 'Xanh'].slice(0, n);
        const p = (await ok(post('/products', { name: sku, variants: colors.map((color, i) => ({ sku: `${sku}-${i}`, ...(n > 1 ? { attributes: { color } } : {}), price: '200000', sellableQty: 50 })) }))) as { id: string; variants: { id: string }[] };
        variants[code] = p.variants[0]!.id;
        await ok(post(`/livestreams/${id}/items`, { liveCode: code, productId: p.id }));
      }
      await ok(post(`/livestreams/${id}/start`));
      return { id, platformLiveId, variants };
    };
    /** Comments [author, text], in the order they were written. */
    const batch = (liveId: string, comments: [string, string][]) =>
      post(`/livestreams/${liveId}/comments/import`, {
        comments: comments.map(([author, text], i) => ({ platformCommentId: `c-${randomUUID()}`, authorPlatformId: author, authorName: author, text, platformCreatedAt: new Date(Date.now() - 60_000 + i * 1000).toISOString() })),
      });
    const propose = (key: string, value: object) => idOf(post(`/policies/${key}/versions`, { value, reason: 'Theo quyết định của chủ shop' }));
    const approve = (id: string) => post(`/policy-versions/${id}/approve`);
    return {
      tenantId: a.id,
      staffId: a.staff.id,
      secret,
      pageId,
      post,
      patch: (url: string, body: object, version: unknown) => send('patch', url, body, version),
      ok,
      idOf,
      live,
      batch,
      propose,
      approve,
      customer: (name: string) => idOf(post('/customers', { displayName: name, phone: '0912345678' })),
      order: (customerId: string, variantId: string) => post('/orders', { customerId, items: [{ variantId, quantity: 1 }] }),
      /** As the worker does with `policy.activated`: the approval, then every summary of the shop again. */
      approveAndRefresh: async (id: string) => {
        const r = await approve(id);
        await h.app.get(RefreshOrderSummaries).execute(a.id);
        return r;
      },
      /** The payment status in the stored summary of every order: it tells which payment rules were used. */
      statuses: async () => (await admin.query<{ s: string }>('SELECT s.payment_status AS s FROM orders o JOIN order_payment_summaries s ON s.order_id = o.id WHERE o.tenant_id = $1 ORDER BY o.created_at, o.id', [a.id])).rows.map((r) => r.s),
      review: async (liveId: string) => (await admin.query<{ id: string }>("SELECT r.id FROM review_queue_items r JOIN live_comments c ON c.id = r.comment_id WHERE c.livestream_id = $1 AND r.status = 'OPEN'", [liveId])).rows[0]!.id,
    };
  };
  type Shop = Awaited<ReturnType<typeof shop>>;
  /** Without a deposit an order is UNPAID by default, and DEPOSIT_PENDING under this one. */
  const DEPOSIT = { depositRequired: true, blockWithoutRequiredDeposit: true, blockOnPaymentFailed: false };

  describe('LOR-07 a payment policy is approved while orders are created', () => {
    it.each([{ before: 'a version was approved before' }, { before: 'nothing was ever approved' }])('a batch that has already created an order: the approval waits, and then every order has its summary under the new rules ($before)', async ({ before }) => {
      const s = await shop();
      if (before.startsWith('a version')) await s.ok(s.approve(await s.propose('payment_rules', POLICY_DEFAULTS.payment_rules)));
      const live = await s.live({ B7: 1, C8: 1 });
      const next = await s.propose('payment_rules', DEPOSIT);
      let importing!: Promise<Answer>;
      let approving!: Promise<Answer>;
      await holding(VARIANT, live.variants.C8!, async (holder) => {
        importing = s.batch(live.id, [['Lan', 'chốt B7'], ['Mai', 'chốt C8']]);
        const importer = await waitsFor(holder); // Lan has her order, Mai waits for the product
        approving = s.approveAndRefresh(next);
        expect(await Promise.race([approving.then(() => 'approved'), waitsFor(importer).then(() => 'waits')])).toBe('waits');
      });
      expect((await importing).body).toMatchObject({ ordered: 2 });
      expect((await approving).status).toBe(200);
      expect(await s.statuses()).toEqual(['DEPOSIT_PENDING', 'DEPOSIT_PENDING']);
    });

    // Every flow that can create an order (ADR-023 §2, first row of the table).
    const flows: Record<string, (s: Shop) => Promise<() => Promise<unknown>>> = {
      'an order made by hand': async (s) => {
        const [live, customer] = [await s.live({ B7: 1 }), await s.customer('Chị Hoa')];
        return () => s.ok(s.order(customer, live.variants.B7!));
      },
      'an import of comments': async (s) => {
        const live = await s.live({ B7: 1 });
        return () => s.ok(s.batch(live.id, [['Lan', 'chốt B7']]));
      },
      'a comment from the platform': async (s) => {
        const live = await s.live({ B7: 1 });
        const now = h.clock.now();
        const data = { liveId: live.platformLiveId, commentId: `c-${randomUUID()}`, authorId: 'psid-lan', authorName: 'Lan', text: 'chốt B7', createdAt: new Date(now - 2000).toISOString() };
        const raw = JSON.stringify({ eventId: randomUUID(), pageId: s.pageId, sentAt: new Date(now).toISOString(), type: 'live_comment', data });
        const r = await h.http().post('/webhooks/facebook_page_sim').set('Content-Type', 'application/json').set('X-Sim-Signature-256', signSimulatedWebhook(raw, s.secret)).send(raw);
        expect(r.body.status, JSON.stringify(r.body)).toBe('accepted');
        return async () => expect(await h.app.get(ProcessWebhookEvent).execute(s.tenantId, r.body.id as string)).toBe('processed');
      },
      'a consolidation with a comment that is still pending': async (s) => {
        const live = await s.live({ B7: 1 });
        await admin.query(
          "INSERT INTO live_comments (tenant_id, livestream_id, platform, platform_comment_id, author_platform_id, author_name, raw_text, ordering_source) VALUES ($1, $2, 'MANUAL', $3, 'Lan', 'Lan', 'chốt B7', 'ARRIVAL')",
          [s.tenantId, live.id, randomUUID()],
        );
        await s.ok(s.post(`/livestreams/${live.id}/end`));
        return () => s.ok(s.post(`/livestreams/${live.id}/consolidate`));
      },
      'a review that is decided by a person': async (s) => {
        const live = await s.live({ A12: 2 });
        await s.ok(s.batch(live.id, [['Lan', 'chốt A12']]));
        const review = await s.review(live.id);
        return () => s.ok(s.post(`/review-queue/${review}/resolve`, { action: 'CREATE_ITEM', variantId: live.variants.A12!, quantity: 1 }));
      },
      'an AI proposal that a person accepted': async (s) => {
        const live = await s.live({ A12: 2 });
        const ai = (h.app.get(AiProviders) as BoundAiProviders).simulator!;
        ai.enqueue({ kind: 'OK', output: { isOrder: true, liveCode: 'A12', quantity: 1, variantHint: 'đỏ' }, confidence: 0.7, model: 'sim-1', inputTokens: 10, outputTokens: 5 });
        await s.ok(s.batch(live.id, [['Lan', 'chốt A12']]));
        const c = (await admin.query<{ id: string; review: string }>("SELECT id, parse_result->'ai'->>'reviewId' AS review FROM live_comments WHERE livestream_id = $1", [live.id])).rows[0]!;
        await s.ok(s.post(`/ai-reviews/${c.review}/decide`, { decision: 'ACCEPT' }));
        const event = { reviewId: c.review, task: 'extractOrderIntent', subjectType: 'live_comment', subjectId: c.id, decision: 'ACCEPTED' as const, decidedBy: s.staffId };
        return async () => expect(await h.app.get(ApplyAiReview).execute(s.tenantId, event)).toEqual({ applied: true, reason: null });
      },
    };
    const CUSTOMER_ORDER_STOCK = ['customers', 'customer_identities', 'orders', 'order_items', 'order_payment_summaries', 'product_variants', 'stock_reservations'];

    it.each(Object.keys(flows))('%s waits for an approval that is under way before it touches a customer, an order or the stock, and then uses the new rules', async (name) => {
      const s = await shop();
      const run = await flows[name]!(s);
      const next = await s.propose('payment_rules', DEPOSIT);
      const held = holdNext(h.app.get(PolicyRepository), 'activate'); // the new version is ACTIVE, not committed
      const approving = s.approve(next);
      let running!: Promise<unknown>;
      try {
        const approval = await held.pid;
        running = run();
        const flow = await waitsFor(approval);
        const touched = await admin.query<{ t: string }>(
          "SELECT DISTINCT c.relname AS t FROM pg_locks l JOIN pg_class c ON c.oid = l.relation WHERE l.pid = $1 AND l.locktype = 'relation' AND l.mode IN ('RowShareLock', 'RowExclusiveLock') ORDER BY 1",
          [flow],
        );
        const tables = touched.rows.map((r) => r.t);
        expect(tables).toContain('policy_heads');
        expect(tables.includes('livestreams')).toBe(name !== 'an order made by hand'); // the livestream comes before the policies
        expect(tables.filter((t) => CUSTOMER_ORDER_STOCK.includes(t))).toEqual([]);
      } finally {
        held.release();
      }
      expect((await approving).status).toBe(200);
      await running;
      expect(await s.statuses()).toEqual(['DEPOSIT_PENDING']);
    });

    it('an order is never stored without the lock on the payment policies, also when an earlier transaction on the same connection had it', async () => {
      const s = await shop();
      const [live, customer] = [await s.live({ B7: 1 }), await s.customer('Chị Hoa')];
      const own = new Db(testConfig());
      try {
        const pids: number[] = [];
        const draft = (first: (t: Tx) => Promise<void>) =>
          own.inTenant({ tenantId: s.tenantId }, async (t) => {
            pids.push(await pidOf(t));
            await first(t);
            return h.app.get(OrderService).ensureLiveDraft(t, { tenantId: s.tenantId, userId: null }, customer, live.id);
          });
        await expect(own.inTenant({ tenantId: s.tenantId }, async (t) => (pids.push(await pidOf(t)), h.app.get(PolicyReader).lock(t, MONEY_POLICIES)))).resolves.toBeUndefined();
        await expect(draft(() => Promise.resolve())).rejects.toThrow('payment policies');
        await expect(draft((t) => h.app.get(PolicyReader).lock(t, ['shipping_fee']))).rejects.toThrow('payment policies');
        expect(await draft((t) => h.app.get(PolicyReader).lock(t, MONEY_POLICIES))).toMatchObject({ status: 'DRAFT', customerId: customer });
        expect(new Set(pids).size).toBe(1);
      } finally {
        await own.onModuleDestroy();
      }
    });
  });

  it('LOR-08 two livestreams with the same new buyer at the same moment: both batches succeed, and there is one customer with one entry', async () => {
    const s = await shop();
    const [one, two] = [await s.live({ B7: 1 }), await s.live({ C8: 1, D9: 1 })];
    // The first batch stops when the buyer is stored, before its commit.
    const held = holdNext(h.app.get(AuditLog), 'record', (args) => (args[1] as AuditEventInput).action === 'customer.created');
    const first = s.batch(one.id, [['Yen', 'chốt B7']]);
    let second!: Promise<Answer>;
    try {
      const importer = await held.pid;
      second = s.batch(two.id, [['Binh', 'chốt C8'], ['Yen', 'chốt D9']]);
      await waitsFor(importer);
    } finally {
      held.release();
    }
    expect((await first).body).toMatchObject({ ordered: 1 });
    expect(await second).toMatchObject({ status: 200, body: { ordered: 2 } });
    const yen = await admin.query<{ id: string; orders: number; created: number }>(
      `SELECT c.id, (SELECT count(*)::int FROM orders o WHERE o.customer_id = c.id) AS orders,
              (SELECT count(*)::int FROM audit_logs l WHERE l.tenant_id = c.tenant_id AND l.action = 'customer.created' AND l.entity_id = c.id::text) AS created
         FROM customers c JOIN customer_identities i ON i.customer_id = c.id WHERE c.tenant_id = $1 AND i.platform_user_id = 'Yen'`,
      [s.tenantId],
    );
    expect(yen.rows).toEqual([{ id: expect.any(String), orders: 2, created: 1 }]);
    expect((await admin.query('SELECT 1 FROM customers WHERE tenant_id = $1', [s.tenantId])).rowCount).toBe(2); // no orphan of the second batch
  });

  describe('LOR-06 a withdrawal of the consent and a message to the customer', () => {
    const TEMPLATE = 'don_da_gui';
    const reachable = async () => {
      const s = await shop();
      const live = await s.live({ B7: 1 });
      const customerId = await s.customer('Chị Hoa');
      const orderId = await s.idOf(s.order(customerId, live.variants.B7!));
      await s.ok(s.post('/message-templates', { key: TEMPLATE, purpose: 'ORDER_UPDATES', risk: 'LOW', body: 'Chào {{ten_khach}}, đơn {{ma_don}}.' }));
      await s.ok(s.approve(await s.propose('messaging', { autoSendTemplates: [TEMPLATE] })));
      const consent = (action: 'GRANTED' | 'WITHDRAWN') => s.post(`/customers/${customerId}/consents`, { purpose: 'ORDER_UPDATES', channel: 'ZALO', action, noticeVersion: 'v1' });
      await s.ok(consent('GRANTED'));
      const p = { templateKey: TEMPLATE, customerId, orderId, contactChannel: 'ZALO' as const };
      const send: Record<string, () => Promise<{ outcome: string; reason?: string }>> = {
        automatically: async () => {
          const r = await h.app.get(AutoSendMessage).execute(s.tenantId, p);
          return { outcome: r.outcome, reason: r.outcome === 'REFUSED' ? (await admin.query<{ r: string }>('SELECT refusal_reason AS r FROM messages WHERE id = $1', [r.messageId])).rows[0]!.r : undefined };
        },
        'by hand': async () => {
          const m = await s.idOf(s.post('/messages', p));
          const r = await s.ok(s.post(`/messages/${m}/send`));
          return { outcome: r.status as string, reason: (r.refusalReason as string | null) ?? undefined };
        },
      };
      const withdrawnBeforeSent = async () =>
        (await admin.query("SELECT 1 FROM messages m JOIN consent_records c ON c.customer_id = m.customer_id AND c.action = 'WITHDRAWN' WHERE m.customer_id = $1 AND m.status = 'SENT' AND c.recorded_at < m.decided_at", [customerId])).rowCount;
      return { s, live, customerId, consent, send, withdrawnBeforeSent, newOrder: () => s.order(customerId, live.variants.B7!) };
    };

    it.each(['automatically', 'by hand'])('the withdrawal comes first: a message sent %s waits for it and is refused; a new order of the customer waits for neither', async (how) => {
      const x = await reachable();
      const held = holdNext(h.app.get(CustomerRepository), 'addConsent');
      const withdrawing = x.consent('WITHDRAWN');
      let sending!: Promise<unknown>;
      try {
        const withdrawal = await held.pid;
        sending = x.send[how]!();
        await waitsFor(withdrawal);
        // The customer is locked before the message: an erasure takes them in this order too. One that is sent automatically is not stored yet.
        const drafts = (await admin.query<{ id: string }>('SELECT id FROM messages WHERE customer_id = $1', [x.customerId])).rows;
        expect(drafts).toHaveLength(how === 'by hand' ? 1 : 0);
        for (const m of drafts) expect(await isFree('messages', m.id)).toBe(true);
        const ordering = x.newOrder();
        expect(await soon(ordering)).toBe('done');
        await x.s.ok(ordering);
      } finally {
        held.release();
      }
      expect((await withdrawing).status).toBe(201);
      expect(await sending).toEqual({ outcome: 'REFUSED', reason: 'CONSENT_WITHDRAWN' });
      expect(await x.withdrawnBeforeSent()).toBe(0);
    });

    it.each(['automatically', 'by hand'])('the message comes first: a withdrawal waits until it is stored as sent (%s); a new order of the customer waits for neither', async (how) => {
      const x = await reachable();
      const held = holdNext(h.app.get(MessagingRepository), 'decideMessage'); // delivered and marked as sent, not committed
      const sending = x.send[how]!();
      let withdrawing!: Promise<Answer>;
      try {
        const message = await held.pid;
        withdrawing = x.consent('WITHDRAWN');
        expect(await Promise.race([withdrawing.then(() => 'stored'), waitsFor(message).then(() => 'waits')])).toBe('waits');
        const ordering = x.newOrder();
        expect(await soon(ordering)).toBe('done');
        await x.s.ok(ordering);
      } finally {
        held.release();
      }
      expect(await sending).toEqual({ outcome: 'SENT', reason: undefined });
      expect((await withdrawing).status).toBe(201);
      expect(await x.withdrawnBeforeSent()).toBe(0);
    });
  });

  it('LOR-10 an edit of an unrelated order is done while a batch of comments is still running', async () => {
    const s = await shop();
    const live = await s.live({ B7: 1, C8: 1, D9: 1 });
    const orderId = await s.idOf(s.order(await s.customer('Chị Hoa'), live.variants.D9!));
    let importing!: Promise<Answer>;
    let editing!: Promise<Answer>;
    await holding(VARIANT, live.variants.C8!, async (holder) => {
      importing = s.batch(live.id, [['Lan', 'chốt B7'], ['Mai', 'chốt C8']]);
      await waitsFor(holder); // Lan has her order, with its entries
      const { version } = (await admin.query<{ version: number }>('SELECT version FROM orders WHERE id = $1', [orderId])).rows[0]!;
      editing = s.patch(`/orders/${orderId}`, { notes: 'giao buổi sáng' }, version);
      expect(await soon(editing)).toBe('done');
    });
    expect((await editing).status).toBe(200);
    expect((await importing).body).toMatchObject({ ordered: 2 });
  });

  it('LOR-11 a batch of comments and a change by staff that take the same product (CONS-1b): the batch waits for the product, and both finish', async () => {
    const s = await shop();
    const live = await s.live({ B7: 1, C8: 1, D9: 1 });
    const orderId = await s.idOf(s.order(await s.customer('Chị Hoa'), live.variants.D9!));
    const { version } = (await admin.query<{ version: number }>('SELECT version FROM orders WHERE id = $1', [orderId])).rows[0]!;
    // The staff member's change has taken the product and has not written its audit entry yet.
    const held = holdNext(h.app.get(OrderRepository), 'saveSummaries', (args) => (args[2] as Map<string, unknown>).has(orderId));
    const adding = s.post(`/orders/${orderId}/items`, { variantId: live.variants.C8!, quantity: 1 }, version);
    let importing!: Promise<Answer>;
    try {
      const staff = await held.pid;
      importing = s.batch(live.id, [['Lan', 'chốt B7'], ['Mai', 'chốt C8']]);
      await waitsFor(staff); // Lan has her order and its entries; Mai waits for the product
    } finally {
      held.release();
    }
    const [added, imported] = [await adding, await importing];
    expect([added.status, imported.status], JSON.stringify([added.body, imported.body])).toEqual([201, 200]);
    expect(imported.body).toMatchObject({ ordered: 2 });
  });
});
