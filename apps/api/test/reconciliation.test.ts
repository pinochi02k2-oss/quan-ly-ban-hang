import { randomInt, randomUUID } from 'node:crypto';
import fc from 'fast-check';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseGenericCsv } from '../src/modules/payments/domain/bank-statement';
import { crc16ccitt, findOrderRef, orderRef, parseTlv, vietQrPayload } from '../src/modules/payments/domain/vietqr';
import { Money } from '../src/shared/domain/money';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('VietQR payload and bank-statement parsing (pure)', () => {
  it('QR-01 CRC-16/CCITT-FALSE matches the standard check value', () => {
    expect(crc16ccitt('123456789')).toBe('29B1');
  });

  it('QR-02 the payload is well-formed EMV TLV with VietQR fields and a valid CRC (property, 10k runs)', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^\d{6}$/), fc.stringMatching(/^\d{6,19}$/), fc.bigInt({ min: 1n, max: 10n ** 12n }), fc.stringMatching(/^[0-9A-F]{10}$/), (bin, acct, amt, ref) => {
        const p = vietQrPayload({ bankBin: bin, accountNumber: acct, amount: Money.of(amt), purpose: `LSC ${ref}` });
        const top = parseTlv(p);
        expect(top.get('00')).toBe('01');
        expect(top.get('53')).toBe('704');
        expect(top.get('54')).toBe(amt.toString());
        expect(top.get('58')).toBe('VN');
        const merchant = parseTlv(top.get('38')!);
        expect(merchant.get('00')).toBe('A000000727');
        expect(parseTlv(merchant.get('01')!)).toEqual(new Map([['00', bin], ['01', acct]]));
        expect(parseTlv(top.get('62')!).get('08')).toBe(`LSC ${ref}`);
        expect(p.slice(-8, -4)).toBe('6304');
        expect(crc16ccitt(p.slice(0, -4))).toBe(p.slice(-4));
        expect(findOrderRef(`chuyen khoan ${parseTlv(top.get('62')!).get('08')} cam on`)).toBe(ref);
      }),
      { numRuns: 10_000 },
    );
    expect(() => vietQrPayload({ bankBin: '97043', accountNumber: '0123456789', amount: Money.of(1n), purpose: 'x' })).toThrow();
    expect(() => vietQrPayload({ bankBin: '970436', accountNumber: '0123456789', amount: Money.zero(), purpose: 'x' })).toThrow();
    expect(() => vietQrPayload({ bankBin: '970436', accountNumber: '0123456789', amount: Money.of(1n), purpose: 'Đơn hàng' })).toThrow();
  });

  it('QR-03 order references are found however banks reformat the description', () => {
    expect(orderRef('3f2a9c01-b4aa-4bbb-8ccc-000000000000')).toBe('3F2A9C01B4');
    for (const d of ['LSC 3F2A9C01B4', 'lsc3f2a9c01b4', 'CT DEN:123 LSC-3F2A9C01B4 NGUYEN VAN A', 'MBVCB.123.LSC.3F2A9C01B4.CT']) expect(findOrderRef(d)).toBe('3F2A9C01B4');
    for (const d of ['LSC 3F2A9C01', 'chuyen tien', 'LSC 3F2A9C01B4FF']) expect(findOrderRef(d)).toBeNull();
  });

  it('REC-00 GENERIC_CSV: Vietnamese dates (UTC+7), thousands separators, debits skipped, bad rows named', () => {
    const r = parseGenericCsv('﻿date,amount,description,reference\n27/11/2026 10:15:02,"1.500.000",CHUYEN TIEN,FT1\n2026-11-27T03:00:00Z,-200000,phi,FT2\n01/12/2026,250000,ck,\n');
    expect(r.totalRows).toBe(3);
    expect(r.lines.map((l) => [l.lineNo, l.amount.toString(), l.occurredAt.toISOString(), l.bankRef])).toEqual([
      [2, '1500000', '2026-11-27T03:15:02.000Z', 'FT1'],
      [4, '250000', '2026-11-30T17:00:00.000Z', null],
    ]);
    expect(r.lines[1]!.lineKey).toMatch(/^hash:[0-9a-f]{40}$/);
    expect(() => parseGenericCsv('date,amount,description\n31/02/2026,1000,x')).toThrow(/line 2: unreadable date/);
    expect(() => parseGenericCsv('date,amount,description\n27/11/2026,12.5,x')).toThrow(/line 2: unreadable amount/);
    expect(() => parseGenericCsv('date,amount\n27/11/2026,1000')).toThrow(/missing column "description"/);
  });
});

