import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReencryptTenant } from '../src/modules/keys/application/reencrypt';
import { KeyManagement } from '../src/shared/application/keys';
import { NOTES, answer, failed, openChangeShop, type ChangeShop } from './support/changes';
import { adminPool, bearer, createHarness, type Harness } from './support/harness';

/** Step E1 of 11.E (ADR-016 §3.10, 11.E-B11): the name, the address and the notes in a change request, when the buyer is erased, exported, and when the key changes. */
describe('personal data in change requests', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;

  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'chpr');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const buyerOf = async (orderId: string) => (await admin.query<{ id: string }>('SELECT customer_id AS id FROM orders WHERE id = $1', [orderId])).rows[0]!.id;
  const erase = async (customerId: string) => {
    const r = await h.http().post(`/customers/${customerId}/dsr/erase`).set(bearer(x.owner)).send({ confirm: true });
    return { status: r.status, body: r.body as { status: string; refusalReason: string | null; summary: Record<string, number> } };
  };

  describe('erasing the buyer', () => {
    it('waits while a request of one of their orders is open, although the parcel is delivered or the order cancelled (by a build before step E3)', async () => {
      const [delivered, cancelled] = [await x.sent(), await x.sent('CREATED', 'unpaid')];
      const open = [await x.asked(delivered.id, { notes: 'Giao buổi tối' }), await x.asked(cancelled.id, { notes: 'Giao buổi tối' })];
      await x.setParcel(delivered.id, 'DELIVERED');
      await x.withoutLock(() => x.act(cancelled.id, 'post', `/orders/${cancelled.id}/cancel`, { reason: 'khách đổi ý' }));
      for (const [n, o] of [delivered, cancelled].entries()) {
        const buyer = await buyerOf(o.id);
        expect(await erase(buyer)).toMatchObject({ body: { status: 'REFUSED', refusalReason: 'OPEN_ORDERS', summary: { openOrders: 1 } } });
        expect(await x.requestRow(open[n]!)).toMatchObject({ redacted_at: null, before_enc: expect.any(String) as string });
        expect(answer(await x.withdraw(open[n]!))).toBe('200');
        expect(await erase(buyer)).toMatchObject({ body: { status: 'COMPLETED', summary: { changeRequests: 1 } } });
      }
    });

    it('takes address and notes out of every request of theirs, for good, and out of no other; goods and money stay', async () => {
      const [o, other] = [await x.sent('CREATED', 'deposit'), await x.sent('CREATED', 'paid')];
      const kept = await x.asked(other.id, { notes: 'Của người khác' });
      const refused = await x.asked(o.id, { notes: 'Để ở bảo vệ' });
      expect(answer(await x.decide(refused, { decision: 'REJECT', note: 'không liên lạc được' }))).toBe('200');
      const done = await x.applied(o.id, { address: { addressId: await x.otherAddress(o.id) }, notes: 'Hỏi cô Tám đầu ngõ', orderDiscount: '0' });
      // The carrier did not do it. As long as the buyer is there, somebody has to make the order and the parcel the same again.
      for (const part of ['ADDRESS', 'NOTES']) await x.recorded(done, { part, ...failed('REFUSED') });
      await x.setParcel(o.id, 'DELIVERED');
      const onPortal = async () => (await x.get<{ items: { id: string }[] }>('/order-change-requests?list=on_portal')).body.items.map((r) => r.id);
      expect(await onPortal()).toEqual([done]);
      const buyer = await buyerOf(o.id);
      expect(await erase(buyer)).toMatchObject({ body: { status: 'COMPLETED', summary: { changeRequests: 2 } } });

      const shown = await x.get(`/order-change-requests/${done}`);
      expect(shown.status).toBe(200);
      // Nobody can do that any more, so it is no work that is left.
      expect(shown.body).toMatchObject({ waitsFor: null, portal: [{ part: 'ADDRESS', outcome: 'FAILED', toDo: false }, { part: 'NOTES', outcome: 'FAILED', toDo: false }, { part: 'MONEY', outcome: null, toDo: false }] });
      expect(await onPortal()).toEqual([]);
      expect(shown.body).toMatchObject({ erased: true, status: 'APPLIED', parts: ['ADDRESS', 'NOTES', 'MONEY'], before: { address: null, notes: null }, change: { money: { orderDiscount: { from: '10000', to: '0' } } } });
      expect(Object.keys(shown.body.change as object)).toEqual(['money']);
      for (const id of [done, refused]) expect(await x.requestRow(id)).toMatchObject({ before_enc: null, proposed_enc: null, redacted_at: expect.any(Date) as Date });
      expect(await x.requestRow(kept)).toMatchObject({ redacted_at: null });
      expect((await x.get(`/order-change-requests/${kept}`)).body).toMatchObject({ erased: false, before: { notes: NOTES }, change: { notes: 'Của người khác' } });
      expect(answer(await x.ask(o.id, { undo: ['NOTES'] }))).toBe('409 CUSTOMER_ERASED');
      expect(answer(await x.withdraw(kept))).toBe('200');
    });

    it('gives up instead of waiting when somebody holds one of the requests', async () => {
      const o = await x.sent();
      const id = await x.asked(o.id, { notes: 'Giao buổi tối' });
      expect(answer(await x.withdraw(id))).toBe('200');
      await x.setParcel(o.id, 'DELIVERED');
      const buyer = await buyerOf(o.id);
      const other = await admin.connect();
      try {
        await other.query('BEGIN');
        await other.query('SELECT 1 FROM order_change_requests WHERE id = $1 FOR UPDATE', [id]);
        expect(await erase(buyer)).toMatchObject({ status: 409, body: { code: 'CUSTOMER_BUSY' } });
      } finally {
        await other.query('ROLLBACK');
        other.release();
      }
      expect(await erase(buyer)).toMatchObject({ body: { status: 'COMPLETED' } });
    });
  });

  it('the export of a buyer holds the address, goods and money that were asked for about their orders, but no note or reason of the staff, and nothing of another buyer', async () => {
    const [o, other] = [await x.sent('CREATED', 'deposit'), await x.sent('CREATED', 'paid')];
    await x.asked(other.id, { notes: 'Của người khác' });
    const lines = await x.linesOf(o.id);
    const first = await x.asked(o.id, { notes: 'Để ở bảo vệ' });
    expect(answer(await x.decide(first, { decision: 'REJECT', note: 'không liên lạc được' }))).toBe('200');
    await x.asked(o.id, { reason: 'khách chuyển nhà', address: { addressId: await x.otherAddress(o.id, '77 Ngõ Trạm') }, lines: [{ itemId: lines.hat, remove: true }] });
    const r = await h.http().post(`/customers/${await buyerOf(o.id)}/dsr/export`).set(bearer(x.owner));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const pkg = r.body as { orders: { id: string; changeRequests: Record<string, unknown>[] }[] };
    expect(pkg.orders).toHaveLength(1);
    expect(pkg.orders[0]!.changeRequests).toMatchObject([
      { kind: 'CHANGE', status: 'REJECTED', parts: ['NOTES'], before: { address: { line: '5 Hàng Bài', phone: '0912345678' } }, change: {} },
      { kind: 'CHANGE', status: 'REQUESTED', parts: ['ADDRESS', 'GOODS'], change: { address: { line: '77 Ngõ Trạm', phone: '0987654321' }, goods: [{ itemId: lines.hat, name: 'Mũ', from: 1, to: 0 }] } },
    ]);
    for (const text of [NOTES, 'Để ở bảo vệ', 'khách nhắn xin đổi', 'khách chuyển nhà', 'không liên lạc được', 'Của người khác']) expect(JSON.stringify(pkg), text).not.toContain(text);
    expect(JSON.stringify(pkg)).not.toMatch(/_enc|Enc"|v[12]\./);
    const recorded = await admin.query<{ summary: Record<string, number> }>("SELECT summary FROM dsr_requests WHERE customer_id = $1 AND kind = 'EXPORT'", [await buyerOf(o.id)]);
    expect(recorded.rows).toMatchObject([{ summary: { changeRequests: 2 } }]);
  });

  it('a key rotation reaches both sealed texts and changes nothing else: an open request can still be read and approved', async () => {
    const o = await x.sent();
    const addressId = await x.otherAddress(o.id);
    const id = await x.asked(o.id, { address: { addressId }, notes: 'Giao buổi tối' });
    const [row, shown] = [await x.requestRow(id), (await x.get(`/order-change-requests/${id}`)).body];
    const { keyId } = await h.app.get(KeyManagement).rotateDataKey(x.a.id);
    const done = await h.app.get(ReencryptTenant).execute(x.a.id);
    expect([done['order_change_requests.before_enc'], done['order_change_requests.proposed_enc']].every((n) => n! > 0)).toBe(true);
    const now = await x.requestRow(id);
    for (const c of ['before_enc', 'proposed_enc']) expect(now[c], c).toMatch(new RegExp(`^v2\\.${keyId}\\.`));
    expect({ ...now, before_enc: row.before_enc, proposed_enc: row.proposed_enc }).toEqual(row);
    expect((await x.get(`/order-change-requests/${id}`)).body).toEqual(shown);
    expect(answer(await x.decide(id))).toBe('200');
    expect(await x.orderNow(o.id)).toMatchObject({ notes: 'Giao buổi tối', address: '9 Tràng Tiền, 0987654321' });
    expect(Object.values(await h.app.get(ReencryptTenant).execute(x.a.id)).every((n) => n === 0)).toBe(true);
  });
});
