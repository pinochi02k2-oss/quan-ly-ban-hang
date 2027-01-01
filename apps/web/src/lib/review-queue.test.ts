import { describe, expect, it } from 'vitest';
import { writeCall, type WriteName } from './change-form';
import { REVIEW_LIST_LABEL, reviewListQuery } from './reconciliation-lists';
import {
  closesInList,
  confirmedText,
  dismissBody,
  goodsBody,
  goodsDraft,
  goodsText,
  kindText,
  lacksText,
  lineByHand,
  linesOf,
  lineText,
  MISSING_LABEL,
  nextStep,
  noGoodsText,
  ORDER_REFUSAL_LABEL,
  orderToChange,
  outcomeText,
  REASON_LABEL,
  reasonsText,
  reviewErrorText,
  shortText,
  stillTyped,
  typedQuantity,
  warningsOf,
  wayText,
  type BuyerOrder,
  type GoodsChoice,
  type ReviewDetail,
  type WayNow,
} from './review-queue';

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const SHIRT: GoodsChoice = { variantId: 'shirt', liveCodes: ['A1', 'B8'], productName: 'Áo', sku: 'AO-D', attributes: { color: 'đen', size: 'M' }, price: '150000', stock: 5, allowed: true };
const HAT: GoodsChoice = { variantId: 'hat', liveCodes: ['C3'], productName: 'Mũ', sku: 'MU', attributes: {}, price: '90000', stock: 0, allowed: false };
const now = (way: WayNow['way'], orderId: string | null = null): WayNow => ({ way, orderId, waitsForStock: way !== 'NEW_ORDER' });
const comment = { rawText: 'A1', authorName: 'Lan', orderKey: '2026-12-31T03:00:00.000Z', editSeq: 2, edits: [], erased: false };
const page = (way: WayNow['way']): Pick<ReviewDetail, 'now' | 'goods' | 'comment'> => ({ now: now(way), goods: [SHIRT, HAT], comment });

