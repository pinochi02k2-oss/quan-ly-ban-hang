import { describe, expect, it } from 'vitest';
import { cancellationChoices, CHANGE_CHOICES, changeBody, draftOf, needsCod, offerOf, sameAddress, shownParts, typedVnd, writeCall, type ChangeDraft } from './change-form';
import { PARTS, type OrderContent, type Part } from './order-changes';

const SHIRT = '11111111-1111-4111-8111-111111111111';
const HAT = '22222222-2222-4222-8222-222222222222';
const GONE = '33333333-3333-4333-8333-333333333333';
const ORDER: OrderContent = {
  version: 7,
  customerId: 'c',
  shipTo: { addressId: 'a', recipientName: 'Lan', phone: '+84912345678', provinceCode: '01', districtCode: null, wardCode: '00004', line: '5 Hàng Bài' },
  notes: 'Gọi trước khi giao',
  shippingFee: '30000',
  orderDiscount: '10000',
  items: [
    { id: SHIRT, sku: 'AO', productName: 'Áo', quantity: 3, unitPrice: '500000', lineDiscount: '20000', status: 'ACTIVE' },
    { id: HAT, sku: 'MU', productName: 'Mũ', quantity: 1, unitPrice: '100000', lineDiscount: '0', status: 'ACTIVE' },
    { id: GONE, sku: 'DEP', productName: 'Dép', quantity: 2, unitPrice: '50000', lineDiscount: '0', status: 'REMOVED' },
  ],
};
const typed = (change: Partial<ChangeDraft>): ChangeDraft => ({ ...draftOf(ORDER), reason: ' khách nhắn xin đổi ', ...change });
const line = (id: string, change: Partial<ChangeDraft['lines'][string]>) => ({ lines: { ...draftOf(ORDER).lines, [id]: { ...draftOf(ORDER).lines[id]!, ...change } } });
const BASE = { orderVersion: 7, reason: 'khách nhắn xin đổi', lines: [], undo: [] };
/** What a form offers: the parts that can be changed, those that can go back, and the other addresses of the buyer. */
const offering = (fields: readonly Part[], undo: readonly Part[], addressIds: string[] | null = ['b']) =>
  offerOf(PARTS.map((part) => ({ part, obstacle: fields.includes(part) ? null : { code: 'CHANGE_NOT_POSSIBLE', details: {} }, undoOf: undo.includes(part) ? 'r' : null })), addressIds);
const asked = (d: ChangeDraft, offer = offering(PARTS, PARTS)) => changeBody(ORDER, d, offer);

