import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onStage } from '../../../testing/markup';
import { KeepsTyped, useWrite } from './use-write';

const { refresh, page } = vi.hoisted(() => ({ refresh: vi.fn(), page: { loading: false } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
// Without a browser React refuses a transition; here it happens at once, or never ends.
vi.mock('react', async (original) => ({ ...(await import('../../../testing/stage')).withStage(await original()), useTransition: () => [page.loading, (does: () => void) => does()] }));

interface Sent {
  url: string;
  body: { id: string; body: unknown; key: string; version?: number };
}
/** A form of a page, alone or inside a `KeepsTyped`, and what goes out when it sends. */
function form(answers: (() => Promise<Response>)[], within: typeof KeepsTyped | null = null) {
  refresh.mockClear();
  const out: Sent[] = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    out.push({ url, body: JSON.parse(init.body as string) as Sent['body'] });
    return answers.shift()!();
  });
  let made: ReturnType<typeof useWrite>;
  const stage = onStage(() => ((made = useWrite('set-line', 'line-1')), null), {}, (it) => (within ? createElement(within, null, it) : it));
  /** What the form shows now. */
  const now = () => (stage.look(), made);
  return { out, now, send: now().send };
}
const answer = (status: number, body: object = {}) => () => Promise.resolve(Response.json(body, { status }));
const lost = () => Promise.reject(new TypeError('Failed to fetch'));

describe('ORD-W7 what a form does with the answer', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('done: the page loads anew, and the next attempt has a key of its own', async () => {
    const { out, send } = form([answer(200, { id: 'x' }), answer(200)]);
    expect(await send({ quantity: 2 }, { version: 3, done: 'Xong' })).toEqual({ id: 'x' });
    expect(refresh).toHaveBeenCalledTimes(1);
    await send({ quantity: 3 }, { version: 4, done: 'Xong' });
    expect(out).toMatchObject([
      { url: '/bff/order-changes/set-line', body: { id: 'line-1', body: { quantity: 2 }, version: 3 } },
      { url: '/bff/order-changes/set-line', body: { id: 'line-1', body: { quantity: 3 }, version: 4 } },
    ]);
    expect(out[0]!.body.key).not.toBe(out[1]!.body.key);
  });

  it('a second button of the form sends another write', async () => {
    const { out, send } = form([answer(200)]);
    await send({}, { version: 3, done: 'Đã bỏ.', name: 'remove-line' });
    expect(out[0]!.url).toBe('/bff/order-changes/remove-line');
  });

  it('refused: only a page that keeps what was typed loads anew', async () => {
    const alone = form([answer(409, { code: 'VERSION_CONFLICT' })]);
    expect(await alone.send({}, { done: 'Xong' })).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    const kept = form([answer(409, { code: 'VERSION_CONFLICT' })], KeepsTyped);
    expect(await kept.send({}, { done: 'Xong' })).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('the login is over, or the system has a fault: no page loads anew, because it would become another one, without all that was typed', async () => {
    for (const [status, code] of [[401, 'UNAUTHENTICATED'], [500, undefined], [503, 'SERVICE_UNAVAILABLE']] as const) {
      const { send, now } = form([answer(status, { code })], KeepsTyped);
      expect(await send({}, { done: 'Xong' })).toBeNull();
      expect(refresh).not.toHaveBeenCalled();
      expect(now().note).toMatchObject({ ok: false });
      expect(now().note?.code).toBe(code);
    }
  });

  it('a lost answer: no page loads anew, because without a connection the browser would leave it with all that was typed; the repeat has the same key', async () => {
    for (const within of [null, KeepsTyped]) {
      const { out, send } = form([lost, answer(200)], within);
      expect(await send({}, { done: 'Xong' })).toBeNull();
      expect(refresh).not.toHaveBeenCalled();
      expect(await send({}, { done: 'Xong' })).toEqual({});
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(out[1]!.body.key).toBe(out[0]!.body.key);
    }
  });

  it('one attempt at a time; meanwhile the buttons wait', async () => {
    let answered: (r: Response) => void = () => undefined;
    const { out, send, now } = form([() => new Promise((resolve) => (answered = resolve))]);
    expect(now().busy).toBe(false);
    const first = send({}, { done: 'Xong' });
    expect(now().busy).toBe(true);
    expect(await send({}, { done: 'Xong' })).toBeNull();
    answered(Response.json({}));
    expect(await first).toEqual({});
    expect(out).toHaveLength(1);
    expect(now().busy).toBe(false);
  });

  it('they wait, too, while the page loads the new state: a form would send the old version of the order', () => {
    page.loading = true;
    expect([form([], KeepsTyped).now().busy, form([]).now().busy]).toEqual([true, false]);
    page.loading = false;
    expect(form([], KeepsTyped).now().busy).toBe(false);
  });

  it('says what came of it; a refusal with its code, for the field that it is about', async () => {
    const { send, now } = form([answer(200), answer(400, { code: 'INVALID_PHONE' }), lost]);
    expect(now().note).toBeNull();
    await send({}, { done: 'Xong' });
    expect(now().note).toEqual({ ok: true, text: 'Xong' });
    await send({}, { done: 'Xong' });
    expect(now().note).toEqual({ ok: false, text: expect.stringContaining('Số điện thoại không đúng') as string, code: 'INVALID_PHONE' });
    await send({}, { done: 'Xong' });
    expect(now().note).toEqual({ ok: false, text: expect.stringContaining('Không nhận được phản hồi') as string, code: 'NETWORK' });
  });
});