describe('RVW-W1 what the screens about the comments that wait send', () => {
  it('goods: the variant, how many, and which text of the comment was read', () => {
    expect(goodsBody(page('INTO'), { variantId: 'shirt', quantity: ' 2 ', reason: 'không cần' })).toEqual({
      body: { action: 'CREATE_ITEM', variantId: 'shirt', quantity: 2, editSeq: 2 },
      goods: SHIRT,
      quantity: 2,
    });
  });

  it('one more order: also the reason, and only then', () => {
    const typed = { variantId: 'shirt', quantity: '1', reason: '  khách nhắn thêm ' };
    expect(goodsBody(page('NEW_ORDER'), typed)).toMatchObject({ body: { newOrder: true, note: 'khách nhắn thêm' } });
    expect(goodsBody(page('NEW_ORDER'), { ...typed, reason: ' ab ' })).toEqual({ problem: 'REASON' });
    for (const way of ['INTO', 'FIRST'] as const) expect(goodsBody(page(way), typed), way).not.toHaveProperty('body.newOrder');
  });

  it('nothing without goods that are allowed and a number of pieces', () => {
    for (const variantId of ['', 'hat', 'unknown']) expect(goodsBody(page('INTO'), { variantId, quantity: '1', reason: '' }), variantId).toEqual({ problem: 'GOODS' });
    for (const quantity of ['', '0', '-1', '1.5', '2 cái', '10000']) expect(goodsBody(page('INTO'), { variantId: 'shirt', quantity, reason: '' }), quantity).toEqual({ problem: 'QUANTITY' });
    expect(['1', ' 12', '9999'].map(typedQuantity)).toEqual([1, 12, 9999]);
  });

  it('the form opens with what LSC suggests, and empty where it suggests nothing', () => {
    expect(goodsDraft({ by: 'AI', variantId: 'shirt', quantity: 3 })).toEqual({ variantId: 'shirt', quantity: '3', reason: '' });
    expect(goodsDraft({ by: 'RULES', variantId: null, quantity: 2 })).toEqual({ variantId: '', quantity: '2', reason: '' });
    expect(goodsDraft({ by: 'RULES', variantId: 'shirt', quantity: null })).toEqual({ variantId: 'shirt', quantity: '', reason: '' });
    expect(goodsDraft(null)).toEqual({ variantId: '', quantity: '', reason: '' });
  });

  it('closing without goods: the text that was read, and a note if there is one', () => {
    expect(dismissBody(3)).toEqual({ action: 'DISMISS', note: null, editSeq: 3 });
    expect(dismissBody(0, '  khách chỉ cảm ơn ')).toEqual({ action: 'DISMISS', note: 'khách chỉ cảm ơn', editSeq: 0 });
  });

  it('a line by hand: any goods of the livestream; more than there is only for a draft, where the line waits', () => {
    expect(lineByHand('CONFIRMED', SHIRT, ' 5')).toEqual({ body: { variantId: 'shirt', quantity: 5 }, short: null });
    expect(lineByHand('DRAFT', SHIRT, '6')).toEqual({ body: { variantId: 'shirt', quantity: 6 }, short: expect.stringContaining('sẽ chờ hàng') as string });
    expect(lineByHand('CONFIRMED', SHIRT, '6')).toEqual({ body: null, short: expect.stringContaining('không đủ') as string });
    for (const nothing of [lineByHand('DRAFT', undefined, '1'), lineByHand('DRAFT', SHIRT, '0')]) expect(nothing).toEqual({ body: null, short: null });
  });

  it('what was typed stays until the order says something else there; then it is gone for good, and only there', () => {
    const typed = { quantity: { over: '2', text: '5' }, lineDiscount: { over: '0', text: '' } };
    expect(stillTyped(typed, { quantity: '2', lineDiscount: '0' }), 'the same object, so a page does not begin anew').toBe(typed);
    expect(stillTyped(typed, { quantity: '7', lineDiscount: '0' })).toEqual({ lineDiscount: { over: '0', text: '' } });
    expect(stillTyped({}, { quantity: '2' })).toEqual({});
  });

  it('each write goes to its route, with the header that this route wants', () => {
    const body = { quantity: 2 };
    const call = (name: WriteName, more: object = { key: KEY, version: 7 }) => writeCall(name, { id: ID, body, ...more });
    expect(call('resolve-review')).toEqual({ path: '/api/v1/review-queue/{id}/resolve', method: 'POST', id: ID, body, headers: { 'Idempotency-Key': KEY } });
    expect(call('next-version')).toEqual({ path: '/api/v1/livestreams/{id}/next-version', method: 'POST', id: ID, body, headers: {} });
    expect(call('add-line')).toEqual({ path: '/api/v1/orders/{id}/items', method: 'POST', id: ID, body, headers: { 'If-Match': '"7"' } });
    expect(call('set-line')).toEqual({ path: '/api/v1/order-items/{id}', method: 'PATCH', id: ID, body, headers: { 'If-Match': '"7"' } });
    expect(call('remove-line')).toEqual({ path: '/api/v1/order-items/{id}/remove', method: 'POST', id: ID, body, headers: { 'If-Match': '"7"' } });
    for (const name of ['add-line', 'set-line', 'remove-line'] as const) expect(call(name, { key: KEY }), `${name} without the version that was seen`).toBeNull();
    expect(call('resolve-review', { version: 7 }), 'a decision without a key').toBeNull();
  });
});

