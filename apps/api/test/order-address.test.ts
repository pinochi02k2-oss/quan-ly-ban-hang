import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomerRepository } from '../src/modules/customers/application/ports';
import { CreateBatchForRun } from '../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { OrderRepository } from '../src/modules/orders/application/ports';
import { answer } from './support/changes';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { liveOrdersOf } from './support/live-orders';
import { holdNext, lockProbe } from './support/locks';
import { openShop } from './support/shop';
import { addShopMember } from './support/world';

const HOME = { recipientName: 'Nguyễn Thị Lan', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' };
const WORK = { recipientName: 'Lan (văn phòng)', phone: '0912345679', provinceCode: '01', wardCode: '00004', line: '12 Lý Thường Kiệt' };

type Place = typeof HOME;
interface Address extends Place {
  id: string;
  districtCode: string | null;
  isDefault: boolean;
  status: string;
  version: number;
}
interface Order {
  code?: string;
  id: string;
  customerId: string;
  version: number;
  shipTo: (Place & { addressId: string; districtCode: string | null }) | null;
  addressCheck: { result: string; reasons: string[] };
}
interface Answer<T = Order> {
  status: number;
  body: T;
}

/** An address that staff type for an order (docs/phase-12/STEP_ORDER_EDIT_PLAN.md §3.1): with the buyer and in the order, or neither. */
describe('the address of an order', { timeout: 120_000 }, () => {
  const admin: pg.Pool = adminPool();
  const { holding, waitsFor } = lockProbe(admin);
  let h: Harness;
  let x: Awaited<ReturnType<typeof openShop>>;
  let live: string;
  beforeAll(async () => {
    h = await createHarness();
    x = await openShop(h, admin, 'oaddr');
    live = await livestream({ A1: (await product('Áo')).id });
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });
  const { product, livestream, buy, does, buyerOf } = liveOrdersOf(() => ({ h, admin, x }));

  const call = async <T = Order>(method: 'get' | 'post' | 'patch', path: string, body: object = {}, version?: number | null, token = x.staff): Promise<Answer<T>> => {
    const r = h.http()[method](path).set(bearer(token)).set('Idempotency-Key', randomUUID());
    if (version) void r.set('If-Match', `"${version}"`);
    const { status, body: said } = await (method === 'get' ? r : r.send(body));
    return { status, body: said as T };
  };
  const order = async (id: string) => (await call('get', `/orders/${id}`)).body;
  /** Types an address for an order as the page sends it: with the version of the order that it shows. */
  const enter = async (id: string, body: object, version?: number | null, token = x.staff) => call('post', `/orders/${id}/address`, body, version === undefined ? (await order(id)).version : version, token);
  const entered = async (id: string, body: object): Promise<Order> => {
    const r = await enter(id, body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  /** The addresses of the buyer, the oldest first. */
  const addresses = async (customerId: string) => {
    const { body } = await call<{ addresses: Address[] }>('get', `/customers/${customerId}`);
    const age = (await admin.query<{ id: string }>('SELECT id FROM customer_addresses WHERE customer_id = $1 ORDER BY created_at, id', [customerId])).rows.map((r) => r.id);
    return body.addresses.sort((a, b) => age.indexOf(a.id) - age.indexOf(b.id));
  };
  /** The order of a new buyer, whose only address is HOME if they have one. */
  const bought = async (home = false): Promise<{ id: string; customerId: string }> => {
    const [id] = (await buy(live, ['Lan', 'A1'])) as [string];
    if (home) await entered(id, HOME);
    return { id, customerId: await buyerOf(id) };
  };
  /** The answer to something that has to be refused, when it has written nothing: neither to the order nor to the buyer, no entry and no event. */
  const refused = async (what: () => Promise<{ status: number; body: { code?: string } }>) => {
    const before = await x.written();
    const said = answer(await what());
    expect(await x.written()).toEqual(before);
    return said;
  };

  describe('ORD-10 in one step', () => {
    it('the first one: it is stored with the buyer, for their next orders as well, and goes into the order', async () => {
      const { id, customerId } = await bought();
      const before = await order(id);
      expect(before).toMatchObject({ shipTo: null, addressCheck: { result: 'INVALID', reasons: ['ADDRESS_MISSING'] } });
      const o = await entered(id, { ...HOME, recipientName: ' Nguyễn Thị Lan ', phone: '+84 912 345 678' });
      const [home, ...others] = await addresses(customerId);
      expect(home).toMatchObject({ ...HOME, districtCode: null, isDefault: true, status: 'active', version: 1 });
      expect(others).toEqual([]);
      expect(o).toMatchObject({ version: before.version + 1, shipTo: { ...HOME, districtCode: null, addressId: home!.id }, warnings: [] });
      expect((await order(id)).addressCheck).toEqual({ result: 'VALID', reasons: [] });

      const entries = await admin.query<{ action: string; data: object }>("SELECT action, data - '_trace' AS data FROM audit_logs WHERE tenant_id = $1 AND entity_id = ANY($2) ORDER BY seq DESC LIMIT 2", [x.a.id, [id, home!.id]]);
      expect(entries.rows).toEqual([
        { action: 'order.updated', data: { fields: ['addressId'] } },
        { action: 'customer.address_added', data: { customerId, provinceCode: '01', wardCode: '00004', isDefault: true } },
      ]);
      const events = await admin.query("SELECT topic, payload FROM outbox_events WHERE tenant_id = $1 AND payload->>'orderId' = $2 ORDER BY created_at DESC LIMIT 1", [x.a.id, id]);
      expect(events.rows).toMatchObject([{ topic: 'order.changed', payload: { orderId: id } }]);
      const everything = JSON.stringify([entries.rows, events.rows, (await admin.query('SELECT * FROM orders WHERE id = $1', [id])).rows, (await admin.query("SELECT to_jsonb(a) - 'recipient_name' AS a FROM customer_addresses a WHERE id = $1", [home!.id])).rows]);
      expect(everything, 'sealed, and in no entry or event').not.toMatch(/912345678|Hàng Bài|Nguyễn Thị Lan/);

      const next = await x.created<Order>('/orders', { customerId, items: [] }, x.staff);
      expect(next.shipTo).toMatchObject({ ...HOME, addressId: home!.id });
    });

    it('a further one goes to this order only, or becomes the one for the next orders when somebody says so', async () => {
      const { id, customerId } = await bought(true);
      const [home] = await addresses(customerId);
      const o = await entered(id, WORK);
      expect(await addresses(customerId)).toMatchObject([{ ...HOME, isDefault: true }, { ...WORK, isDefault: false }]);
      expect(o.shipTo).toMatchObject(WORK);
      expect(o.shipTo!.addressId).not.toBe(home!.id);
      await entered(id, { ...WORK, line: '99 Phố Huế', isDefault: true });
      expect((await addresses(customerId)).map((a) => [a.line, a.isDefault])).toEqual([[HOME.line, false], [WORK.line, false], ['99 Phố Huế', true]]);
    });

    it('one that the buyer has already is not stored twice, also when the order of another day has it; one that was put away is stored anew', async () => {
      const { id, customerId } = await bought(true);
      const [home] = await addresses(customerId);
      const other = (await x.created('/orders', { customerId, addressId: null, items: [] }, x.staff)).id;
      expect((await entered(other, { ...HOME, phone: '091 2345 678', line: ' 5 Hàng Bài ' })).shipTo!.addressId).toBe(home!.id);
      await entered(id, WORK);
      expect((await entered(other, { ...WORK, isDefault: true })).shipTo).toMatchObject(WORK);
      expect((await addresses(customerId)).map((a) => [a.line, a.isDefault, a.status])).toEqual([[HOME.line, false, 'active'], [WORK.line, true, 'active']]);

      expect((await call('patch', `/addresses/${home!.id}`, { status: 'archived' }, (await addresses(customerId))[0]!.version)).status).toBe(200);
      expect((await entered(id, HOME)).shipTo!.addressId).not.toBe(home!.id);
      expect((await addresses(customerId)).map((a) => [a.line, a.status])).toEqual([[HOME.line, 'archived'], [WORK.line, 'active'], [HOME.line, 'active']]);
    });

    it('one that differs in a single part is another one', async () => {
      const { id, customerId } = await bought(true);
      const others = Object.entries({ ...WORK, provinceCode: '79', wardCode: '25747' });
      for (const [part, value] of others) expect((await entered(id, { ...HOME, [part]: value })).shipTo, part).toMatchObject({ ...HOME, [part]: value });
      expect(others).toHaveLength(5);
      expect(await addresses(customerId)).toHaveLength(6);
    });

    it('the one of this order was put away: typed again it is stored anew, and the order goes to that one', async () => {
      const { id, customerId } = await bought(true);
      const [home] = await addresses(customerId);
      expect((await call('patch', `/addresses/${home!.id}`, { status: 'archived' }, home!.version)).status).toBe(200);
      const { shipTo } = await entered(id, HOME);
      expect(await addresses(customerId)).toMatchObject([{ status: 'archived', isDefault: false }, { ...HOME, id: shipTo!.addressId, status: 'active', isDefault: true }]);
    });

    it('of two that are alike the order keeps the one that it has', async () => {
      const { id, customerId } = await bought(true);
      const twin = await x.created<Address>(`/customers/${customerId}/addresses`, HOME, x.staff);
      expect(answer(await call('patch', `/orders/${id}`, { addressId: twin.id }, (await order(id)).version))).toBe('200');
      const { version } = await order(id);
      expect(await refused(() => enter(id, HOME, version)), 'the first one comes first in the book').toBe('200');
      expect(await order(id)).toMatchObject({ version, shipTo: { addressId: twin.id } });
    });

    it('sent once more because the answer got lost: refused with the old version, and nothing happens with the new one', async () => {
      const { id } = await bought();
      const { version } = await order(id);
      expect(answer(await enter(id, HOME, version))).toBe('200');
      expect(await refused(() => enter(id, HOME, version))).toBe('412 VERSION_CONFLICT');
      expect(await refused(() => enter(id, HOME, version + 1))).toBe('200');
      expect(await refused(() => enter(id, { ...HOME, isDefault: true }, version + 1)), 'it is the default already').toBe('200');
    });
  });

  describe('ORD-10 a stored one that was wrong', () => {
    const correcting = (a: { id: string; version: number } | undefined) => ({ corrects: { addressId: a!.id, version: a!.version } });

    it('is corrected where it is stored, in this order, and in no other order', async () => {
      const { id, customerId } = await bought(true);
      const other = (await x.created('/orders', { customerId, items: [] }, x.staff)).id;
      const [home] = await addresses(customerId);
      const o = await entered(id, { ...HOME, line: '5B Hàng Bài', phone: '0912345670', ...correcting(home) });
      const right = { ...HOME, line: '5B Hàng Bài', phone: '0912345670' };
      expect(await addresses(customerId)).toMatchObject([{ id: home!.id, ...right, isDefault: true, version: home!.version + 1 }]);
      expect(o.shipTo).toMatchObject({ addressId: home!.id, ...right });
      expect((await order(other)).shipTo).toMatchObject({ addressId: home!.id, ...HOME });
      const entry = await admin.query("SELECT data - '_trace' AS data FROM audit_logs WHERE tenant_id = $1 AND action = 'customer.address_updated' AND entity_id = $2", [x.a.id, home!.id]);
      expect(entry.rows).toEqual([{ data: { customerId, fields: ['phone', 'line'] } }]);

      // The other order takes the corrected one over.
      const { version } = await order(other);
      expect(answer(await call('patch', `/orders/${other}`, { addressId: home!.id }, version))).toBe('200');
      expect((await order(other)).shipTo).toMatchObject(right);
    });

    it('loses its old district, and can become the default', async () => {
      const { id, customerId } = await bought(true);
      const old = await x.created<Address>(`/customers/${customerId}/addresses`, { ...WORK, districtCode: '001' }, x.staff);
      await call('patch', `/orders/${id}`, { addressId: old.id }, (await order(id)).version);
      expect((await order(id)).addressCheck).toEqual({ result: 'NEEDS_REVIEW', reasons: ['LEGACY_DISTRICT_CODE'] });
      await entered(id, { ...WORK, isDefault: true, ...correcting(old) });
      expect((await addresses(customerId)).map((a) => [a.line, a.districtCode, a.isDefault])).toEqual([[HOME.line, null, false], [WORK.line, null, true]]);
      expect((await order(id)).addressCheck).toEqual({ result: 'VALID', reasons: [] });
    });

    it('is only written into the order when it was corrected elsewhere and says the same by now', async () => {
      const { id, customerId } = await bought(true);
      const [home] = await addresses(customerId);
      expect((await call('patch', `/addresses/${home!.id}`, { line: '5B Hàng Bài' }, home!.version)).status).toBe(200);
      const [now] = await addresses(customerId);
      expect((await entered(id, { ...HOME, line: '5B Hàng Bài', ...correcting(now) })).shipTo).toMatchObject({ addressId: home!.id, line: '5B Hàng Bài' });
      expect((await addresses(customerId))[0]!.version, 'nothing was left to correct').toBe(now!.version);
    });

    it.each<[string, (b: { id: string; customerId: string; home: Address }) => Promise<{ addressId: string; version: number }>]>([
      ['was changed since', async ({ customerId, home }) => {
        expect((await call('patch', `/addresses/${home.id}`, { line: '1 Hàng Khay' }, home.version)).status).toBe(200);
        expect((await addresses(customerId))[0]!.version).toBe(home.version + 1);
        return { addressId: home.id, version: home.version };
      }],
      ['was put away since', async ({ home }) => {
        expect((await call('patch', `/addresses/${home.id}`, { status: 'archived' }, home.version)).status).toBe(200);
        return { addressId: home.id, version: home.version + 1 };
      }],
      ['is another one of the buyer than the order has', async ({ customerId }) => ({ addressId: (await x.created(`/customers/${customerId}/addresses`, WORK, x.staff)).id, version: 1 })],
      ['belongs to somebody else', async () => ({ addressId: (await addresses((await bought(true)).customerId))[0]!.id, version: 1 })],
      ['belongs to somebody in another shop', async () => ({ addressId: x.others.address[0]!, version: 1 })],
      ['does not exist', async () => ({ addressId: randomUUID(), version: 1 })],
    ])('is left alone when it %s: 409, and nothing is written', async (_why, make) => {
      const b = await bought(true);
      const corrects = await make({ ...b, home: (await addresses(b.customerId))[0]! });
      expect(await refused(() => enter(b.id, { ...HOME, line: '5B Hàng Bài', corrects }))).toBe('409 ADDRESS_CHANGED');
    });

    it('is left alone when the order has no address', async () => {
      const { id, customerId } = await bought();
      const home = await x.created<Address>(`/customers/${customerId}/addresses`, HOME, x.staff);
      expect(await refused(() => enter(id, { ...HOME, line: '5B Hàng Bài', ...correcting(home) }))).toBe('409 ADDRESS_CHANGED');
    });
  });

  describe('ORD-10 what is refused writes nothing, neither to the order nor to the buyer', () => {
    it.each<[string, object, string]>([
      ['a phone number that is none', { phone: '091234567890' }, '400 INVALID_PHONE'],
      ['a phone number that is too short', { phone: '0912' }, '400 VALIDATION_FAILED'],
      ['no name', { recipientName: '  ' }, '400 VALIDATION_FAILED'],
      ['no street', { line: '' }, '400 VALIDATION_FAILED'],
      ['a province that is no code', { provinceCode: '1' }, '400 VALIDATION_FAILED'],
      ['a ward that is no code', { wardCode: '4' }, '400 VALIDATION_FAILED'],
      ['a correction without the version', { corrects: { addressId: randomUUID() } }, '400 VALIDATION_FAILED'],
      ['a name with a zero byte, which the database cannot store', { recipientName: 'Lan\u0000' }, '400 VALIDATION_FAILED'],
    ])('%s', async (_what, wrong, expected) => {
      const { id } = await bought();
      expect(await refused(() => enter(id, { ...HOME, ...wrong }))).toBe(expected);
    });

    it('an order that is not there, that is cancelled or that somebody has changed since, and a call without its version', async () => {
      const { id } = await bought();
      const { version } = await order(id);
      expect(await refused(() => enter(id, HOME, null))).toBe('428 PRECONDITION_REQUIRED');
      expect(await refused(() => enter(id, HOME, version - 1))).toBe('412 VERSION_CONFLICT');
      for (const none of [randomUUID(), x.others.order[0]!]) expect(await refused(() => enter(none, HOME, 1))).toBe('404 NOT_FOUND');
      await x.act(id, 'post', `/orders/${id}/cancel`, { reason: 'Khách đổi ý' });
      expect(await refused(() => enter(id, HOME, version + 1))).toBe('409 ORDER_CANCELLED');
    });

    it('it takes both rights: to change orders, and to see buyers', async () => {
      const member = async (role: string) => (await login(h, await addShopMember(admin, x.a.id, 'member', [role]), x.a.slug)).accessToken;
      const buyersOnly = `buyers_${randomUUID().slice(0, 8)}`;
      await admin.query("WITH r AS (INSERT INTO roles (tenant_id, code, name) VALUES ($1, $2, 'Chỉ khách hàng') RETURNING id) INSERT INTO role_permissions (tenant_id, role_id, permission_code) SELECT $1, id, 'customers.manage' FROM r", [x.a.id, buyersOnly]);
      const { id } = await bought();
      const { version } = await order(id);
      for (const role of ['shop_manager', 'live_host_assistant', buyersOnly]) {
        const token = await member(role);
        expect([role, await refused(() => enter(id, HOME, version, token))]).toEqual([role, '403 FORBIDDEN']);
      }
      expect(answer(await enter(id, HOME, version, await member('customer_service')))).toBe('200');
    });
  });

  describe('ORD-10 at the same moment', () => {
    /** Two orders of a buyer who has no address yet. */
    const twoOrders = async () => {
      const b = await bought();
      return { ...b, other: (await x.created('/orders', { customerId: b.customerId, items: [] }, x.staff)).id };
    };
    type Two = Awaited<ReturnType<typeof twoOrders>>;
    type Call = (b: Two) => Promise<{ status: number; body: { code?: string } }>;
    /** Runs `first` until it has read the addresses of the buyer, starts `second`, sees that it waits, and lets both go on. */
    const oneAfterTheOther = async (b: Two, first: Call, second: Call, stopsAt: 'addressesFor' | 'clearDefaultAddress' | 'updateAddress' = 'addressesFor') => {
      const stopped = holdNext(h.app.get(CustomerRepository), stopsAt);
      const one = first(b);
      const holder = await Promise.race([stopped.pid, one.then((r) => Promise.reject(new Error(`the first one ended with ${answer(r)} and never came to ${stopsAt}`)))]);
      const two = second(b);
      await waitsFor(holder);
      stopped.release();
      return [answer(await one), answer(await two)];
    };
    const forThis: Call = (b) => enter(b.id, HOME);
    const forTheOther: Call = (b) => enter(b.other, { ...WORK, isDefault: true });
    const withTheBuyer = (address: object): Call => (b) => call<{ code?: string }>('post', `/customers/${b.customerId}/addresses`, address);

    it.each<[string, Call, Call, string[], string]>([
      ['both for an order', forThis, forTheOther, ['200', '200'], WORK.line], // the second one shall be the default
      ['for an order, then with the buyer', forThis, withTheBuyer(WORK), ['200', '201'], HOME.line],
      ['with the buyer, then for an order', withTheBuyer(WORK), forThis, ['201', '200'], WORK.line],
      ['both with the buyer', withTheBuyer(WORK), withTheBuyer(HOME), ['201', '201'], WORK.line],
    ])('two first addresses of one buyer, %s: both are stored, and one is the default', async (_what, first, second, answers, byDefault) => {
      const b = await twoOrders();
      expect(await oneAfterTheOther(b, first, second)).toEqual(answers);
      const stored = await addresses(b.customerId);
      expect(stored).toHaveLength(2);
      expect(stored.filter((a) => a.isDefault).map((a) => a.line)).toEqual([byDefault]);
    });

    it('another address becomes the default while somebody types one that shall be it', async () => {
      const b = await twoOrders();
      await entered(b.id, HOME);
      const work = await x.created<Address>(`/customers/${b.customerId}/addresses`, WORK, x.staff);
      const answers = await oneAfterTheOther(
        b,
        () => call<{ code?: string }>('patch', `/addresses/${work.id}`, { isDefault: true }, work.version),
        () => enter(b.id, { ...HOME, line: '99 Phố Huế', isDefault: true }),
        'clearDefaultAddress',
      );
      expect(answers).toEqual(['200', '200']);
      expect((await addresses(b.customerId)).filter((a) => a.isDefault).map((a) => a.line)).toEqual(['99 Phố Huế']);
    });

    it('two people correct the same address, one for an order and one with the buyer: the second one is told, whoever that is', async () => {
      const correct = (a: Address): Call => (b) => enter(b.id, { ...HOME, line: '5B Hàng Bài', corrects: { addressId: a.id, version: a.version } });
      const withIt = (a: Address, patch: object): Call => () => call<{ code?: string }>('patch', `/addresses/${a.id}`, patch, a.version);
      for (const [first, second, answers, line, status] of [
        [(a: Address) => withIt(a, { line: '1 Hàng Khay' }), correct, ['200', '409 ADDRESS_CHANGED'], '1 Hàng Khay', 'active'],
        [(a: Address) => withIt(a, { status: 'archived' }), correct, ['200', '409 ADDRESS_CHANGED'], HOME.line, 'archived'],
        [correct, (a: Address) => withIt(a, { line: '1 Hàng Khay' }), ['200', '412 VERSION_CONFLICT'], '5B Hàng Bài', 'active'],
        [correct, (a: Address) => withIt(a, { status: 'archived' }), ['200', '412 VERSION_CONFLICT'], '5B Hàng Bài', 'active'],
      ] as const) {
        const b = await twoOrders();
        await entered(b.id, HOME);
        const [home] = await addresses(b.customerId);
        expect(await oneAfterTheOther(b, first(home!), second(home!), 'updateAddress')).toEqual(answers);
        expect(await addresses(b.customerId)).toMatchObject([{ line, status }]);
        expect((await order(b.id)).shipTo!.line).toBe(answers[1].startsWith('412') ? '5B Hàng Bài' : HOME.line);
      }
    });

    it('two people type an address for the same order: the second one is told, and theirs is not stored', async () => {
      const b = await twoOrders();
      const { version } = await order(b.id);
      expect(await oneAfterTheOther(b, () => enter(b.id, HOME, version), () => enter(b.id, WORK, version))).toEqual(['200', '412 VERSION_CONFLICT']);
      expect(await addresses(b.customerId)).toMatchObject([HOME]);
      expect((await order(b.id)).shipTo).toMatchObject(HOME);
    });

    it('somebody else changes the order meanwhile: the same, and nothing is stored with the buyer', async () => {
      const { id, customerId } = await bought();
      const { version } = await order(id);
      const stopped = holdNext(h.app.get(OrderRepository), 'updateOrder');
      const noted = call('patch', `/orders/${id}`, { notes: 'Giao buổi sáng' }, version);
      const holder = await stopped.pid;
      const typed = enter(id, HOME, version);
      await waitsFor(holder);
      stopped.release();
      expect([answer(await noted), answer(await typed)]).toEqual(['200', '412 VERSION_CONFLICT']);
      expect(await addresses(customerId)).toEqual([]);
    });

    const erase = (customerId: string) => call<{ code?: string; status: string; refusalReason: string | null }>('post', `/customers/${customerId}/dsr/erase`, { confirm: true }, null, x.owner);

    it('an erasure waits for the address, and is then refused because of the order', async () => {
      const { id, customerId } = await bought();
      const stopped = holdNext(h.app.get(CustomerRepository), 'addressesFor');
      const typed = enter(id, HOME);
      const holder = await stopped.pid;
      const erasing = erase(customerId);
      await waitsFor(holder);
      stopped.release();
      expect(answer(await typed)).toBe('200');
      expect((await erasing).body).toMatchObject({ status: 'REFUSED', refusalReason: 'OPEN_ORDERS' });
      expect(await addresses(customerId)).toMatchObject([HOME]);
    });

    it('an address that comes while an erasure is running waits for it, and finds the buyer erased', async () => {
      const { id, customerId } = await bought();
      await x.act(id, 'post', `/orders/${id}/cancel`, { reason: 'Khách đổi ý' });
      const { version } = await order(id);
      let erasing!: ReturnType<typeof erase>;
      let typed!: ReturnType<typeof enter>;
      await holding('SELECT 1 FROM customer_identities WHERE customer_id', customerId, async (holder) => {
        erasing = erase(customerId); // stops when it has locked and changed nearly everything
        const erasure = await waitsFor(holder);
        typed = enter(id, HOME, version);
        await waitsFor(erasure);
      });
      expect((await erasing).body).toMatchObject({ status: 'COMPLETED' });
      expect(answer(await typed)).toBe('409 CUSTOMER_ERASED');
      expect((await admin.query('SELECT 1 FROM customer_addresses WHERE customer_id = $1', [customerId])).rowCount).toBe(0);
    });
  });

  it('ORD-11 what an order says about its address is what a version says about it, and asking for it writes nothing', async () => {
    const there = await livestream({ A1: (await product('Áo')).id });
    const kinds: [what: string, address: object | null, check: Order['addressCheck'], codes: string[]][] = [
      ['none', null, { result: 'INVALID', reasons: ['ADDRESS_MISSING'] }, ['ADDRESS_INVALID']],
      ['a good one', {}, { result: 'VALID', reasons: [] }, []],
      ['a province that does not exist', { provinceCode: '99' }, { result: 'INVALID', reasons: ['PROVINCE_UNKNOWN'] }, ['ADDRESS_INVALID']],
      ['a ward that does not exist', { wardCode: '99999' }, { result: 'INVALID', reasons: ['WARD_UNKNOWN'] }, ['ADDRESS_INVALID']],
      ['a ward of another province', { wardCode: '25747' }, { result: 'INVALID', reasons: ['WARD_NOT_IN_PROVINCE'] }, ['ADDRESS_INVALID']],
      ['a very short street', { line: 'số 5' }, { result: 'NEEDS_REVIEW', reasons: ['ADDRESS_LINE_TOO_SHORT'] }, ['ADDRESS_NEEDS_REVIEW']],
      ['an old district', { districtCode: '001' }, { result: 'NEEDS_REVIEW', reasons: ['LEGACY_DISTRICT_CODE'] }, ['ADDRESS_NEEDS_REVIEW']],
      ['an old district and a very short street', { districtCode: '001', line: 'số 5' }, { result: 'NEEDS_REVIEW', reasons: ['LEGACY_DISTRICT_CODE', 'ADDRESS_LINE_TOO_SHORT'] }, ['ADDRESS_NEEDS_REVIEW']],
    ];
    const ids = await buy(there, ...kinds.map(([what]): [string, string] => [what, 'A1']));
    for (const [n, [, address]] of kinds.entries()) {
      if (!address) continue;
      const { id: addressId } = await x.created(`/customers/${await buyerOf(ids[n]!)}/addresses`, { ...HOME, ...address }, x.staff);
      expect(answer(await call('patch', `/orders/${ids[n]!}`, { addressId }, (await order(ids[n]!)).version))).toBe('200');
    }
    const logs = async () => (await admin.query('SELECT 1 FROM address_validation_logs WHERE tenant_id = $1', [x.a.id])).rowCount;
    const before = [await x.written(), await logs()];
    for (const [n, [what, , check]] of kinds.entries()) expect([what, (await order(ids[n]!)).addressCheck]).toEqual([what, check]);
    expect([await x.written(), await logs()]).toEqual(before);

    await does(`/livestreams/${there}/end`);
    const run = await h.app.get(ConsolidateLivestream).execute(x.actor, there, 'LIVESTREAM_ENDED');
    const { batch } = await h.app.get(CreateBatchForRun).execute(x.actor, { runId: run.id, livestreamId: there });
    const frozen = await admin.query<{ id: string; result: string; reasons: string[]; codes: string[] }>(
      `SELECT i.order_id AS id, l.result, l.reasons, i.exception_codes AS codes FROM order_export_items i JOIN address_validation_logs l ON l.order_id = i.order_id AND l.run_id = $2 WHERE i.version_id = $1`,
      [batch.currentVersionId, run.id],
    );
    for (const [n, [what, , check, codes]] of kinds.entries()) {
      const said = frozen.rows.find((r) => r.id === ids[n])!;
      expect([what, { result: said.result, reasons: said.reasons }, said.codes.filter((c) => c.startsWith('ADDRESS_'))]).toEqual([what, check, codes]);
    }
  });
});
