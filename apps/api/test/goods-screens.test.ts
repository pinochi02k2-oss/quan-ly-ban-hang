import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

interface Variant {
  id: string;
  sku: string;
  sellableQty: number;
  version: number;
  price: string;
}
interface Product {
  id: string;
  name: string;
  status: string;
  version: number;
  variants: Variant[];
}
interface Answer {
  status: number;
  body: Record<string, unknown> & { code?: string };
}

/** What the screens for goods need of the API (docs/phase-13/STEP_13E1_PLAN.md §3.1). */
describe('goods for the screens', { timeout: 120_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'goods-scr');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const product = async (name: string, ...variants: { sku?: string; sellableQty?: number; attributes?: Record<string, string> }[]): Promise<Product> => {
    const r = await h.http().post('/products').set(bearer(owner)).send({ name, variants: variants.map((v) => ({ sku: `SP-${randomUUID().slice(0, 8)}`, price: '100000', ...v })) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as Product;
  };

  describe('PRD-08 stock as a change of what is left', () => {
    const variantWith = async (sellableQty: number) => (await product('Áo', { sellableQty })).variants[0]!;
    const patch = (id: string, body: object, version = 1, token = owner): Promise<Answer> =>
      h
        .http()
        .patch(`/variants/${id}`)
        .set(bearer(token))
        .set('If-Match', `"${version}"`)
        .send(body)
        .then((r) => ({ status: r.status, body: r.body as Answer['body'] }));
    const left = async (id: string) => (await admin.query<{ qty: number; version: number }>('SELECT sellable_qty AS qty, version FROM product_variants WHERE id = $1', [id])).rows[0]!;
    /** What an order does when it takes pieces: the version stays as it is. */
    const TAKE = 'UPDATE product_variants SET sellable_qty = sellable_qty - $2 WHERE id = $1';

    it('adds to what is left now, not to what the page showed', async () => {
      const v = await variantWith(20);
      await admin.query(TAKE, [v.id, 3]);
      const r = await patch(v.id, { stockChange: 5 });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body).toMatchObject({ sellableQty: 22, version: 2 });
      expect((await patch(v.id, { stockChange: -22, price: '90000' }, 2)).body, 'down to nothing, and together with another field').toMatchObject({ sellableQty: 0, price: '90000', version: 3 });
    });

    it('an order takes pieces in the same moment: neither is lost', async () => {
      const v = await variantWith(20);
      const order = await admin.connect();
      try {
        await order.query('BEGIN');
        await order.query(TAKE, [v.id, 3]);
        const adding = patch(v.id, { stockChange: 5 });
        await expect.poll(async () => (await admin.query("SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%product_variants%' AND datname = current_database()")).rowCount, { timeout: 20_000 }).toBeGreaterThan(0);
        await order.query('COMMIT');
        expect((await adding).body).toMatchObject({ sellableQty: 22, version: 2 });
      } finally {
        await order.query('ROLLBACK');
        order.release();
      }
      const audit = await admin.query<{ data: { sellableQty: object } }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'catalog.variant_updated' AND entity_id = $2", [world.a.id, v.id]);
      expect(audit.rows.map((r) => r.data.sellableQty), 'the record says what it was when it changed').toEqual([{ before: 17, after: 22, change: 5 }]);
    });

    it('never below 0, and then nothing of the request happens', async () => {
      const v = await variantWith(20);
      await admin.query(TAKE, [v.id, 18]);
      const r = await patch(v.id, { stockChange: -3, price: '1' });
      expect([r.status, r.body.code]).toEqual([409, 'INSUFFICIENT_STOCK']);
      expect(await left(v.id)).toEqual({ qty: 2, version: 1 });
      expect((await h.http().get(`/products?limit=200`).set(bearer(owner))).body.items.flatMap((p: Product) => p.variants).find((x: Variant) => x.id === v.id)).toMatchObject({ price: '100000' });
    });

    it('a repeat after a lost answer adds nothing twice, and says so even where it would go below 0', async () => {
      const v = await variantWith(3);
      expect((await patch(v.id, { stockChange: -2 })).status).toBe(200);
      for (const stockChange of [-2, 2]) {
        const again = await patch(v.id, { stockChange });
        expect([again.status, again.body.code]).toEqual([412, 'VERSION_CONFLICT']);
      }
      expect(await left(v.id)).toEqual({ qty: 1, version: 2 });
    });

    it('takes a whole number other than 0, alone or with other fields than the stock itself, and no more than the stock may be', async () => {
      const v = await variantWith(20);
      for (const body of [{ stockChange: 0 }, { stockChange: 1.5 }, { stockChange: '5' }, { stockChange: null }, { stockChange: 5, sellableQty: 25 }, { stockChange: 2_000_000 }]) {
        const r = await patch(v.id, body);
        expect([r.status, r.body.code], JSON.stringify(body)).toEqual([400, 'VALIDATION_FAILED']);
      }
      const tooMany = await patch(v.id, { stockChange: 999_990 });
      expect([tooMany.status, tooMany.body.code]).toEqual([400, 'STOCK_TOO_LARGE']);
      expect((await patch(v.id, { stockChange: 1 }, 1, staff)).status, 'who may only read goods').toBe(403);
      expect((await patch(randomUUID(), { stockChange: 1 })).status).toBe(404);
      expect(await left(v.id)).toEqual({ qty: 20, version: 1 });
    });
  });

  describe('PRD-09 the list of products', () => {
    let shop: World;
    let token: string;
    const list = async (query: Record<string, string>) => {
      const r = await h.http().get(`/products?${new URLSearchParams(query).toString()}`).set(bearer(token));
      return { status: r.status, body: r.body as { items: Product[]; nextCursor: string | null; code?: string } };
    };
    const names = async (q: string, more: Record<string, string> = {}) => {
      const r = await list({ q, ...more });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.items.map((p) => p.name);
    };
    beforeAll(async () => {
      shop = await createWorld(admin, 'goods-list');
      token = (await login(h, shop.a.owner, shop.a.slug)).accessToken;
      const make = async (name: string, ...variants: object[]) => {
        const r = await h.http().post('/products').set(bearer(token)).send({ name, variants: variants.map((v) => ({ price: '100000', ...v })) });
        expect(r.status, JSON.stringify(r.body)).toBe(201);
        return (r.body as Product).id;
      };
      await make('Áo thun', { sku: 'AT-DO', attributes: { màu: 'Đỏ', size: 'M' } }, { sku: 'AT-DEN', attributes: { màu: 'Đen', size: 'L' } });
      await make('Áo thun', { sku: 'AT2' });
      await make('áo THUN', { sku: 'AT3' });
      await make('Quần 100% cotton', { sku: 'QC-1' });
      await make('Chưa có loại nào');
      const gone = await make('Áo len cũ', { sku: 'AL-1' });
      expect((await h.http().patch(`/products/${gone}`).set(bearer(token)).set('If-Match', '"1"').send({ status: 'archived' })).status).toBe(200);
    });

    it('pages have no gap and no double, also where the names are the same', async () => {
      const all = (await list({ limit: '200' })).body;
      expect(all.nextCursor).toBeNull();
      expect(all.items).toHaveLength(6);
      const walked: string[] = [];
      let cursor: string | null = null;
      do {
        const { status, body }: Awaited<ReturnType<typeof list>> = await list({ limit: '2', ...(cursor ? { cursor } : {}) });
        expect(status, JSON.stringify(body)).toBe(200);
        expect(body.items.length).toBeGreaterThan(0);
        walked.push(...body.items.map((p) => p.id));
        cursor = body.nextCursor;
      } while (cursor && walked.length < 20);
      expect(walked).toEqual(all.items.map((p) => p.id));
    });

    it.each<[q: string, found: string[], why: string]>([
      ['ao thun', ['Áo thun', 'Áo thun', 'áo THUN'], 'without accents'],
      ['THUN áo', ['Áo thun', 'Áo thun', 'áo THUN'], 'in any order'],
      ['at-den', ['Áo thun'], 'by SKU'],
      ['ao den l', ['Áo thun'], 'by colour and size'],
      ['do l', [], 'no single variant is both red and L'],
      ['100%', ['Quần 100% cotton'], 'a sign that means something in SQL'],
      ['chua co', ['Chưa có loại nào'], 'a product without a variant'],
      ['B secret', [], 'of another shop'],
    ])('"%s" finds %j: %s', async (q, found) => {
      expect((await names(q)).map((n) => n.toLowerCase()).sort()).toEqual(found.map((n) => n.toLowerCase()).sort());
    });

    it('a search goes on over pages, and only with the goods of its tab', async () => {
      const first = (await list({ q: 'ao thun', status: 'active', limit: '2' })).body;
      const second = (await list({ q: 'ao thun', status: 'active', limit: '2', cursor: first.nextCursor! })).body;
      expect([first.items.length, second.items.length, second.nextCursor]).toEqual([2, 1, null]);
      expect(new Set([...first.items, ...second.items].map((p) => p.id)).size).toBe(3);
      expect(await names('ao', { status: 'archived' })).toEqual(['Áo len cũ']);
    });

    it('a cursor that is none is refused, and one of another shop shows nothing', async () => {
      expect((await list({ cursor: 'x' })).body.code).toBe('VALIDATION_FAILED');
      const theirs = (await admin.query<{ id: string }>('SELECT id FROM products WHERE tenant_id = $1 LIMIT 1', [shop.b.id])).rows[0]!.id;
      expect((await list({ cursor: theirs })).body.items).toEqual([]);
      expect((await list({ q: ' ' })).status).toBe(400);
    });
  });
});