describe('RVW-W2 a word for everything that the API can say about a comment', () => {
  // The reasons of comment-parser.ts and comment-processor.ts.
  const REASONS = [
    ...['UNKNOWN_CODE', 'MULTIPLE_ITEMS', 'VARIANT_AMBIGUOUS', 'VARIANT_NOT_FOUND', 'QUANTITY_UNUSUAL', 'CANCEL_REQUEST', 'NO_SELLABLE_VARIANT'],
    ...['AI_INVALID_OUTPUT', 'AI_LOW_CONFIDENCE', 'AI_PROPOSAL_UNRESOLVED', 'LIVESTREAM_NOT_LIVE', 'EDITED_AFTER_ORDER'],
    ...['VARIANT_NOT_SELLABLE', 'INSUFFICIENT_STOCK', 'ORDER_NOT_DRAFT', 'REVIEW_AFTER_SUBMISSION'],
  ];
  const REFUSALS = [
    ...['REVIEW_ALREADY_CLOSED', 'COMMENT_CHANGED', 'REVIEW_NOT_ORDERABLE', 'REVIEW_VARIANT_NOT_ALLOWED', 'VARIANT_NOT_SELLABLE', 'INSUFFICIENT_STOCK', 'ORDER_NOT_DRAFT', 'REVIEW_AFTER_SUBMISSION', 'ORDER_TAKES_GOODS'],
    ...['CONTACT_DATA_IN_NOTE', 'CUSTOMER_ERASED'],
    ...['ORDER_CANCELLED', 'ORDER_LOCKED_AFTER_SUBMISSION', 'CHANGE_REQUEST_OPEN', 'VERSION_CONFLICT', 'ITEM_REMOVED', 'LINE_DISCOUNT_TOO_LARGE'],
    ...['NO_ORDERS_WAITING', 'VERSION_IN_THE_MAKING', 'LIVESTREAM_NOT_ENDED'],
    ...['UNAUTHENTICATED', 'FORBIDDEN', 'NOT_FOUND', 'VALIDATION_FAILED', 'IDEMPOTENCY_CONFLICT', 'IDEMPOTENCY_IN_PROGRESS', 'NETWORK', 'RATE_LIMITED'],
  ];

  it('why it waits', () => {
    expect(REASONS.filter((r) => !REASON_LABEL[r])).toEqual([]);
    expect(reasonsText(['UNKNOWN_CODE', 'SOMETHING_NEW'])).toBe('Không thấy mã hàng nào của phiên live này · SOMETHING_NEW');
  });

  it('why something is refused, in words of these screens where the others mean something else', () => {
    expect(REFUSALS.filter((c) => reviewErrorText(c, 409).includes(c))).toEqual([]);
    expect(reviewErrorText('INSUFFICIENT_STOCK', 409)).toBe('Kho không đủ hàng cho số lượng này.');
    expect(reviewErrorText('SOMETHING_NEW', 409)).toBe('Không thực hiện được (SOMETHING_NEW).');
    expect(reviewErrorText(undefined, 502)).toBe('Không thực hiện được (502).');
  });

  it('why an order takes nothing, what an order lacks, what became of a comment', () => {
    expect(['ORDER_NOT_DRAFT', 'REVIEW_AFTER_SUBMISSION'].filter((r) => !ORDER_REFUSAL_LABEL[r])).toEqual([]);
    expect(['ADDRESS', 'GOODS', 'STOCK', 'MONEY'].filter((m) => !MISSING_LABEL[m])).toEqual([]);
    const said = (['GOODS', 'AI_PROPOSAL', 'CLOSED', 'EDITED', 'ERASED'] as const).map((how) => outcomeText({ how, orderId: null, newOrder: false, note: null }));
    expect(new Set(said).size).toBe(5);
    expect(outcomeText({ how: 'GOODS', orderId: 'o', newOrder: true, note: 'x' })).toBe('Đã mở thêm một đơn');
  });
});

