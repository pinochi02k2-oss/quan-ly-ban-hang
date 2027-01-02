import { NextRequest } from 'next/server';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodException } from '../../../lib/cod-exceptions';
import { ids, onStage } from '../../../testing/markup';
import { POST } from '../../bff/cod-closing/route';
import { ClosingForm } from './closing-form';
import CodExceptionsPage from './page';

const { answers, asked, refresh } = vi.hoisted(() => ({ answers: new Map<string, { status: number; body: unknown }>(), asked: [] as { path: string; init?: unknown }[], refresh: vi.fn() }));
vi.mock('react', async (original) => (await import('../../../testing/stage')).withStage(await original()));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../../../lib/session', () => ({
  api: (path: string, init?: unknown) => {
    asked.push({ path, init });
    return Promise.resolve(answers.get(path.split('?')[0]!) ?? { status: 404, body: {} });
  },
}));

const ID = '11111111-1111-4111-8111-111111111111';
const ORDER = '22222222-2222-4222-8222-222222222222';
const one = (more: Partial<CodException> = {}): CodException => ({
  id: ID,
  place: 'PARCEL',
  kind: 'POST_SUBMISSION_FINANCIAL_CHANGE',
  status: 'OPEN',
  orderId: ORDER,
  carrierCode: 'GHN',
  waybill: 'GHN123',
  openedAt: '2027-01-02T03:00:00.000Z',
  liveCod: '200000',
  codSent: '300000',
  codAccepted: '300000',
  detail: {},
  closing: null,
  ...more,
});
const say = (path: string, body: unknown, status = 200) => answers.set(`/api/v1/${path}`, { status, body });
const start = (permissions: string[], items: CodException[], reviews: { orderId: string; paymentStatus: string }[] = []) => {
  say('me', { permissions });
  say('cod-exceptions', { items, nextCursor: null });
  say('cod-exceptions/payment-reviews', { items: reviews, more: false });
};
const page = async (query: Record<string, string> = {}) => renderToStaticMarkup(await CodExceptionsPage({ searchParams: Promise.resolve(query) }));
const DISPATCH = ['shipments.read', 'shipments.dispatch'];