describe('what the forms about changing and cancelling an order send (11.E, step E4)', () => {
  it('CHG-W1 only what differs from the order is asked for, with the version that the person saw', () => {
    expect(asked(typed({ addressId: 'b' }))).toEqual({ parts: ['ADDRESS'], body: { ...BASE, address: { addressId: 'b' } } });
    expect(asked(typed({ notes: ' Giao buổi tối ' }))).toEqual({ parts: ['NOTES'], body: { ...BASE, notes: 'Giao buổi tối' } });
    expect(asked(typed({ notes: '  ' }))).toEqual({ parts: ['NOTES'], body: { ...BASE, notes: null } });
    expect(asked(typed({ shippingFee: '0', orderDiscount: '15.000 ₫' }))).toEqual({ parts: ['MONEY'], body: { ...BASE, shippingFee: '0', orderDiscount: '15000' } });
    expect(asked(typed(line(SHIRT, { quantity: '2' })))).toEqual({ parts: ['GOODS'], body: { ...BASE, lines: [{ itemId: SHIRT, quantity: 2 }] } });
    expect(asked(typed(line(SHIRT, { quantity: '2', lineDiscount: '0' })))).toEqual({ parts: ['GOODS', 'MONEY'], body: { ...BASE, lines: [{ itemId: SHIRT, quantity: 2, lineDiscount: '0' }] } });
    // A line that is taken out has no other change, and one that was taken out before is not in the form.
    expect(asked(typed(line(HAT, { remove: true, quantity: '5', lineDiscount: '1' })))).toEqual({ parts: ['GOODS'], body: { ...BASE, lines: [{ itemId: HAT, remove: true }] } });
    expect(Object.keys(draftOf(ORDER).lines)).toEqual([SHIRT, HAT]);
  });

  it('CHG-W2 a part that goes back to what the parcel holds has no other change', () => {
    const all = typed({ undo: ['ADDRESS', 'NOTES', 'GOODS', 'MONEY'], addressId: 'b', notes: 'x', shippingFee: 'x', ...line(SHIRT, { quantity: '', lineDiscount: 'x' }), noPickup: true });
    expect(asked(all)).toEqual({ parts: all.undo, body: { ...BASE, undo: all.undo } });
    expect(asked(typed({ undo: ['GOODS'], ...line(SHIRT, { quantity: '1', lineDiscount: '0' }) }))).toEqual({ parts: ['GOODS', 'MONEY'], body: { ...BASE, undo: ['GOODS'], lines: [{ itemId: SHIRT, lineDiscount: '0' }] } });
    expect(asked(typed({ undo: ['GOODS'], ...line(HAT, { remove: true }) }))).toEqual({ parts: ['GOODS'], body: { ...BASE, undo: ['GOODS'] } });
  });

  it('CHG-W3 the statement that nothing was picked up goes only with less of a product', () => {
    expect(asked(typed({ ...line(SHIRT, { quantity: '1' }), noPickup: true }))).toMatchObject({ body: { noPickupOnPortal: true } });
    for (const other of [typed({ notes: 'x', noPickup: true }), typed(line(SHIRT, { quantity: '1' }))]) expect(asked(other)).not.toHaveProperty('body.noPickupOnPortal');
  });

  it('CHG-W4 a form that says nothing, or nothing that can be read, is not sent', () => {
    expect(asked(typed({}))).toEqual({ problem: 'NOTHING' });
    expect(asked(typed({ notes: 'x', reason: ' a ' }))).toEqual({ problem: 'REASON' });
    for (const amount of ['', '-1', '1.5', '1,5', '20k', '9'.repeat(16)]) expect([amount, asked(typed({ shippingFee: amount }))]).toEqual([amount, { problem: 'AMOUNT' }]);
    expect(asked(typed(line(HAT, { lineDiscount: 'x' })))).toEqual({ problem: 'AMOUNT' });
    for (const quantity of ['', '0', '-1', '1.5', '1e3', '100000']) expect([quantity, asked(typed(line(SHIRT, { quantity })))]).toEqual([quantity, { problem: 'QUANTITY' }]);
  });

  it('CHG-W15 a new address that is typed and not saved holds the form up, for as long as the form asks for an address', () => {
    const adding = typed({ adding: true, addressId: 'b', notes: 'x' });
    expect(asked(adding)).toEqual({ problem: 'NEW_ADDRESS' });
    const without = { parts: ['NOTES'], body: { ...BASE, notes: 'x' } };
    for (const offer of [offering(['NOTES'], []), offering(PARTS, [], null)]) expect(asked(adding, offer)).toEqual(without);
    expect(asked({ ...adding, undo: ['ADDRESS'] })).toMatchObject({ parts: ['ADDRESS', 'NOTES'] });
    expect(asked({ ...adding, adding: false })).toMatchObject({ body: { address: { addressId: 'b' }, notes: 'x' } });
  });

  it('CHG-W16 what the form does not show any more after a refresh is not sent', () => {
    const all = typed({ addressId: 'b', notes: 'x', shippingFee: '0', ...line(SHIRT, { quantity: '1', lineDiscount: '0' }) });
    const parts = (d: ChangeDraft, offer: ReturnType<typeof offering>) => {
      const a = asked(d, offer);
      return 'parts' in a ? a.parts : a.problem;
    };
    // An address that is not in the list, a part that the parcel does not allow now, and one that cannot go back now.
    expect(parts(all, offering(PARTS, [], ['c']))).toEqual(['NOTES', 'MONEY', 'GOODS']);
    for (const part of PARTS) expect(parts(all, offering([part], [])), part).toEqual([part]);
    expect(asked(all, offering(['MONEY'], []))).toEqual({ parts: ['MONEY'], body: { ...BASE, shippingFee: '0', lines: [{ itemId: SHIRT, lineDiscount: '0' }] } });
    expect(asked(typed({ ...line(HAT, { remove: true, lineDiscount: '5' }) }), offering(['MONEY'], []))).toEqual({ parts: ['MONEY'], body: { ...BASE, lines: [{ itemId: HAT, lineDiscount: '5' }] } });
    expect(parts(all, offering([], []))).toBe('NOTHING');
    expect(asked(typed({ undo: ['NOTES', 'GOODS'], notes: 'x' }), offering(PARTS, ['GOODS']))).toEqual({ parts: ['GOODS', 'NOTES'], body: { ...BASE, undo: ['GOODS'], notes: 'x' } });
    expect(shownParts(typed({ undo: ['NOTES', 'GOODS'] }), offering(['ADDRESS', 'NOTES', 'GOODS'], ['GOODS', 'MONEY']))).toEqual({ back: ['GOODS'], open: ['ADDRESS', 'NOTES'] });
    // A parcel that was delivered: nothing can be changed, and something can still go back.
    expect(shownParts(typed({ undo: ['NOTES'] }), offering([], ['NOTES']))).toEqual({ back: ['NOTES'], open: [] });
  });

  it('CHG-W5 an amount is read as people type it and stays a text', () => {
    const read: [string, string | null][] = [['1370000', '1370000'], ['1.370.000', '1370000'], ['1.370.000 ₫', '1370000'], [' 20000đ', '20000'], ['000', '0'], ['007', '7'], ['30.5', null], ['1.37.000', null], ['.000', null], ['1 370 000', '1370000'], ['999999999999999', '999999999999999']];
    expect(read.map(([text]) => [text, typedVnd(text)])).toEqual(read);
  });

  it('CHG-W6 an address of the buyer is the one of the order when it says the same, whatever its id', () => {
    const { addressId: _id, ...same } = ORDER.shipTo!;
    expect(sameAddress(ORDER.shipTo, same)).toBe(true);
    for (const change of [{ line: '6 Hàng Bài' }, { phone: '+84987654321' }, { recipientName: 'Mai' }, { wardCode: '00008' }]) expect(sameAddress(ORDER.shipTo, { ...same, ...change })).toBe(false);
    expect(sameAddress(null, same)).toBe(false);
  });

  it('CHG-W7 what can come of a cancellation depends on what it waits for', () => {
    const keys = (waitsFor: string | null, tracked: boolean) => cancellationChoices(waitsFor, tracked).map((c) => c.key);
    expect(keys('PORTAL', true)).toEqual(['CANCELLED', 'UNKNOWN', 'REFUSED', 'NOT_SUPPORTED', 'AFTER_PICKUP', 'NOT_CARRIED_OUT']);
    expect(keys('CARRIER', false)).toEqual(['CANCELLED', 'RETURNED', 'UNKNOWN', 'REFUSED', 'NOT_SUPPORTED', 'AFTER_PICKUP', 'NOT_CARRIED_OUT']);
    for (const ended of ['HOLD', 'REFUND']) expect(keys(ended, true)).toEqual(['MONEY_KEPT', 'NOT_CARRIED_OUT']);
    for (const none of ['DECISION', null]) expect(keys(none, true)).toEqual([]);
    // The API wants a file for exactly these, and a COD for goods and money that were changed.
    expect(cancellationChoices('PORTAL', false).filter((c) => c.file).map((c) => c.key)).toEqual(['CANCELLED', 'RETURNED', 'AFTER_PICKUP']);
    expect(CHANGE_CHOICES.some((c) => c.file)).toBe(false);
    expect(CHANGE_CHOICES.flatMap((c) => (['ADDRESS', 'NOTES', 'GOODS', 'MONEY'] as const).filter((part) => needsCod(part, c)).map((part) => `${part} ${c.key}`))).toEqual(['GOODS DONE', 'MONEY DONE']);
  });

  it('CHG-W8 a write goes to one of nine routes of the API, with the header that it needs; anything else is not sent', () => {
    const [id, key] = [SHIRT, HAT];
    const sent = { id, key, version: 7, body: { reason: 'x' } };
    const call = (name: string, change: object = {}) => writeCall(name, { ...sent, ...change });
    expect(call('ask-change')).toEqual({ path: '/api/v1/orders/{id}/change-requests', method: 'POST', id, body: sent.body, headers: { 'Idempotency-Key': key } });
    expect(call('cancel-order')).toEqual({ path: '/api/v1/orders/{id}/cancel', method: 'POST', id, body: sent.body, headers: { 'If-Match': '"7"' } });
    expect(call('withdraw')).toEqual({ path: '/api/v1/order-change-requests/{id}/withdraw', method: 'POST', id, body: sent.body, headers: {} });
    const names = ['cancel-order', 'ask-change', 'ask-cancellation', 'decide', 'withdraw', 'change-outcome', 'cancellation-outcome', 'finish', 'new-address'];
    expect(new Set(names.map((n) => call(n)?.path)).size).toBe(9);
    // Those that make something or end something are safe to repeat.
    expect(names.filter((n) => call(n, { key: undefined }) === null)).toEqual(['ask-change', 'ask-cancellation', 'decide', 'cancellation-outcome']);

    for (const name of ['', 'toString', 'constructor', 'confirm']) expect(call(name)).toBeNull();
    for (const bad of [null, 'x', [], {}, { ...sent, id: '../me' }, { ...sent, id: undefined }, { ...sent, body: null }, { ...sent, body: [] }, { ...sent, key: 'x' }]) expect(writeCall('decide', bad), JSON.stringify(bad)).toBeNull();
    for (const version of [undefined, 0, -1, 1.5, '7', '1"\r\nX: 1']) expect(call('cancel-order', { version })).toBeNull();
    const file = { contentType: 'image/png', base64: 'iVBORw0K' };
    expect(call('cancellation-outcome', { body: { evidence: file } })).not.toBeNull();
    for (const evidence of ['x', { ...file, contentType: 'text/html' }, { ...file, base64: 'not base64' }]) expect(call('cancellation-outcome', { body: { evidence } })).toBeNull();
  });
});