describe('RVW-W3 what the button does is said before it is pressed', () => {
  const line = (id: string, status = 'ACTIVE', ofThisComment = false) => ({ id, variantId: 'shirt', sku: 'AO-D', productName: 'Áo', quantity: 2, status, ofThisComment });
  const orders = [
    { id: 'second', no: 2, status: 'DRAFT', lines: [line('b')] },
    { id: 'first', no: 1, status: 'CONFIRMED', lines: [line('a')] },
  ];
  it('into which order, as the first order, as one more order, or not at all', () => {
    expect(wayText(now('INTO', 'second'), orders)).toEqual({ text: 'Hàng sẽ vào đơn thứ 2 của khách.', button: 'Cho hàng vào đơn' });
    expect(wayText(now('INTO', 'first'), orders).text, 'its version has to be approved again').toMatch(/^Hàng sẽ vào đơn thứ 1 của khách\. .*phải duyệt lại\.$/);
    expect(wayText(now('FIRST'), [])).toMatchObject({ button: 'Tạo đơn cho khách' });
    expect(wayText(now('NEW_ORDER'), orders)).toEqual({ text: expect.stringMatching(/kiện riêng.*chưa có phí giao/) as string, button: 'Mở thêm một đơn' });
    expect(wayText(now('BY_HAND', 'second'), orders)).toEqual({ text: expect.stringContaining('rồi đóng bình luận') as string, button: '' });
    expect([confirmedText('CONFIRMED'), confirmedText('DRAFT')]).toEqual([expect.stringContaining('phải duyệt lại'), null]);
  });

  it('a comment that was changed: which order has its line, and what can be done there', () => {
    const lineInFirst = (more: object = {}) => [orders[0]!, { ...orders[1]!, lines: [line('a', 'ACTIVE', true)], ...more }];
    const text = (n: WayNow, those: typeof orders) => wayText(n, those).text;
    expect(text(now('BY_HAND', 'first'), lineInFirst())).toBe('Bình luận này đã có dòng hàng trong đơn thứ 1. Sửa đơn đó theo ý khách, rồi đóng bình luận.');
    expect(text(now('BY_HAND', 'second'), lineInFirst()), 'the carrier has the first').toMatch(/^Dòng hàng cũ .* trong đơn thứ 1, .*thêm vào đơn thứ 2\. .*mở trang của đơn thứ 1\. Xong thì đóng bình luận\.$/);
    expect(text(now('NEW_ORDER'), lineInFirst())).toMatch(/kiện riêng.*Dòng hàng cũ .* trong đơn thứ 1, nên ở đây chỉ nhập phần khách lấy thêm\./);
    expect(text(now('NEW_ORDER'), orders)).not.toContain('Dòng hàng cũ');
    for (const gone of [{ status: 'CANCELLED' }, { lines: [line('a', 'REMOVED', true)] }]) {
      expect(text(now('BY_HAND', 'second'), lineInFirst(gone)), JSON.stringify(gone)).toBe('Sửa hàng trong đơn thứ 2 theo ý khách, rồi đóng bình luận.');
      expect(text(now('NEW_ORDER'), lineInFirst(gone)), JSON.stringify(gone)).not.toContain('Dòng hàng cũ');
    }
  });

  it('no goods to choose: others go by hand into an order that takes them', () => {
    expect(noGoodsText(now('INTO', 'first'))).toContain('thêm bằng tay vào đơn ở trên');
    for (const way of ['FIRST', 'NEW_ORDER'] as const) expect(noGoodsText(now(way)), way).toMatch(/ngừng bán\. Báo cho khách, rồi đóng bình luận\.$/);
  });

  it('goods with their codes, kind, price and stock', () => {
    expect(goodsText(SHIRT)).toBe('A1, B8 · Áo (đen, M) · 150.000 ₫ · còn 5');
    expect(goodsText(HAT)).toBe('C3 · Mũ · 90.000 ₫ · hết hàng');
    expect(goodsText({ ...HAT, liveCodes: [] }), 'not in the livestream').toBe('MU · Mũ · 90.000 ₫ · hết hàng');
    expect(kindText({ color: 'đen', size: '', other: 'M' })).toBe('đen, M');
  });

  it('a short stock: the line waits, or it is not possible', () => {
    expect(shortText(5, 5, true)).toBeNull();
    expect(shortText(5, 6, true)).toBe('Kho chỉ còn 5. Dòng này sẽ chờ hàng, và cả đơn chờ theo.');
    expect(shortText(0, 1, false)).toBe('Kho đã hết hàng này, không đủ cho số lượng này.');
  });

  it('the lines of an order: what it still has, what waits, and which one came from this comment', () => {
    const lines = [line('a'), line('b', 'WAITLISTED', true), line('c', 'REMOVED')];
    expect(linesOf({ lines }).map(lineText)).toEqual(['Áo (AO-D) × 2', 'Áo (AO-D) × 2 · Chờ hàng · dòng của bình luận này']);
  });
});

