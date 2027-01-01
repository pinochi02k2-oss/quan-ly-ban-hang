import { describe, expect, it } from 'vitest';
import {
  ALLOWED,
  APPROVER_ROLE,
  PARCEL_STATES,
  PARTS,
  approverRefusal,
  basisOf,
  changedParts,
  heldAsOrdered,
  parcelRefusal,
  propose,
  waysBack,
  type Address,
  type AppliedChange,
  type Line,
  type OrderContent,
  type ParcelState,
  type Part,
  type Wish,
} from '../src/modules/order-changes/domain/change';
import { Money } from '../src/shared/domain/money';

const vnd = (n: number) => Money.of(BigInt(n));
const home: Address = { addressId: 'home', recipientName: 'Chị Mai', phone: '0911222333', provinceCode: '01', districtCode: null, wardCode: '00004', line: '5 Hàng Bài' };
const work: Address = { ...home, addressId: 'work', line: '9 Tràng Tiền' };
const line = (itemId: string, more: Partial<Line> = {}): Line => ({ itemId, sku: `SKU-${itemId}`, name: `Áo ${itemId}`, unitPrice: vnd(100_000), quantity: 3, lineDiscount: vnd(0), status: 'ACTIVE', ...more });
const order = (more: Partial<OrderContent> = {}): OrderContent => ({ address: home, notes: 'Giao buổi sáng', lines: [line('a'), line('b', { quantity: 1 })], shippingFee: vnd(30_000), orderDiscount: vnd(0), ...more });
const wish = (more: Partial<Wish> = {}): Wish => ({ lines: [], undo: [], ...more });
/** What came of a wish, with the money as text. */
const outcome = (o: OrderContent, w: Partial<Wish>, held = heldAsOrdered(o)) => {
  const r = propose(o, held, wish(w));
  return JSON.parse(JSON.stringify(r.ok ? { parts: r.parts, undo: r.undoParts, ...r.proposal } : { code: r.code, kind: r.kind, ...r.details })) as Record<string, unknown>;
};

/** The rules about a change of an order that a carrier has (ADR-016 §3.3 point 6 and §3.10), without a database. */
describe('B-9 what a change may contain, by the state of the parcel', () => {
  const yes = (state: ParcelState, parts: Part[], undo: Part[] = []) => parcelRefusal(state, parts, undo) === null;
  const answers = (state: ParcelState) => [yes(state, ['ADDRESS']), yes(state, ['NOTES']), yes(state, ['MONEY']), yes(state, ['GOODS']), ...PARTS.map((p) => yes(state, [], [p]))];
  it.each([
    ['nothing at the carrier: everything but an undo', ['SENDING_FAILED'], [true, true, true, true, false, false, false, false]],
    ['not picked up: everything', ['NO_SHIPMENT', 'CREATED', 'PICKUP_PENDING'], [true, true, true, true, true, true, true, true]],
    ['on its way: everything but goods', ['PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERY_FAILED'], [true, true, true, false, true, true, true, true]],
    ['delivered: an undo only', ['DELIVERED'], [false, false, false, false, true, true, true, true]],
    ['on its way back, back, or cancelled: nothing', ['RETURNING', 'RETURNED', 'CANCELLED'], [false, false, false, false, false, false, false, false]],
  ] as [string, ParcelState[], boolean[]][])('%s', (_what, states, expected) => {
    for (const s of states) expect(answers(s), s).toEqual(expected);
  });

  it('every state is in the table, and a refusal names the part and the state', () => {
    expect(Object.keys(ALLOWED).sort()).toEqual([...PARCEL_STATES].sort());
    expect(parcelRefusal('IN_TRANSIT', ['ADDRESS', 'GOODS'], [])).toEqual({ kind: 'conflict', code: 'CHANGE_NOT_POSSIBLE', details: { part: 'GOODS', parcelState: 'IN_TRANSIT' } });
    expect(parcelRefusal('RETURNED', [], ['NOTES'])).toMatchObject({ code: 'CHANGE_NOT_POSSIBLE', details: { part: 'NOTES', parcelState: 'RETURNED' } });
    expect(parcelRefusal('SENDING_FAILED', [], ['MONEY'])).toMatchObject({ code: 'UNDO_NOT_NEEDED', details: { part: 'MONEY' } });
    expect(parcelRefusal('DELIVERED', ['ADDRESS'], ['MONEY'])).toMatchObject({ code: 'CHANGE_NOT_POSSIBLE', details: { part: 'ADDRESS' } });
  });
});

