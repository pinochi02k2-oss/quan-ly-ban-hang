import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signSimulatedWebhook } from '../src/modules/integrations/infrastructure/adapters/facebook-page-sim/webhook-source';
import { fold } from '../src/modules/live/domain/comment-parser';
import { ProcessWebhookEvent } from '../src/modules/live/application/use-cases';
import { RunRetention } from '../src/modules/privacy/application/privacy';
import { adminPool, appPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/**
 * What an erasure and the retention run must not leave behind (docs/phase-12/STEP_ERASURE_GAPS_PLAN.md). The buyer's
 * data is unusual on purpose, so that a search of the whole database cannot meet it by chance.
 */
const NAME = 'Zoằng Thị Khuyết';
const PHONE = '0987123654';
const LINE = '77 Ngõ Quẩy';
const WORDS = 'quýt hồng xiêm';
const BUYER = { name: NAME, phone: PHONE, line: LINE, words: WORDS };
/** Used by the sweep only, so that what the other tests leave on purpose is not counted. */
const SWEPT = { name: 'Vàng Thị Nhoằng', phone: '0976543198', line: '9 Ngách Khuỷu', words: 'mít tố nữ' };
const COMMENT_MARK = '[đã xoá]';

interface Comment {
  id: string;
  author_platform_id: string;
  author_name: string;
  raw_text: string;
  parse_status: string;
  parse_result: unknown;
  order_item_id: string | null;
  customer_id: string | null;
  redacted_at: Date | null;
}

describe('customer data left by an erasure or a retention run', () => {
  const secret = 'erasure-webhook-secret-0123456789';
  const pageId = `page-${randomUUID().slice(0, 8)}`;
  const platformLiveId = `live-${randomUUID().slice(0, 8)}`;
  let admin: pg.Pool;
  let app: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let live: string;
  let b7: string;

  beforeAll(async () => {
    admin = adminPool();
    app = appPool();
    world = await createWorld(admin, 'erasure');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const account = await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Page', simulated: true, webhookSecret: secret });
    expect(account.status, JSON.stringify(account.body)).toBe(201);
    const product = async (code: string, variants: object[]) => (await h.http().post('/products').set(bearer(owner)).send({ name: `Hàng ${code}`, variants })).body as { id: string; variants: { id: string }[] };
    const sfx = randomUUID().slice(0, 6);
    const p7 = await product('B7', [{ sku: `B7-${sfx}`, price: '100000', sellableQty: 100 }]);
    const p12 = await product('A12', ['M', 'L'].map((size) => ({ sku: `A12-${size}-${sfx}`, attributes: { size }, price: '100000', sellableQty: 100 })));
    b7 = p7.variants[0]!.id;
    live = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: (account.body as { id: string }).id, title: 'Live', platformLiveId })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(owner)).send({ liveCode: 'B7', productId: p7.id });
    await h.http().post(`/livestreams/${live}/items`).set(bearer(owner)).send({ liveCode: 'A12', productId: p12.id });
    expect((await h.http().post(`/livestreams/${live}/start`).set(bearer(owner))).body.status).toBe('LIVE');
  });
  afterAll(async () => {
    await h?.close();
    await app?.end();
    await admin?.end();
  });

  // ---- steps
  const importOne = async (c: { text: string; authorName?: string; authorPlatformId?: string; platformCommentId?: string }) => {
    const r = await h
      .http()
      .post(`/livestreams/${live}/comments/import`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ comments: [{ authorName: NAME, ...c }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return (r.body as { outcomes: string[] }).outcomes[0]!;
  };
  /** Delivers a signed event and runs its outbox consumer; returns the event id. */
  const webhook = async (c: { commentId: string; authorId: string; text: string; authorName?: string; liveId?: string }) => {
    const now = h.clock.now();
    const raw = JSON.stringify({
      eventId: randomUUID(),
      pageId,
      sentAt: new Date(now).toISOString(),
      type: 'live_comment',
      data: { liveId: platformLiveId, authorName: NAME, createdAt: new Date(now - 2000).toISOString(), ...c },
    });
    const r = await h.http().post('/webhooks/facebook_page_sim').set('Content-Type', 'application/json').set('X-Sim-Signature-256', signSimulatedWebhook(raw, secret)).send(raw);
    expect(r.body.status, JSON.stringify(r.body)).toBe('accepted');
    await h.app.get(ProcessWebhookEvent).execute(world.a.id, r.body.id as string);
    return r.body.id as string;
  };
  const customerOf = async (platform: string, userId: string) => {
    const r = await admin.query<{ id: string }>('SELECT customer_id AS id FROM customer_identities WHERE tenant_id = $1 AND platform = $2 AND platform_user_id = $3', [world.a.id, platform, userId]);
    expect(r.rows).toHaveLength(1);
    return r.rows[0]!.id;
  };
  const cancelOrders = async (customerId: string) => {
    for (const o of (await admin.query<{ id: string; version: number }>("SELECT id, version FROM orders WHERE customer_id = $1 AND status <> 'CANCELLED'", [customerId])).rows) {
      const r = await h.http().post(`/orders/${o.id}/cancel`).set(bearer(owner)).set('If-Match', `"${o.version}"`).send({ reason: 'khách đổi ý' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
  };
  const erase = async (customerId: string) => {
    await cancelOrders(customerId);
    const r = await h.http().post(`/customers/${customerId}/dsr/erase`).set(bearer(owner)).send({ confirm: true });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ status: 'COMPLETED' });
    return (r.body as { summary: Record<string, number> }).summary;
  };

  // ---- reads (superuser: what is really stored)
  const comment = async (platformCommentId: string) => (await admin.query<Comment>('SELECT * FROM live_comments WHERE tenant_id = $1 AND platform_comment_id = $2', [world.a.id, platformCommentId])).rows[0]!;
  const editsOf = async (commentId: string) => (await admin.query<{ previous_text: string; new_text: string }>('SELECT previous_text, new_text FROM live_comment_edits WHERE comment_id = $1 ORDER BY edit_seq', [commentId])).rows;
  const payload = async (eventId: string) => (await admin.query<{ payload: unknown }>('SELECT payload FROM webhook_events WHERE id = $1', [eventId])).rows[0]!.payload;
  const reviewsOf = async (commentId: string) => (await admin.query<{ status: string; resolution: unknown }>('SELECT status, resolution FROM review_queue_items WHERE comment_id = $1 ORDER BY created_at', [commentId])).rows;
  const REDACTED = { redacted: true };
  const expectRedacted = (c: Comment) => {
    expect.soft(c, c.id).toMatchObject({ raw_text: COMMENT_MARK, author_name: '[ẩn]', author_platform_id: `erased:${c.id}`, parse_result: null });
    expect.soft(c.redacted_at).not.toBeNull();
  };

  /** One buyer with every kind of comment. Ids are unique per call. */
  const buyer = async (p = BUYER) => {
    const author = `psid-${randomUUID()}`;
    const ids = { ordered: `o-${randomUUID()}`, phone: `p-${randomUUID()}`, waiting: `w-${randomUUID()}`, dismissed: `d-${randomUUID()}` };
    const say = (platformCommentId: string, text: string) => importOne({ platformCommentId, authorPlatformId: author, authorName: p.name, text });
    await say(ids.ordered, 'B7');
    await say(ids.phone, `${p.words} ${p.phone}`);
    await say(ids.waiting, `A12 ${p.words} ${p.phone}`);
    await say(ids.dismissed, `A12 B7 ${p.words}`);
    const d = await comment(ids.dismissed);
    const item = (await admin.query<{ id: string }>('SELECT id FROM review_queue_items WHERE comment_id = $1', [d.id])).rows[0]!.id;
    const r = await h.http().post(`/review-queue/${item}/resolve`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ action: 'DISMISS', note: `${p.name} hỏi thôi` });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return { author, ids, customerId: await customerOf('FACEBOOK_PAGE', author) };
  };

  it('DSR-04 every comment of the buyer is redacted, ordered or not; open reviews close; the order line and other buyers stay', async () => {
    const a = await buyer();
    const other = await buyer();
    expect((await comment(a.ids.phone)).parse_status).toBe('NO_INTENT'); // the fixture is what the test says it is
    expect((await comment(a.ids.phone)).parse_result).toMatchObject({ phone: PHONE });
    expect((await comment(a.ids.phone)).customer_id).toBeNull();
    expect((await comment(a.ids.waiting)).parse_status).toBe('NEEDS_REVIEW');
    const line = (await comment(a.ids.ordered)).order_item_id;
    expect(line).not.toBeNull();
    const otherBefore = await Promise.all(Object.values(other.ids).map(comment));

    await erase(a.customerId);
    for (const id of Object.values(a.ids)) expectRedacted(await comment(id));
    expect.soft(await comment(a.ids.ordered)).toMatchObject({ parse_status: 'ORDERED', order_item_id: line, customer_id: a.customerId });
    const waiting = await comment(a.ids.waiting);
    expect.soft(waiting.parse_status).toBe('DISMISSED');
    expect.soft((await reviewsOf(waiting.id)).map((r) => r.status)).toEqual(['DISMISSED']);
    expect.soft(JSON.stringify(await reviewsOf((await comment(a.ids.dismissed)).id))).not.toContain(NAME);
    expect.soft(await Promise.all(Object.values(other.ids).map(comment))).toEqual(otherBefore);
  });

  it('DSR-04 a comment entered without an author id: the name hidden in the author id goes too', async () => {
    const name = `Lò Văn ${randomUUID().slice(0, 8)}`;
    const key = `name:${fold(name)}`;
    expect(await importOne({ authorName: name, text: 'B7' })).toBe('new');
    expect(await importOne({ authorName: name, text: `${WORDS} ${PHONE}` })).toBe('new');
    const ids = (await admin.query<{ id: string }>('SELECT id FROM live_comments WHERE tenant_id = $1 AND author_platform_id = $2', [world.a.id, key])).rows.map((r) => r.id);
    expect(ids).toHaveLength(2);
    await erase(await customerOf('MANUAL', key));
    for (const c of (await admin.query<Comment>('SELECT * FROM live_comments WHERE id = ANY($1)', [ids])).rows) expectRedacted(c);
  });

  it('DSR-05 both texts of every edit are redacted, before and after the order; other buyers keep theirs', async () => {
    const a = await buyer();
    const other = await buyer();
    for (const b of [a, other]) {
      expect(await importOne({ platformCommentId: b.ids.ordered, authorPlatformId: b.author, text: `B7 ${WORDS}` })).toBe('edited_after_order');
      expect(await importOne({ platformCommentId: b.ids.phone, authorPlatformId: b.author, text: `${WORDS} nhé` })).toBe('edited');
    }
    await erase(a.customerId);
    for (const id of [a.ids.ordered, a.ids.phone]) {
      const c = await comment(id);
      expectRedacted(c);
      expect.soft(await editsOf(c.id)).toEqual([{ previous_text: COMMENT_MARK, new_text: COMMENT_MARK }]);
      expect.soft((await reviewsOf(c.id)).every((r) => r.status !== 'OPEN')).toBe(true);
    }
    expect.soft(await editsOf((await comment(other.ids.ordered)).id)).toEqual([{ previous_text: 'B7', new_text: `B7 ${WORDS}` }]);
  });

  it('DSR-11 the data export holds every comment of the buyer, ordered or not, with both texts of each edit, and nobody else\'s; after the erasure only a mark is left', async () => {
    const a = await buyer();
    const someone = { name: 'Mùng Thị Quyên', phone: '0965432187', line: LINE, words: 'cam sành' };
    const other = await buyer(someone);
    for (const b of [a, other]) expect(await importOne({ platformCommentId: b.ids.phone, authorPlatformId: b.author, text: `${WORDS} nhé` })).toBe('edited');
    const exported = async () => {
      const r = await h.http().post(`/customers/${a.customerId}/dsr/export`).set(bearer(staff));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const summary = (await admin.query<{ summary: Record<string, number> }>('SELECT summary FROM dsr_requests WHERE id = $1', [(r.body as { dsrId: string }).dsrId])).rows[0]!.summary;
      return { ...(r.body as { comments: { rawText: string; authorName: string; authorKnownByNameOnly: boolean; redactedAt: string | null; edits: { previousText: string; newText: string; editedAt: string }[] }[] }), summary };
    };
    const before = await exported();
    expect(before.comments.map((c) => [c.rawText, c.authorName])).toEqual(['B7', `${WORDS} nhé`, `A12 ${WORDS} ${PHONE}`, `A12 B7 ${WORDS}`].map((text) => [text, NAME]));
    expect(before.comments.map((c) => c.edits)).toEqual([[], [{ previousText: `${WORDS} ${PHONE}`, newText: `${WORDS} nhé`, editedAt: expect.any(String) }], [], []]);
    expect(before.comments.map((c) => c.authorKnownByNameOnly)).toEqual([false, false, false, false]);
    expect(before.summary).toMatchObject({ comments: 4, commentEdits: 1 });
    expect(JSON.stringify(before)).not.toMatch(new RegExp(`${someone.name}|${someone.phone}|${someone.words}`));

    // An erasure cuts the link between the buyer and a comment that never became an order, so only the ordered one is left.
    await erase(a.customerId);
    const after = await exported();
    expect(after.comments).toEqual([expect.objectContaining({ rawText: COMMENT_MARK, authorName: '[ẩn]', redactedAt: expect.any(String), edits: [] })]);
    expect(JSON.stringify(after)).not.toMatch(new RegExp(`${NAME}|${WORDS}|${PHONE}`));
  });

  it('DSR-11 a comment entered without an author id is marked in the export: another person of the same name may have written it', async () => {
    const name = `Quàng Thị ${randomUUID().slice(0, 8)}`;
    expect(await importOne({ authorName: name, text: 'B7' })).toBe('new');
    expect(await importOne({ authorName: name, text: WORDS })).toBe('new');
    const r = await h.http().post(`/customers/${await customerOf('MANUAL', `name:${fold(name)}`)}/dsr/export`).set(bearer(staff));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as { comments: { rawText: string; authorKnownByNameOnly: boolean }[] }).comments.map((c) => [c.rawText, c.authorKnownByNameOnly])).toEqual([['B7', true], [WORDS, true]]);
  });

  it('DSR-06 every webhook payload of the author is redacted; the same id on another platform or inside another text is not', async () => {
    const author = `psid-${randomUUID()}`;
    const commentId = `c-${randomUUID()}`;
    const mine = [
      await webhook({ commentId, authorId: author, text: 'B7' }),
      await webhook({ commentId, authorId: author, text: 'B7' }), // delivered again
      await webhook({ commentId, authorId: author, text: `B7 ${WORDS}` }), // edited
      await webhook({ commentId: `c-${randomUUID()}`, authorId: author, text: WORDS }), // never an order
      await webhook({ commentId: `c-${randomUUID()}`, authorId: author, text: WORDS, liveId: 'unknown-live' }), // failed event
    ];
    const quoting = await webhook({ commentId: `c-${randomUUID()}`, authorId: `psid-${randomUUID()}`, text: `chào ${author}` });
    await erase(await customerOf('FACEBOOK_PAGE', author));
    for (const [n, id] of mine.entries()) expect.soft(await payload(id), `event ${n}`).toEqual(REDACTED);
    expect.soft(await payload(quoting)).toMatchObject({ data: { text: `chào ${author}` } });

    // A MANUAL customer whose id happens to equal a Facebook author's id.
    const shared = `shared-${randomUUID()}`;
    const facebook = await webhook({ commentId: `c-${randomUUID()}`, authorId: shared, text: WORDS });
    const manual = await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Khách tay', identities: [{ platform: 'MANUAL', platformUserId: shared }] });
    await erase((manual.body as { id: string }).id);
    expect.soft(await payload(facebook)).toMatchObject({ data: { authorId: shared } });
  });

  it.each(['webhook', 'import'] as const)('DSR-07 the same comment arriving again by %s brings nothing back', async (way) => {
    const a = await buyer();
    await erase(a.customerId);
    const customers = async () => (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM customers WHERE tenant_id = $1', [world.a.id])).rows[0]!.n;
    const before = await customers();
    for (const id of [a.ids.ordered, a.ids.phone]) {
      const stored = await comment(id);
      for (const text of ['B7', `B7 ${WORDS} ${PHONE}`]) {
        if (way === 'import') expect.soft(await importOne({ platformCommentId: id, authorPlatformId: a.author, text })).toBe('duplicate');
        else expect.soft(await payload(await webhook({ commentId: id, authorId: a.author, text }))).toEqual(REDACTED);
      }
      expect.soft(await comment(id)).toEqual(stored);
      expect.soft(await editsOf(stored.id)).toEqual([]);
    }
    expect.soft(await customers()).toBe(before);
  });

  /** A customer with a phone, an address and an order made with a key; the stored answer holds all of it. */
  const orderWithKey = async (p = BUYER) => {
    const customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: p.name, phone: p.phone })).body as { id: string }).id;
    const address = await h.http().post(`/customers/${customerId}/addresses`).set(bearer(owner)).send({ recipientName: p.name, phone: p.phone, provinceCode: '01', wardCode: '00004', line: p.line, isDefault: true });
    expect(address.status, JSON.stringify(address.body)).toBe(201);
    const key = `order-${randomUUID()}`;
    const send = () => h.http().post('/orders').set(bearer(owner)).set('Idempotency-Key', key).send({ customerId, addressId: (address.body as { id: string }).id, items: [{ variantId: b7, quantity: 1 }] });
    const first = await send();
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.shipTo).toMatchObject({ recipientName: p.name, phone: p.phone, line: p.line });
    return { customerId, key, send, orderId: (first.body as { id: string }).id };
  };

  it('DSR-08 the stored answer of an order loses the ship-to and still answers a retry; no second order or payment', async () => {
    const o = await orderWithKey();
    const bystander = await orderWithKey();
    const payKey = `pay-${randomUUID()}`;
    const paidAt = new Date().toISOString();
    const pay = () => h.http().post(`/orders/${o.orderId}/payments`).set(bearer(staff)).set('Idempotency-Key', payKey).send({ amount: '1000', method: 'CASH', purpose: 'OTHER', occurredAt: paidAt });
    const paid = await pay();
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    expect((await h.http().post(`/payments/${(paid.body as { transaction: { id: string } }).transaction.id}/reject`).set(bearer(owner)).send({ reason: 'không nhận được' })).status).toBe(200);
    await erase(o.customerId);

    const stored = async (key: string) => JSON.stringify((await admin.query<{ b: unknown }>('SELECT response_body AS b FROM idempotency_keys WHERE key = $1', [key])).rows[0]?.b);
    for (const trace of [NAME, PHONE, LINE]) expect.soft(await stored(o.key)).not.toContain(trace);
    expect.soft(await stored(bystander.key)).toContain(PHONE);
    const again = await o.send();
    expect.soft(again.status).toBe(201);
    expect.soft(again.headers['idempotent-replayed']).toBe('true');
    expect.soft(again.body).toMatchObject({ id: o.orderId, shipTo: { recipientName: COMMENT_MARK, phone: '0000000000', line: COMMENT_MARK, provinceCode: '01', wardCode: '00004' } });
    expect.soft((await pay()).headers['idempotent-replayed']).toBe('true');
    expect.soft((await admin.query('SELECT 1 FROM orders WHERE customer_id = $1', [o.customerId])).rowCount).toBe(1);
    expect.soft((await admin.query('SELECT 1 FROM payment_transactions WHERE order_id = $1', [o.orderId])).rowCount).toBe(1);
  });

  it('DSR-09 sweep: after erasing every customer of the buyer, no column of any table holds a trace', async () => {
    const p = SWEPT;
    const a = await buyer(p);
    await importOne({ platformCommentId: a.ids.ordered, authorPlatformId: a.author, authorName: p.name, text: `B7 ${p.words}` });
    await webhook({ commentId: `c-${randomUUID()}`, authorId: a.author, authorName: p.name, text: `${p.words} ${p.phone}` });
    await importOne({ authorName: p.name, text: 'B7' }); // no author id: name:<the name>
    await importOne({ authorName: p.name, text: `${p.words} ${p.phone}` });
    await orderWithKey(p);
    // As written, in lower case, and folded: a name: id has neither accents nor capitals.
    const traces = [...new Set([p.name, p.words, p.line].flatMap((x) => [x, x.toLowerCase(), fold(x)]).concat(p.phone))];

    // Encrypted values and stored files (bytea) are not covered: they print as ciphertext or hex. The files are left out, because every
    // test of the run has its rows in these tables. For the same reason each row becomes a text only once (OFFSET 0).
    const tables = (
      await admin.query<{ t: string; columns: string }>(
        `SELECT c.table_name AS t, string_agg(format('%I', c.column_name), ', ' ORDER BY c.ordinal_position) AS columns
           FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
          WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.data_type <> 'bytea' GROUP BY 1 ORDER BY 1`,
      )
    ).rows;
    const sweep = async () => {
      const hits: string[] = [];
      for (const { t, columns } of tables) {
        const r = await admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM (SELECT ROW(${columns})::text AS line FROM "${t}" OFFSET 0) AS x WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) AS s WHERE strpos(x.line, s) > 0)`,
          [traces],
        );
        if (r.rows[0]!.n > 0) hits.push(t);
      }
      return hits;
    };
    // The search itself works: before the erasure it finds the buyer in the tables this step is about.
    expect(await sweep()).toEqual(expect.arrayContaining(['customers', 'idempotency_keys', 'live_comment_edits', 'live_comments', 'review_queue_items', 'webhook_events']));

    const mine = (await admin.query<{ id: string }>('SELECT id FROM customers WHERE tenant_id = $1 AND display_name = $2', [world.a.id, p.name])).rows;
    expect(mine).toHaveLength(3); // by platform id, by name only, and entered by staff
    for (const c of mine) await erase(c.id);
    expect((await sweep()).join(', ')).toBe(''); // names every table left
  });

  it('DSR-10 the database refuses to undo or forge a redaction', async () => {
    const a = await buyer();
    await importOne({ platformCommentId: a.ids.phone, authorPlatformId: a.author, text: WORDS });
    const c = await comment(a.ids.phone);
    const asApp = async (sql: string) => {
      const client = await app.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [world.a.id]);
        return (await client.query(sql, [c.id])).rowCount;
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    };
    await expect.soft(asApp("UPDATE live_comment_edits SET new_text = 'x' WHERE comment_id = $1")).rejects.toMatchObject({ code: '23000' }); // not without a redaction
    await expect.soft(asApp("UPDATE live_comment_edits SET edited_at = now() WHERE comment_id = $1")).rejects.toMatchObject({ code: '42501' });
    await expect.soft(asApp('DELETE FROM live_comment_edits WHERE comment_id = $1')).rejects.toMatchObject({ code: '42501' });
    await erase(a.customerId);
    await expect.soft(asApp("UPDATE live_comment_edits SET new_text = 'x' WHERE comment_id = $1")).rejects.toMatchObject({ code: '23000' });
    await expect.soft(asApp('UPDATE live_comment_edits SET redacted_at = NULL WHERE comment_id = $1')).rejects.toMatchObject({ code: '23000' });
    for (const set of ["raw_text = 'x'", "author_name = 'x'", "author_platform_id = 'x'", `parse_result = '{"phone": "x"}'::jsonb`, 'redacted_at = NULL']) {
      await expect.soft(asApp(`UPDATE live_comments SET ${set} WHERE id = $1`), set).rejects.toMatchObject({ code: '23000' });
    }
  });

  it('RET-03 retention redacts old comments as an erasure does, keeps the line and the customer, and leaves newer ones alone', async () => {
    const old = await buyer();
    const recent = await buyer();
    await importOne({ platformCommentId: old.ids.ordered, authorPlatformId: old.author, text: `B7 ${WORDS}` });
    await admin.query("UPDATE live_comments SET received_at = now() - interval '13 months' WHERE tenant_id = $1 AND platform_comment_id = ANY($2)", [world.a.id, Object.values(old.ids)]);
    const line = (await comment(old.ids.ordered)).order_item_id;
    const recentBefore = await Promise.all(Object.values(recent.ids).map(comment));
    const run = () => h.app.get(RunRetention).execute({ tenantId: world.a.id });
    expect((await run()).LIVE_COMMENT_TEXT).toBe(4);
    for (const id of Object.values(old.ids)) expectRedacted(await comment(id));
    const ordered = await comment(old.ids.ordered);
    expect.soft(ordered).toMatchObject({ parse_status: 'ORDERED', order_item_id: line, customer_id: old.customerId });
    expect.soft(await editsOf(ordered.id)).toEqual([{ previous_text: COMMENT_MARK, new_text: COMMENT_MARK }]);
    for (const id of [old.ids.ordered, old.ids.waiting]) expect.soft((await reviewsOf((await comment(id)).id)).some((r) => r.status === 'OPEN')).toBe(false);
    expect.soft(await Promise.all(Object.values(recent.ids).map(comment))).toEqual(recentBefore);
    expect.soft((await run()).LIVE_COMMENT_TEXT).toBe(0);
  });

  it('RET-04 retention deletes expired keys of its own shop only, by the database clock, and logs the run', async () => {
    const add = async (tenantId: string, state: 'completed' | 'in_progress', expiry: string) => {
      const key = `ret-${randomUUID()}`;
      await admin.query(
        `INSERT INTO idempotency_keys (tenant_id, scope, key, request_hash, status, response_status, response_body, completed_at, expires_at)
         VALUES ($1, 'POST /x', $2, 'h', $3, CASE WHEN $3 = 'completed' THEN 201 END, CASE WHEN $3 = 'completed' THEN '{}'::jsonb END, CASE WHEN $3 = 'completed' THEN now() END, now() + $4::interval)`,
        [tenantId, key, state, expiry],
      );
      return key;
    };
    const gone = [await add(world.b.id, 'completed', '-1 minute'), await add(world.b.id, 'in_progress', '-1 minute')];
    const kept = [await add(world.b.id, 'completed', '1 hour'), await add(world.b.id, 'in_progress', '1 hour'), await add(world.a.id, 'completed', '-1 minute')];
    // Shop B, with a date two years ahead: a key that is still valid must survive, or a retry would run a payment twice.
    const out: Record<string, number> = await h.app.get(RunRetention).execute({ tenantId: world.b.id }, new Date(Date.now() + 2 * 365 * 86_400_000));
    const left = (await admin.query<{ key: string }>('SELECT key FROM idempotency_keys WHERE key = ANY($1)', [[...gone, ...kept]])).rows.map((r) => r.key);
    expect.soft(left.sort()).toEqual([...kept].sort());
    expect.soft(out.IDEMPOTENCY_KEY).toBe(2);
    const log = await admin.query<{ affected: number; past: boolean }>("SELECT affected, cutoff <= now() AS past FROM data_retention_records WHERE tenant_id = $1 AND category = 'IDEMPOTENCY_KEY'", [world.b.id]);
    expect.soft(log.rows).toEqual([{ affected: 2, past: true }]);
  });
});
