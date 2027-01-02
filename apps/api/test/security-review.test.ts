import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateOpenApiJson } from '../src/cli/openapi';
import { containsContactData } from '../src/shared/domain/contact-data';
import { pendingScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { expectNotInAuditLog, type TypedColumn } from './support/typed-texts';
import { createWorld, type World } from './support/world';

/**
 * SR-07: what becomes of every text that a person types beside an action. Nothing can be erased from the audit log, so a text that
 * goes into it is refused when it holds contact data. A route that is new, or gets such a field, belongs in one of the two lists.
 */
const TYPED_FIELDS = new Set(['reason', 'note', 'notes', 'resolution']);
const HASH = 'c'.repeat(64);
const REFUSED: Readonly<Record<string, (text: string) => object>> = {
  'POST /service-authorizations': (reason) => ({ scopes: ['orders.read'], validUntil: new Date(Date.now() + 86_400_000).toISOString(), termsVersion: 'v1', reason }),
  'POST /service-authorizations/{id}/revoke': (reason) => ({ reason }),
  'POST /me/dedicated-roles/revoke': (reason) => ({ role: 'carrier_file_submitter', reason }),
  'PUT /members/{id}/roles': (reason) => ({ roles: ['auditor'], reason }),
  'POST /members/{id}/dedicated-roles/grant': (reason) => ({ role: 'carrier_file_submitter', reason }),
  'POST /members/{id}/dedicated-roles/revoke': (reason) => ({ role: 'carrier_file_submitter', reason }),
  'POST /orders/{id}/cancel': (reason) => ({ reason }),
  'POST /payments/{id}/reject': (reason) => ({ reason }),
  'POST /reconciliation/items/{id}/reject': (reason) => ({ reason }),
  'POST /policies/{key}/versions': (reason) => ({ value: { autoSendTemplates: [] }, reason }),
  'POST /export-versions/{id}/approval-decisions': (reason) => ({ decision: 'REJECT_VERSION', contentHashSeen: HASH, reason }),
  'POST /carrier-results/{id}/reconciliation-requests': (reason) => ({ reason }),
  'POST /shipment-exceptions/{id}/resolve': (resolution) => ({ resolution }),
  'POST /cod-exceptions/{id}/closing': (reason) => ({ liveCod: '0', reason, evidence: { contentType: 'application/pdf', base64: 'JVBERi0=' } }),
  'POST /shipment-followups/{id}/resolve': (note) => ({ note }),
  'POST /ai-reviews/{id}/decide': (note) => ({ decision: 'REJECT', note }),
  'POST /customers/{id}/risk-events': (reason) => ({ reason }),
  // The new notes of the order are no typed reason: they are sealed in the request, then in `orders.notes` (change-request-decision.test.ts).
  'POST /orders/{id}/change-requests': (reason) => ({ orderVersion: 1, notes: 'giao buổi tối', reason }),
  'POST /order-change-requests/{id}/decision': (note) => ({ decision: 'REJECT', note }),
  'POST /order-change-requests/{id}/withdraw': (reason) => ({ reason }),
  'POST /order-change-requests/{id}/outcomes': (note) => ({ part: 'NOTES', outcome: 'UNKNOWN', note }),
  'POST /orders/{id}/cancellation-requests': (reason) => ({ orderVersion: 1, reason }),
  'POST /order-change-requests/{id}/cancellation-outcomes': (note) => ({ outcome: 'UNKNOWN', note }),
};
/**
 * The text stays in the column that is named, and the audit entry of the action does not repeat it. `expectNotInAuditLog` proves it:
 * below for customers, orders and payments, for the others in the tests of their own routes (review queue: `live.test.ts`; outcome of
 * a carrier row: `resolution.test.ts`; holds: `order-hold-resolution.test.ts` and `late-waybill-keep.test.ts`).
 */
const NOT_IN_THE_AUDIT_LOG: Readonly<Record<string, TypedColumn[]>> = {
  'POST /customers': ['customers.note'],
  'PATCH /customers/{id}': ['customers.note'],
  'POST /orders': ['orders.notes'],
  'PATCH /orders/{id}': ['orders.notes'],
  'POST /orders/{id}/payments': ['payment_transactions.note'],
  'POST /payments/{id}/verify': ['payment_transaction_events.reason'],
  'POST /payments/{id}/refunds': ['payment_transactions.note', 'payment_transaction_events.reason'],
  'POST /review-queue/{id}/resolve': ['review_queue_items.resolution'],
  'POST /carrier-results/{id}/resolution': ['carrier_result_resolutions.reason'],
  'POST /orders/{id}/hold-reports': ['order_hold_events.reason'],
  'POST /orders/{id}/hold-resolution': ['order_hold_events.reason'],
  'POST /orders/{id}/hold-resolution/keep-late-waybill': ['order_hold_events.reason'],
};

interface Schema {
  $ref?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
}
/** Every route whose body holds one of the typed fields, at any depth, as "POST /path" without the prefix of the API. */
async function routesWithTypedText(): Promise<string[]> {
  const doc = JSON.parse(await generateOpenApiJson()) as {
    paths: Record<string, Record<string, { requestBody?: { content?: Record<string, { schema?: Schema }> } }>>;
    components?: { schemas?: Record<string, Schema> };
  };
  const holds = (s: Schema | undefined, seen: readonly string[]): boolean => {
    if (!s) return false;
    if (s.$ref) return !seen.includes(s.$ref) && holds(doc.components?.schemas?.[s.$ref.split('/').pop()!], [...seen, s.$ref]);
    if (Object.entries(s.properties ?? {}).some(([name, v]) => TYPED_FIELDS.has(name) || holds(v, seen))) return true;
    return [s.items, ...(s.anyOf ?? []), ...(s.oneOf ?? []), ...(s.allOf ?? [])].some((x) => holds(x, seen));
  };
  return Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.entries(methods)
      .filter(([, op]) => holds(op.requestBody?.content?.['application/json']?.schema, []))
      .map(([method]) => `${method.toUpperCase()} ${path.replace('/api/v1', '')}`),
  );
}