describe('B-9 what somebody may ask for', () => {
  it('a part is named by what it holds; quantities and removed lines are goods, every fee and discount is money', () => {
    expect(changedParts(wish({ address: work }))).toEqual(['ADDRESS']);
    expect(changedParts(wish({ notes: null }))).toEqual(['NOTES']);
    expect(changedParts(wish({ lines: [{ itemId: 'a', remove: true }] }))).toEqual(['GOODS']);
    expect(changedParts(wish({ lines: [{ itemId: 'a', lineDiscount: vnd(1) }] }))).toEqual(['MONEY']);
    expect(changedParts(wish({ shippingFee: vnd(0) }))).toEqual(['MONEY']);
    expect(changedParts(wish({ orderDiscount: vnd(0) }))).toEqual(['MONEY']);
    expect(changedParts(wish({ address: work, notes: 'x', orderDiscount: vnd(1), lines: [{ itemId: 'a', quantity: 1 }] }))).toEqual([...PARTS]);
  });

  it('it names every value from and to, and says what the order is afterwards', () => {
    const r = propose(order(), heldAsOrdered(order()), wish({ address: work, notes: null, shippingFee: vnd(0), orderDiscount: vnd(5_000), lines: [{ itemId: 'a', quantity: 2, lineDiscount: vnd(1_000) }, { itemId: 'b', remove: true }] }));
    if (!r.ok) throw new Error(r.code);
    expect(r.parts).toEqual([...PARTS]);
    expect(r.proposal).toEqual({
      address: work,
      notes: null,
      goods: [{ itemId: 'a', from: 3, to: 2 }, { itemId: 'b', from: 1, to: 0 }],
      money: { shippingFee: { from: vnd(30_000), to: vnd(0) }, orderDiscount: { from: vnd(0), to: vnd(5_000) }, lines: [{ itemId: 'a', from: vnd(0), to: vnd(1_000) }] },
    });
    expect(r.after).toEqual({ address: work, notes: null, shippingFee: vnd(0), orderDiscount: vnd(5_000), lines: [line('a', { quantity: 2, lineDiscount: vnd(1_000) }), line('b', { quantity: 1, status: 'REMOVED' })] });
  });

  it('a value that is not touched stays out of it', () => {
    expect(outcome(order(), { shippingFee: vnd(20_000) })).toEqual({ parts: ['MONEY'], undo: [], money: { shippingFee: { from: '30000', to: '20000' }, lines: [] } });
    expect(outcome(order(), { notes: 'Gọi trước' })).toEqual({ parts: ['NOTES'], undo: [], notes: 'Gọi trước' });
  });

  it.each([
    ['nothing at all', {}, { code: 'CHANGE_WITHOUT_EFFECT', kind: 'invalid' }],
    ['more of a product', { lines: [{ itemId: 'a', quantity: 4 }] }, { code: 'CHANGE_CANNOT_ADD_GOODS', kind: 'conflict', itemId: 'a' }],
    ['a line of another order', { lines: [{ itemId: 'x', quantity: 1 }] }, { code: 'UNKNOWN_ITEM', kind: 'invalid', itemId: 'x' }],
    ['the last product', { lines: [{ itemId: 'a', remove: true }, { itemId: 'b', remove: true }] }, { code: 'CHANGE_REMOVES_LAST_PRODUCT', kind: 'conflict' }],
    ['a discount above the line', { lines: [{ itemId: 'b', lineDiscount: vnd(100_001) }] }, { code: 'LINE_DISCOUNT_TOO_LARGE', kind: 'conflict', itemId: 'b' }],
    ['a part that is changed and undone', { shippingFee: vnd(1), undo: ['MONEY'] }, { code: 'PART_CHANGED_AND_UNDONE', kind: 'invalid', part: 'MONEY' }],
    ['the address it has', { address: { ...home, addressId: 'the same text' } }, { code: 'CHANGE_WITHOUT_EFFECT', kind: 'conflict', part: 'ADDRESS' }],
    ['the notes it has', { notes: 'Giao buổi sáng' }, { code: 'CHANGE_WITHOUT_EFFECT', kind: 'conflict', part: 'NOTES' }],
    ['the quantity it has, next to a real change', { notes: 'x', lines: [{ itemId: 'a', quantity: 3 }] }, { code: 'CHANGE_WITHOUT_EFFECT', kind: 'conflict', part: 'GOODS' }],
    ['the money it has', { shippingFee: vnd(30_000), lines: [{ itemId: 'a', lineDiscount: vnd(0) }] }, { code: 'CHANGE_WITHOUT_EFFECT', kind: 'conflict', part: 'MONEY' }],
  ] as [string, Partial<Wish>, object][])('refused: %s', (_what, w, expected) => {
    expect(outcome(order(), w)).toEqual(expected);
  });

  it('refused: a line that is not in the order, or that waits for stock', () => {
    const o = order({ lines: [line('a'), line('gone', { status: 'REMOVED' }), line('waits', { status: 'WAITLISTED' })] });
    expect(outcome(o, { lines: [{ itemId: 'gone', quantity: 1 }] })).toEqual({ code: 'ITEM_NOT_ACTIVE', kind: 'conflict', itemId: 'gone', status: 'REMOVED' });
    expect(outcome(o, { lines: [{ itemId: 'waits', remove: true }] })).toMatchObject({ code: 'ITEM_NOT_ACTIVE', status: 'WAITLISTED' });
    expect(outcome(o, { lines: [{ itemId: 'a', remove: true }] })).toMatchObject({ code: 'CHANGE_REMOVES_LAST_PRODUCT' });
  });

  it('a lower quantity may need a lower discount; both in one request work', () => {
    const o = order({ lines: [line('a', { lineDiscount: vnd(250_000) })] });
    expect(outcome(o, { lines: [{ itemId: 'a', quantity: 2 }] })).toMatchObject({ code: 'LINE_DISCOUNT_TOO_LARGE' });
    expect(outcome(o, { lines: [{ itemId: 'a', quantity: 2, lineDiscount: vnd(200_000) }] })).toMatchObject({ parts: ['GOODS', 'MONEY'] });
  });

  it('no address, or none yet: an address can be set, and none cannot be put back', () => {
    const o = order({ address: null });
    expect(outcome(o, { address: home })).toMatchObject({ parts: ['ADDRESS'], address: home });
    expect(outcome(order(), { undo: ['ADDRESS'] }, heldAsOrdered(o))).toMatchObject({ code: 'UNDO_NOT_NEEDED', part: 'ADDRESS' });
  });
});

