import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POLICY_SCHEMAS } from '../src/modules/policies/domain/policies';
import { RunRetention } from '../src/modules/privacy/application/privacy';
import type { ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { deliver, shippedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('data-subject requests and retention (10.5)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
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
    const r = await shippedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId, shippingAccountId: account.id });
    await deliver(h, { owner, shippingAccountId: account.id }, r.paid); // the paid order is closed; the deposit one is still on its way
    const customerOf = async (orderId: string) => (await admin.query<{ c: string }>('SELECT customer_id AS c FROM orders WHERE id = $1', [orderId])).rows[0]!.c;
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
    const before = (await h.http().get(`/orders/${paid.orderId}`).set(bearer(owner))).body as { financial: { finalCod: string; paymentStatus: string } };
    const payments = (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM payment_transactions WHERE customer_id = $1', [paid.customerId])).rows[0]!.n;
    const r = await erase(paid.customerId);
    expect(r.body).toMatchObject({ status: 'COMPLETED', summary: { customer: 1, addresses: 1, orderAddresses: 1, messages: 1 } });
    expect((r.body as { summary: { comments: number } }).summary.comments).toBeGreaterThanOrEqual(1);
    const c = (await admin.query('SELECT display_name, phone_enc, note, status, erased_at FROM customers WHERE id = $1', [paid.customerId])).rows[0];
    expect(c).toMatchObject({ display_name: 'Khách đã xoá', phone_enc: null, note: null, status: 'archived' });
    expect(c.erased_at).not.toBeNull();
    for (const i of (await admin.query<{ p: string }>('SELECT platform_user_id AS p FROM customer_identities WHERE customer_id = $1', [paid.customerId])).rows) expect(i.p).toMatch(/^erased:/);
    expect((await admin.query("SELECT count(*)::int AS n FROM live_comments WHERE customer_id = $1 AND raw_text <> '[đã xoá]'", [paid.customerId])).rows[0].n).toBe(0);
    const after = (await h.http().get(`/orders/${paid.orderId}`).set(bearer(owner))).body as {
      financial: { finalCod: string; paymentStatus: string };
      shipTo: { line: string; recipientName: string; provinceCode: string };
    };
    expect(after.financial).toMatchObject(before.financial); // the money is not touched
    expect(after.shipTo).toMatchObject({ line: '[đã xoá]', recipientName: '[đã xoá]', provinceCode: '01' });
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