/** Regression tests for the Phase 10.1 internal security review (docs/phase-10/SECURITY_REVIEW.md). */
describe('security review findings (10.1)', () => {
  it('SR-03 notes with contact data are recognised: phones in every spelling, e-mails, account numbers; ordinary notes pass', () => {
    for (const t of ['gọi 0912 345 678 không được', 'sđt +84912345678', 'mail lan@gmail.com', 'STK 0123456789012', 'số 0912.345.678']) expect(containsContactData(t), t).toBe(true);
    for (const t of ['Gọi 3 lần không nghe máy', 'Đã gọi bưu cục, hẹn giao chiều nay', 'hoàn 2 đơn trong tháng 11', 'mã A12 x2']) expect(containsContactData(t), t).toBe(false);
  });

  describe('over HTTP', () => {
    let admin: pg.Pool;
    let h: Harness;
    let world: World;
    let owner: string;

    beforeAll(async () => {
      admin = adminPool();
      world = await createWorld(admin, 'sec');
      h = await createHarness();
      owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    });
    afterAll(async () => {
      await h?.close();
      await admin?.end();
    });

    it('SR-05 bodies up to the largest accepted input reach validation (no 413 at 100 kB); larger ones are refused', async () => {
      const big = await h
        .http()
        .post('/customers')
        .set(bearer(owner))
        .send({ displayName: 'x'.repeat(300_000) });
      expect(big.status).toBe(400); // validation answered, the body was read
      const huge = await h
        .http()
        .post('/customers')
        .set(bearer(owner))
        .send({ displayName: 'x'.repeat(4_000_000) });
      expect(huge.status).toBe(413);
    });

    it('SR-03 a risk note with a phone number is refused, so it never reaches the audit log', async () => {
      const c = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Chị Lan' })).body as { id: string }).id;
      const r = await h.http().post(`/customers/${c}/risk-events`).set(bearer(owner)).send({ reason: 'gọi 0912345678 không nghe' });
      expect(r.body.code).toBe('CONTACT_DATA_IN_NOTE');
      const audit = await admin.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND data::text LIKE '%0912345678%'", [world.a.id]);
      expect(audit.rows[0].n).toBe(0);
    });

    const send = (route: string, body: object, key: string = randomUUID()) => {
      const [method, path] = route.split(' ') as [string, string];
      const url = path.replace('{key}', 'messaging').replace('{id}', randomUUID());
      const r = h.http();
      return (method === 'PUT' ? r.put(url) : r.post(url)).set(bearer(owner)).set('Idempotency-Key', key).set('If-Match', '"1"').send(body);
    };
    const inAudit = async (digits: string) => (await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND data::text LIKE '%' || $2 || '%'", [world.a.id, digits])).rows[0]!.n;

    it('SR-07 every route with a field reason, note, notes or resolution is on one of the two lists', async () => {
      const known = [...Object.keys(REFUSED), ...Object.keys(NOT_IN_THE_AUDIT_LOG)];
      expect((await routesWithTypedText()).sort(), 'put a new route into REFUSED or NOT_IN_THE_AUDIT_LOG').toEqual([...known].sort());
    });

    it.each(Object.entries(REFUSED))('SR-07 %s refuses a phone number, an e-mail address and a long number, and takes an ordinary text', async (route, body) => {
      for (const text of ['khách 0912 345 678 báo sai', 'gửi về lan.sr07@gmail.com', 'STK 1903456789012']) {
        const r = await send(route, body(text));
        expect([r.status, r.body.code], `${text}: ${JSON.stringify(r.body)}`).toEqual([400, 'CONTACT_DATA_IN_NOTE']);
      }
      // The same call gets past the check with an ordinary text: whatever stops it now is not the text.
      expect((await send(route, body('khách đổi ý, hẹn lại chiều mai'))).body.code).not.toBe('CONTACT_DATA_IN_NOTE');
      for (const digits of ['0912 345 678', 'lan.sr07@gmail.com', '1903456789012']) expect(await inAudit(digits), digits).toBe(0);
    });

    it('SR-07 the notes on customers, orders and payments, and the reason of a refund, are not in the audit log', async () => {
      const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
      const post = (url: string, body: object, token = owner) => h.http().post(url).set(bearer(token)).set('Idempotency-Key', randomUUID()).send(body);
      const note = (about: string) => `khách dặn về ${about} ${randomUUID().slice(0, 8)}`;
      const product = (await post('/products', { name: 'Áo SR-07', variants: [{ sku: `SR7-${randomUUID().slice(0, 6)}`, price: '500000', sellableQty: 10 }] })).body as { variants: { id: string }[] };
      const customers = [await post('/customers', { displayName: 'Chị Mai', note: note('khách') }), await post('/customers', { displayName: 'Chị Hoa' })].map((r) => r.body as { id: string; version: number });
      const items = [{ variantId: product.variants[0]!.id, quantity: 1 }];
      const orders = [await post('/orders', { customerId: customers[0]!.id, items, notes: note('đơn') }), await post('/orders', { customerId: customers[1]!.id, items })].map((r) => r.body as { id: string; version: number });
      const payment = ((await post(`/orders/${orders[0]!.id}/payments`, { amount: '200000', method: 'CASH', purpose: 'DEPOSIT', occurredAt: new Date().toISOString(), note: note('tiền cọc') }, staff)).body as { transaction: { id: string } }).transaction.id;
      const done = [
        await h.http().patch(`/customers/${customers[1]!.id}`).set(bearer(owner)).set('If-Match', `"${customers[1]!.version}"`).send({ note: note('khách') }),
        await h.http().patch(`/orders/${orders[1]!.id}`).set(bearer(owner)).set('If-Match', `"${orders[1]!.version}"`).send({ notes: note('đơn') }),
        await post(`/payments/${payment}/verify`, { evidenceRef: 'sao kê 24/12', note: note('sao kê') }),
        await post(`/payments/${payment}/refunds`, { amount: '50000', method: 'CASH', occurredAt: new Date().toISOString(), reason: note('tiền hoàn') }),
      ];
      expect(done.map((r) => r.status), JSON.stringify(done.map((r) => r.body))).toEqual([200, 200, 200, 201]);
      for (const column of ['customers.note', 'orders.notes', 'payment_transactions.note', 'payment_transaction_events.reason'] as const) await expectNotInAuditLog(admin, world.a.id, column, 2);
    });

    it('SR-07 a rejected order or version with a phone number in the reason: nothing is decided, and the corrected text goes through with the same key', async () => {
      const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
      const socialAccountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
      const s = await pendingScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId });
      const v = (await h.http().get(`/export-versions/${s.versionId}`).set(bearer(owner))).body as { contentHash: string; items: { id: string; orderId: string }[] };
      const item = (order: string) => v.items.find((i) => i.orderId === order)!.id;
      const key = randomUUID();
      const decide = (body: object) => h.http().post(`/export-versions/${s.versionId}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', key).send({ contentHashSeen: v.contentHash, ...body });
      // The text that matters is on the second order, so looking at the first one only is not enough.
      const some = (reason: string) => ({
        decision: 'APPROVE_SELECTED',
        approveItemIds: [item(s.orders.paid)],
        rejectItems: [
          { itemId: item(s.orders.unpaid), reason: 'chưa có địa chỉ' },
          { itemId: item(s.orders.deposit), reason },
        ],
      });
      const decided = async () => (await admin.query<{ status: string; n: number }>('SELECT v.status, (SELECT count(*)::int FROM approval_decisions d WHERE d.export_version_id = v.id) AS n FROM order_export_versions v WHERE v.id = $1', [s.versionId])).rows[0];
      for (const body of [some('khách 0987 000 111 xin hoãn'), { decision: 'REJECT_VERSION', reason: 'khách 0987 000 111 báo sai' }]) {
        const r = await decide(body);
        expect([r.status, r.body.code], JSON.stringify(r.body)).toEqual([400, 'CONTACT_DATA_IN_NOTE']);
      }
      expect(await decided()).toEqual({ status: 'PENDING_APPROVAL', n: 0 });
      const again = await decide(some('khách xin hoãn'));
      expect(again.status, JSON.stringify(again.body)).toBe(201);
      expect(await decided()).toEqual({ status: 'PARTIALLY_APPROVED', n: 1 });
      expect([await inAudit('khách xin hoãn'), await inAudit('0987 000 111')]).toEqual([1, 0]);
    });

    it('SR-04 responses carry the hardening headers and never the framework banner', async () => {
      const r = await h.http().get('/subscription').set(bearer(owner));
      expect(r.status).toBe(200);
      expect(r.headers['x-powered-by']).toBeUndefined();
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['cache-control']).toBe('no-store');
    });
  });
});
