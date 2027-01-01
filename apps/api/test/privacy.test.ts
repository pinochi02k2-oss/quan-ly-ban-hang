import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { POLICY_SCHEMAS } from '../src/modules/policies/domain/policies';
import { RunRetention } from '../src/modules/privacy/application/privacy';
import type { ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { buildHandlers } from '../src/worker-handlers';
import { deliver, shippedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('data-subject requests and retention (10.5)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let shop: Parameters<typeof shippedScenario>[2];
  let paid: { orderId: string; customerId: string };
  let deposit: { orderId: string; customerId: string };

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'dsr');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const socialId = (
      (
        await h
          .http()
          .post('/social-accounts')
          .set(bearer(owner))
          .send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })
      ).body as { id: string }
    ).id;
    const account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({
          carrierCode: 'GHN',
          displayName: 'GHN mô phỏng',
          simulated: true,
          pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' },
        })
    ).body as ShippingAccountRow;
    shop = { tenantId: world.a.id, owner, staff, socialAccountId: socialId, shippingAccountId: account.id };
    const r = await shippedScenario(h, admin, shop);
    await deliver(h, shop, r.paid); // the paid order is closed; the deposit one is still on its way
    paid = { orderId: r.s.orders.paid, customerId: await customerOf(r.s.orders.paid) };
    deposit = { orderId: r.s.orders.deposit, customerId: await customerOf(r.s.orders.deposit) };
    await h.http().post(`/customers/${paid.customerId}/consents`).set(bearer(owner)).send({ purpose: 'ORDER_UPDATES', channel: 'ZALO', action: 'GRANTED', noticeVersion: 'v1' });
    await h.http().post('/message-templates').set(bearer(owner)).send({ key: 'cam_on_dsr', purpose: 'ORDER_UPDATES', risk: 'NORMAL', body: 'Cảm ơn {{ten_khach}}' });
    await h.http().post('/messages').set(bearer(owner)).send({ templateKey: 'cam_on_dsr', customerId: paid.customerId, contactChannel: 'ZALO' });
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const customerOf = async (orderId: string) => (await admin.query<{ c: string }>('SELECT customer_id AS c FROM orders WHERE id = $1', [orderId])).rows[0]!.c;
  const exportOf = (customerId: string, token = owner) => h.http().post(`/customers/${customerId}/dsr/export`).set(bearer(token));
  const erase = (customerId: string, token = owner) => h.http().post(`/customers/${customerId}/dsr/erase`).set(bearer(token)).send({ confirm: true });

  it('DSR-01 export: one JSON package with everything held about the customer, decrypted; the request is recorded with counts only and audited', async () => {
    const r = await exportOf(paid.customerId, staff); // customer service (customers.manage) handles exports
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const pkg = r.body as {
      format: string;
      dsrId: string;
      addresses: { phone: string; line: string }[];
      orders: { id: string; shipTo: { line: string } | null; finalCod: string; items: unknown[] }[];
      payments: unknown[];
      comments: { rawText: string }[];
      messages: { text: string }[];
      consents: unknown[];
      identities: unknown[];
    };
    expect(pkg.format).toBe('lsc-dsr-export-v1');
    expect(pkg.addresses[0]).toMatchObject({ phone: '0912345678', line: '5 Hàng Bài' });
    expect(pkg.orders.find((o) => o.id === paid.orderId)?.shipTo?.line).toBe('5 Hàng Bài');
    expect(pkg.payments.length).toBeGreaterThan(0);
    expect(pkg.comments[0]!.rawText).toBe('A12');
    expect(pkg.messages[0]!.text).toContain('Cảm ơn');
    expect(pkg.consents).toHaveLength(1);
    const dsr = (await admin.query('SELECT kind, status, summary FROM dsr_requests WHERE id = $1', [pkg.dsrId])).rows[0];
    expect(dsr).toMatchObject({ kind: 'EXPORT', status: 'COMPLETED' });
    expect(JSON.stringify(dsr.summary)).not.toMatch(/0912|Hàng Bài/); // counts only
    expect(
      (await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'privacy.dsr_exported' AND entity_id = $2", [world.a.id, paid.customerId])).rowCount,
    ).toBe(1);
  });

  it('DSR-02 erase is refused while an order is on its way (recorded), and only owners or admins may erase', async () => {
    expect((await erase(deposit.customerId, staff)).status).toBe(403);
    const r = await erase(deposit.customerId);
    expect(r.body).toMatchObject({ status: 'REFUSED', refusalReason: 'OPEN_ORDERS', summary: { openOrders: 1 } });
    expect((await h.http().post(`/customers/${deposit.customerId}/dsr/erase`).set(bearer(owner)).send({})).status).toBe(400); // explicit confirmation
    expect((await admin.query('SELECT display_name FROM customers WHERE id = $1', [deposit.customerId])).rows[0].display_name).not.toBe('Khách đã xoá');
  });

  it('DSR-03 erase pseudonymises the customer once and for good; money, payments and the audit chain stay intact', async () => {
    const before = (await h.http().get(`/orders/${paid.orderId}`).set(bearer(owner))).body as { version: number; financial: { finalCod: string; paymentStatus: string } };
    const payments = (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM payment_transactions WHERE customer_id = $1', [paid.customerId])).rows[0]!.n;
    const content = async () => (await admin.query<{ c: number }>('SELECT content_version AS c FROM orders WHERE id = $1', [paid.orderId])).rows[0]!.c;
    const contentBefore = await content();
    const r = await erase(paid.customerId);
    expect(r.body).toMatchObject({ status: 'COMPLETED', summary: { customer: 1, addresses: 1, orderAddresses: 1, messages: 1 } });
    expect((r.body as { summary: { comments: number } }).summary.comments).toBeGreaterThanOrEqual(1);
    const c = (await admin.query('SELECT display_name, phone_enc, note, status, erased_at FROM customers WHERE id = $1', [paid.customerId])).rows[0];
    expect(c).toMatchObject({ display_name: 'Khách đã xoá', phone_enc: null, note: null, status: 'archived' });
    expect(c.erased_at).not.toBeNull();
    for (const i of (await admin.query<{ p: string }>('SELECT platform_user_id AS p FROM customer_identities WHERE customer_id = $1', [paid.customerId])).rows) expect(i.p).toMatch(/^erased:/);
    expect((await admin.query("SELECT count(*)::int AS n FROM live_comments WHERE customer_id = $1 AND raw_text <> '[đã xoá]'", [paid.customerId])).rows[0].n).toBe(0);
    const after = (await h.http().get(`/orders/${paid.orderId}`).set(bearer(owner))).body as {
      version: number;
      financial: { finalCod: string; paymentStatus: string };
      shipTo: { line: string; recipientName: string; provinceCode: string };
    };
    expect(after.financial).toMatchObject(before.financial); // the money is not touched
    expect(after.shipTo).toMatchObject({ line: '[đã xoá]', recipientName: '[đã xoá]', provinceCode: '01' });
    expect(after.version).toBe(before.version + 1); // CV-08 (R-03): its content changed, and whoever compares a snapshot sees it
    expect(await content()).toBe(contentBefore + 1);
    expect((await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM payment_transactions WHERE customer_id = $1', [paid.customerId])).rows[0]!.n).toBe(payments);
    const pkg = (await exportOf(paid.customerId)).body as { addresses: { phone: string; line: string }[]; comments: { rawText: string }[]; messages: { text: string }[] };
    expect(JSON.stringify(pkg)).not.toMatch(/0912345678|5 Hàng Bài|"A12"/);
    expect((await erase(paid.customerId)).body).toMatchObject({ status: 'REFUSED', refusalReason: 'ALREADY_ERASED' });
    // Final at the database: no way back.
    await expect(admin.query('UPDATE customer_identities SET redacted_at = NULL WHERE customer_id = $1', [paid.customerId])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query("UPDATE customers SET display_name = 'Lan' WHERE id = $1", [paid.customerId])).rejects.toMatchObject({ code: '23000' });
    const chain = (await admin.query<{ ok: boolean }>('SELECT ok FROM audit_verify_chain($1)', [world.a.id])).rows[0]!;
    expect(chain.ok).toBe(true);
  });

  it('DSR-19 a version that waits for approval and lists a delivered order of the buyer is made again after the erasure, so the other orders can be approved', async () => {
    const actor = { tenantId: world.a.id, userId: null };
    const { s, deposit: parcel } = await shippedScenario(h, admin, shop);
    await deliver(h, shop, parcel);
    // The third buyer gives an address later, so the shop makes a new version. It also lists the two orders that were sent.
    const third = s.orders.unpaid;
    const address = await h.http().post(`/customers/${await customerOf(third)}/addresses`).set(bearer(owner)).send({ recipientName: 'Người ba', phone: '0912345679', provinceCode: '01', wardCode: '00004', line: '7 Hàng Bài' });
    const { version } = (await h.http().get(`/orders/${third}`).set(bearer(owner))).body as { version: number };
    expect((await h.http().patch(`/orders/${third}`).set(bearer(owner)).set('If-Match', `"${version}"`).send({ addressId: (address.body as { id: string }).id })).status).toBe(200);
    expect((await h.http().post(`/export-batches/${s.batchId}/regenerate`).set(bearer(staff)).set('Idempotency-Key', randomUUID())).status).toBe(200);
    /** The current version with its files and an open request, as the worker leaves it. */
    const waiting = async () => {
      const id = (await admin.query<{ id: string }>('SELECT current_version_id AS id FROM order_export_batches WHERE id = $1', [s.batchId])).rows[0]!.id;
      await h.app.get(GenerateExportFiles).execute(actor, id);
      await h.app.get(OpenApprovalRequest).execute(actor, id);
      return (await h.http().get(`/export-versions/${id}`).set(bearer(owner))).body as { id: string; versionNo: number; status: string; contentHash: string; items: { id: string; orderId: string; row: { customerName: string } }[] };
    };
    const approveThird = (v: Awaited<ReturnType<typeof waiting>>) =>
      h.http().post(`/export-versions/${v.id}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_SELECTED', contentHashSeen: v.contentHash, approveItemIds: [v.items.find((i) => i.orderId === third)!.id] });
    const changedEvents = async () => (await admin.query<{ id: string; payload: { orderId: string } }>("SELECT id, payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'order.changed' ORDER BY created_at, id", [world.a.id])).rows;
    // The same buyer also has a cancelled order. No version lists it, but its ship-to is replaced as well.
    const buyer = await customerOf(s.orders.deposit);
    const addressId = (await admin.query<{ id: string }>('SELECT id FROM customer_addresses WHERE customer_id = $1', [buyer])).rows[0]!.id;
    const second = (await h.http().post('/orders').set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ customerId: buyer, addressId, items: [] })).body as { id: string; version: number };
    expect((await h.http().post(`/orders/${second.id}/cancel`).set(bearer(owner)).set('If-Match', `"${second.version}"`).send({ reason: 'khách đổi ý' })).status).toBe(200);

    const v2 = await waiting();
    expect([v2.versionNo, v2.status]).toEqual([2, 'PENDING_APPROVAL']);
    const before = new Set((await changedEvents()).map((e) => e.id));
    expect((await erase(buyer)).body).toMatchObject({ status: 'COMPLETED', summary: { orderAddresses: 2 } });
    expect((await approveThird(v2)).body.code).toBe('STALE_VERSION'); // the snapshot still holds the buyer

    const sent = (await changedEvents()).filter((e) => !before.has(e.id));
    expect(sent.map((e) => e.payload.orderId).sort()).toEqual([s.orders.deposit, second.id].sort());
    for (const e of sent) await buildHandlers(h.app)['order.changed']!({ ...e, tenantId: world.a.id, topic: 'order.changed', attempts: 0 });

    const v3 = await waiting();
    expect([v3.versionNo, v3.status]).toEqual([3, 'PENDING_APPROVAL']);
    expect(v3.items.find((i) => i.orderId === s.orders.deposit)!.row.customerName).toBe('[đã xoá]');
    expect((await admin.query('SELECT status FROM order_export_versions WHERE id = $1', [v2.id])).rows).toEqual([{ status: 'SUPERSEDED' }]);
    const approved = await approveThird(v3);
    expect(approved.status, JSON.stringify(approved.body)).toBe(201);
  });

  it('RET-01 retention redacts raw text past its period once, logs every run, and never touches money', async () => {
    const money = async () =>
      (await admin.query<{ v: string }>('SELECT coalesce(sum(final_cod), 0)::text AS v FROM order_payment_summaries WHERE tenant_id = $1', [world.a.id])).rows[0]!.v;
    const cod = await money();
    const orders = (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM orders WHERE tenant_id = $1', [world.a.id])).rows[0]!.n;
    const run = (now: Date) => h.app.get(RunRetention).execute({ tenantId: world.a.id }, now);
    expect(await run(new Date())).toEqual({ LIVE_COMMENT_TEXT: 0, WEBHOOK_PAYLOAD: 0, MESSAGE_BODY: 0, IDEMPOTENCY_KEY: 0 }); // nothing is old yet
    const later = new Date(Date.now() + 25 * 31 * 86_400_000); // 25 months on: past every default period
    const r = await run(later);
    expect(r.LIVE_COMMENT_TEXT).toBeGreaterThan(0);
    expect(r.MESSAGE_BODY).toBeGreaterThanOrEqual(0);
    expect(await run(later)).toEqual({ LIVE_COMMENT_TEXT: 0, WEBHOOK_PAYLOAD: 0, MESSAGE_BODY: 0, IDEMPOTENCY_KEY: 0 }); // once
    expect((await admin.query('SELECT count(*)::int AS n FROM live_comments WHERE tenant_id = $1 AND redacted_at IS NULL', [world.a.id])).rows[0].n).toBe(0);
    const logs = (
      await admin.query<{ category: string; affected: number }>('SELECT category, affected FROM data_retention_records WHERE tenant_id = $1 ORDER BY run_at, category', [
        world.a.id,
      ])
    ).rows;
    expect(logs).toHaveLength(12); // three runs, four categories
    expect(await money()).toBe(cod);
    expect((await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM orders WHERE tenant_id = $1', [world.a.id])).rows[0]!.n).toBe(orders);
    // A redacted message body is final.
    const m = (await admin.query<{ id: string }>('SELECT id FROM messages WHERE tenant_id = $1 AND redacted_at IS NOT NULL LIMIT 1', [world.a.id])).rows[0];
    if (m) await expect(admin.query("UPDATE messages SET body_enc = 'v1.x' WHERE id = $1", [m.id])).rejects.toMatchObject({ code: '23000' });
  });

  it('RET-02 the retention policy is bounded (1–120 months)', () => {
    expect(POLICY_SCHEMAS.retention.safeParse({ liveCommentMonths: 12, webhookPayloadMonths: 12, messageMonths: 24 }).success).toBe(true);
    expect(POLICY_SCHEMAS.retention.safeParse({ liveCommentMonths: 0, webhookPayloadMonths: 12, messageMonths: 24 }).success).toBe(false);
    expect(POLICY_SCHEMAS.retention.safeParse({ liveCommentMonths: 12, webhookPayloadMonths: 12, messageMonths: 121 }).success).toBe(false);
  });
});
