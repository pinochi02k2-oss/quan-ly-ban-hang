import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Channel, Livestream } from '../../../lib/livestreams';
import { ids, madeBy, onStage } from '../../../testing/markup';
import { KeepsTyped } from '../change-requests/use-write';
import { AskFirst } from '../review-queue/ask-first';
import { ChannelRow, NewChannelForm } from '../shop-settings/channels';
import ShopSettingsPage from '../shop-settings/page';
import { CodeForm } from './code-form';
import { CommentForm } from './comment-form';
import LivestreamPage from './live/page';
import { NewLivestreamForm } from './new-livestream-form';
import LivestreamsPage from './page';
import { StartEnd } from './start-end';

const { answers, asked, push } = vi.hoisted(() => ({ answers: new Map<string, { status: number; body: unknown }>(), asked: [] as string[], push: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined, push }) }));
vi.mock('react', async (original) => ({ ...(await import('../../../testing/stage')).withStage(await original()), useTransition: () => [false, (does: () => void) => does()] }));
vi.mock('../../../lib/session', () => ({ api: (path: string) => (asked.push(path), Promise.resolve(answers.get(path.split('?')[0]!) ?? { status: 404, body: {} })) }));

const ID = '11111111-1111-4111-8111-111111111111';
const CURSOR = '33333333-3333-4333-8333-333333333333';
const AT = '2027-01-05T13:00:00.000Z';
const CHANNEL: Channel = { id: 'c', name: 'Bán tay', platform: 'MANUAL', isSimulated: false };
const live = (more: Partial<Livestream> = {}): Livestream => ({ id: ID, socialAccountId: 'c', title: 'Live tối nay', status: 'LIVE', scheduledAt: null, startedAt: AT, endedAt: null, createdAt: AT, ...more });
const has = (path: string, body: unknown, status = 200) => answers.set(path, { status, body });
const AT_LIVE = `/api/v1/livestreams/${ID}`;
const within = (it: ReactNode) => createElement(KeepsTyped, null, it);
const settled = () => new Promise((done) => setTimeout(done, 10));
type Reply = object | 'LOST';
/** What the forms send (`out`) and look up (`looked`), with the answers in their order. */
function net(...replies: Reply[]) {
  const out: Record<string, unknown>[] = [];
  const looked: string[] = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (init) out.push(JSON.parse(init.body as string) as Record<string, unknown>);
    else looked.push(url);
    const r = replies.shift()!;
    return r === 'LOST' ? Promise.reject(new TypeError('lost')) : Promise.resolve(r instanceof Response ? r : Response.json(r));
  });
  return { out, looked };
}
const refused = (code: string, status = 409) => Response.json({ code }, { status });
beforeEach(() => {
  answers.clear();
  asked.length = 0;
  push.mockClear();
  has('/api/v1/livestream-channels', { items: [CHANNEL] });
  has('/api/v1/me', { permissions: ['live.manage', 'orders.manage', 'orders.read', 'batches.read'] });
});
afterEach(() => vi.unstubAllGlobals());

