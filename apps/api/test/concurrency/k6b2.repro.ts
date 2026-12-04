import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ImportComments, ResolveReviewItem } from '../../src/modules/live/application/use-cases';
import { assertTargetDatabase, auditChain, authFor, measure, read, report, runCycle, runTag, stock, taggedHarness, whenMeasured, type Measured, type Row } from '../support/concurrency';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld } from '../support/world';

/**
 * K6b-2, a variant of K6b (CONS-1e), R and I only, on today's code. It is not K6b: T1 imports one more comment, E,
 * after D and C, so that T1 writes a row that a query can see once it has committed.
 *
 * Every marker reading is made once, with the SQL written here, on one admin client right after Q-CONN on that same
 * client, and records its SQL, parameters, connection, times and rows. `marks` records the order of the steps as this
 * test process saw them (not server commit times). The test only collects and prints: it does not classify.
 */

const Q_CONN = `SELECT pg_backend_pid() AS pid, current_user AS "user", current_database() AS database, current_setting('application_name') AS application_name`;
const Q_COMMENTS = 'SELECT platform_comment_id, parse_status, order_item_id FROM live_comments WHERE tenant_id = $1 AND platform_comment_id = ANY($2) ORDER BY 1';
const Q_LINES_OF_C = 'SELECT count(*) AS n FROM order_items WHERE tenant_id = $1 AND source_comment_id = $2';
const Q_REVIEW = 'SELECT id, kind, status FROM review_queue_items WHERE tenant_id = $1 AND comment_id = $2 ORDER BY created_at';
const Q_XMIN = 'SELECT xmin::text AS xmin FROM live_comments WHERE tenant_id = $1 AND platform_comment_id = $2';

/** A constant without any digit: the rule parser finds no code-like token in it. Nothing random may be added. */
const E_TEXT = 'TEST xin chào';

