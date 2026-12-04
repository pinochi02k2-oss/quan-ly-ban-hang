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
    const rejected = await h.http().post(`/reconciliation/items/${item.id}/reject`).set(bearer(reviewer)).send({ reason: 'Sai đơn' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe('REJECTED');
    const tx = await admin.query('SELECT status FROM payment_transactions WHERE id = $1', [item.transactionId]);
    expect(tx.rows[0]).toEqual({ status: 'REJECTED' });
    expect(await financial(o)).toMatchObject({ finalCod: '800000', paymentStatus: 'UNPAID' });
  });

  it('REC-06 a malformed statement is refused with the line number; nothing is stored', async () => {
    const res = await upload([`${vnNow()},150000,ok,FT1`, `32/13/2026,100,bad,FT2`]);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('STATEMENT_FORMAT_INVALID');
    expect(res.body.meta?.line ?? res.body.line).toBe(3);
    expect((await admin.query("SELECT 1 FROM reconciliation_items WHERE tenant_id = $1 AND line_key = 'ref:FT1'", [world.a.id])).rowCount).toBe(0);
  });
});