describe('LIV-W1 the livestreams of a shop', () => {
  const page = async () => renderToStaticMarkup(await LivestreamsPage());

  it('the list, with its times as they are in Vietnam', async () => {
    has('/api/v1/livestreams', { items: [live(), live({ id: 'b', title: 'Cũ', status: 'ENDED', socialAccountId: 'gone' })] });
    const html = await page();
    expect(html).toMatch(/Live tối nay.*Đang live.*Bán tay \(nhập tay\).*Bắt đầu .*20:00.*Cũ.*Đã kết thúc.*Kênh đã ngừng dùng/);
    expect(html).toContain(`href="/app/livestreams/live?id=${ID}"`);
  });

  it('a shop without a channel: whoever may add one is led there, all others are told whom to ask', async () => {
    has('/api/v1/livestreams', { items: [] });
    has('/api/v1/livestream-channels', { items: [] });
    expect(await page()).toContain('Nhờ chủ shop hoặc quản trị shop');
    has('/api/v1/me', { permissions: ['live.manage', 'integrations.manage'] });
    const html = await page();
    expect(html).toContain('href="/app/shop-settings"');
    expect(ids(html)).toEqual(['no-channel', 'livestreams-empty']);
    has('/api/v1/livestreams', {}, 403);
    expect(ids(await page())).toEqual(['page-forbidden']);
  });

  it('a new livestream leads to its page', async () => {
    const { out, looked } = net({ id: ID });
    const s = onStage(NewLivestreamForm, { channels: [CHANNEL] }, within);
    await s.type('live-title', 'Live tối nay');
    await s.type('live-at', '2027-01-05T20:00');
    await s.submit();
    await settled();
    expect(out).toMatchObject([{ name: 'new-livestream', body: { socialAccountId: 'c', title: 'Live tối nay', scheduledAt: '2027-01-05T20:00:00+07:00' } }]);
    expect(looked, 'the first press looks for nothing').toEqual([]);
    expect(push).toHaveBeenCalledWith(`/app/livestreams/live?id=${ID}`);
  });

  it('after a lost answer it looks before it sends again, and shows the one that is there', async () => {
    const made = live({ createdAt: new Date().toISOString() });
    const { out, looked } = net('LOST', 'LOST', { items: [made] }, { id: 'second' });
    const s = onStage(NewLivestreamForm, { channels: [CHANNEL] }, within);
    await s.type('live-title', 'Live tối nay');
    expect(await s.submit()).toContain('Không nhận được phản hồi');
    await s.submit();
    await settled();
    expect(s.look(), 'without the list nothing goes out').toContain('Chưa xem được lần bấm trước đã tạo phiên chưa');
    await s.submit();
    await settled();
    expect(s.look()).toMatch(new RegExp(`data-testid="made-before".*href="/app/livestreams/live\\?id=${ID}"`));
    expect([out.length, looked.length]).toEqual([1, 2]);
    await s.press('Vẫn tạo thêm một phiên nữa');
    await settled();
    expect(out).toHaveLength(2);
    expect(push).toHaveBeenCalledWith('/app/livestreams/live?id=second');
  });

  it('after a lost answer that made nothing it sends again', async () => {
    const { out } = net('LOST', { items: [] }, { id: ID });
    const s = onStage(NewLivestreamForm, { channels: [CHANNEL] }, within);
    await s.type('live-title', 'Live tối nay');
    await s.submit();
    await s.submit();
    await settled();
    expect(out).toHaveLength(2);
  });
});

describe('LIV-W3 the page of a livestream', () => {
  const page = async (p: Record<string, string> = { id: ID }) => renderToStaticMarkup(await LivestreamPage({ searchParams: Promise.resolve(p) }));
  const variant = { id: 'v', sku: 'AO-M', attributes: { Size: 'M' }, price: '150000', weightG: null, sellableQty: 0, status: 'active', version: 1 };
  const is = (more: Partial<Livestream>, lineup = [{ id: 'l1', liveCode: 'A12', productId: 'p1' }, { id: 'l2', liveCode: 'A13', productId: 'p1' }, { id: 'l3', liveCode: 'B7', productId: 'gone' }]) => has(AT_LIVE, { ...live(more), lineup });
  beforeEach(() => has('/api/v1/products/p1', { id: 'p1', name: 'Áo', status: 'active', variants: [variant] }));

  it('before the start: codes with their goods, no comments, and the API is asked once for each product', async () => {
    is({ status: 'SCHEDULED', startedAt: null });
    const html = await page();
    expect(ids(html)).toEqual(['live-state', 'start-end', 'codes', 'code-form']);
    expect(html).toMatch(/A12.*Áo.*150\.000 ₫.*AO-M \(M\): Hết hàng.*A13.*B7.*Chưa tải được hàng này/);
    expect(asked.filter((p) => p.includes('/products/'))).toEqual(['/api/v1/products/p1', '/api/v1/products/gone']);
    expect(asked.some((p) => p.includes('/comments'))).toBe(false);
  });

  it('live: comments as text, the newest first, with what came of them, and nothing else of them', async () => {
    is({});
    has(`${AT_LIVE}/comments`, { items: [{ id: 'comment-id', authorName: '<i>Lan</i>', authorPlatformId: 'psid-9', rawText: 'A12 <b>', orderKey: AT, parseStatus: 'NEEDS_REVIEW', customerId: 'cus-9' }], nextCursor: CURSOR });
    const html = await page();
    expect(ids(html)).toEqual(['live-state', 'start-end', 'comment-form', 'comments', 'comment-pages', 'codes', 'code-form']);
    expect(html).toMatch(/&lt;i&gt;Lan&lt;\/i&gt;.*A12 &lt;b&gt;.*href="\/app\/review-queue">Chờ người xử lý/);
    expect(html).not.toMatch(/psid-9|cus-9|comment-id/);
    expect(html).toContain(`href="/app/livestreams/live?id=${ID}&amp;cursor=${CURSOR}"`);
    expect(asked).toContain(`${AT_LIVE}/comments?order=newest&limit=50`);
    await page({ id: ID, cursor: CURSOR });
    expect(asked).toContain(`${AT_LIVE}/comments?order=newest&limit=50&cursor=${CURSOR}`);
    await page({ id: ID, cursor: 'x&limit=1' });
    expect(asked.some((p) => p.includes('limit=1'))).toBe(false);
  });

  it('after the end: no forms, how far the system is, and only the ways that this person may go', async () => {
    is({ status: 'ENDED', endedAt: AT });
    has(`${AT_LIVE}/comments`, { items: [], nextCursor: null });
    has(`${AT_LIVE}/consolidation-runs`, { items: [] });
    has('/api/v1/me', { permissions: ['live.manage', 'orders.read'] });
    const html = await page();
    expect(ids(html)).toEqual(['live-state', 'after-end', 'comments-empty', 'comment-pages', 'codes']);
    expect(html).toContain('Hệ thống đang chia hàng');
    expect(html).toContain('href="/app/orders"');
    expect(html).not.toMatch(/href="\/app\/(batches|review-queue)"/);
    has(`${AT_LIVE}/consolidation-runs`, { items: [{ status: 'COMPLETED' }] });
    expect(await page()).toContain('Hệ thống đã chia hàng');
  });

  it('an id that is none never reaches the API; somebody without the right is told', async () => {
    for (const id of ['../me', 'x']) expect(ids(await page({ id }))).toEqual(['livestream-not-found']);
    expect(asked).toEqual([]);
    has(AT_LIVE, {}, 403);
    expect(ids(await page())).toEqual(['page-forbidden']);
  });

  it('the start asks only where no code is there; the end always asks', () => {
    const asks = (status: Livestream['status'], codes: number) => madeBy(StartEnd, { livestream: { id: ID, status }, codes }).filter((e) => (e.type as unknown) === AskFirst).length;
    expect([asks('SCHEDULED', 2), asks('SCHEDULED', 0), asks('LIVE', 2)]).toEqual([0, 1, 1]);
  });
});

