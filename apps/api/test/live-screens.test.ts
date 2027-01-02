import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { openShop } from './support/shop';
import { addShopMember } from './support/world';

interface Comment {
  id: string;
  authorName: string;
  parseStatus: string;
}

/** What the screens for livestreams need of the API (docs/phase-13/STEP_13E1_PLAN.md §3.1). */
describe('livestreams for the screens', { timeout: 120_000 }, () => {
  const admin: pg.Pool = adminPool();
  let h: Harness;
  let x: Awaited<ReturnType<typeof openShop>>;
  /** Somebody who runs livestreams and does nothing else. */
  let host: string;
  const get = (path: string, token = host) =>
    h
      .http()
      .get(path)
      .set(bearer(token))
      .then((r) => ({ status: r.status, body: r.body as Record<string, unknown> & { code?: string } }));

  beforeAll(async () => {
    h = await createHarness();
    x = await openShop(h, admin, 'live-scr');
    const member = await addShopMember(admin, x.a.id, 'live-host', ['live_host_assistant']);
    host = (await login(h, member, x.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin.end();
  });

  describe('LIVE-05 the channels for a livestream', () => {
    it('with the right to run livestreams alone: the active ones of this shop, four fields of each', async () => {
      const page = await x.created<{ id: string }>('/social-accounts', { platform: 'FACEBOOK_PAGE', externalId: `page-${randomUUID().slice(0, 8)}`, displayName: 'Trang mô phỏng', simulated: true, webhookSecret: randomUUID() });
      const old = await x.created<{ id: string }>('/social-accounts', { platform: 'MANUAL', externalId: `old-${randomUUID().slice(0, 8)}`, displayName: 'Kênh cũ' });
      expect((await h.http().post(`/social-accounts/${old.id}/disconnect`).set(bearer(x.owner))).status).toBe(200);
      expect((await get('/social-accounts')).status, 'the accounts themselves are not for them').toBe(403);

      const { status, body } = await get('/livestream-channels');
      expect(status, JSON.stringify(body)).toBe(200);
      expect(body).toEqual({
        items: [
          { id: x.seller.socialAccountId, name: 'Bán tay', platform: 'MANUAL', isSimulated: false },
          { id: page.id, name: 'Trang mô phỏng', platform: 'FACEBOOK_PAGE', isSimulated: true },
        ],
      });
    });

    it('not without that right', async () => expect((await get('/livestream-channels', x.staff)).status).toBe(403));
  });

  /** A running livestream with one product, of which there are so many. */
  const running = async (sellableQty: number) => {
    const goods = await x.created<{ id: string }>('/products', { name: 'Quần B7', variants: [{ sku: `B7-${randomUUID().slice(0, 8)}`, price: '200000', sellableQty }] });
    const { id } = await x.created('/livestreams', { socialAccountId: x.seller.socialAccountId, title: 'Live' });
    const post = async (path: string, body: object = {}) => {
      const r = await h.http().post(`/livestreams/${id}${path}`).set(bearer(host)).set('Idempotency-Key', randomUUID()).send(body);
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    };
    await post('/items', { liveCode: 'B7', productId: goods.id });
    await post('/start');
    return { id, type: (comments: object[]) => post('/comments/import', { comments }) };
  };
  const authors = (body: Record<string, unknown>) => (body.items as Comment[]).map((c) => c.authorName);

  it('LIVE-06 comments, the newest first, in pages without a gap, also with the same time; without the new parameters the answer is as before', async () => {
    const live = await running(0);
    const at = (s: number) => new Date(Date.now() - 600_000 + s * 1000).toISOString();
    // Three of them in the same moment.
    await live.type([1, 2, 2, 2, 3].map((s, i) => ({ platformCommentId: `${live.id}-${i}`, authorName: `Khách ${i}`, text: i === 0 ? 'đẹp quá' : 'B7', platformCreatedAt: at(s) })));

    const before = (await get(`/livestreams/${live.id}/comments`)).body;
    expect(Object.keys(before)).toEqual(['items']);
    expect(authors(before)).toEqual(['Khách 0', 'Khách 1', 'Khách 2', 'Khách 3', 'Khách 4']);

    const walked: string[] = [];
    let cursor: string | null = null;
    do {
      const { status, body } = await get(`/livestreams/${live.id}/comments?order=newest&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      expect(status, JSON.stringify(body)).toBe(200);
      expect(authors(body).length).toBeGreaterThan(0);
      walked.push(...authors(body));
      cursor = body.nextCursor as string | null;
    } while (cursor && walked.length < 20);
    expect(walked).toEqual(['Khách 4', 'Khách 3', 'Khách 2', 'Khách 1', 'Khách 0']);
    expect(authors((await get(`/livestreams/${live.id}/comments?order=newest&status=NO_INTENT`)).body)).toEqual(['Khách 0']);

    const other = await running(0);
    expect((await get(`/livestreams/${other.id}/comments?order=newest&cursor=${(before.items as Comment[])[4]!.id}`)).body.items, 'a cursor of another livestream').toEqual([]);
    for (const query of ['order=oldest', 'order=newest&cursor=x', `cursor=${randomUUID()}`]) expect((await get(`/livestreams/${live.id}/comments?${query}`)).body.code, query).toBe('VALIDATION_FAILED');
  });

  it('LIVE-07 comments that are typed in together keep their order: the first line gets the last piece', async () => {
    const live = await running(1);
    const typed = Array.from({ length: 12 }, (_, i) => `Khách ${i}`);
    await live.type(typed.map((authorName) => ({ authorName, text: 'B7' })));
    await live.type([{ authorName: 'Khách sau', text: 'B7' }]);
    expect(authors((await get(`/livestreams/${live.id}/comments`)).body)).toEqual([...typed, 'Khách sau']);
    const { rows } = await admin.query<{ author: string }>("SELECT c.author_name AS author FROM live_comments c JOIN order_items i ON i.id = c.order_item_id WHERE c.livestream_id = $1 AND i.status = 'ACTIVE'", [live.id]);
    expect(rows).toEqual([{ author: 'Khách 0' }]);
  });
});
