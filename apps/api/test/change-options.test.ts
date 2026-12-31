import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ItemView } from '../src/modules/orders/application/order-service';
import { CreateShipment } from '../src/modules/shipping/application/tracking';
import { LIVE_ROWS } from './support/carrier-rows';
import { failed, NOTES, openChangeShop, type Buyer, type ChangeShop } from './support/changes';
import { adminPool, bearer, createHarness, type Harness } from './support/harness';

const PARTS = ['ADDRESS', 'NOTES', 'GOODS', 'MONEY'] as const;
type Part = (typeof PARTS)[number];
interface Obstacle {
  code: string;
  details: Record<string, unknown>;
}
interface Options {
  locked: boolean;
  onHold: boolean;
  parcel: { state: string; carrierCode: string | null; waybill: string | null; codSent: string | null; tracked: boolean } | null;
  openRequestId: string | null;
  change: { obstacle: Obstacle | null; parts: { part: Part; obstacle: Obstacle | null; undoOf: string | null }[] };
  cancel: { direct: boolean; obstacle: Obstacle | null };
}

/** Step E4 of 11.E: what the screens learn about an order before somebody asks for anything (`GET /orders/:id/change-options`). */
describe('what staff can do with an order now, and why not (CHG-34)', { timeout: 120_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: ChangeShop;
  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openChangeShop(h, admin, 'chop');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const options = async (orderId: string): Promise<Options> => {
    const r = await x.get<Options>(`/orders/${orderId}/change-options`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body;
  };
  /** The answer in one line. "NOTES back": the notes can go back to what the parcel holds. */
  const inWords = (o: Options): string => {
    const parts = o.change.parts.flatMap((p) => [...(p.obstacle ? [] : [p.part]), ...(p.undoOf ? [`${p.part} back`] : [])]);
    return [
      o.locked ? 'locked' : 'free',
      ...(o.onHold ? ['on hold'] : []),
      o.parcel ? `${o.parcel.state}${o.parcel.tracked ? '' : ' not tracked'}` : 'no parcel',
      `change: ${o.change.obstacle?.code ?? parts.join(' ')}`,
      `cancel ${o.cancel.direct ? 'directly' : 'by request'}: ${o.cancel.obstacle?.code ?? 'yes'}`,
    ].join(', ');
  };

  const refusalOf = (r: { status: number; body: { code?: string; meta?: Record<string, unknown> } }): Obstacle | null => (r.status < 300 ? null : { code: r.body.code!, details: r.body.meta ?? {} });
  /** What the routes answer when somebody does each of these things. A request is taken back at once; the direct cancellation comes last. */
  const tried = async (orderId: string) => {
    const { shippingFee, items } = (await x.get<{ shippingFee: string; items: ItemView[] }>(`/orders/${orderId}`)).body;
    const active = items.filter((i) => i.status === 'ACTIVE');
    const several = active.find((i) => i.quantity > 1);
    const wishes: Record<Part, object> = {
      ADDRESS: { address: { addressId: await x.otherAddress(orderId, `${randomUUID().slice(0, 4)} Tràng Tiền`) } },
      NOTES: { notes: `giao lúc ${randomUUID()}` },
      GOODS: { lines: [several ? { itemId: several.id, quantity: several.quantity - 1 } : { itemId: active[0]!.id, remove: true }], noPickupOnPortal: true },
      MONEY: { shippingFee: String(Number(shippingFee) + 1000) },
    };
    const request = async (asking: ReturnType<typeof x.ask>) => {
      const r = await asking;
      if (r.status === 201) expect((await x.withdraw(r.body.id)).status).toBe(200);
      return refusalOf(r);
    };
    const change: Record<string, Obstacle | null> = {};
    for (const part of PARTS) change[part] = await request(x.ask(orderId, wishes[part]));
    // Every way to take back nothing but some of the parts. One of them may need another one beside it.
    const back = new Set<Part>();
    for (let n = 1; n < 2 ** PARTS.length; n++) {
      const undo = PARTS.filter((_, i) => n & (2 ** i));
      if (!undo.every((part) => back.has(part)) && (await request(x.ask(orderId, { undo }))) === null) for (const part of undo) back.add(part);
    }
    const byRequest = await request(x.askCancel(orderId));
    const directly = refusalOf(await h.http().post(`/orders/${orderId}/cancel`).set(bearer(x.staff)).set('If-Match', `"${await x.versionOf(orderId)}"`).send({ reason: 'khách đổi ý' }));
    return { change, back: PARTS.filter((part) => back.has(part)), byRequest, directly };
  };

  const hold = async (id: string) => {
    await admin.query('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)', [x.a.id, id]);
    return id;
  };
  const row = async (status: string, held?: Parameters<ChangeShop['withRow']>[1]) => (await x.withRow(status, held, 'unpaid')).id;
  const sent = async (state: string, buyer: Buyer = 'unpaid') => (await x.sent(state, buyer)).id;
  /** An order with a change that is in the order, and where nobody has said what the carrier did with it. */
  const changed = async () => {
    const id = await sent('CREATED');
    return { id, request: await x.applied(id, { notes: 'Giao buổi tối' }) };
  };
  const notCarriedOut = async () => {
    const o = await changed();
    await x.recorded(o.request, { part: 'NOTES', ...failed('REFUSED') });
    return o;
  };
  /** The same once more, back to what the order said first: it says again what the parcel holds. */
  const changedBack = async () => {
    const { id } = await notCarriedOut();
    await x.recorded(await x.applied(id, { notes: NOTES }), { part: 'NOTES', ...failed('REFUSED') });
    return id;
  };

  /** One more change of this part, and what the carrier did with it. */
  const andThen = async (id: string, part: 'GOODS' | 'MONEY', wish: object, carriedOut: boolean) => {
    const request = await x.applied(id, wish);
    await x.recorded(request, { part, ...(carriedOut ? { outcome: 'SUCCEEDED', codOnPortal: (await x.orderNow(id)).cod } : failed('REFUSED')) });
  };
  /** The parcel has a discount of a million. The carrier did not take it back, and since then only one shirt is left in the order. */
  const discountOfBefore = async (discount: (shirt: string, amount: string) => object, lessInParcel: boolean) => {
    const id = await sent('CREATED');
    const { shirt } = await x.linesOf(id);
    await andThen(id, 'MONEY', discount(shirt, '1000000'), true);
    await andThen(id, 'MONEY', discount(shirt, '0'), false);
    await andThen(id, 'GOODS', { lines: [{ itemId: shirt, quantity: 1 }] }, lessInParcel);
    return id;
  };
  const ofTheLine = (shirt: string, amount: string) => ({ lines: [{ itemId: shirt, lineDiscount: amount }] });
  const ofTheOrder = (_shirt: string, amount: string) => ({ orderDiscount: amount });

  const EVERY = 'change: ADDRESS NOTES GOODS MONEY';
  const BACK_TOGETHER = 'change: ADDRESS NOTES GOODS GOODS back MONEY MONEY back';
  const BY_REQUEST = 'cancel by request: yes';
  const TOO_LATE = 'cancel by request: CANCEL_NOT_POSSIBLE_AFTER_PICKUP';
  const SITUATIONS: [what: string, make: () => Promise<string>, answer: string][] = [
    ['it was not sent', async () => (await x.approved('unpaid')).id, 'free, no parcel, change: ORDER_NOT_LOCKED, cancel directly: yes'],
    ['it was not sent, and the buyer has paid something', async () => (await x.approved('deposit')).id, 'free, no parcel, change: ORDER_NOT_LOCKED, cancel directly: ORDER_HAS_PAYMENTS'],
    ['the carrier has refused it for good', () => row('FAILED_FINAL'), 'free, no parcel, change: ORDER_NOT_LOCKED, cancel directly: yes'],
    [
      'it was cancelled',
      async () => {
        const { id } = await x.approved('unpaid');
        await x.act(id, 'post', `/orders/${id}/cancel`, { reason: 'khách đổi ý' });
        return id;
      },
      'free, no parcel, change: ORDER_CANCELLED, cancel directly: ORDER_CANCELLED',
    ],
    ['the carrier has it, and its parcel is not there yet', () => sent('NO_SHIPMENT'), `locked, NO_SHIPMENT, ${EVERY}, cancel by request: SHIPMENT_NOT_READY`],
    ...['CREATED', 'PICKUP_PENDING'].map((s): [string, () => Promise<string>, string] => [`its parcel is ${s}`, () => sent(s), `locked, ${s}, ${EVERY}, ${BY_REQUEST}`]),
    ...['PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERY_FAILED'].map((s): [string, () => Promise<string>, string] => [`its parcel is ${s}`, () => sent(s), `locked, ${s}, change: ADDRESS NOTES MONEY, ${TOO_LATE}`]),
    ...['DELIVERED', 'RETURNING'].map((s): [string, () => Promise<string>, string] => [`its parcel is ${s}`, () => sent(s), `locked, ${s}, change: CHANGE_NOT_POSSIBLE, ${TOO_LATE}`]),
    ...['RETURNED', 'CANCELLED'].map((s): [string, () => Promise<string>, string] => [`the carrier has reported that its parcel is ${s}`, () => sent(s), `locked, ${s}, change: CHANGE_NOT_POSSIBLE, cancel directly: yes`]),
    ['the parcel has come back, and the buyer has paid something', () => sent('RETURNED', 'deposit'), 'locked, RETURNED, change: CHANGE_NOT_POSSIBLE, cancel directly: ORDER_HAS_PAYMENTS'],
    [
      'only a person has recorded that the parcel was cancelled',
      async () => {
        const id = await sent('CANCELLED');
        await x.directly('UPDATE shipments SET end_unconfirmed_since = now() WHERE order_id = $1', [id]);
        return id;
      },
      `locked, CANCELLED, change: CHANGE_NOT_POSSIBLE, ${BY_REQUEST}`,
    ],
    ['its last sending failed for certain', () => row('FAILED_RETRYABLE'), `locked, SENDING_FAILED, ${EVERY}, ${BY_REQUEST}`],
    ...LIVE_ROWS.filter((r) => !['SUCCEEDED', 'FAILED_RETRYABLE'].includes(r.status)).map(({ status, held }): [string, () => Promise<string>, string] => [
      `nobody knows whether the carrier has it (${status})`,
      () => row(status, held),
      'locked, UNKNOWN, change: CARRIER_OUTCOME_UNKNOWN, cancel by request: CARRIER_OUTCOME_UNKNOWN',
    ]),
    ['it was not sent, and a hold on it is open', async () => hold((await x.approved('unpaid')).id), 'locked, on hold, no parcel, change: ORDER_HOLD_OPEN, cancel by request: ORDER_HOLD_OPEN'],
    ['the carrier has cancelled its parcel, and a hold on it is open', async () => hold(await sent('CANCELLED')), 'locked, on hold, CANCELLED, change: ORDER_HOLD_OPEN, cancel by request: ORDER_HOLD_OPEN'],
    [
      'a change of it was asked for',
      async () => {
        const id = await sent('CREATED');
        await x.asked(id, { notes: 'Giao buổi tối' });
        return id;
      },
      'locked, CREATED, change: CHANGE_REQUEST_OPEN, cancel by request: CHANGE_REQUEST_OPEN',
    ],
    [
      'a change of it was asked for, and after that a hold on it was opened',
      async () => {
        const id = await sent('CREATED');
        await x.asked(id, { notes: 'Giao buổi tối' });
        return hold(id);
      },
      'locked, on hold, CREATED, change: ORDER_HOLD_OPEN, cancel by request: ORDER_HOLD_OPEN',
    ],
    [
      'its cancellation was asked for, and the carrier has cancelled the parcel',
      async () => {
        const id = await sent('CANCELLED');
        await x.cancelAsked(id);
        return id;
      },
      'locked, CANCELLED, change: CHANGE_REQUEST_OPEN, cancel directly: CHANGE_REQUEST_OPEN',
    ],
    ['its notes were changed, and nobody has said what the carrier did', async () => (await changed()).id, `locked, CREATED, change: ADDRESS GOODS MONEY, ${BY_REQUEST}`],
    [
      'everything that a parcel on its way still allows was changed, and nobody has said what the carrier did',
      async () => {
        const id = await sent('IN_TRANSIT');
        await x.applied(id, { notes: 'Giao buổi tối', shippingFee: '0', address: { addressId: await x.otherAddress(id) } });
        return id;
      },
      `locked, IN_TRANSIT, change: CHANGE_OUTCOME_MISSING, ${TOO_LATE}`,
    ],
    ['its notes were changed, and the carrier did not carry it out', async () => (await notCarriedOut()).id, `locked, CREATED, change: ADDRESS NOTES NOTES back GOODS MONEY, ${BY_REQUEST}`],
    [
      'the same, and the parcel was delivered',
      async () => {
        const { id } = await notCarriedOut();
        await x.setParcel(id, 'DELIVERED');
        return id;
      },
      `locked, DELIVERED, change: NOTES back, ${TOO_LATE}`,
    ],
    [
      'the same, and the parcel is on its way back',
      async () => {
        const { id } = await notCarriedOut();
        await x.setParcel(id, 'RETURNING');
        return id;
      },
      `locked, RETURNING, change: CHANGE_NOT_POSSIBLE, ${TOO_LATE}`,
    ],
    ['the old discount of a line is more than what is left of it, also in the parcel', () => discountOfBefore(ofTheLine, true), `locked, CREATED, ${EVERY}, ${BY_REQUEST}`],
    ['the old discount of the order is more than what is left of it, also in the parcel', () => discountOfBefore(ofTheOrder, true), `locked, CREATED, ${EVERY}, ${BY_REQUEST}`],
    ['the old discount of a line needs the goods that only the parcel still has', () => discountOfBefore(ofTheLine, false), `locked, CREATED, ${BACK_TOGETHER}, ${BY_REQUEST}`],
    ['the old discount of the order needs the goods that only the parcel still has', () => discountOfBefore(ofTheOrder, false), `locked, CREATED, ${BACK_TOGETHER}, ${BY_REQUEST}`],
    [
      'the discount of a line was changed, then the line was taken out, and the carrier carried out neither',
      async () => {
        const id = await sent('CREATED');
        const { hat } = await x.linesOf(id);
        await andThen(id, 'MONEY', { lines: [{ itemId: hat, lineDiscount: '5000' }] }, false);
        await andThen(id, 'GOODS', { lines: [{ itemId: hat, remove: true }] }, false);
        return id;
      },
      `locked, CREATED, ${BACK_TOGETHER}, ${BY_REQUEST}`,
    ],
    ['its notes were changed and changed back, and the carrier carried out neither', changedBack, `locked, CREATED, ${EVERY}, ${BY_REQUEST}`],
    [
      'its notes were changed and changed back, the carrier carried out neither, and the parcel was delivered',
      async () => {
        const id = await changedBack();
        await x.setParcel(id, 'DELIVERED');
        return id;
      },
      `locked, DELIVERED, change: CHANGE_NOT_POSSIBLE, ${TOO_LATE}`,
    ],
    [
      'it was sent with a File B, so LSC does not track the parcel',
      async () => {
        const o = await x.withRow('SUCCEEDED', { channel: 'FILE_B', codAccepted: '1570000', waybill: `GHN${randomUUID().slice(0, 8)}` }, 'unpaid');
        await h.app.get(CreateShipment).execute(x.actor, o.result);
        return o.id;
      },
      `locked, CREATED not tracked, ${EVERY}, ${BY_REQUEST}`,
    ],
    [
      'a late waybill of it was kept',
      async () => {
        const o = await x.sent('CREATED', 'unpaid');
        await x.keepLate(o);
        return o.id;
      },
      `locked, NO_SHIPMENT, ${EVERY}, cancel by request: SHIPMENT_NOT_READY`,
    ],
  ];

  it.each(SITUATIONS)('%s: the answer is what the routes then do', async (_what, make, expected) => {
    const id = await make();
    const before = await x.written();
    const said = await options(id);
    expect(await x.written()).toEqual(before);
    expect(inWords(said)).toBe(expected);

    const did = await tried(id);
    expect(did.change).toEqual(Object.fromEntries(PARTS.map((part, i) => [part, said.change.parts.length > 0 ? said.change.parts[i]!.obstacle : said.change.obstacle])));
    expect(did.back).toEqual(said.change.parts.filter((p) => p.undoOf).map((p) => p.part));
    expect(said.cancel.direct ? did.directly : did.byRequest).toEqual(said.cancel.obstacle);
    if (!said.cancel.direct) expect(['ORDER_LOCKED_AFTER_SUBMISSION', 'CHANGE_REQUEST_OPEN']).toContain(did.directly?.code);
  });

  it('it says what the carrier has, which request is open and which one was not carried out, and nothing about the buyer', async () => {
    const o = await notCarriedOut();
    const { waybill } = await x.parcelOf(o.id);
    const said = await options(o.id);
    expect(said).toEqual({
      locked: true,
      onHold: false,
      parcel: { state: 'CREATED', carrierCode: 'GHN', waybill, codSent: '1570000', tracked: true },
      openRequestId: null,
      versions: { next: 'BY_ITSELF', approved: expect.any(Number) as number }, // for an order that can be edited: CHG-40
      change: { obstacle: null, parts: PARTS.map((part) => ({ part, obstacle: null, undoOf: part === 'NOTES' ? o.request : null })) },
      cancel: { direct: false, obstacle: null },
    });
    const { shipTo } = (await x.get<{ shipTo: { line: string; phone: string; recipientName: string } }>(`/orders/${o.id}`)).body;
    for (const text of [shipTo.line, shipTo.phone, shipTo.recipientName, NOTES, 'Giao buổi tối']) expect(JSON.stringify(said)).not.toContain(text);

    const again = await x.asked(o.id, { undo: ['NOTES'] });
    expect(await options(o.id)).toMatchObject({ openRequestId: again, change: { obstacle: { code: 'CHANGE_REQUEST_OPEN', details: { changeRequestId: again } }, parts: [] } });
  });

  it('goods that the shop has sold since can be asked back all the same, and the answer to that says why not', async () => {
    const id = await sent('CREATED');
    const { shirt } = await x.linesOf(id);
    await andThen(id, 'GOODS', { lines: [{ itemId: shirt, quantity: 1 }] }, false);
    const stock = async (n: string) => (await admin.query<{ before: number }>(`UPDATE product_variants v SET sellable_qty = ${n} FROM product_variants o, order_items i WHERE i.id = $1 AND v.id = i.variant_id AND o.id = v.id RETURNING o.sellable_qty AS before`, [shirt])).rows[0]!.before;
    const before = await stock('0');
    try {
      expect(inWords(await options(id))).toBe(`locked, CREATED, change: ADDRESS NOTES GOODS GOODS back MONEY, ${BY_REQUEST}`);
      expect(refusalOf(await x.ask(id, { undo: ['GOODS'] }))).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { requested: 2 } });
    } finally {
      await stock(String(before));
    }
  });

  it('an order of another shop is not there', async () => {
    expect((await x.get(`/orders/${x.others.order[0]!}/change-options`)).body).toMatchObject({ code: 'NOT_FOUND' });
  });
});
