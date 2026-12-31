import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('catalog: products and variants (FR-PRD-1)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'cat');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const create = (token: string, body: object) => h.http().post('/products').set(bearer(token)).send(body);

  it('PRD-01 creates a product with variants; money is returned as decimal strings; ETag carries the version', async () => {
    const res = await create(owner, {
      name: 'Áo thun A12',
      variants: [
        { sku: 'A12-DO-M', attributes: { color: 'Đỏ', size: 'M' }, price: '150000', sellableQty: 20, weightG: 250 },
        { sku: 'A12-DO-L', attributes: { color: 'Đỏ', size: 'L' }, price: '150000', sellableQty: 5 },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.headers.etag).toBe('"1"');
    expect(res.body.variants).toHaveLength(2);
    expect(res.body.variants[0]).toMatchObject({ sku: 'A12-DO-L', price: '150000', currency: 'VND', sellableQty: 5 });
    const row = await admin.query<{ price: string }>("SELECT price::text AS price FROM product_variants WHERE sku = 'A12-DO-M' AND tenant_id = $1", [world.a.id]);
    expect(row.rows[0]?.price).toBe('150000');
    const audit = await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'catalog.product_created' AND entity_id = $2", [world.a.id, res.body.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('PRD-02 rejects JSON numbers, decimals and negative prices for money (ADR-003)', async () => {
    for (const price of [150000, '150000.5', '-1', '1e5', '']) {
      const res = await create(owner, { name: 'Bad price', variants: [{ sku: `BAD-${String(price).length}`, price }] });
      expect(res.status, `price ${JSON.stringify(price)}`).toBe(400);
    }
  });

  it('PRD-02 refuses a text with a zero byte, which PostgreSQL cannot store: in a name, and in the JSON of the attributes', async () => {
    for (const [name, size] of [['Áo\u0000', 'M'], ['Áo', 'M\u0000']]) {
      const res = await create(owner, { name, variants: [{ sku: 'ZERO-1', price: '1000', attributes: { size } }] });
      expect([res.status, res.body.code]).toEqual([400, 'VALIDATION_FAILED']);
    }
    expect((await admin.query("SELECT 1 FROM product_variants WHERE sku = 'ZERO-1'")).rowCount).toBe(0);
  });

  it('PRD-03 SKUs are unique per shop, and the whole create rolls back', async () => {
    const res = await create(owner, { name: 'Dup', variants: [{ sku: 'DUP-1', price: '1000' }, { sku: 'DUP-1', price: '1000' }] });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('SKU_ALREADY_EXISTS');
    const products = await admin.query("SELECT 1 FROM products WHERE tenant_id = $1 AND name = 'Dup'", [world.a.id]);
    expect(products.rowCount).toBe(0);
    // Same SKU in another shop is fine (B's world already has its own SKUs).
  });

  it('PRD-04 updates need If-Match; stale versions are refused (412) and fresh ones bump the version', async () => {
    const p = (await create(owner, { name: 'Quần B07', variants: [{ sku: 'B07-S', price: '200000', sellableQty: 3 }] })).body as { id: string; variants: { id: string }[] };
    const variantId = p.variants[0]!.id;
    expect((await h.http().patch(`/variants/${variantId}`).set(bearer(owner)).send({ price: '190000' })).status).toBe(428);
    const ok = await h.http().patch(`/variants/${variantId}`).set(bearer(owner)).set('If-Match', '"1"').send({ price: '190000', sellableQty: 2 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ price: '190000', sellableQty: 2, version: 2 });
    expect(ok.headers.etag).toBe('"2"');
    const stale = await h.http().patch(`/variants/${variantId}`).set(bearer(owner)).set('If-Match', '"1"').send({ price: '1' });
    expect(stale.status).toBe(412);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    const audit = await admin.query<{ data: { price: { before: string; after: string } } }>(
      "SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'catalog.variant_updated' AND entity_id = $2",
      [world.a.id, variantId],
    );
    expect(audit.rows[0]?.data.price).toEqual({ before: '200000', after: '190000' });

    const renamed = await h.http().patch(`/products/${p.id}`).set(bearer(owner)).set('If-Match', '"1"').send({ name: 'Quần B07 (mới)' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.version).toBe(2);
  });

  it('PRD-05 order staff can read but not manage the catalog', async () => {
    expect((await h.http().get('/products').set(bearer(staff))).status).toBe(200);
    expect((await create(staff, { name: 'Nope' })).status).toBe(403);
  });

  it('PRD-06 listing filters by status and never shows another shop', async () => {
    const res = await h.http().get('/products?status=active').set(bearer(owner));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('B secret product');
    expect(res.body.items.every((p: { status: string }) => p.status === 'active')).toBe(true);
  });

  it('PRD-07 sellable quantity can never go negative (DB constraint)', async () => {
    const p = (await create(owner, { name: 'Neg', variants: [{ sku: 'NEG-1', price: '1000', sellableQty: 1 }] })).body as { variants: { id: string }[] };
    const r = await h.http().patch(`/variants/${p.variants[0]!.id}`).set(bearer(owner)).set('If-Match', '"1"').send({ sellableQty: -1 });
    expect(r.status).toBe(400);
    await expect(admin.query('UPDATE product_variants SET sellable_qty = -1 WHERE id = $1', [p.variants[0]!.id])).rejects.toMatchObject({ code: '23514' });
  });
});