describe('B-10 an undo takes a part back to what the parcel holds', () => {
  const sent = order({ lines: [line('a', { lineDiscount: vnd(10_000) }), line('b', { quantity: 1, lineDiscount: vnd(4_000) })] });
  const now = order({ address: work, notes: null, shippingFee: vnd(0), orderDiscount: vnd(9_000), lines: [line('a', { quantity: 1, lineDiscount: vnd(0) }), line('b', { quantity: 1, status: 'REMOVED' })] });

  it('each part alone', () => {
    const held = heldAsOrdered(sent);
    expect(outcome(now, { undo: ['ADDRESS'] }, held)).toEqual({ parts: [], undo: ['ADDRESS'], address: home });
    expect(outcome(now, { undo: ['NOTES'] }, held)).toEqual({ parts: [], undo: ['NOTES'], notes: 'Giao buổi sáng' });
    expect(outcome(now, { undo: ['GOODS'] }, held)).toEqual({ parts: [], undo: ['GOODS'], goods: [{ itemId: 'a', from: 1, to: 3 }, { itemId: 'b', from: 0, to: 1 }] });
    // The line that was taken out is not back, so its discount means nothing.
    expect(outcome(now, { undo: ['MONEY'] }, held)).toEqual({
      parts: [],
      undo: ['MONEY'],
      money: { shippingFee: { from: '0', to: '30000' }, orderDiscount: { from: '9000', to: '0' }, lines: [{ itemId: 'a', from: '0', to: '10000' }] },
    });
  });

  it('all parts: the order is what was sent, at the price and discount of then', () => {
    const r = propose(now, heldAsOrdered(sent), wish({ undo: [...PARTS] }));
    if (!r.ok) throw new Error(r.code);
    expect(r.after).toEqual(sent);
  });

  it('a line that the parcel does not hold goes out again', () => {
    const o = order({ lines: [line('a'), line('new', { quantity: 2 })] });
    expect(outcome(o, { undo: ['GOODS'] }, { ...heldAsOrdered(o), GOODS: [{ itemId: 'a', quantity: 3 }] })).toMatchObject({ goods: [{ itemId: 'new', from: 2, to: 0 }] });
  });

  it('a line that waits for stock now comes back when the parcel holds it, and goes on waiting when it does not', () => {
    const o = order({ lines: [line('a'), line('held', { status: 'WAITLISTED' }), line('new', { status: 'WAITLISTED' })] });
    const goods = [{ itemId: 'a', quantity: 3 }, { itemId: 'held', quantity: 2 }];
    expect(outcome(o, { undo: ['GOODS'] }, { ...heldAsOrdered(o), GOODS: goods })).toMatchObject({ goods: [{ itemId: 'held', from: 0, to: 2 }] });
  });

  it('refused when the order is what the parcel holds, and next to another change of the same part', () => {
    for (const p of PARTS) expect(outcome(sent, { undo: [p] }, heldAsOrdered(sent)), p).toMatchObject({ code: 'UNDO_NOT_NEEDED', part: p });
    expect(outcome(now, { undo: ['GOODS'], lines: [{ itemId: 'a', remove: true }] }, heldAsOrdered(sent))).toMatchObject({ code: 'PART_CHANGED_AND_UNDONE' });
    expect(outcome(now, { undo: ['GOODS'], shippingFee: vnd(1) }, heldAsOrdered(sent))).toMatchObject({ parts: ['MONEY'], undo: ['GOODS'] });
  });

  it('the ways back are the sets of parts that can go back at once, also where one part needs another one beside it', () => {
    const ways = (o: OrderContent, then: OrderContent, parts: readonly Part[] = PARTS) => waysBack(parts, o, heldAsOrdered(then)).map((p) => p.undoParts.join(' '));
    expect(ways(sent, sent)).toEqual([]);
    expect(ways(now, sent, ['ADDRESS', 'NOTES'])).toEqual(['ADDRESS', 'NOTES', 'ADDRESS NOTES']);
    expect(ways(now, sent)).toHaveLength(15);
    expect(ways(now, sent, [])).toEqual([]);
    // The old discount is too much for the one piece that is left.
    const [then, less] = [order({ lines: [line('a', { lineDiscount: vnd(150_000) })] }), order({ lines: [line('a', { quantity: 1 })] })];
    expect(outcome(less, { undo: ['MONEY'] }, heldAsOrdered(then))).toMatchObject({ code: 'LINE_DISCOUNT_TOO_LARGE' });
    expect(ways(less, then)).toEqual(['GOODS', 'GOODS MONEY']);
    expect(ways(less, then, ['MONEY'])).toEqual([]);
  });
});