describe('LIV-W3 a code for goods', () => {
  const found = { items: [{ id: 'p1', name: 'Áo', variants: ['AO-M · 150.000 ₫ · Còn 5'] }], more: false };

  it('shows in full what it will stand for, asks, and is empty again when it is stored', async () => {
    const { out, looked } = net(found, { id: 'x' });
    const s = onStage(CodeForm, { livestreamId: ID, taken: [{ liveCode: 'B7' }] }, within);
    await s.type('code-goods', 'áo đỏ');
    await s.submit();
    await settled();
    expect(new URL(looked[0]!, 'http://x').searchParams.get('q')).toBe('áo đỏ');
    expect(await s.type('code-typed', 'b7')).toContain('Mã B7 đã dùng trong phiên live này.');
    expect(await s.type('code-typed', 'a-1')).toContain('Mã phải có 1 tới 3 chữ cái');
    expect(out).toEqual([]);
    expect(await s.type('code-typed', ' a12 ')).toMatch(/data-testid="code-goods-shown".*AO-M · 150\.000 ₫ · Còn 5.*Lưu mã A12/);
    const ask = s.parts().find((e) => (e.type as unknown) === AskFirst)!.props as unknown as { question: string; onYes: () => void };
    expect(ask.question).toContain('Khách ghi A12 là đặt “Áo”.');
    ask.onYes();
    await settled();
    expect(out).toMatchObject([{ name: 'add-code', id: ID, body: { liveCode: 'A12', productId: 'p1' } }]);
    expect(s.look()).toMatch(/Đã lưu mã A12 cho “Áo”/);
    expect(s.look()).not.toContain('code-goods-shown');
  });

  it('several goods: none is chosen before somebody does; a lost answer says so', async () => {
    net({ items: [...found.items, { id: 'p2', name: 'Áo dài', variants: [] }], more: true }, 'LOST');
    const s = onStage(CodeForm, { livestreamId: ID, taken: [] }, within);
    await s.type('code-goods', 'áo');
    await s.submit();
    await settled();
    await s.type('code-typed', 'A12');
    expect(s.look()).not.toContain('Lưu mã');
    expect(s.look()).toContain('Gõ thêm chữ để thu hẹp');
    expect(await s.type('code-product', 'p2')).toContain('chưa có loại nào đang bán');
    await s.submit();
    await settled();
    expect(s.look()).toContain('Không tìm được lúc này.');
  });
});