interface Item {
  id: string;
  status: string;
  matchRule: string | null;
  note: string | null;
  orderId: string | null;
  transactionId: string | null;
  createdTransaction: boolean;
}
interface RunView {
  run: { id: string; creditCount: number; proposedCount: number; duplicateCount: number };
  items: Item[];
}

describe('bank-statement reconciliation and VietQR through the API (FR-REC-1, FR-PAY-2, D-1..D-3)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let reviewer: string; // order_staff + finance_reviewer: imports statements
  let customerId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rec');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const fin = await admin.query<{ id: string }>("SELECT id FROM roles WHERE tenant_id = $1 AND code = 'finance_reviewer'", [world.a.id]);
    await admin.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3)', [world.a.id, world.a.staff.membershipId, fin.rows[0]!.id]);
    reviewer = (await login(h, world.a.staff, world.a.slug)).accessToken;
    customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Chị Ngọc' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const order = async (price = '800000'): Promise<string> => {
    const sku = `R-${randomUUID().slice(0, 8)}`;
    const p = await h.http().post('/products').set(bearer(owner)).send({ name: sku, variants: [{ sku, price, sellableQty: 3 }] });
    const o = await h
      .http()
      .post('/orders')
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ customerId, items: [{ variantId: (p.body as { variants: { id: string }[] }).variants[0]!.id, quantity: 1 }] });
    return (o.body as { id: string }).id;
  };
  const financial = async (orderId: string) => (await h.http().get(`/orders/${orderId}/financial-summary`).set(bearer(owner))).body as { finalCod: string; paymentStatus: string; outstandingMerchandise: string };
  const upload = (rows: string[], token = reviewer) =>
    h
      .http()
      .post('/reconciliation/statements')
      .set(bearer(token))
      .set('Idempotency-Key', randomUUID())
      .send({ format: 'GENERIC_CSV', filename: 'sao-ke.csv', content: ['date,amount,description,reference', ...rows].join('\n') });
  const recordPending = (orderId: string, amount: string, token = owner) =>
    h
      .http()
      .post(`/orders/${orderId}/payments`)
      .set(bearer(token))
      .set('Idempotency-Key', randomUUID())
      .send({ amount, method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
  const vnNow = () => {
    const d = new Date(Date.now() + 7 * 3_600_000);
    return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  };
  // Below the 800,000đ test order price: a larger random deposit overpays the order and is (correctly) PAYMENT_REVIEW_REQUIRED.
  // The old upper bound 899,999 made REC-02 fail about 1 run in 8 (CI #34).
  const uniqueAmount = () => String(randomInt(100_001, 799_999));

  it('QR-04 VietQR for an order: needs a payee account; amount defaults to the outstanding merchandise', async () => {
    const o = await order();
    expect((await h.http().get(`/orders/${o}/vietqr`).set(bearer(owner))).body.code).toBe('PAYEE_ACCOUNT_REQUIRED');
    const payee = await h.http().post('/payee-accounts').set(bearer(owner)).send({ bankBin: '970436', accountNumber: '0011223344', accountName: 'Shop Test' });
    expect(payee.status, JSON.stringify(payee.body)).toBe(201);
    expect(payee.body.items[0]).toMatchObject({ accountName: 'SHOP TEST', isDefault: true });
    const qr = await h.http().get(`/orders/${o}/vietqr`).set(bearer(owner));
    expect(qr.status, JSON.stringify(qr.body)).toBe(200);
    expect(qr.body).toMatchObject({ amount: '800000', orderRef: orderRef(o), purpose: `LSC ${orderRef(o)}`, readiness: 'DOCUMENTED' });
    expect(parseTlv(qr.body.payload as string).get('54')).toBe('800000');
    expect((await h.http().get(`/orders/${o}/vietqr`).query({ amount: '800001' }).set(bearer(owner))).body.code).toBe('AMOUNT_ABOVE_OUTSTANDING');
    expect((await h.http().get(`/orders/${o}/vietqr`).query({ amount: '200000' }).set(bearer(owner))).body.amount).toBe('200000');
  });

  it('REC-01 "LSC <ref>" proposes a payment that changes nothing until a different person confirms it; then COD drops', async () => {
    const o = await order();
    const ref = `FT${randomUUID().slice(0, 10)}`;
    const res = await upload([`${vnNow()},"300.000",CK LSC ${orderRef(o)} NGOC,${ref}`]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const item = (res.body as RunView).items[0]!;
    expect(item).toMatchObject({ status: 'PROPOSED', matchRule: 'ORDER_REF', orderId: o, createdTransaction: true });
    expect(await financial(o)).toMatchObject({ finalCod: '800000', paymentStatus: 'PAYMENT_REVIEW_REQUIRED' });
    const self = await h.http().post(`/reconciliation/items/${item.id}/confirm`).set(bearer(reviewer));
    expect(self.status).toBe(403);
    expect(self.body.code).toBe('SEPARATION_OF_DUTIES');
    const ok = await h.http().post(`/reconciliation/items/${item.id}/confirm`).set(bearer(owner));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.status).toBe('CONFIRMED');
    const tx = await admin.query('SELECT status, reconciliation_status, provider FROM payment_transactions WHERE id = $1', [item.transactionId]);
    expect(tx.rows[0]).toEqual({ status: 'VERIFIED', reconciliation_status: 'MATCHED', provider: 'BANK_STATEMENT' });
    expect(await financial(o)).toMatchObject({ finalCod: '500000', paymentStatus: 'PARTIALLY_PAID' });
    expect((await h.http().post(`/reconciliation/items/${item.id}/confirm`).set(bearer(owner))).body.code).toBe('ITEM_NOT_PROPOSED');
  });

  it('REC-02 without a reference, one open payment with the same amount within 2 days is proposed (AMOUNT_TIME)', async () => {
    const o = await order();
    const amount = uniqueAmount();
    const pending = (await recordPending(o, amount)).body as { transaction: { id: string } };
    const res = await upload([`${vnNow()},${amount},CHUYEN TIEN MUA HANG,FT${randomUUID().slice(0, 10)}`]);
    const item = (res.body as RunView).items[0]!;
    expect(item).toMatchObject({ status: 'PROPOSED', matchRule: 'AMOUNT_TIME', transactionId: pending.transaction.id, createdTransaction: false });
    // The owner recorded that payment, so the reviewer (who imported) may confirm it.
    expect((await h.http().post(`/reconciliation/items/${item.id}/confirm`).set(bearer(reviewer))).status).toBe(200);
    expect((await financial(o)).paymentStatus).toBe('DEPOSIT_PAID');
  });

  it('REC-03 the same file is imported once; an overlapping file skips lines already seen (D-3)', async () => {
    const amount = uniqueAmount();
    const row = `${vnNow()},${amount},KHONG RO,FT${randomUUID().slice(0, 10)}`;
    const first = await upload([row]);
    expect((first.body as RunView).run.creditCount).toBe(1);
    const again = await upload([row]);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('STATEMENT_ALREADY_IMPORTED');
    const overlap = await upload([row, `${vnNow()},${uniqueAmount()},KHAC,FT${randomUUID().slice(0, 10)}`]);
    expect((overlap.body as RunView).run).toMatchObject({ creditCount: 2, duplicateCount: 1 });
    expect((overlap.body as RunView).items).toHaveLength(1);
  });

  it('REC-04 unknown references are MISMATCH; several candidates are left UNMATCHED (AMBIGUOUS); debits are ignored', async () => {
    const amount = uniqueAmount();
    const [o1, o2] = [await order(), await order()];
    await recordPending(o1, amount);
    await recordPending(o2, amount);
    const res = await upload([
      `${vnNow()},150000,CK LSC FFFFFFFFFF,FT${randomUUID().slice(0, 10)}`,
      `${vnNow()},${amount},CK KHONG GHI MA,FT${randomUUID().slice(0, 10)}`,
      `${vnNow()},-50000,PHI DICH VU,FT${randomUUID().slice(0, 10)}`,
    ]);
    const items = (res.body as RunView).items;
    expect(items.map((i) => [i.status, i.note])).toEqual([
      ['MISMATCH', 'ORDER_REF_UNKNOWN'],
      ['UNMATCHED', 'AMBIGUOUS'],
    ]);
    expect((res.body as RunView).run.creditCount).toBe(2);
  });

  it('REC-05 rejecting a proposal rejects the payment the import recorded, and the order is unpaid again', async () => {
    const o = await order();
    const res = await upload([`${vnNow()},100000,LSC ${orderRef(o)},FT${randomUUID().slice(0, 10)}`]);
    const item = (res.body as RunView).items[0]!;
    // D3 (11.C): the reviewer imported the line and so recorded its payment; someone else rejects it (SOD-R08).
    const rejected = await h.http().post(`/reconciliation/items/${item.id}/reject`).set(bearer(owner)).send({ reason: 'Sai đơn' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe('REJECTED');
    const tx = await admin.query('SELECT status FROM payment_transactions WHERE id = $1', [item.transactionId]);
    expect(tx.rows[0]).toEqual({ status: 'REJECTED' });
    expect(await financial(o)).toMatchObject({ finalCod: '800000', paymentStatus: 'UNPAID' });
  });

  it('SOD-R08 the user whose import recorded the proposal\'s payment cannot reject it; another reviewer can; a staff-recorded payment is not concerned (OPEN-9, T-4)', async () => {
    const rejectItem = (id: string, token: string) => h.http().post(`/reconciliation/items/${id}/reject`).set(bearer(token)).send({ reason: 'Sai đơn' });
    const status = async (id: string) => (await admin.query<{ status: string }>('SELECT status FROM payment_transactions WHERE id = $1', [id])).rows[0]!.status;
    const itemStatus = async (id: string) => (await admin.query<{ status: string }>('SELECT status FROM reconciliation_items WHERE id = $1', [id])).rows[0]!.status;
    const outboxRejected = async (id: string) => (await admin.query("SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND topic = 'payment.rejected' AND payload->>'transactionId' = $2", [world.a.id, id])).rowCount;

    // 1. The reviewer imports; the import records the payment with recorded_by = the reviewer.
    const o1 = await order();
    const first = (await upload([`${vnNow()},120000,LSC ${orderRef(o1)},FT${randomUUID().slice(0, 10)}`])).body as RunView;
    const created = first.items[0]!;
    expect(created).toMatchObject({ status: 'PROPOSED', createdTransaction: true });
    const recorder = await admin.query<{ recorded_by: string }>('SELECT recorded_by FROM payment_transactions WHERE id = $1', [created.transactionId]);
    expect(recorder.rows[0]!.recorded_by).toBe(world.a.staff.id);
    const self = await rejectItem(created.id, reviewer);
    expect([self.status, self.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
    expect(await itemStatus(created.id)).toBe('PROPOSED');
    expect(await status(created.transactionId!)).toBe('PENDING');
    // Nothing was written by the refusal: no audit of the item, and the payment has only its PENDING event.
    expect((await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'reconciliation.match_rejected' AND entity_id = $2", [world.a.id, created.id])).rowCount).toBe(0);
    expect((await admin.query<{ to_status: string }>('SELECT to_status FROM payment_transaction_events WHERE transaction_id = $1', [created.transactionId])).rows.map((e) => e.to_status)).toEqual(['PENDING']);
    const other = await rejectItem(created.id, owner);
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    expect(await itemStatus(created.id)).toBe('REJECTED');
    expect(await status(created.transactionId!)).toBe('REJECTED');
    // F-1: the rejected payment is announced once; the refused attempt before it announced nothing (REC-08).
    expect(await outboxRejected(created.transactionId!)).toBe(1);

    // 2. D-2 (a): the importer is refused whatever the payment's status, also once someone else verified it.
    const o2 = await order();
    const second = ((await upload([`${vnNow()},130000,LSC ${orderRef(o2)},FT${randomUUID().slice(0, 10)}`])).body as RunView).items[0]!;
    expect(second).toMatchObject({ status: 'PROPOSED', createdTransaction: true });
    const verified = await h.http().post(`/payments/${second.transactionId}/verify`).set(bearer(owner)).send({ evidenceRef: 'sao-ke.csv#line-2' });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    const late = await rejectItem(second.id, reviewer);
    expect([late.status, late.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
    expect(await itemStatus(second.id)).toBe('PROPOSED');
    expect(await status(second.transactionId!)).toBe('VERIFIED');

    // 3. An item that points at a payment recorded by hand (created_transaction = false) never touches it: its recorder may reject the item.
    const o3 = await order();
    const amount = uniqueAmount();
    const mine = (await recordPending(o3, amount, reviewer)).body as { transaction: { id: string } };
    const third = ((await upload([`${vnNow()},${amount},CHUYEN TIEN KHONG MA,FT${randomUUID().slice(0, 10)}`])).body as RunView).items[0]!;
    expect(third).toMatchObject({ status: 'PROPOSED', matchRule: 'AMOUNT_TIME', transactionId: mine.transaction.id, createdTransaction: false });
    const own = await rejectItem(third.id, reviewer);
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(await itemStatus(third.id)).toBe('REJECTED');
    expect(await status(mine.transaction.id)).toBe('PENDING');
  });

  it('REC-08 the import and the item rejection announce exactly the payments they change: payment.recorded for each one the import records, payment.rejected for each one the rejection rejects', async () => {
    const events = async (topic: string, transactionId: string) =>
      (await admin.query<{ payload: unknown }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = $2 AND payload->>'transactionId' = $3", [world.a.id, topic, transactionId])).rows.map((e) => e.payload);
    const recordedCount = async () => (await admin.query("SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND topic = 'payment.recorded'", [world.a.id])).rowCount!;
    const rejectItem = (id: string) => h.http().post(`/reconciliation/items/${id}/reject`).set(bearer(owner)).send({ reason: 'Sai đơn' });
    const [o1, o2, o3] = [await order(), await order(), await order()];
    const amount = uniqueAmount();
    const byHand = ((await recordPending(o3, amount)).body as { transaction: { id: string } }).transaction.id;
    const before = await recordedCount();
    const rows = [
      `${vnNow()},110000,LSC ${orderRef(o1)},FT${randomUUID().slice(0, 10)}`,
      `${vnNow()},140000,LSC ${orderRef(o2)},FT${randomUUID().slice(0, 10)}`,
      `${vnNow()},${amount},CHUYEN TIEN KHONG MA,FT${randomUUID().slice(0, 10)}`,
      `${vnNow()},150000,CK LSC EEEEEEEEEE,FT${randomUUID().slice(0, 10)}`,
    ];
    const res = await upload(rows);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const [a, b, c, d] = (res.body as RunView).items as [Item, Item, Item, Item];
    expect([a, b, c, d].map((i) => [i.status, i.createdTransaction])).toEqual([
      ['PROPOSED', true],
      ['PROPOSED', true],
      ['PROPOSED', false],
      ['MISMATCH', false],
    ]);
    expect(await events('payment.recorded', a.transactionId!)).toEqual([{ transactionId: a.transactionId, orderId: o1 }]);
    expect(await events('payment.recorded', b.transactionId!)).toEqual([{ transactionId: b.transactionId, orderId: o2 }]);
    // A proposal over a payment recorded by hand and an unknown reference record nothing, so the import announced two payments.
    expect(c.transactionId).toBe(byHand);
    expect(await recordedCount()).toBe(before + 2);
    // Lines already imported are skipped, and announce nothing again.
    expect(((await upload([...rows, `${vnNow()},-1000,PHI,FT${randomUUID().slice(0, 10)}`])).body as RunView).run.duplicateCount).toBe(4);
    expect(await recordedCount()).toBe(before + 2);

    // The rejection rejects the payment the import recorded, and says so once.
    expect((await rejectItem(a.id)).status).toBe(200);
    expect(await events('payment.rejected', a.transactionId!)).toEqual([{ transactionId: a.transactionId, orderId: o1, paymentStatus: 'UNPAID' }]);
    expect((await rejectItem(a.id)).body.code).toBe('ITEM_NOT_PROPOSED');
    expect(await events('payment.rejected', a.transactionId!)).toHaveLength(1);
    // A payment that was verified meanwhile, or that staff recorded, is left as it is: nothing to announce.
    expect((await h.http().post(`/payments/${b.transactionId}/verify`).set(bearer(owner)).send({ evidenceRef: 'sao-ke.csv#line-3' })).status).toBe(200);
    for (const item of [b, c]) {
      expect((await rejectItem(item.id)).status).toBe(200);
      expect(await events('payment.rejected', item.transactionId!)).toEqual([]);
    }
  });

  it('REC-09 rejecting an item needs payments.verify when it rejects a payment, as POST /payments/:id/reject; an item that leaves its payment alone needs reconciliation.manage only (F-2)', async () => {
    const shopAdmin = (await login(h, world.a.admin, world.a.slug)).accessToken;
    const permissions = ((await h.http().get('/me').set(bearer(shopAdmin))).body as { permissions: string[] }).permissions;
    expect([permissions.includes('reconciliation.manage'), permissions.includes('payments.verify')]).toEqual([true, false]);
    const rejectItem = (id: string, token: string) => h.http().post(`/reconciliation/items/${id}/reject`).set(bearer(token)).send({ reason: 'Sai đơn' });
    const state = async (item: Item) =>
      (
        await admin.query(
          `SELECT i.status AS item, p.status AS payment,
                  (SELECT count(*)::int FROM payment_transaction_events e WHERE e.transaction_id = p.id) AS events,
                  (SELECT count(*)::int FROM audit_logs a WHERE a.tenant_id = i.tenant_id AND a.action = 'reconciliation.match_rejected' AND a.entity_id = i.id::text) AS audits,
                  (SELECT count(*)::int FROM outbox_events o WHERE o.tenant_id = i.tenant_id AND o.topic = 'payment.rejected' AND o.payload->>'transactionId' = p.id::text) AS announced
             FROM reconciliation_items i JOIN payment_transactions p ON p.id = i.transaction_id WHERE i.id = $1`,
          [item.id],
        )
      ).rows[0] as unknown;
    const importLine = async (orderId: string, token: string) => {
      const item = ((await upload([`${vnNow()},160000,LSC ${orderRef(orderId)},FT${randomUUID().slice(0, 10)}`], token)).body as RunView).items[0]!;
      expect(item).toMatchObject({ status: 'PROPOSED', createdTransaction: true });
      return item;
    };
    const untouched = { item: 'PROPOSED', payment: 'PENDING', events: 1, audits: 0, announced: 0 };

    // The payment was recorded by someone else's import, or by the caller's own: FORBIDDEN either way, and nothing is written.
    for (const importer of [reviewer, shopAdmin]) {
      const item = await importLine(await order(), importer);
      const viaPayment = await h.http().post(`/payments/${item.transactionId}/reject`).set(bearer(shopAdmin)).send({ reason: 'Sai đơn' });
      expect([viaPayment.status, viaPayment.body.code]).toEqual([403, 'FORBIDDEN']);
      const viaItem = await rejectItem(item.id, shopAdmin);
      expect([viaItem.status, viaItem.body.code]).toEqual([403, 'FORBIDDEN']);
      expect(await state(item)).toEqual(untouched);
      expect((await rejectItem(item.id, owner)).status).toBe(200);
      expect(await state(item)).toEqual({ item: 'REJECTED', payment: 'REJECTED', events: 2, audits: 1, announced: 1 });
    }

    // The rejection leaves these payments alone: one was verified meanwhile, one was recorded by hand.
    const verified = await importLine(await order(), reviewer);
    expect((await h.http().post(`/payments/${verified.transactionId}/verify`).set(bearer(owner)).send({ evidenceRef: 'sao-ke.csv#line-2' })).status).toBe(200);
    expect((await rejectItem(verified.id, shopAdmin)).status).toBe(200);
    expect(await state(verified)).toEqual({ item: 'REJECTED', payment: 'VERIFIED', events: 2, audits: 1, announced: 0 });
    const amount = uniqueAmount();
    await recordPending(await order(), amount);
    const byHand = ((await upload([`${vnNow()},${amount},CHUYEN TIEN KHONG MA,FT${randomUUID().slice(0, 10)}`])).body as RunView).items[0]!;
    expect(byHand).toMatchObject({ status: 'PROPOSED', matchRule: 'AMOUNT_TIME', createdTransaction: false });
    expect((await rejectItem(byHand.id, shopAdmin)).status).toBe(200);
    expect(await state(byHand)).toEqual({ item: 'REJECTED', payment: 'PENDING', events: 1, audits: 1, announced: 0 });
  });

  it('REC-06 a malformed statement is refused with the line number; nothing is stored', async () => {
    const res = await upload([`${vnNow()},150000,ok,FT1`, `32/13/2026,100,bad,FT2`]);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('STATEMENT_FORMAT_INVALID');
    expect(res.body.meta?.line ?? res.body.line).toBe(3);
    expect((await admin.query("SELECT 1 FROM reconciliation_items WHERE tenant_id = $1 AND line_key = 'ref:FT1'", [world.a.id])).rowCount).toBe(0);
  });
});