describe('RVW-W4 what a person should notice first', () => {
  const got = (refusal: string | null = null): BuyerOrder => ({ id: 'got', no: 1, status: 'DRAFT', version: 1, createdAt: '', refusal, warnings: [], blocksSubmission: false, lines: [] });
  const said = (p: Partial<ReviewDetail['reading']>, more: Partial<Pick<ReviewDetail, 'kind' | 'status' | 'outcome' | 'orders'>> = {}) =>
    warningsOf({ kind: 'COMMENT_PARSE', status: 'OPEN', outcome: null, orders: [got()], reading: { liveCodes: ['A1'], cancels: false, asks: false, ...p }, ...more });
  const SEVERAL = { liveCodes: ['A1', 'C3'] };
  const done = (how: 'GOODS' | 'AI_PROPOSAL' | 'CLOSED' | 'EDITED') => {
    const goods = how === 'GOODS' || how === 'AI_PROPOSAL';
    return { status: goods ? 'RESOLVED' : 'DISMISSED', outcome: { how, orderId: goods ? 'got' : null, newOrder: false, note: null } } as const;
  };

  it('a possible cancellation, a question, several goods, a changed text', () => {
    expect(said({})).toEqual([]);
    expect(said({ cancels: true })).toEqual([expect.stringContaining('muốn bớt, đổi hoặc huỷ')]);
    expect(said({ asks: true })).toEqual([expect.stringContaining('đang hỏi')]);
    expect(said(SEVERAL)).toEqual([expect.stringContaining('nhiều mã: A1, C3.')]);
    expect(said({}, { kind: 'COMMENT_EDITED' })).toEqual([expect.stringContaining('Hệ thống không tự sửa đơn')]);
    expect(said({ ...SEVERAL, cancels: true, asks: true }, { kind: 'COMMENT_EDITED' })).toHaveLength(4);
  });

  it('after goods went into an order only to look for the others, as long as it takes goods; after a closing nothing', () => {
    for (const how of ['GOODS', 'AI_PROPOSAL'] as const) {
      expect(said({ ...SEVERAL, cancels: true, asks: true }, done(how)), how).toEqual([expect.stringContaining('còn thiếu thì thêm bằng tay')]);
      expect(said(SEVERAL, { ...done(how), orders: [got('REVIEW_AFTER_SUBMISSION')] }), `${how}, and it was sent`).toEqual([]);
      expect(said({}, done(how)), `${how}, one code`).toEqual([]);
    }
    for (const how of ['CLOSED', 'EDITED'] as const) expect(said({ ...SEVERAL, cancels: true }, { kind: 'COMMENT_EDITED', ...done(how) }), how).toEqual([]);
  });

  it('which order is to be changed by hand now: that of an edited comment, and the one that lacks the other goods', () => {
    const reading = (...liveCodes: string[]) => ({ liveCodes, cancels: false, asks: false });
    const orders = [got()];
    expect(orderToChange({ now: now('BY_HAND', 'edited'), outcome: null, reading: reading('A1'), orders })).toBe('edited');
    for (const how of ['GOODS', 'AI_PROPOSAL'] as const) {
      const { outcome } = done(how);
      expect(orderToChange({ now: null, outcome, reading: reading('A1', 'C3'), orders }), how).toBe('got');
      expect(orderToChange({ now: null, outcome, reading: reading('A1'), orders }), how).toBeNull();
      expect(orderToChange({ now: null, outcome, reading: reading('A1', 'C3'), orders: [got('ORDER_NOT_DRAFT')] }), how).toBeNull();
    }
    expect(orderToChange({ now: null, outcome: done('CLOSED').outcome, reading: reading('A1', 'C3'), orders })).toBeNull();
    for (const way of ['INTO', 'FIRST', 'NEW_ORDER'] as const) expect(orderToChange({ now: now(way, 'got'), outcome: null, reading: reading('A1', 'C3'), orders }), way).toBeNull();
  });

  it('what an order lacks, as long as it can be changed', () => {
    const lacks = { refusal: null, warnings: ['ADDRESS_MISSING', 'STOCK_SHORTAGE'], blocksSubmission: true };
    expect(lacksText(lacks)).toBe('Thiếu địa chỉ · Có món chờ hàng · Đang bị chặn gửi hãng vì thanh toán');
    expect(lacksText({ ...lacks, warnings: [] })).toBe('Đang bị chặn gửi hãng vì thanh toán');
    expect([lacksText({ ...lacks, refusal: 'ORDER_NOT_DRAFT' }), lacksText({ refusal: null, warnings: [], blocksSubmission: false })]).toEqual([null, null]);
  });

  it('a comment is closed in the list only when nobody has to look at the order first', () => {
    expect(closesInList({ kind: 'COMMENT_PARSE', cancels: false })).toBe(true);
    for (const r of [{ kind: 'COMMENT_PARSE', cancels: true }, { kind: 'COMMENT_EDITED', cancels: false }] as const) expect(closesInList(r), r.kind).toBe(false);
  });
});

describe('RVW-W5 the lists', () => {
  it('open comments by default; an unknown list or a strange cursor never reaches the API', () => {
    expect(reviewListQuery({}).toString()).toBe('status=OPEN');
    for (const status of Object.keys(REVIEW_LIST_LABEL)) expect(reviewListQuery({ status, cursor: 'abc_-1' }).toString()).toBe(`status=${status}&cursor=abc_-1`);
    for (const status of ['open', 'toString', ['OPEN', 'RESOLVED']]) expect(reviewListQuery({ status, cursor: 'a b' }).toString()).toBe('status=OPEN');
  });

  it('who can do what about orders that wait for a version', () => {
    const waiting = (count: number, inTheMaking = false) => ({ livestream: { id: 'l', title: 't', endedAt: '' }, inTheMaking, ready: { count, orderIds: [] }, unfinished: { count: 1, orders: [] } });
    expect([nextStep(waiting(1), true), nextStep(waiting(1), false)]).toEqual(['PRESS', 'ASK']);
    expect([nextStep(waiting(0), true), nextStep(waiting(0), false)], 'nothing that could be sent').toEqual([null, null]);
    expect([nextStep(waiting(1, true), true), nextStep(waiting(0, true), false)]).toEqual(['MAKING', 'MAKING']);
  });
});