describe('LIV-W2 the form for comments', () => {
  const form = () => onStage(CommentForm, { livestreamId: ID }, within);

  it('pasted text can be looked at and put right before it goes out, and goes out as it stands there', async () => {
    const { out } = net({ ordered: 1, review: 1, noIntent: 0 });
    const s = form();
    await s.type('name-0', 'Lan');
    await s.type('text-0', 'A12');
    await s.type('pasted', 'Mai: B7\nA13 đỏ');
    const html = await s.press('Tách thành từng dòng để xem lại');
    expect(out, 'nothing has gone out yet').toEqual([]);
    expect(html).toMatch(/id="name-1"[^>]*value="Mai".*id="text-2"[^>]*value="A13 đỏ".*Thiếu tên khách/);
    expect(html).toMatch(/disabled="">Gửi/);
    expect(await s.type('name-2', 'Hoa')).toContain('Gửi 3 bình luận');
    await s.submit();
    await settled();
    expect(out).toMatchObject([{ name: 'type-comments', id: ID, body: { comments: [{ authorName: 'Lan', text: 'A12' }, { authorName: 'Mai', text: 'B7' }, { authorName: 'Hoa', text: 'A13 đỏ' }] } }]);
    expect(s.look()).toMatch(/id="name-0"[^>]*value="".*Đã ghi\. Lên đơn: 1\. Chờ người xử lý: 1\. Không phải đặt hàng: 0\./);
    expect(s.look()).not.toContain('name-1');
  });

  it('after a lost answer nothing can be changed, and the same goes out once more with the same key', async () => {
    const { out } = net('LOST', refused('IDEMPOTENCY_IN_PROGRESS'), { ordered: 1, review: 0, noIntent: 0 });
    const s = form();
    await s.type('name-0', 'Lan');
    await s.type('text-0', 'A12');
    for (let n = 0; n < 2; n += 1) {
      const html = await s.submit();
      expect(html).toMatch(/<input[^>]*id="name-0"[^>]*readOnly=""/);
      expect(html).toMatch(/disabled="">Thêm dòng.*<button type="submit">Gửi lại/);
    }
    await s.submit();
    await settled();
    expect(new Set(out.map((o) => JSON.stringify([o.key, o.body]))).size).toBe(1);
    expect(s.look()).toMatch(/<input(?![^>]*readOnly)[^>]*id="name-0"/);
  });

  it('after a refusal the lines can be changed', async () => {
    net(refused('LIVESTREAM_ENDED'));
    const s = form();
    await s.type('name-0', 'Lan');
    await s.type('text-0', 'A12');
    const html = await s.submit();
    expect(html).toContain('Phiên live đã kết thúc nên không thêm được nữa.');
    expect(html).toMatch(/<input(?![^>]*readOnly)[^>]*id="name-0"[^>]*value="Lan"/);
  });
});

describe('SET-W1 the channels of the shop', () => {
  it('those in use, those that are not any more, and a mark for the simulated', async () => {
    const a = (id: string, more = {}) => ({ id, displayName: `Kênh ${id}`, platform: 'MANUAL', isSimulated: false, status: 'active', hasCredentials: false, ...more });
    has('/api/v1/social-accounts', { items: [a('1'), a('2', { platform: 'FACEBOOK_PAGE', isSimulated: true }), a('3', { status: 'disconnected' })] });
    const html = renderToStaticMarkup(await ShopSettingsPage());
    expect(ids(html)).toEqual(['channels', 'channel', 'channel', 'new-channel']);
    expect(html).toMatch(/Kênh 1 \(nhập tay\).*Kênh 2 \(Facebook, mô phỏng\).*Đã ngừng dùng: Kênh 3\./);
    has('/api/v1/social-accounts', {}, 403);
    expect(ids(renderToStaticMarkup(await ShopSettingsPage()))).toEqual(['page-forbidden']);
  });

  it('a new channel and the end of one', async () => {
    const { out } = net({ id: 'x' }, {});
    const s = onStage(NewChannelForm, {}, within);
    await s.type('channel-name', ' Bán tay ');
    await s.submit();
    await settled();
    expect(s.look()).toMatch(/id="channel-name"[^>]*value=""/);
    const ask = onStage(ChannelRow, { channel: CHANNEL }, within).parts().find((e) => (e.type as unknown) === AskFirst)!.props as unknown as { question: string; onYes: () => void };
    expect(ask.question).toContain('không dùng lại được');
    ask.onYes();
    await settled();
    expect(out).toMatchObject([{ name: 'new-channel', body: { displayName: 'Bán tay' } }, { name: 'end-channel', id: 'c' }]);
  });
});
