import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '../app/bff/goods-and-live/route';
import { answerFor, GOODS_LIVE_NAMES, goodsLiveCall, goodsLiveErrorText } from './goods-and-live';

const { asked, answer } = vi.hoisted(() => ({ asked: [] as [path: string, init?: object][], answer: { status: 200, body: {} as unknown } }));
vi.mock('server-only', () => ({}));
vi.mock('./session', () => ({ api: (...call: [string, object?]) => (asked.push(call), Promise.resolve(answer)) }));

const ID = '11111111-1111-4111-8111-111111111111';
const KEY = '22222222-2222-4222-8222-222222222222';
const sent = (name: string, more: object = {}) => ({ name, id: ID, key: KEY, version: 7, body: { x: 1 }, ...more });
const ask = async (method: 'GET' | 'POST', query: string, body?: unknown, origin = 'https://shop.example.com') => {
  const r = await (method === 'POST' ? POST : GET)(new NextRequest(`http://0.0.0.0:3001/bff/goods-and-live${query}`, { method, headers: { host: 'shop.example.com', origin }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  return { status: r.status, body: (await r.json()) as unknown };
};
beforeEach(() => {
  asked.length = 0;
  Object.assign(answer, { status: 200, body: {} });
});

describe('GDS-W1 the writes of the pages for goods, livestreams and the settings', () => {
  it('each name has its own method, path and header, and there are no others', () => {
    const calls = GOODS_LIVE_NAMES.map((name) => {
      const c = goodsLiveCall(sent(name))!;
      return [name, c.method, c.path, ...Object.keys(c.headers)].join(' ');
    });
    expect(calls).toEqual([
      'new-product POST /api/v1/products',
      'edit-product PATCH /api/v1/products/{id} If-Match',
      'new-variant POST /api/v1/products/{id}/variants',
      'edit-variant PATCH /api/v1/variants/{id} If-Match',
      'new-channel POST /api/v1/social-accounts',
      'end-channel POST /api/v1/social-accounts/{id}/disconnect',
      'new-livestream POST /api/v1/livestreams',
      'add-code POST /api/v1/livestreams/{id}/items',
      'start-livestream POST /api/v1/livestreams/{id}/start',
      'end-livestream POST /api/v1/livestreams/{id}/end',
      'type-comments POST /api/v1/livestreams/{id}/comments/import Idempotency-Key',
    ]);
    for (const name of ['', 'toString', '__proto__', 'constructor', 'decide', '/api/v1/me']) expect(goodsLiveCall(sent(name)), name).toBeNull();
  });

  it('an id with a slash, a version or a key that is none, and a body that is none: nothing goes out', () => {
    for (const id of ['../me', `${ID}/end`, '', undefined, 5, `${ID}?x=1`]) expect(goodsLiveCall(sent('start-livestream', { id })), String(id)).toBeNull();
    for (const version of [undefined, 0, -1, 1.5, '7', '1"\r\nX: 1']) expect(goodsLiveCall(sent('edit-variant', { version })), String(version)).toBeNull();
    for (const name of ['type-comments', 'new-channel']) for (const key of [undefined, 'x', `${KEY}\r\n`]) expect(goodsLiveCall(sent(name, { key })), String(key)).toBeNull();
    for (const bad of [null, 'x', [], {}, sent('new-product', { body: null }), sent('new-product', { body: [] }), { ...sent('new-product'), name: ['new-product'] }]) expect(goodsLiveCall(bad), JSON.stringify(bad)).toBeNull();
  });

  it('a new channel is always one for typing in, whatever the browser says, and a repeat with the same key is the same channel', () => {
    const body = { displayName: 'Facebook', platform: 'FACEBOOK_PAGE', simulated: true, webhookSecret: 'x' };
    expect(goodsLiveCall(sent('new-channel', { body }))!.body).toEqual({ platform: 'MANUAL', externalId: `manual-${KEY}`, displayName: 'Facebook' });
  });

  it('the route: sends the call on, and gives back an id, three numbers or a code', async () => {
    Object.assign(answer, { status: 201, body: { id: ID, title: 'Live', lineup: [] } });
    expect(await ask('POST', '', sent('edit-variant'))).toEqual({ status: 200, body: { id: ID } });
    expect(asked).toEqual([[`/api/v1/variants/${ID}`, { method: 'PATCH', body: { x: 1 }, headers: { 'If-Match': '"7"' } }]]);

    answer.body = { outcomes: ['new'], ordered: 1, review: 2, noIntent: 3 };
    expect((await ask('POST', '', sent('type-comments'))).body).toEqual({ ordered: 1, review: 2, noIntent: 3 });

    Object.assign(answer, { status: 400, body: { code: 'VALIDATION_FAILED', title: 'x', errors: [{ path: 'comments.0.text', message: 'Lan: 0912345678' }], meta: { name: 'Lan' } } });
    expect(await ask('POST', '', sent('type-comments')), 'nothing that a buyer wrote').toEqual({ status: 400, body: { code: 'VALIDATION_FAILED' } });
  });

  it('the route: an unknown name, an id with a slash and another site never reach the API', async () => {
    for (const body of [sent('delete-everything'), sent('end-livestream', { id: `${ID}/../../me` }), 'x']) expect((await ask('POST', '', body)).status).toBe(400);
    expect((await ask('POST', '', sent('new-product'), 'https://evil.example')).status).toBe(403);
    for (const query of ['', '?what=members', '?what=goods', `?what=goods&q=${'x'.repeat(101)}`]) expect((await ask('GET', query)).status, query).toBe(400);
    expect(asked).toEqual([]);
  });

  it('the search for goods: every word goes on, and only what the form shows comes back', async () => {
    const variant = { id: 'v', sku: 'AO-M', attributes: { Màu: 'Đỏ', size: 'M' }, price: '150000', weightG: null, sellableQty: 5, status: 'active', version: 1 };
    answer.body = { items: [{ id: ID, name: 'Áo', description: 'nội bộ', status: 'active', version: 3, variants: [variant, { ...variant, sku: 'AO-L', status: 'archived' }, { ...variant, sku: 'AO-S', attributes: {}, sellableQty: 0 }] }], nextCursor: null };
    expect((await ask('GET', `?what=goods&q=${encodeURIComponent(' áo đỏ&x ')}`)).body).toEqual({ items: [{ id: ID, name: 'Áo', variants: ['AO-M (Đỏ, M) · 150.000 ₫ · Còn 5', 'AO-S · 150.000 ₫ · Hết hàng'] }], more: false });
    const url = new URL(asked[0]![0], 'http://x');
    expect([url.pathname, url.searchParams.get('q'), url.searchParams.get('status')]).toEqual(['/api/v1/products', 'áo đỏ&x', 'active']);
  });

  it('every refusal is a sentence without a code, also one that nobody thought of', () => {
    const codes = ['VERSION_CONFLICT', 'INSUFFICIENT_STOCK', 'STOCK_TOO_LARGE', 'SKU_ALREADY_EXISTS', 'SOCIAL_ACCOUNT_UNAVAILABLE', 'PLAN_LIMIT_REACHED', 'ALREADY_DISCONNECTED', 'SOCIAL_ACCOUNT_NOT_ACTIVE', 'LIVESTREAM_ENDED', 'LIVESTREAM_NOT_STARTED', 'INVALID_LIVESTREAM_TRANSITION', 'PRODUCT_NOT_SELLABLE', 'LIVE_CODE_TAKEN', 'IDEMPOTENCY_CONFLICT', 'IDEMPOTENCY_IN_PROGRESS', 'PAYLOAD_TOO_LARGE', 'VALIDATION_FAILED', 'NOT_FOUND', 'UNAUTHENTICATED', 'FORBIDDEN', 'RATE_LIMITED', 'NETWORK'];
    const other = goodsLiveErrorText('INTERNAL_ERROR', 500);
    for (const code of codes) expect(goodsLiveErrorText(code, 409), code).not.toBe(other);
    for (const code of [...codes, 'INTERNAL_ERROR', 'SOMETHING_NEW', 'toString', undefined]) expect(goodsLiveErrorText(code, 400), code).not.toMatch(/[A-Z]{2,}_|\b[45]\d\d\b|function/);
    expect(goodsLiveErrorText(undefined, 429)).toBe(goodsLiveErrorText('RATE_LIMITED', 429));
    expect(answerFor('new-product', 502, null)).toEqual({});
  });
});
