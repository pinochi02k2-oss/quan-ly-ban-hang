import { randomInt, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signSimulatedWebhook } from '../src/modules/integrations/infrastructure/adapters/facebook-page-sim/webhook-source';
import { ReencryptTenant } from '../src/modules/keys/application/reencrypt';
import { ProcessWebhookEvent } from '../src/modules/live/application/use-cases';
import { AutoSendMessage } from '../src/modules/messaging/application/messaging';
import { RunRetention } from '../src/modules/privacy/application/privacy';
import { KeyManagement } from '../src/shared/application/keys';
import { adminPool, appPool, bearer, createHarness, login, type Harness } from './support/harness';
import { lockProbe } from './support/locks';
import { createWorld, type World } from './support/world';

const NAME = 'Lường Thị Nhài';
const PLACE = { recipientName: NAME, provinceCode: '01', wardCode: '00004', line: '5 Ngõ Gạch' };
const NO_ORDER = 'quýt hồng xiêm';
const COMMENT_MARK = '[đã xoá]';
const CUSTOMER_ERASED = { status: 409, body: { code: 'CUSTOMER_ERASED' } };
const COMPLETED = { status: 200, body: { status: 'COMPLETED' } };
const OPEN_ORDERS = { status: 200, body: { status: 'REFUSED', refusalReason: 'OPEN_ORDERS' } };
const VARIANT = 'SELECT 1 FROM product_variants WHERE id';

interface Answer {
  status: number;
  body: Record<string, unknown>;
}
interface Buyer {
  id: string;
  author: string;
  addressId: string;
  phoneHmac: string;
}

/**
 * An erasure and a flow that stores data of the same customer at the same moment (docs/phase-12/STEP_ERASURE_RACE_PLAN.md).
 * Each interleaving is forced: one side stops at a row that the test holds.
 */