describe('B-10 what the parcel holds of a part after changes', () => {
  const parcel = { resultId: 'row', adoptionId: null };
  const kept = { resultId: null, adoptionId: 'late waybill' };
  const change = (id: string, outcomes: AppliedChange['outcomes'], more: Partial<AppliedChange> = {}): AppliedChange => ({ id, parts: ['GOODS', 'MONEY'], undoParts: [], parcel, outcomes, ...more });
  const undone = (id: string) => change(id, {}, { parts: [], undoParts: ['GOODS'] });

  it.each([
    ['never changed: the order', [], 'ORDER'],
    ['changed, and nobody has said what the carrier did', [change('1', {})], 'UNKNOWN'],
    ['the answer of the carrier is not known', [change('1', { GOODS: 'UNKNOWN' })], 'UNKNOWN'],
    ['the carrier did it: the order', [change('1', { GOODS: 'SUCCEEDED' })], 'ORDER'],
    ['the carrier did not: what it was before', [change('1', { GOODS: 'FAILED' })], '1'],
    ['only the other part failed', [change('1', { GOODS: 'SUCCEEDED', MONEY: 'FAILED' })], 'ORDER'],
    ['a change of another part says nothing about this one', [change('1', { NOTES: 'FAILED' }, { parts: ['NOTES'] })], 'ORDER'],
    ['failed and undone: the order', [change('1', { GOODS: 'FAILED' }), undone('2')], 'ORDER'],
    ['failed twice: the second request kept what the first one had kept', [change('1', { GOODS: 'FAILED' }), change('2', { GOODS: 'FAILED' })], '2'],
    ['the last word counts', [change('1', { GOODS: 'FAILED' }), change('2', { GOODS: 'SUCCEEDED' })], 'ORDER'],
  ] as [string, AppliedChange[], string][])('%s', (_what, applied, expected) => {
    expect(basisOf('GOODS', applied, parcel)).toBe(expected);
  });

  it('a late waybill that was kept since holds what was there before the first change', () => {
    const applied = [change('0', { NOTES: 'FAILED' }, { parts: ['NOTES'] }), change('1', { GOODS: 'FAILED' }), change('2', { GOODS: 'FAILED' })];
    expect(basisOf('GOODS', applied, kept)).toBe('1');
    expect(basisOf('GOODS', [...applied, change('3', { GOODS: 'FAILED' }, { parcel: kept })], kept)).toBe('3');
    expect(basisOf('GOODS', [change('1', {}), change('2', {})], kept)).toBe('UNKNOWN');
    // The first of them that changed the part, not the undo before it.
    expect(basisOf('GOODS', [undone('0'), ...applied], kept)).toBe('1');
  });
});

