import { NextRequest } from 'next/server';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { BuyerOrder, GoodsChoice, ListedReview, ReviewDetail, WaitingLivestream } from '../../../lib/review-queue';
import { POST } from '../../bff/order-changes/[action]/route';
import BatchesPage from '../batches/page';
import { AskFirst } from './ask-first';
import { DismissButton } from './dismiss-button';
import { DismissForm } from './item/dismiss-form';
import { GoodsForm } from './item/goods-form';
import { OrderLines } from './item/order-lines';
import ReviewItemPage from './item/page';
import { ReviewView } from './item/review-view';
import { NextVersionButton } from './next-version-button';
import ReviewQueuePage from './page';
import { WaitingOrders } from './waiting-orders';

/** What the API answers to these pages, by the path without the query, what it was asked, and what the forms sent. */
const { answers, asked, sent } = vi.hoisted(() => ({ answers: new Map<string, { status: number; body: unknown }>(), asked: [] as [path: string, init?: object][], sent: [] as unknown[] }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('../../../lib/session', () => ({
  api: (...call: [path: string, init?: object]) => {
    asked.push(call);
    return Promise.resolve(answers.get(call[0].split('?')[0]!) ?? { status: 404, body: {} });
  },
}));
vi.mock('../change-requests/use-write', async (original) => ({
  ...(await original<object>()),
  useWrite: (name: string, id: string) => ({ busy: false, note: null, send: (body: object, { version }: { version?: number }) => Promise.resolve(sent.push([name, id, body, version])) }),
}));

const AT = '2026-12-31T03:00:00.000Z';
const goods = (variantId: string, more: Partial<GoodsChoice> = {}): GoodsChoice => ({ variantId, liveCodes: [variantId.toUpperCase()], productName: `Hàng ${variantId}`, sku: variantId, attributes: {}, price: '100000', stock: 5, allowed: true, ...more });
const order = (no: number, more: Partial<BuyerOrder> = {}): BuyerOrder => ({
  id: `order-${no}`,
  no,
  status: 'DRAFT',
  version: 3,
  createdAt: AT,
  refusal: null,
  warnings: [],
  blocksSubmission: false,
  lines: [{ id: `line-${no}`, variantId: 'a1', sku: `sku-${no}`, productName: 'Áo', quantity: 2, status: 'ACTIVE', ofThisComment: false }],
  ...more,
});
const review = (more: Partial<ReviewDetail> = {}): ReviewDetail => ({
  id: 'item',
  kind: 'COMMENT_PARSE',
  status: 'OPEN',
  reasons: ['UNKNOWN_CODE'],
  createdAt: AT,
  resolvedAt: null,
  resolvedBy: null,
  outcome: null,
  livestream: { id: 'live', title: 'Live tối nay', status: 'ENDED' },
  comment: { rawText: 'chốt <b>A1</b>', authorName: 'Lan', orderKey: AT, editSeq: 0, edits: [], erased: false },
  reading: { liveCodes: [], cancels: false, asks: false },
  suggestion: null,
  now: { way: 'FIRST', orderId: null, waitsForStock: true },
  orders: [],
  goods: [goods('a1'), goods('c3', { allowed: false })],
  ...more,
});
const shown = (more: Partial<ReviewDetail>, nextId: string | null = null) => renderToStaticMarkup(createElement(ReviewView, { review: review(more), by: 'bạn', nextId }));
const ids = (html: string) => [...html.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]);
const formOf = (html: string, id: string) => new RegExp(`<form[^>]*data-testid="${id}".*?</form>`).exec(html)?.[0] ?? '';

type Made = ReactElement<{ children?: ReactNode; onSubmit?: (e: object) => void; onYes?: () => void }>;
const within = (node: ReactNode): Made[] => Children.toArray(node).flatMap((n) => (isValidElement(n) ? [n as Made, ...within((n as Made).props.children)] : []));
/** The elements that a component makes of these properties. */
function madeBy<P>(component: (props: P) => ReactNode, props: P): Made[] {
  let made: ReactNode;
  renderToStaticMarkup(createElement(() => (made = component(props))));
  return within(made);
}
/** What one of its forms sends, or the button that asks first. */
function sends<P>(component: (props: P) => ReactNode, props: P): unknown[] {
  sent.length = 0;
  for (const { props: p } of madeBy(component, props)) {
    p.onSubmit?.({ preventDefault: () => undefined });
    p.onYes?.();
  }
  return [...sent];
}

describe('RVW-W3 the page of one comment', () => {
  it('the first order of a buyer: only allowed goods, nothing filled in, and nothing can be sent yet', () => {
    const html = shown({});
    expect(html, 'the words of a buyer are text, never markup').toContain('chốt &lt;b&gt;A1&lt;/b&gt;');
    expect(ids(html)).toEqual(['review-comment', 'review-text', 'review-state', 'goods-form', 'goods-way', 'form-problem', 'dismiss-form']);
    const form = formOf(html, 'goods-form');
    expect(form).toContain('A1 · Hàng a1');
    expect(form).not.toContain('Hàng c3');
    expect(form).toContain('<option value="" selected="">Chọn hàng</option>');
    expect(form).toMatch(/<button type="submit" disabled="">Tạo đơn cho khách/);
    expect(form).not.toContain('goods-reason');
    expect(html, 'the next one comes after the decision').not.toMatch(/tiếp theo|Không còn bình luận/);
  });

  it('what is filled in can be sent at once; a guess of the AI says that it is one', () => {
    const form = (suggestion: ReviewDetail['suggestion']) => formOf(shown({ suggestion }), 'goods-form');
    const rules = form({ by: 'RULES', variantId: 'a1', quantity: 2 });
    expect(rules).toContain('<option value="a1" selected="">');
    expect(rules).toMatch(/<button type="submit">Tạo đơn cho khách/);
    expect(rules).not.toContain('AI đoán');
    expect(form({ by: 'AI', variantId: 'a1', quantity: 2 })).toContain('AI đoán');
    expect(form({ by: 'AI', variantId: 'a1', quantity: null })).toContain('Nhập số lượng');
  });

  it('no goods can come out of it: no form, and what to do instead', () => {
    const html = shown({ goods: [goods('c3', { allowed: false })] });
    expect(ids(html)).toEqual(['review-comment', 'review-text', 'review-state', 'no-goods', 'dismiss-form']);
    expect(html).toContain('có thể đã ngừng bán');
  });

  it('one more order asks for a reason; the orders that a carrier has can only be opened', () => {
    const html = shown({
      now: { way: 'NEW_ORDER', orderId: null, waitsForStock: false },
      suggestion: { by: 'RULES', variantId: 'a1', quantity: 6 },
      orders: [order(2, { status: 'CANCELLED', refusal: 'ORDER_NOT_DRAFT', warnings: ['ADDRESS_MISSING'], blocksSubmission: true }), order(1, { status: 'CONFIRMED', refusal: 'REVIEW_AFTER_SUBMISSION' })],
    });
    expect(formOf(html, 'goods-form')).toContain('id="goods-reason"');
    expect(formOf(html, 'goods-form')).toContain('Cần lý do mở thêm đơn');
    expect(ids(html).filter((i) => /^(line|add-line)-/.test(i!))).toEqual([]);
    expect(html).toContain('Đơn đã huỷ');
    expect(html).toMatch(/href="\/app\/orders\/order-1">Đơn thứ 1.*Áo \(sku-1\) × 2.*mở trang của đơn/);
    expect(html, 'what a cancelled order lacks is of no interest').not.toMatch(/Thiếu địa chỉ|bị chặn/);
  });

  it('the forms for the lines stay closed while there is something else to do', () => {
    const several = { liveCodes: ['A1', 'C3'], cancels: false, asks: false };
    const into = shown({ now: { way: 'INTO', orderId: 'order-1', waitsForStock: true }, orders: [order(1)], reading: several });
    expect(into).toContain('<details><summary>');
    const goodsIn = { status: 'RESOLVED', now: null, outcome: { how: 'GOODS', orderId: 'order-2', newOrder: false, note: null }, orders: [order(2), order(1)], reading: several } as const;
    const after = shown({ ...goodsIn, orders: [...goodsIn.orders] });
    expect(after, 'the order that got one of the goods').toMatch(/data-testid="buyer-order-2".*<details open="">.*data-testid="buyer-order-1".*<details><summary>/);
    expect(after).toContain('thêm bằng tay');
  });

  it('more than there is: a draft waits for the stock, anything else is not sent', () => {
    const short = (waitsForStock: boolean) => formOf(shown({ now: { way: 'INTO', orderId: 'order-1', waitsForStock }, orders: [order(1)], suggestion: { by: 'RULES', variantId: 'a1', quantity: 6 } }), 'goods-form');
    expect(short(true)).toMatch(/Dòng này sẽ chờ hàng.*<button type="submit">/);
    expect(short(false)).toMatch(/không đủ cho số lượng này.*<button type="submit" disabled="">/);
  });

  it('an order that no carrier has can be changed here; removed lines are left out', () => {
    const lines: BuyerOrder['lines'] = [
      { ...order(1).lines[0]!, ofThisComment: true },
      { ...order(1).lines[0]!, id: 'waits', sku: 'waits', status: 'WAITLISTED' },
      { ...order(1).lines[0]!, id: 'gone', sku: 'gone', status: 'REMOVED' },
    ];
    const html = shown({ kind: 'COMMENT_EDITED', now: { way: 'BY_HAND', orderId: 'order-1', waitsForStock: true }, orders: [order(1, { status: 'CONFIRMED', warnings: ['STOCK_SHORTAGE'], blocksSubmission: true, lines })] });
    expect(ids(html).filter((i) => /line-/.test(i!))).toEqual(['line-sku-1', 'line-waits', 'add-line-1']);
    expect(html).not.toContain('gone');
    expect(formOf(html, 'line-sku-1')).toContain('dòng của bình luận này');
    expect(formOf(html, 'line-waits')).toContain('Chờ hàng');
    expect(formOf(html, 'add-line-1'), 'all goods of the livestream, by hand').toContain('Hàng c3');
    expect(formOf(html, 'line-sku-1'), 'the quantity is as it was').toMatch(/disabled="">Đổi số lượng/);
    expect(formOf(html, 'add-line-1'), 'nothing is chosen').toMatch(/disabled="">Thêm vào đơn/);
    expect(html).toMatch(/Thiếu tồn kho.*Đang bị chặn gửi hãng vì thanh toán.*<details open="">.*phải duyệt lại/);
    // A changed comment gives no goods by itself: change the order, then close the comment.
    expect(ids(html)).not.toContain('goods-form');
    expect(ids(html)).toContain('dismiss-form');
    expect(html).toContain('rồi đóng bình luận');
    expect(html).toContain('Hệ thống không tự sửa đơn');
    expect(formOf(html, 'dismiss-form')).toContain('Đóng khi đơn đã đúng ý khách');
  });

  it('what it said before a change, the oldest first', () => {
    const edits = [{ previousText: 'A1', editedAt: AT }, { previousText: 'A1 size M', editedAt: AT }];
    expect(shown({ comment: { ...review().comment, edits } })).toMatch(/“A1”.*“A1 size M”/);
  });

  it('after the decision: who got the goods, what that order lacks, the next comment; no form for a decision', () => {
    const outcome = { how: 'GOODS', orderId: 'order-2', newOrder: true, note: 'khách nhắn thêm' } as const;
    const closed = { status: 'RESOLVED', outcome, now: null, resolvedAt: AT, resolvedBy: 'me', orders: [order(2, { warnings: ['ADDRESS_MISSING'] })] } as const;
    const html = shown({ ...closed, orders: [...closed.orders] }, 'the-next');
    expect(html).toMatch(/Đã mở thêm một đơn · .*, bạn xử lý.*Ghi chú: khách nhắn thêm/);
    expect(html).toMatch(/href="\/app\/orders\/order-2"[^>]*>Mở đơn đã nhận hàng.*Đơn này chưa gửi được: Thiếu địa chỉ/);
    expect(html).toContain('href="/app/review-queue/item?id=the-next"');
    expect(html).not.toContain('Vì sao chờ');
    for (const form of ['goods-form', 'dismiss-form']) expect(ids(html)).not.toContain(form);
    expect(ids(html), 'the other goods of the comment go in by hand').toContain('add-line-2');
    expect(shown({ ...closed, orders: [order(2)] })).toContain('Không còn bình luận nào đang chờ.');
    expect(shown({ ...closed, orders: [order(2)] })).not.toContain('chưa gửi được');
    expect(shown({ ...closed, orders: [order(2, { blocksSubmission: true })] })).toContain('Đơn này chưa gửi được: Đang bị chặn gửi hãng vì thanh toán');
    expect(shown({ ...closed, orders: [order(2, { status: 'CANCELLED', refusal: 'ORDER_NOT_DRAFT', warnings: ['ADDRESS_MISSING'] })] }), 'cancelled since').not.toContain('chưa gửi được');
  });

  it('a comment that was erased', () => {
    const erased = shown({ status: 'DISMISSED', outcome: { how: 'ERASED', orderId: null, newOrder: false, note: null }, now: null, goods: [], comment: { ...review().comment, rawText: '[đã xoá]', erased: true } });
    expect(erased).toContain('Nội dung bình luận đã được xoá.');
    expect(erased).not.toContain('[đã xoá]');
  });
});

describe('RVW-W4 what the forms send', () => {
  const changed = review({ comment: { ...review().comment, editSeq: 4 }, suggestion: { by: 'RULES', variantId: 'a1', quantity: 2 } });

  it('a decision goes with the text that the person has read', () => {
    const goodsIn = { action: 'CREATE_ITEM', variantId: 'a1', quantity: 2, editSeq: 4 };
    const closed = { action: 'DISMISS', note: null, editSeq: 4 };
    expect(sends(GoodsForm, { review: changed, now: changed.now! })).toEqual([['resolve-review', 'item', goodsIn, undefined]]);
    expect(sends(GoodsForm, { review: { ...changed, suggestion: null }, now: changed.now! }), 'nothing is chosen').toEqual([]);
    expect(sends(DismissForm, { review: changed })).toEqual([['resolve-review', 'item', closed, undefined]]);
    expect(sends(DismissButton, { reviewId: 'item', editSeq: 4, author: 'Lan' })).toEqual([['resolve-review', 'item', closed, undefined]]);
  });

  it('a new text of the buyer empties the form', () => {
    const keyOf = (editSeq: number) => madeBy(ReviewView, { review: { ...changed, comment: { ...changed.comment, editSeq } }, by: '', nextId: null }).find((e) => e.type === GoodsForm)!.key;
    expect(keyOf(4)).not.toBe(keyOf(5));
  });

  it('a change of a line goes with the version of the order; a new version with nothing', () => {
    const forms = madeBy(OrderLines, { order: order(1), goods: changed.goods }).filter((e) => typeof e.type === 'function');
    const [line, add] = forms.map((e) => sends(e.type as (props: object) => ReactNode, e.props));
    expect(line).toEqual([['set-line', 'line-1', { quantity: 2 }, 3], ['remove-line', 'line-1', {}, 3]]);
    expect(add, 'nothing is chosen').toEqual([]);
    expect(sends(NextVersionButton, { livestreamId: 'live', title: 'Live' })).toEqual([['next-version', 'live', {}, undefined]]);
  });

  it('a button that asks first does nothing by itself', () => {
    let done = 0;
    const asks = (busy: boolean) => madeBy(AskFirst, { label: 'Đóng', question: 'Đóng?', yes: 'Có', busy, onYes: () => (done += 1) });
    const [button] = asks(false);
    (button!.props as { onClick?: () => void }).onClick?.();
    expect([button!.type, done]).toEqual(['button', 0]);
    expect(asks(true)[0]!.props, 'it keeps the keyboard while something is sent').toMatchObject({ 'aria-disabled': true });
    expect(asks(true)[0]!.props).not.toHaveProperty('disabled');
  });

  it('before a new version it says what happens to the comments, the goods and the approval', () => {
    const ask = madeBy(NextVersionButton, { livestreamId: 'live', title: 'Live tối nay' }).find((e) => e.type === AskFirst)!;
    expect(ask.props).toMatchObject({ name: 'Tạo phiên bản mới cho Live tối nay', question: expect.stringMatching(/chờ người đọc thì vẫn chờ.*mất hàng đang giữ.*phải được duyệt/) as string });
  });
});

describe('RVW-W5 the orders that wait for a version', () => {
  const waiting = (more: Partial<WaitingLivestream> = {}): WaitingLivestream => ({
    livestream: { id: 'live', title: 'Live <i>tối</i>', endedAt: AT },
    inTheMaking: false,
    ready: { count: 2, orderIds: ['aaaaaaaa-1', 'bbbbbbbb-1'] },
    unfinished: { count: 0, orders: [] },
    ...more,
  });
  const block = (items: WaitingLivestream[], mayMake = true, linkToVersions = false) => renderToStaticMarkup(createElement(WaitingOrders, { answer: { status: 200, body: { items } }, mayMake, linkToVersions }));

  it('names the orders, what the unfinished ones lack, and how many more there are', () => {
    const html = block([waiting({ ready: { count: 3, orderIds: ['aaaaaaaa-1', 'bbbbbbbb-1'] }, unfinished: { count: 1, orders: [{ id: 'cccccccc-1', missing: ['ADDRESS', 'STOCK'] }] } })]);
    expect(html).toContain('Live &lt;i&gt;tối&lt;/i&gt;');
    expect(html).toMatch(/3 đơn có thể gửi:.*href="\/app\/orders\/aaaaaaaa-1"[^>]*><code>aaaaaaaa<.*và 1 đơn khác/);
    expect(html).toMatch(/1 đơn mới chưa gửi được:.*cccccccc.*thiếu địa chỉ, chờ hàng/);
    expect(html.match(/đơn khác/g)).toHaveLength(1);
  });

  it('whoever may make versions has the button, the others read whom to ask, and nobody has it while one is made', () => {
    expect(block([waiting()])).toContain('Tạo phiên bản mới</button>');
    expect(block([waiting()], false)).toMatch(/Nhờ .* tạo phiên bản mới/);
    expect(block([waiting()], false)).not.toContain('<button');
    const making = block([waiting({ inTheMaking: true })], true, true);
    expect(making).toMatch(/đang được tạo.*href="\/app\/batches"/);
    expect(making).not.toContain('<button');
    expect(block([waiting({ inTheMaking: true })])).not.toContain('/app/batches');
  });

  it('only orders that cannot be sent: no button and nobody to ask', () => {
    const html = block([waiting({ ready: { count: 0, orderIds: [] }, unfinished: { count: 1, orders: [{ id: 'cccccccc-1', missing: ['MONEY'] }] } })]);
    expect(html).toContain('cần xem lại thanh toán');
    expect(html).not.toMatch(/<button|Nhờ |có thể gửi/);
  });

  it('nothing waits, or the person may not see orders: nothing is shown; a failure is said', () => {
    const answered = (status: number) => renderToStaticMarkup(createElement(WaitingOrders, { answer: { status, body: { items: [] } }, mayMake: true }));
    expect([block([]), answered(403)]).toEqual(['', '']);
    expect(answered(500)).toContain('Không tải được danh sách đơn chờ phiên bản mới (mã 500)');
  });
});

describe('RVW-W5 the pages with what the API answers', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const listed = (id: string, more: Partial<ListedReview> = {}): ListedReview => ({ ...review(), id, comment: { rawText: `lời ${id}`, authorName: `Khách ${id}`, orderKey: AT, editSeq: 0 }, cancels: false, ...more });
  const say = (path: string, body: unknown, status = 200) => answers.set(`/api/v1/${path}`, { status, body });
  const start = (permissions: string[], items: ListedReview[]) => {
    answers.clear();
    asked.length = 0;
    say('me', { userId: 'me', permissions });
    say('review-queue', { items, nextCursor: null });
    say('waiting-orders', { items: [{ livestream: { id: 'live', title: 'Live', endedAt: AT }, inTheMaking: false, ready: { count: 1, orderIds: ['aaaaaaaa-1'] }, unfinished: { count: 0, orders: [] } }] });
  };
  const list = async (query: Record<string, string> = {}) => renderToStaticMarkup(await ReviewQueuePage({ searchParams: Promise.resolve(query) }));
  const item = async (id = ID) => renderToStaticMarkup(await ReviewItemPage({ searchParams: Promise.resolve({ id }) }));
  const rowOf = (html: string, id: string) => new RegExp(`<tr data-testid="review-${id}".*?</tr>`).exec(html)![0];

  it('the list: a button to close only where nobody has to look at the order first, and it says whose comment that is', async () => {
    start([], [listed('one'), listed('less', { cancels: true }), listed('edited', { kind: 'COMMENT_EDITED' })]);
    const html = await list();
    expect(rowOf(html, 'one')).toContain('aria-label="Đóng bình luận của Khách one"');
    for (const id of ['less', 'edited']) {
      expect(rowOf(html, id), id).not.toContain('<button');
      expect(rowOf(html, id), id).toContain(`href="/app/review-queue/item?id=${id}">Xem đơn trước khi đóng</a>`);
    }
    expect(await list({ status: 'DISMISSED' }), 'closed ones').not.toContain('Đóng bình luận của');
    expect(asked.map(([path]) => path).filter((path) => path.includes('review-queue'))).toEqual(['/api/v1/review-queue?status=OPEN', '/api/v1/review-queue?status=DISMISSED']);
  });

  it('what became of a closed one, with its order; the next page keeps the list', async () => {
    start([], [listed('one', { status: 'RESOLVED', resolvedAt: AT, outcome: { how: 'GOODS', orderId: 'got', newOrder: true, note: null } })]);
    say('review-queue', { items: [], nextCursor: null });
    expect(await list({ status: 'RESOLVED' })).toContain('Chưa có bình luận nào được lên đơn bằng tay.');
    say('review-queue', { items: [listed('one', { status: 'RESOLVED', resolvedAt: AT, outcome: { how: 'GOODS', orderId: 'got', newOrder: true, note: null } })], nextCursor: 'abc' });
    const html = await list({ status: 'RESOLVED' });
    expect(rowOf(html, 'one')).toMatch(/Đã mở thêm một đơn.*href="\/app\/orders\/got">Mở đơn/);
    expect(rowOf(html, 'one')).not.toContain('Không thấy mã hàng');
    expect(html).toContain('href="/app/review-queue?status=RESOLVED&amp;cursor=abc">Trang sau');
  });

  it('the button for a version follows the permission, above the comments and above the versions', async () => {
    for (const [page, linked] of [[list, true], [() => BatchesPage({ searchParams: Promise.resolve({}) }).then(renderToStaticMarkup), false]] as const) {
      start(['batches.generate', 'batches.read'], []);
      say('export-batches', { items: [] });
      expect(await page()).toContain('Tạo phiên bản mới</button>');
      say('waiting-orders', { items: [{ ...(answers.get('/api/v1/waiting-orders')!.body as { items: WaitingLivestream[] }).items[0]!, inTheMaking: true }] });
      expect((await page()).includes('href="/app/batches">Mở trang Duyệt đơn xuất'), 'a link to the versions, but not on their own page').toBe(linked);
      start(['batches.read'], []);
      say('export-batches', { items: [] });
      expect(await page()).toMatch(/Nhờ .* tạo phiên bản mới/);
    }
  });

  it('a write goes on to its route as it was asked, and only an id comes back', async () => {
    start([], []);
    const send = (name: string, origin = 'http://localhost:3001') => {
      const req = new NextRequest(`http://localhost:3001/bff/order-changes/${name}`, { method: 'POST', headers: { origin, host: 'localhost:3001', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: ID, version: 7, body: { quantity: 2 } }) });
      return POST(req, { params: Promise.resolve({ action: name }) });
    };
    say(`order-items/${ID}`, { id: 'the-order', address: 'của khách' });
    const done = await send('set-line');
    expect([done.status, await done.json()]).toEqual([200, { id: 'the-order' }]);
    expect(asked).toEqual([[`/api/v1/order-items/${ID}`, { method: 'PATCH', body: { quantity: 2 }, headers: { 'If-Match': '"7"' } }]]);
    say(`order-items/${ID}`, { code: 'INSUFFICIENT_STOCK' }, 409);
    const refused = await send('set-line');
    expect([refused.status, await refused.json()]).toEqual([409, { code: 'INSUFFICIENT_STOCK' }]);
    asked.length = 0;
    expect([(await send('set-line', 'http://elsewhere.test')).status, (await send('nothing')).status, asked]).toEqual([403, 400, []]);
  });

  it('one comment: the next one that waits is another one; nothing without the permission or for a wrong id', async () => {
    start([], [listed(ID), listed('other')]);
    const closed = review({ id: ID, status: 'DISMISSED', outcome: { how: 'CLOSED', orderId: null, newOrder: false, note: null }, now: null, resolvedAt: AT, resolvedBy: 'me' });
    say(`review-queue/${ID}`, closed);
    expect(await item()).toContain('href="/app/review-queue/item?id=other"');
    expect(await item()).toContain('bạn xử lý');
    say('review-queue/not-an-id', closed);
    expect(await item('not-an-id')).toContain('review-not-found');
    say(`review-queue/${ID}`, {}, 404);
    expect(await item()).toContain('review-not-found');
    say(`review-queue/${ID}`, {}, 403);
    say('review-queue', {}, 403);
    expect([await item(), await list()].map((html) => html.includes('page-forbidden'))).toEqual([true, true]);
  });
});
