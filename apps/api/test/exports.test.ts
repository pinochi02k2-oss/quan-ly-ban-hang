import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateBatchForRun, MarkStaleVersions } from '../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

interface Item {
  orderId: string;
  position: number;
  finalCod: string;
  paymentStatus: string;
  exceptionCodes: string[];
  addressResult: string;
  row: { phone: string; products: string[]; quantities: number[]; customerName: string; provinceName: string; wardName: string };
}
interface Version {
  id: string;
  versionNo: number;
  status: string;
  contentHash: string;
  orderCount: number;
  orderIds: string[];
  isSimulated: boolean;
  items: Item[];
  events: { toStatus: string; reason: string }[];
}

describe('export batches and immutable versions (7.4, EXCEL §1/§6, ORD-02)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let accountId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'exp');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const actor = () => ({ tenantId: world.a.id, userId: null });
  const getVersion = async (id: string) => (await h.http().get(`/export-versions/${id}`).set(bearer(owner))).body as Version;
  const orderOf = async (live: string, author: string) =>
    (
      await admin.query<{ id: string; customer_id: string }>(
        'SELECT DISTINCT o.id, o.customer_id FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN live_comments lc ON lc.order_item_id = oi.id WHERE o.livestream_id = $1 AND lc.author_platform_id = $2',
        [live, author],
      )
    ).rows[0]!;
  const pay = async (orderId: string, amount: string, purpose: string) => {
    const r = await h.http().post(`/orders/${orderId}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount, method: 'BANK_TRANSFER', purpose, occurredAt: new Date().toISOString() });
    await h.http().post(`/payments/${(r.body as { transaction: { id: string } }).transaction.id}/verify`).set(bearer(owner)).send({ evidenceRef: 'sk#1' });
  };

  /** A live with three customers: fully paid (with address), deposit (with address), unpaid (no address). Ended and consolidated, v1 generated. */
  const scenario = async () => {
    const sfx = randomUUID().slice(0, 6);
    const p = (await h.http().post('/products').set(bearer(owner)).send({ name: `Áo ${sfx}`, variants: [{ sku: `AO-${sfx}`, price: '500000', sellableQty: 10 }] })).body as { id: string };
    const live = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: accountId, title: `Live ${sfx}` })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(owner)).send({ liveCode: 'A12', productId: p.id });
    await h.http().post(`/livestreams/${live}/start`).set(bearer(owner));
    await h
      .http()
      .post(`/livestreams/${live}/comments/import`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ comments: ['paid', 'deposit', 'unpaid'].map((a, i) => ({ platformCommentId: `${a}-${live}`, authorPlatformId: `${a}-${sfx}`, authorName: a, text: 'A12', platformCreatedAt: new Date(Date.now() - 60_000 + i * 1000).toISOString() })) });
    const paid = await orderOf(live, `paid-${sfx}`);
    const deposit = await orderOf(live, `deposit-${sfx}`);
    const unpaid = await orderOf(live, `unpaid-${sfx}`);
    for (const o of [paid, deposit]) {
      const addr = (await h.http().post(`/customers/${o.customer_id}/addresses`).set(bearer(owner)).send({ recipientName: 'Người nhận', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' })).body as { id: string };
      const v = ((await h.http().get(`/orders/${o.id}`).set(bearer(owner))).body as { version: number }).version;
      await h.http().patch(`/orders/${o.id}`).set(bearer(owner)).set('If-Match', `"${v}"`).send({ addressId: addr.id });
    }
    await pay(paid.id, '500000', 'FULL');
    await pay(deposit.id, '200000', 'DEPOSIT');
    await h.http().post(`/livestreams/${live}/end`).set(bearer(owner));
    const run = await h.app.get(ConsolidateLivestream).execute(actor(), live, 'LIVESTREAM_ENDED');
    const { batch, created } = await h.app.get(CreateBatchForRun).execute(actor(), { runId: run.id, livestreamId: live });
    expect(created).toBe(true);
    return { live, run, batch, paid: paid.id, deposit: deposit.id, unpaid: unpaid.id };
  };

  it('EXP-01/02/03 v1 holds every order exactly once; fully paid COD 0 (COD-09); deposit COD = remaining (COD-10); a missing address is an exception', async () => {
    const s = await scenario();
    const v = await getVersion(s.batch.currentVersionId!);
    expect(v).toMatchObject({ versionNo: 1, status: 'GENERATED', orderCount: 3, isSimulated: false });
    expect(new Set(v.orderIds).size).toBe(3);
    expect(v.items.map((i) => i.position)).toEqual([1, 2, 3]);
    const by = (id: string) => v.items.find((i) => i.orderId === id)!;
    expect(by(s.paid)).toMatchObject({ finalCod: '0', paymentStatus: 'FULLY_PAID', exceptionCodes: [], addressResult: 'VALID' });
    expect(by(s.deposit)).toMatchObject({ finalCod: '300000', paymentStatus: 'DEPOSIT_PAID', exceptionCodes: [] });
    expect(by(s.unpaid)).toMatchObject({ finalCod: '500000', paymentStatus: 'UNPAID', addressResult: 'INVALID', exceptionCodes: ['ADDRESS_INVALID'] });
    expect(by(s.paid).row).toMatchObject({ phone: '0912345678', customerName: 'Người nhận', provinceName: 'Thành phố Hà Nội', wardName: 'Phường Ba Đình', quantities: [1] });
    expect((await h.app.get(CreateBatchForRun).execute(actor(), { runId: s.run.id, livestreamId: s.live })).created).toBe(false);
  });

  it('versions are immutable and their personal data is sealed', async () => {
    const s = await scenario();
    const id = s.batch.currentVersionId!;
    const rows = await admin.query('SELECT * FROM order_export_items WHERE version_id = $1', [id]);
    expect(JSON.stringify(rows.rows)).not.toMatch(/0912345678|Hàng Bài|Người nhận/);
    await expect(admin.query("UPDATE order_export_versions SET content_hash = repeat('0', 64) WHERE id = $1", [id])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query("UPDATE order_export_versions SET status = 'SUBMITTED' WHERE id = $1", [id])).rejects.toMatchObject({ code: '23000' });
    const g = await admin.query("SELECT has_table_privilege('lsc_app', 'order_export_items', 'UPDATE') AS u, has_table_privilege('lsc_app', 'order_export_items', 'DELETE') AS d");
    expect(g.rows[0]).toEqual({ u: false, d: false });
  });

  it('ORD-02/EXP-08 an order edit makes the version STALE and v2 is generated automatically; nothing changed → nothing happens', async () => {
    const s = await scenario();
    const v1 = s.batch.currentVersionId!;
    expect((await h.http().get(`/export-versions/${v1}/freshness`).set(bearer(owner))).body.fresh).toBe(true);
    expect(await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.paid }, 'no change')).toEqual({ stale: 0, regenerated: 0 });
    const ver = ((await h.http().get(`/orders/${s.unpaid}`).set(bearer(owner))).body as { version: number }).version;
    await h.http().patch(`/orders/${s.unpaid}`).set(bearer(owner)).set('If-Match', `"${ver}"`).send({ notes: 'Gọi trước khi giao' });
    expect((await h.http().get(`/export-versions/${v1}/freshness`).set(bearer(owner))).body.fresh).toBe(false);
    expect(await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.unpaid }, 'order changed')).toEqual({ stale: 1, regenerated: 1 });
    const old = await getVersion(v1);
    expect(old.status).toBe('SUPERSEDED');
    expect(old.events.map((e) => e.toStatus)).toEqual(['GENERATED', 'STALE', 'SUPERSEDED']);
    expect(old.events[1]!.reason).toBe('order changed');
    const batch = (await h.http().get(`/export-batches/${s.batch.id}`).set(bearer(owner))).body as { currentVersionId: string; versions: { versionNo: number; status: string }[] };
    expect(batch.versions.map((v) => [v.versionNo, v.status])).toEqual([
      [2, 'GENERATED'],
      [1, 'SUPERSEDED'],
    ]);
    const v2 = await getVersion(batch.currentVersionId);
    expect(v2.contentHash).not.toBe(old.contentHash);
    expect(v2.events[0]!.reason).toBe('regenerated after: order changed');
  });

  it('COD-12 basis: verifying a payment changes the frozen COD → stale → v2 with the new COD; cancelling removes the order from scope', async () => {
    const s = await scenario();
    await pay(s.unpaid, '100000', 'DEPOSIT');
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.unpaid }, 'payment verified');
    let batch = (await h.http().get(`/export-batches/${s.batch.id}`).set(bearer(owner))).body as { currentVersionId: string };
    const v2 = await getVersion(batch.currentVersionId);
    expect(v2.versionNo).toBe(2);
    expect(v2.items.find((i) => i.orderId === s.unpaid)).toMatchObject({ finalCod: '400000', paymentStatus: 'DEPOSIT_PAID' });
    // A cancelled order leaves the scope (refund first is required for paid orders, so cancel an unpaid one).
    const extra = await scenario();
    const ver = ((await h.http().get(`/orders/${extra.unpaid}`).set(bearer(owner))).body as { version: number }).version;
    expect((await h.http().post(`/orders/${extra.unpaid}/cancel`).set(bearer(owner)).set('If-Match', `"${ver}"`).send({ reason: 'Khách huỷ' })).status).toBe(200);
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: extra.unpaid }, 'order cancelled');
    batch = (await h.http().get(`/export-batches/${extra.batch.id}`).set(bearer(owner))).body as { currentVersionId: string };
    const after = await getVersion(batch.currentVersionId);
    expect(after.orderCount).toBe(2);
    expect(after.orderIds).not.toContain(extra.unpaid);
  });

  it('a policy change re-checks every current version tenant-wide; fully paid stays COD 0 (COD-13) with the new reason frozen', async () => {
    const s = await scenario();
    const before = await getVersion(s.batch.currentVersionId!);
    const p = await h.http().post('/policies/shipping_fee/versions').set(bearer(owner)).send({ value: { collectFromRecipient: true, appliesTo: 'UNPAID_ONLY' }, reason: 'thu ship' });
    await h.http().post(`/policy-versions/${(p.body as { id: string }).id}/approve`).set(bearer(owner));
    const r = await h.app.get(MarkStaleVersions).execute(actor(), { all: true }, 'policy activated');
    expect(r.stale).toBeGreaterThanOrEqual(1);
    const batch = (await h.http().get(`/export-batches/${s.batch.id}`).set(bearer(owner))).body as { currentVersionId: string };
    expect(batch.currentVersionId).not.toBe(before.id);
    const after = await getVersion(batch.currentVersionId);
    const paidItem = after.items.find((i) => i.orderId === s.paid) as Item & { reasonCodes: string[] };
    expect(paidItem).toMatchObject({ finalCod: '0', paymentStatus: 'FULLY_PAID' });
    expect(paidItem.reasonCodes).toContain('SHIPPING_FEE_EXCLUDED_FULLY_PAID');
    expect((await h.app.get(MarkStaleVersions).execute(actor(), { all: true }, 'again')).stale).toBe(0); // idempotent
    const lists = await h.http().get(`/livestreams/${s.live}/export-batches`).set(bearer(owner));
    expect(lists.body.items.map((b: { id: string }) => b.id)).toEqual([s.batch.id]);
  });
});