describe('an erasure and new data of the same customer', { timeout: 60_000 }, () => {
  const admin: pg.Pool = adminPool();
  const app: pg.Pool = appPool();
  const { holding, waitsFor, auditLocks } = lockProbe(admin);
  const secret = randomUUID();
  const pageId = `page-${randomUUID().slice(0, 8)}`;
  const platformLiveId = `live-${randomUUID().slice(0, 8)}`;
  let h: Harness;
  let world: World;
  let api: ReturnType<typeof as>;
  let live: string;
  let b7: string;
  let c8: string;

  // ---- calls
  const as = (token: string) => {
    const send = (method: 'get' | 'post' | 'patch', url: string, body?: object, version?: unknown): Promise<Answer> => {
      const r = h.http()[method](url).set(bearer(token)).set('Idempotency-Key', randomUUID());
      if (version !== undefined) void r.set('If-Match', `"${String(version)}"`);
      return (body ? r.send(body) : r).then((x) => ({ status: x.status, body: x.body as Record<string, unknown> }));
    };
    return {
      get: (url: string) => send('get', url),
      post: (url: string, body: object = {}, version?: unknown) => send('post', url, body, version),
      patch: (url: string, body: object, version: unknown) => send('patch', url, body, version),
    };
  };
  const ok = async (answer: Promise<Answer>): Promise<Answer['body']> => {
    const r = await answer;
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    return r.body;
  };
  const idOf = async (answer: Promise<Answer>) => (await ok(answer)).id as string;

  beforeAll(async () => {
    world = await createWorld(admin, 'erace');
    h = await createHarness();
    api = as((await login(h, world.a.owner, world.a.slug)).accessToken);
    const account = await idOf(api.post('/social-accounts', { platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Page', simulated: true, webhookSecret: secret }));
    live = await idOf(api.post('/livestreams', { socialAccountId: account, title: 'Live', platformLiveId }));
    const variant = async (liveCode: string) => {
      const p = (await ok(api.post('/products', { name: liveCode, variants: [{ sku: `${liveCode}-${randomUUID().slice(0, 6)}`, price: '100000', sellableQty: 500 }] }))) as { id: string; variants: { id: string }[] };
      await ok(api.post(`/livestreams/${live}/items`, { liveCode, productId: p.id }));
      return p.variants[0]!.id;
    };
    b7 = await variant('B7');
    c8 = await variant('C8');
    await ok(api.post(`/livestreams/${live}/start`));
  });
  afterAll(async () => {
    await h?.close();
    await app?.end();
    await admin?.end();
  });

  // ---- steps
  const newPhone = () => `098${String(randomInt(10_000_000)).padStart(7, '0')}`;
  /** A customer known by a platform account, with a default address. */
  const newBuyer = async (shop = api): Promise<Buyer> => {
    const [author, phone] = [`psid-${randomUUID()}`, newPhone()];
    const id = await idOf(shop.post('/customers', { displayName: NAME, phone, identities: [{ platform: 'FACEBOOK_PAGE', platformUserId: author }] }));
    const addressId = await idOf(shop.post(`/customers/${id}/addresses`, { ...PLACE, phone, isDefault: true }));
    const { rows } = await admin.query<{ h: string }>('SELECT phone_hmac AS h FROM customer_addresses WHERE id = $1', [addressId]);
    return { id, author, addressId, phoneHmac: rows[0]!.h };
  };
  const erase = (b: Buyer, shop = api) => shop.post(`/customers/${b.id}/dsr/erase`, { confirm: true });
  const order = (b: Buyer, more: object = {}) => api.post('/orders', { customerId: b.id, items: [{ variantId: b7, quantity: 1 }], ...more });
  const cancel = async (orderId: string) => ok(api.post(`/orders/${orderId}/cancel`, { reason: 'khách đổi ý' }, (await api.get(`/orders/${orderId}`)).body.version));
  const say = (author: string, text: string) => ({ platformCommentId: `c-${randomUUID()}`, authorPlatformId: author, authorName: NAME, text });
  /** Comments in the order they are given. */
  const importing = (...comments: ReturnType<typeof say>[]) =>
    api.post(`/livestreams/${live}/comments/import`, { comments: comments.map((c, i) => ({ ...c, platformCreatedAt: new Date(Date.now() - 60_000 + i * 1000).toISOString() })) });
  /** A signed event as the platform delivers it: stored, not processed yet. */
  const arrive = async (authorId: string, text: string): Promise<string> => {
    const now = h.clock.now();
    const data = { liveId: platformLiveId, commentId: `c-${randomUUID()}`, authorId, authorName: NAME, text, createdAt: new Date(now - 2000).toISOString() };
    const raw = JSON.stringify({ eventId: randomUUID(), pageId, sentAt: new Date(now).toISOString(), type: 'live_comment', data });
    const r = await h.http().post('/webhooks/facebook_page_sim').set('Content-Type', 'application/json').set('X-Sim-Signature-256', signSimulatedWebhook(raw, secret)).send(raw);
    expect(r.body.status, JSON.stringify(r.body)).toBe('accepted');
    return r.body.id as string;
  };
  const processed = async (eventId: string) => ({ event: await h.app.get(ProcessWebhookEvent).execute(world.a.id, eventId) });
  /** What comes first: the call answers, or it waits for backend `pid`. */
  const answersOrWaits = (call: Promise<unknown>, pid: number) => Promise.race([call, waitsFor(pid).then(() => 'waits' as const)]);

  // ---- reads (superuser: what is really stored)
  const one = async (sql: string, ...params: unknown[]) => (await admin.query<Record<string, unknown>>(sql, params)).rows[0];
  const comment = (platformCommentId: string) => one('SELECT * FROM live_comments WHERE tenant_id = $1 AND platform_comment_id = $2', world.a.id, platformCommentId);
  const ofCustomer = ['customer_identities', 'customer_addresses', 'orders', 'messages', 'consent_records', 'customer_risk_events', 'payment_transactions', 'dsr_requests'];
  const tables: Record<string, string> = {
    customers: 'id = $1 AND $2::text IS NOT NULL',
    ...Object.fromEntries(ofCustomer.map((t) => [t, 'customer_id = $1 AND $2::text IS NOT NULL'])),
    live_comments: 'customer_id = $1 OR author_platform_id = $2',
    webhook_events: "$1::uuid IS NOT NULL AND payload->'data'->>'authorId' = $2",
    review_queue_items: '$1::uuid IS NOT NULL AND comment_id IN (SELECT id FROM live_comments WHERE author_platform_id = $2)',
  };
  /** Every row of the buyer. */
  const rowsOf = async (b: Buyer) =>
    Object.fromEntries(await Promise.all(Object.entries(tables).map(async ([t, where]) => [t, (await admin.query<{ r: unknown }>(`SELECT to_jsonb(x) AS r FROM ${t} x WHERE ${where} ORDER BY id`, [b.id, b.author])).rows.map((x) => x.r)])));
  /** The tables that still hold the buyer's phone number, found by its lookup hash. */
  const phoneIn = async (b: Buyer) =>
    (
      await admin.query<{ t: string }>(
        "SELECT 'orders' AS t FROM orders WHERE ship_phone_hmac = $1 UNION SELECT 'customer_addresses' FROM customer_addresses WHERE phone_hmac = $1 UNION SELECT 'customers' FROM customers WHERE phone_hmac = $1",
        [b.phoneHmac],
      )
    ).rows.map((r) => r.t);

  it('DSR-12 an erasure waits for an import that is making an order for this customer, and is then refused', async () => {
    const [b, other] = [await newBuyer(), await newBuyer()];
    let [imported, erasing]: Promise<Answer>[] = [];
    await holding(VARIANT, c8, async (holder) => {
      imported = importing(say(b.author, 'B7'), say(other.author, 'C8'));
      const importer = await waitsFor(holder);
      erasing = erase(b);
      expect(await answersOrWaits(erasing, importer)).toBe('waits');
    });
    expect(await imported).toMatchObject({ status: 200, body: { ordered: 2 } });
    expect(await erasing).toMatchObject(OPEN_ORDERS);
    expect(await phoneIn(b)).toEqual(expect.arrayContaining(['customers', 'customer_addresses', 'orders'])); // nothing was changed
    // Once the order is closed, the next request takes all of it.
    const orderId = (await one('SELECT id FROM orders WHERE customer_id = $1', b.id))!.id as string;
    await cancel(orderId);
    expect(await erase(b)).toMatchObject(COMPLETED);
    expect(await phoneIn(b)).toEqual([]);
    expect((await api.get(`/orders/${orderId}`)).body.shipTo).toMatchObject({ recipientName: COMMENT_MARK, phone: '0000000000', line: COMMENT_MARK });
  });

  it('DSR-12 an erasure waits for an import that is still taking its comments in, and redacts this customer\'s', async () => {
    const b = await newBuyer();
    const known = say(`psid-${randomUUID()}`, NO_ORDER);
    expect(await importing(known)).toMatchObject({ status: 200, body: { outcomes: ['new'], ordered: 0 } });
    const late = say(b.author, NO_ORDER);
    let [imported, erasing]: Promise<Answer>[] = [];
    await holding('SELECT 1 FROM live_comments WHERE platform_comment_id', known.platformCommentId, async (holder) => {
      imported = importing(late, known);
      const importer = await waitsFor(holder);
      erasing = erase(b);
      expect(await answersOrWaits(erasing, importer)).toBe('waits');
    });
    expect(await imported).toMatchObject({ status: 200, body: { outcomes: ['new', 'duplicate'] } });
    expect(await erasing).toMatchObject(COMPLETED);
    expect(await comment(late.platformCommentId)).toMatchObject({ raw_text: COMMENT_MARK, author_name: '[ẩn]', redacted_at: expect.any(Date) });
  });

  it('DSR-12 an erasure waits for an import that also processes a comment of this customer that was stored earlier', async () => {
    const [b, other] = [await newBuyer(), await newBuyer()];
    const earlier = say(b.author, NO_ORDER);
    await ok(importing(earlier));
    await admin.query("UPDATE live_comments SET parse_status = 'PENDING' WHERE tenant_id = $1 AND platform_comment_id = $2", [world.a.id, earlier.platformCommentId]);
    let [imported, erasing]: Promise<Answer>[] = [];
    await holding(VARIANT, c8, async (holder) => {
      imported = importing(say(other.author, 'C8'));
      const importer = await waitsFor(holder);
      erasing = erase(b);
      expect(await answersOrWaits(erasing, importer)).toBe('waits');
    });
    expect(await imported).toMatchObject({ status: 200, body: { ordered: 1, noIntent: 1 } });
    expect(await erasing).toMatchObject(COMPLETED);
    expect((await comment(earlier.platformCommentId))!.raw_text).toBe(COMMENT_MARK);
  });

  it.each<[string, (said: ReturnType<typeof say>) => ReturnType<typeof say>]>([
    ['wrote once more', (said) => say(said.authorPlatformId, 'C8')],
    ['changed what they had written', (said) => ({ ...said, text: 'C8' })],
  ])('DSR-12 an erasure waits for a person who is opening a later order for this customer, who %s (11.F part 2), and is then refused', async (_, next) => {
    const b = await newBuyer();
    const said = say(b.author, 'B7');
    await ok(importing(said));
    const first = (await one('SELECT id FROM orders WHERE customer_id = $1', b.id))!.id as string;
    await cancel(first);
    const more = next(said);
    expect(await importing(more)).toMatchObject({ status: 200, body: { ordered: 0 } });
    const review = (await one('SELECT id FROM review_queue_items WHERE comment_id = $1', (await comment(more.platformCommentId))!.id))!.id as string;
    let [opening, erasing]: Promise<Answer>[] = [];
    // Stopped at the first order, when it has written nothing yet.
    await holding('SELECT 1 FROM orders WHERE id', first, async (holder) => {
      opening = api.post(`/review-queue/${review}/resolve`, { action: 'CREATE_ITEM', variantId: c8, quantity: 1, newOrder: true, note: 'đặt lại sau khi huỷ' });
      const opener = await waitsFor(holder);
      erasing = erase(b);
      expect(await answersOrWaits(erasing, opener)).toBe('waits');
    });
    const opened = await opening;
    expect(opened, JSON.stringify(opened)).toMatchObject({ status: 200, body: { order: { isNew: true } } });
    expect(await erasing).toMatchObject(OPEN_ORDERS);
    expect(await phoneIn(b)).toEqual(expect.arrayContaining(['customers', 'customer_addresses', 'orders']));
  });

  const ALREADY_ERASED = { status: 200, body: { status: 'REFUSED', refusalReason: 'ALREADY_ERASED' } };
  it.each<[string, (b: Buyer) => Promise<unknown>, object]>([
    ['a new order', (b) => order(b), CUSTOMER_ERASED],
    ['a new address', (b) => api.post(`/customers/${b.id}/addresses`, { ...PLACE, phone: newPhone() }), CUSTOMER_ERASED],
    ['a change of the address', (b) => api.patch(`/addresses/${b.addressId}`, { line: '8 Hàng Mã' }, 1), CUSTOMER_ERASED],
    ['a new name', (b) => api.patch(`/customers/${b.id}`, { displayName: NAME }, 1), CUSTOMER_ERASED],
    ['a second erasure', (b) => erase(b), ALREADY_ERASED],
    ['an imported comment', (b) => importing(say(b.author, 'B7')), { status: 200, body: { ordered: 1 } }],
    ['a comment by webhook', async (b) => processed(await arrive(b.author, 'B7')), { event: 'processed' }],
  ])('DSR-13 %s that comes while an erasure is running waits for it and finds the customer erased', async (_, flow, expected) => {
    const b = await newBuyer();
    let erasing!: Promise<Answer>;
    let coming!: Promise<unknown>;
    await holding('SELECT 1 FROM customer_identities WHERE customer_id', b.id, async (holder) => {
      erasing = erase(b); // stops when it has locked and changed nearly everything
      const erasure = await waitsFor(holder);
      coming = flow(b);
      expect(await answersOrWaits(coming, erasure)).toBe('waits');
    });
    expect(await erasing).toMatchObject(COMPLETED);
    expect(await coming).toMatchObject(expected);
    expect(await phoneIn(b)).toEqual([]);
    expect((await admin.query('SELECT 1 FROM orders WHERE customer_id = $1', [b.id])).rowCount).toBe(0);
    const now = await one("SELECT customer_id AS id FROM customer_identities WHERE tenant_id = $1 AND platform = 'FACEBOOK_PAGE' AND platform_user_id = $2", world.a.id, b.author);
    if (expected === CUSTOMER_ERASED || expected === ALREADY_ERASED) {
      expect(now).toBeUndefined();
    } else {
      // The buyer of a comment is a new customer, whose order has no address.
      expect(await one('SELECT customer_id AS id, ship_address_enc FROM orders WHERE customer_id = $1 AND customer_id <> $2', now?.id, b.id)).toEqual({ id: now!.id, ship_address_enc: null });
    }
  });

  it('DSR-14 every flow that stores personal data refuses an erased customer, and nothing is stored or changed', async () => {
    const templateKey = `don_da_gui_${randomUUID().slice(0, 8)}`;
    await ok(api.post('/message-templates', { key: templateKey, purpose: 'ORDER_UPDATES', risk: 'LOW', body: 'Chào {{ten_khach}}' }));
    const policy = await idOf(api.post('/policies/messaging/versions', { value: { autoSendTemplates: [templateKey] }, reason: 'báo đơn tự động' }));
    await ok(api.post(`/policy-versions/${policy}/approve`));
    const b = await newBuyer();
    const old = await idOf(order(b));
    await cancel(old);
    expect(await erase(b)).toMatchObject(COMPLETED);
    const before = await rowsOf(b);
    const customer = `/customers/${b.id}`;
    const versionOf = async (table: string, id: string) => (await one(`SELECT version FROM ${table} WHERE id = $1`, id))!.version;
    const calls: [string, () => Promise<Answer>][] = [
      ['an order', () => order(b)],
      ['an address', () => api.post(`${customer}/addresses`, { ...PLACE, phone: newPhone() })],
      ['an address for their old order', async () => api.post(`/orders/${old}/address`, { ...PLACE, phone: newPhone() }, await versionOf('orders', old))],
      ['the old address filled again', async () => api.patch(`/addresses/${b.addressId}`, { ...PLACE, phone: newPhone(), status: 'active' }, await versionOf('customer_addresses', b.addressId))],
      ['a name', async () => api.patch(customer, { displayName: NAME }, await versionOf('customers', b.id))],
      ['the customer made active', async () => api.patch(customer, { status: 'active' }, await versionOf('customers', b.id))],
      ['a platform account', () => api.post(`${customer}/identities`, { platform: 'FACEBOOK_PAGE', platformUserId: b.author })],
      ['a consent', () => api.post(`${customer}/consents`, { purpose: 'ORDER_UPDATES', channel: 'ZALO', action: 'GRANTED', noticeVersion: 'v1' })],
      ['a risk note', () => api.post(`${customer}/risk-events`, { reason: 'Gọi 3 lần không nghe máy' })],
      ['a message', () => api.post('/messages', { templateKey, customerId: b.id, contactChannel: 'ZALO' })],
    ];
    for (const [what, call] of calls) {
      expect.soft(await call(), what).toMatchObject(CUSTOMER_ERASED);
      expect.soft(await rowsOf(b), what).toEqual(before);
    }
    const sent = await h.app.get(AutoSendMessage).execute(world.a.id, { templateKey, customerId: b.id, orderId: null, contactChannel: 'ZALO' });
    expect.soft(sent).toEqual({ outcome: 'NOT_ALLOWED', reason: 'CUSTOMER_ERASED' });
    expect.soft(await rowsOf(b), 'an automatic message').toEqual(before);
  });

  /** Runs one statement ($1 the shop, $2 the customer) and undoes it: 'stored', or the database's error code. */
  const attempt = async (role: 'superuser' | 'lsc_app', sql: string, customerId: string): Promise<string> => {
    const client = await (role === 'lsc_app' ? app : admin).connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [world.a.id]);
      return (await client.query(sql, [world.a.id, customerId])).rowCount === 1 ? 'stored' : 'no row';
    } catch (e) {
      return (e as { code: string }).code;
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  };

  it.each(['superuser', 'lsc_app'] as const)('DSR-15 the database refuses new personal data of an erased customer, whoever asks (%s), and still lets the address be sealed again', async (role) => {
    const template = await idOf(api.post('/message-templates', { key: `k_${randomUUID().slice(0, 8)}`, purpose: 'ORDER_UPDATES', risk: 'LOW', body: 'Chào {{ten_khach}}' }));
    const [erased, other] = [await newBuyer(), await newBuyer()];
    expect(await erase(erased)).toMatchObject(COMPLETED);
    const insert = {
      orders: "(tenant_id, customer_id, source) VALUES ($1, $2, 'MANUAL')",
      customer_addresses: "(tenant_id, customer_id, recipient_name, phone_enc, phone_hmac, province_code, ward_code, line_enc) VALUES ($1, $2, 'x', 'v1.x', repeat('0', 64), '01', '00001', 'v1.x')",
      customer_identities: "(tenant_id, customer_id, platform, platform_user_id) VALUES ($1, $2, 'MANUAL', gen_random_uuid()::text)",
      messages: `(tenant_id, customer_id, template_id, purpose, contact_channel, delivery, body_enc, is_simulated) VALUES ($1, $2, '${template}', 'ORDER_UPDATES', 'ZALO', 'CLIPBOARD', 'v2.x', false)`,
      consent_records: `(tenant_id, customer_id, purpose, channel, action, notice_version, recorded_by) VALUES ($1, $2, 'ORDER_UPDATES', 'ZALO', 'GRANTED', 'v1', '${world.a.owner.id}')`,
    };
    const change = ["recipient_name = 'x'", "phone_hmac = repeat('1', 64)", "province_code = '79'", "district_code = '001'", "ward_code = '00001'", "status = 'active'", 'is_default = true'];
    const statements = [...Object.entries(insert).map(([t, rest]) => `INSERT INTO ${t} ${rest}`), ...change.map((set) => `UPDATE customer_addresses SET ${set} WHERE tenant_id = $1 AND customer_id = $2`)];
    for (const sql of statements) {
      expect.soft(await attempt(role, sql, erased.id), sql).toBe('23000');
      expect.soft(await attempt(role, sql, other.id), sql).toBe('stored');
    }
    // A key rotation goes on.
    expect.soft(await attempt(role, "UPDATE customer_addresses SET phone_enc = 'v2.x', line_enc = 'v2.y' WHERE tenant_id = $1 AND customer_id = $2", erased.id)).toBe('stored');

    // An erasure that has not committed yet: the insert waits for it.
    let inserting!: Promise<string>;
    await holding('SELECT 1 FROM customers WHERE id', other.id, async (holder, tx) => {
      inserting = attempt(role, `INSERT INTO orders ${insert.orders}`, other.id);
      await waitsFor(holder);
      await tx.query("UPDATE customers SET display_name = 'x', phone_enc = NULL, phone_hmac = NULL, note = NULL, erased_at = now() WHERE id = $1", [other.id]);
    });
    expect(await inserting).toBe('23000');
  });

  it('DSR-16 an erasure does not wait for a row that somebody holds: it says so, changes nothing, and the next try completes', async () => {
    const templateKey = `k_${randomUUID().slice(0, 8)}`;
    await ok(api.post('/message-templates', { key: templateKey, purpose: 'ORDER_UPDATES', risk: 'LOW', body: 'Chào {{ten_khach}}' }));
    const b = await newBuyer();
    const [orderId, withoutAddress] = [await idOf(order(b)), await idOf(order(b, { addressId: null }))];
    await cancel(orderId);
    await cancel(withoutAddress);
    const event = await arrive(b.author, 'B7 C8'); // two codes: a person decides
    expect(await processed(event)).toEqual({ event: 'processed' });
    const said = (await one('SELECT id, parse_status FROM live_comments WHERE webhook_event_id = $1', event))!;
    expect(said.parse_status).toBe('NEEDS_REVIEW');
    const review = (await one('SELECT id FROM review_queue_items WHERE comment_id = $1', said.id))!.id as string;
    const message = await idOf(api.post('/messages', { templateKey, customerId: b.id, contactChannel: 'ZALO' }));
    const held: [string, string, 'UPDATE' | 'KEY SHARE'][] = [
      ['customer_addresses', b.addressId, 'UPDATE'],
      ['orders', orderId, 'UPDATE'],
      ['orders', orderId, 'KEY SHARE'], // as a new export version reads it
      ['orders', withoutAddress, 'UPDATE'],
      ['webhook_events', event, 'UPDATE'],
      ['live_comments', said.id as string, 'UPDATE'],
      ['review_queue_items', review, 'UPDATE'],
      ['messages', message, 'UPDATE'],
    ];
    const before = await rowsOf(b);
    for (const [table, id, strength] of held) {
      await holding(`SELECT 1 FROM ${table} WHERE id`, id, async (holder) => expect.soft(await answersOrWaits(erase(b), holder), `${table} ${strength}`).toMatchObject({ status: 409, body: { code: 'CUSTOMER_BUSY' } }), strength);
      expect.soft(await rowsOf(b), `${table} ${strength}`).toEqual(before);
    }
    expect(await erase(b)).toMatchObject(COMPLETED);
  });

  it('DSR-16 an import that has already recorded an audit entry for another buyer, and an erasure, both finish', async () => {
    const [first, stops, last] = [await newBuyer(), await newBuyer(), await newBuyer()];
    let [imported, erasing]: Promise<Answer>[] = [];
    await holding(VARIANT, c8, async (holder) => {
      imported = importing(say(first.author, 'B7'), say(stops.author, 'C8'), say(last.author, 'B7'));
      const importer = await waitsFor(holder);
      expect(await auditLocks(importer)).toBe(0); // since LO-1 the entries wait for the commit; what the erasure waits for is the buyer
      erasing = erase(last);
      expect(await answersOrWaits(erasing, importer)).toBe('waits');
    });
    expect(await imported).toMatchObject({ status: 200, body: { ordered: 3 } });
    expect(await erasing).toMatchObject(OPEN_ORDERS);
  });

  it('DSR-16 an erasure leaves an expired key alone while somebody else holds it', async () => {
    const b = await newBuyer();
    const key = `gone-${randomUUID()}`;
    await admin.query("INSERT INTO idempotency_keys (tenant_id, scope, key, request_hash, status, expires_at) VALUES ($1, 'POST /x', $2, 'h', 'in_progress', now() - interval '1 minute')", [world.a.id, key]);
    await holding('SELECT 1 FROM idempotency_keys WHERE key', key, async (holder) => expect(await answersOrWaits(erase(b), holder)).toMatchObject(COMPLETED));
  });

  it.each(['erased', 'expired'])('DSR-17 a draft whose text was %s is not sent; it can still be cancelled', async (how) => {
    // The other shop: a retention run looks at every message of its shop.
    const shop = as((await login(h, world.b.owner, world.b.slug)).accessToken);
    const templateKey = `k_${randomUUID().slice(0, 8)}`;
    await ok(shop.post('/message-templates', { key: templateKey, purpose: 'ORDER_UPDATES', risk: 'LOW', body: 'Chào {{ten_khach}}' }));
    const b = await newBuyer(shop);
    await ok(shop.post(`/customers/${b.id}/consents`, { purpose: 'ORDER_UPDATES', channel: 'ZALO', action: 'GRANTED', noticeVersion: 'v1' }));
    const message = `/messages/${await idOf(shop.post('/messages', { templateKey, customerId: b.id, contactChannel: 'ZALO' }))}`;
    if (how === 'erased') expect(await erase(b, shop)).toMatchObject(COMPLETED);
    else expect((await h.app.get(RunRetention).execute({ tenantId: world.b.id }, new Date(Date.now() + 25 * 31 * 86_400_000))).MESSAGE_BODY).toBeGreaterThan(0);
    expect(await shop.post(`${message}/send`)).toMatchObject({ status: 409, body: { code: 'MESSAGE_REDACTED' } });
    expect(await shop.post(`${message}/cancel`)).toMatchObject({ status: 200, body: { status: 'CANCELLED' } });
  });

  it.each([
    ['customers', 'phone_enc'],
    ['customer_addresses', 'phone_enc'],
    ['orders', 'ship_address_enc'],
  ] as const)('DSR-18 a re-encryption does not bring back what an erasure or an edit has replaced meanwhile (%s)', async (table, column) => {
    const made: (Buyer & { orderId: string })[] = [];
    for (let i = 0; i < 4; i++) {
      const b = await newBuyer();
      made.push({ ...b, orderId: await idOf(order(b)) });
    }
    // The re-encryption goes by id and stops at the first row of the shop, so it holds neither of the two rows that matter.
    const idIn = (b: (typeof made)[number]) => ({ customers: b.id, customer_addresses: b.addressId, orders: b.orderId })[table];
    const [, gone, edited] = made.sort((x, y) => (idIn(x) < idIn(y) ? -1 : 1)) as [Buyer, (typeof made)[number], (typeof made)[number]];
    await cancel(gone.orderId);
    const { keyId } = await h.app.get(KeyManagement).rotateDataKey(world.a.id);
    const first = (await one(`SELECT id FROM ${table} WHERE tenant_id = $1 AND ${column} IS NOT NULL ORDER BY id LIMIT 1`, world.a.id))!.id as string;
    // The first batch ends with the edited row: it leaves two values as they are, and the run goes on with the next batch.
    const batch = (await one(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1 AND ${column} IS NOT NULL AND id <= $2`, world.a.id, idIn(edited)))!.n as number;
    const phone = newPhone();
    let sealing!: Promise<unknown>;
    await holding(`SELECT 1 FROM ${table} WHERE id`, first, async (holder) => {
      sealing = h.app.get(ReencryptTenant).execute(world.a.id, batch).then(() => 'done', (e: { code?: string; message: string }) => `${e.code} ${e.message}`);
      await waitsFor(holder); // it has read the values of the first batch
      expect(await erase(gone)).toMatchObject(COMPLETED);
      if (table === 'customers') await ok(api.patch(`/customers/${edited.id}`, { phone }, 1));
      else if (table === 'customer_addresses') await ok(api.patch(`/addresses/${edited.addressId}`, { phone }, 1));
      else {
        const addressId = await idOf(api.post(`/customers/${edited.id}/addresses`, { ...PLACE, phone }));
        await ok(api.patch(`/orders/${edited.orderId}`, { addressId }, (await api.get(`/orders/${edited.orderId}`)).body.version));
      }
    });
    expect(await sealing).toBe('done');
    const shown = async (b: (typeof made)[number]) => {
      if (table === 'orders') return ((await ok(api.get(`/orders/${b.orderId}`))).shipTo as { phone: string }).phone;
      const c = (await ok(api.get(`/customers/${b.id}`))) as { phone: string | null; addresses: { id: string; phone: string }[] };
      return table === 'customers' ? c.phone : c.addresses.find((a) => a.id === b.addressId)!.phone;
    };
    expect([await shown(gone), await shown(edited)]).toEqual([table === 'customers' ? null : '0000000000', phone]);
    // Every other value has moved to the new key.
    expect(await one(`SELECT count(*)::int AS old FROM ${table} WHERE tenant_id = $1 AND ${column} NOT LIKE $2`, world.a.id, `v2.${keyId}.%`)).toEqual({ old: 0 });
  });
});