describe('who may decide (X-1, Y-4, Z-3, W-4)', () => {
  const p = { operator: false, mayApprove: true, roles: [APPROVER_ROLE, 'shop_manager'], userId: 'approver', requestedBy: 'staff' };
  it.each([
    ['somebody with the role who is a manager', {}, null],
    ['somebody with the role who is an owner', { roles: ['shop_owner', APPROVER_ROLE] }, null],
    ['an operator, whatever else', { operator: true }, 'OPERATOR_NOT_ALLOWED'],
    ['who has the permission no more', { mayApprove: false }, 'APPROVER_ROLE_MISSING'],
    ['who has lost the role since the request began', { roles: ['shop_manager'] }, 'APPROVER_ROLE_MISSING'],
    ['an owner without the role', { mayApprove: false, roles: ['shop_owner'] }, 'APPROVER_ROLE_MISSING'],
    ['who is neither owner nor manager any more', { roles: [APPROVER_ROLE, 'shop_admin', 'order_staff'] }, 'APPROVER_NOT_ELIGIBLE'],
    ['who asked for it', { userId: 'staff' }, 'SEPARATION_OF_DUTIES'],
  ] as [string, Partial<typeof p>, string | null][])('%s', (_who, more, expected) => {
    expect(approverRefusal({ ...p, ...more })).toBe(expected);
  });
});