beforeEach(() => {
  answers.clear();
  asked.length = 0;
  refresh.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('ONE-62 the page for the COD that needs a person', () => {
  it('shows the three amounts, and the form only to whoever may close', async () => {
    start(DISPATCH, [one(), one({ id: ORDER, place: 'CARRIER_ROW', waybill: null, liveCod: null, codAccepted: null })]);
    const html = await page();
    expect(html).toMatch(/COD của đơn bây giờ: <strong>200\.000[^<]*<\/strong>.*Đã gửi hãng: 300\.000.*Hãng nhận: 300\.000/);
    expect(html).toMatch(/chưa có vận đơn.*không tính được.*chưa rõ/);
    expect(ids(html).filter((x) => x === 'cod-closing-form')).toHaveLength(2);
    start(['shipments.read'], [one()]);
    expect(ids(await page())).not.toContain('cod-closing-form');
    say('cod-exceptions', {}, 403);
    expect(ids(await page())).toEqual(['page-forbidden']);
  });

  it('a closed one: the reason, the COD at the closing and the file; a remittance says what the carrier collected', async () => {
    const closing = { reason: 'đã sửa trên cổng', closedAt: '2027-01-02T04:00:00.000Z', liveCod: '200000', codSent: '300000', codAccepted: '300000', hasEvidence: true };
    start(DISPATCH, [one({ status: 'RESOLVED', liveCod: null, closing }), one({ id: ORDER, kind: 'COD_REMITTANCE_DIFFERENCE', status: 'RESOLVED', detail: { expectedCod: '300000', collected: '250000', difference: '-50000' }, closing: { ...closing, hasEvidence: false } })]);
    const html = await page({ status: 'RESOLVED' });
    expect(asked.map((a) => a.path)).toEqual(['/api/v1/cod-exceptions?status=RESOLVED', '/api/v1/me']);
    expect(html).toMatch(new RegExp(`khi COD của đơn là 200\\.000.*đã sửa trên cổng.*href="/bff/cod-evidence\\?id=${ID}"`));
    expect(html).toMatch(/Hãng thu 250\.000.*phải thu 300\.000/);
    expect(html).not.toContain(`id=${ORDER}"`);
    expect(html).not.toMatch(/COD của đơn bây giờ|cod-closing-form/);
  });

  it('ONE-63 the payments that need review stand there with the sentence that this is no clearance', async () => {
    start(DISPATCH, [], [{ orderId: ORDER, paymentStatus: 'REFUND_PENDING' }]);
    const html = await page();
    expect(html).toMatch(/không có nghĩa là được giao tiếp.*Chờ hoàn tiền/);
    start(DISPATCH, []);
    expect(ids(await page())).not.toContain('payment-reviews');
  });
});

describe('ONE-62 closing one', () => {
  const pdf = new File(['%PDF-1.4'], 'cong-hang.pdf', { type: 'application/pdf' });
  function closing(replies: (() => Promise<Response>)[]) {
    const bodies: { key: string; liveCod: string | null; reason: string }[] = [];
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => (bodies.push(JSON.parse(init.body as string) as (typeof bodies)[number]), replies.shift()!()));
    const s = onStage(ClosingForm, { id: ID, liveCod: '200000' });
    const settled = async () => (await new Promise((done) => setTimeout(done, 20)), s.look());
    const choose = () => s.parts().find((e) => e.props.type === 'file')!.props.onChange!({ target: { files: [pdf] } } as never);
    return { s, bodies, settled, choose };
  }
  const refused = (body: object, status = 409) => () => Promise.resolve(Response.json(body, { status }));

  it('409 COD_CHANGED: the new COD is shown, the reason and the file stay, and the next try says the new COD', async () => {
    const { s, bodies, settled, choose } = closing([refused({ code: 'COD_CHANGED', meta: { liveCod: '150000' } }), () => Promise.resolve(Response.json({}, { status: 201 }))]);
    expect(s.look()).toMatch(/disabled="">Đóng việc này/);
    await s.type(`reason-${ID}`, 'đã sửa trên cổng');
    choose();
    await s.submit();
    const html = await settled();
    expect(html).toMatch(/data-testid="cod-seen">150\.000.*value="đã sửa trên cổng".*role="alert"[^>]*>COD của đơn vừa đổi, giờ là 150\.000/);
    expect(html).not.toContain('disabled=""');
    expect(refresh).not.toHaveBeenCalled();
    await s.submit();
    await settled();
    expect(bodies.map((b) => [b.liveCod, b.reason])).toEqual([['200000', 'đã sửa trên cổng'], ['150000', 'đã sửa trên cổng']]);
    expect(bodies[0]!.key).not.toBe(bodies[1]!.key);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('a lost answer: the same key goes again, so that it is closed once; another refusal is said', async () => {
    const { s, bodies, settled, choose } = closing([() => Promise.reject(new TypeError('lost')), refused({ code: 'CONTACT_DATA_IN_NOTE' }, 400)]);
    await s.type(`reason-${ID}`, 'đã gọi');
    choose();
    await s.submit();
    expect(await settled()).toMatch(/role="alert"[^>]*>Không nhận được phản hồi/);
    await s.submit();
    expect(await settled()).toMatch(/role="alert"[^>]*>Lý do không được có số điện thoại/);
    expect(bodies[0]!.key).toBe(bodies[1]!.key);
  });

  it('the route passes on what the API says, and sends it nothing that the form cannot send', async () => {
    say(`cod-exceptions/${ID}/closing`, { code: 'COD_CHANGED', meta: { liveCod: null } }, 409);
    const good = { id: ID, key: ORDER, liveCod: null, reason: ' xong ', evidence: { contentType: 'application/pdf', base64: 'JVBERi0=' } };
    const post = (body: unknown, origin = 'http://localhost:3001') => POST(new NextRequest('http://localhost:3001/bff/cod-closing', { method: 'POST', headers: { origin, host: 'localhost:3001' }, body: JSON.stringify(body) }));
    const r = await post(good);
    expect([r.status, await r.json()]).toEqual([409, { code: 'COD_CHANGED', meta: { liveCod: null } }]);
    expect(asked).toEqual([{ path: `/api/v1/cod-exceptions/${ID}/closing`, init: { method: 'POST', body: { liveCod: null, reason: 'xong', evidence: good.evidence }, headers: { 'Idempotency-Key': ORDER } } }]);
    for (const wrong of [{ ...good, id: 'x' }, { ...good, liveCod: 200000 }, { ...good, liveCod: undefined }, { ...good, liveCod: '-1' }, { ...good, reason: ' ' }, { ...good, evidence: null }, { ...good, key: undefined }]) expect((await post(wrong)).status).toBe(400);
    expect((await post(good, 'http://elsewhere.test')).status).toBe(403);
    expect(asked).toHaveLength(1);
  });
});