describe('K6b-2 deadlock reproduction (R) and invariants (I)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let t1: Harness;
  let t2: Harness;
  const tag = runTag('k6b2');

  beforeAll(async () => {
    admin = adminPool();
    report('K6b-2', { database: await assertTargetDatabase(admin), tag });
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

  it('K6b-2 CONS-1e variant: comment import [D, C, E] holds the livestream and waits for comment C; review resolution holds C and waits for the livestream', async () => {
    const marks: { seq: number; event: string; at: string }[] = [];
    const mark = (event: string): string => {
      const at = new Date().toISOString();
      marks.push({ seq: marks.length + 1, event, at });
      return at;
    };

    /** One reading, once. A failure to check the client out is not caught: that is a harness failure. */
    const reading = async (name: string, sql: string, params: unknown[]) => {
      const client = await admin.connect();
      try {
        const session = await measure(`Q-CONN ${name}`, async () => (await client.query(Q_CONN)).rows[0] as Row);
        const sentAt = mark(`${name} sent`);
        const rows = await measure(name, async () => (await client.query(sql, params)).rows as Row[]);
        const returnedAt = mark(`${name} returned`);
        return { name, sql, params, connection: { pool: 'admin', session }, sentAt, returnedAt, rows };
      } finally {
        client.release();
      }
    };

    // ------------------------------------------------------------------------------------------------ set-up
    const world = await createWorld(admin, 'k6b2');
    const tenantId = world.a.id;
    const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const ownerAuth = await authFor(admin, tenantId, world.a.owner);
    const accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `TEST-${randomUUID().slice(0, 8)}`, displayName: 'TEST page' })).body as { id: string }).id;
    const sku = `TEST-K6-${randomUUID().slice(0, 6)}`;
    const created = (await h.http().post('/products').set(bearer(owner)).send({ name: sku, variants: [{ sku, price: '100000', sellableQty: 20 }] })).body as { id: string; variants: { id: string }[] };
    const productId = created.id;
    const variantId = created.variants[0]!.id;
    const live = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: accountId, title: `TEST ${randomUUID().slice(0, 6)}` })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(owner)).send({ liveCode: 'K61', productId });
    await h.http().post(`/livestreams/${live}/start`).set(bearer(owner));

    const at = Date.now() - 600_000;
    const d = { platformCommentId: `TEST-D-${randomUUID()}`, authorPlatformId: `TEST-d-${randomUUID().slice(0, 6)}`, authorName: 'TEST d', text: 'K61', platformCreatedAt: new Date(at) };
    const c = { platformCommentId: `TEST-C-${randomUUID()}`, authorPlatformId: `TEST-c-${randomUUID().slice(0, 6)}`, authorName: 'TEST c', text: 'K61 x50', platformCreatedAt: new Date(at + 1000) };
    // E is not imported before the run: only T1 brings it, after D and C.
    const e = { platformCommentId: `TEST-E-${randomUUID()}`, authorPlatformId: `TEST-e-${randomUUID().slice(0, 6)}`, authorName: 'TEST e', text: E_TEXT, platformCreatedAt: new Date(at + 2000) };
    for (const comment of [d, c]) {
      const r = await h
        .http()
        .post(`/livestreams/${live}/comments/import`)
        .set(bearer(owner))
        .set('Idempotency-Key', randomUUID())
        .send({ comments: [{ ...comment, platformCreatedAt: comment.platformCreatedAt.toISOString() }] });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const stored = (await admin.query<{ id: string; platform_comment_id: string; parse_status: string }>('SELECT id, platform_comment_id, parse_status FROM live_comments WHERE tenant_id = $1 AND platform_comment_id = ANY($2)', [tenantId, [d.platformCommentId, c.platformCommentId]])).rows;
    const dId = stored.find((r) => r.platform_comment_id === d.platformCommentId)!.id;
    const cRow = stored.find((r) => r.platform_comment_id === c.platformCommentId)!;
    expect(cRow.parse_status).toBe('NEEDS_REVIEW');
    const reviewId = (await admin.query<{ id: string }>("SELECT id FROM review_queue_items WHERE tenant_id = $1 AND comment_id = $2 AND status = 'OPEN' AND kind = 'COMMENT_PARSE'", [tenantId, cRow.id])).rows[0]!.id;
    const orderIds = (await admin.query<{ id: string }>('SELECT id FROM orders WHERE tenant_id = $1 AND livestream_id = $2 ORDER BY id', [tenantId, live])).rows.map((o) => o.id);

    const ids = {
      tenant: tenantId,
      livestream: live,
      variantId,
      commentD: dId,
      commentC: cRow.id,
      reviewId,
      orders: orderIds,
      platformCommentIds: { d: d.platformCommentId, c: c.platformCommentId, e: e.platformCommentId },
      eText: E_TEXT,
    };
    report('K6b-2 ids', ids);

    /** The state of one side. Each marker reading in it is the only one of that side. */
    const state = async (side: 'before' | 'after') => ({
      audit: await auditChain(admin, tenantId),
      stock: await measure(`I-STOCK ${side}`, () => stock(admin, tenantId, variantId)),
      items: await measure(`Q-ITEMS ${side}`, () => read.items(admin, tenantId, orderIds)), // the orders of the live
      comments: await reading(`Q-COMMENTS ${side}`, Q_COMMENTS, [tenantId, [d.platformCommentId, c.platformCommentId, e.platformCommentId]]), // T1 marker: the row of E
      linesOfC: await reading(`lines of C ${side}`, Q_LINES_OF_C, [tenantId, cRow.id]), // T2 marker
      review: await reading(`Q-REVIEW ${side}`, Q_REVIEW, [tenantId, cRow.id]), // T2 marker
    });

    const seen: Record<string, unknown> = { ids, markers: { T1: 'row E in Q-COMMENTS', T2: 'order lines of C and Q-REVIEW' }, marks };
    try {
      const before = await state('before');
      report('K6b-2 state-before', before);
      seen.before = before;

      // ---------------------------------------------------------------------------------------------- the cycle
      mark('cycle started');
      const r = await runCycle(admin, tag, {
        tenantId,
        lock: async (s) => {
          expect((await s.query('SELECT id FROM live_comments WHERE id = $1 FOR UPDATE', [dId])).rowCount).toBe(1);
          mark('S holds D');
        },
        first: {
          name: 'T1',
          run: () => {
            mark('T1 started');
            return t1.app
              .get(ImportComments)
              .execute(ownerAuth, live, [d, c, e])
              .finally(() => mark('T1 ended'));
          },
        },
        second: {
          name: 'T2',
          run: () => {
            mark('T2 started');
            return t2.app
              .get(ResolveReviewItem)
              .execute(ownerAuth, reviewId, { action: 'CREATE_ITEM', variantId, quantity: 1 })
              .finally(() => mark('T2 ended'));
          },
        },
      });
      mark('both ended');
      seen.cycle = r;

      // ------------------------------------------------------------------------------------------------- after
      const after = await state('after');
      seen.after = after;
      seen.xmin = await reading('Q-XMIN after', Q_XMIN, [tenantId, e.platformCommentId]); // supporting
      report('K6b-2 state-after', after);

      const stockConserved: Measured<boolean> =
        before.stock.measured && after.stock.measured
          ? { measured: true, value: before.stock.value.sellable + before.stock.value.reserved === after.stock.value.sellable + after.stock.value.reserved && after.stock.value.sellable >= 0 }
          : { measured: false, error: { message: 'stock before or after was not measured' } };
      seen.stockConserved = stockConserved;

      whenMeasured(after.audit, (a) => expect(a.ok).toBe(true));
      whenMeasured(stockConserved, (ok) => expect(ok).toBe(true));
      whenMeasured(after.linesOfC.rows, (rows) => expect(Number(rows[0]!.n)).toBeLessThanOrEqual(1));
    } finally {
      report('K6b-2', seen);
    }
  }, 120_000);
});
