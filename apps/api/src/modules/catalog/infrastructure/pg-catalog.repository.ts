import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Money } from '../../../shared/domain/money';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { hasWordsSql } from '../../../shared/infrastructure/db/unaccented';
import { CatalogRepository, MOST_PIECES, type CatalogStatus, type NewVariant, type ProductQuery, type ProductView, type VariantPatch, type VariantView } from '../application/ports';

const variantRow = z
  .object({
    id: z.string(),
    productId: z.string(),
    sku: z.string(),
    attributes: z.record(z.string(), z.string()),
    price: z.string(),
    currency: z.literal('VND'),
    weightG: z.number().int().nullable(),
    sellableQty: z.number().int(),
    status: z.enum(['active', 'archived']),
    version: z.number().int(),
  })
  .transform((r): VariantView => ({ ...r, price: Money.parse(r.price) }));

const productRow = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  status: z.enum(['active', 'archived']),
  version: z.number().int(),
  createdAt: z.date(),
  updatedAt: z.date(),
});

const VARIANT_SELECT = `SELECT id, product_id AS "productId", sku, attributes, price::text AS price, currency, weight_g AS "weightG",
  sellable_qty AS "sellableQty", status, version FROM product_variants`;
const PRODUCT_SELECT = `SELECT id, name, description, status, version, created_at AS "createdAt", updated_at AS "updatedAt" FROM products`;

function pgCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

@Injectable()
export class PgCatalogRepository extends CatalogRepository {
  async createProduct(tx: Tx, p: { tenantId: string; name: string; description: string | null; createdBy: string }): Promise<string> {
    const r = await queryOne(tx, z.object({ id: z.string() }), 'INSERT INTO products (tenant_id, name, description, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [
      p.tenantId,
      p.name,
      p.description,
      p.createdBy,
    ]);
    if (!r) throw new Error('product insert returned no id');
    return r.id;
  }

  async addVariant(tx: Tx, p: NewVariant & { tenantId: string; productId: string }): Promise<string> {
    try {
      const r = await queryOne(
        tx,
        z.object({ id: z.string() }),
        `INSERT INTO product_variants (tenant_id, product_id, sku, attributes, price, weight_g, sellable_qty)
         VALUES ($1, $2, $3, $4, $5::numeric, $6, $7) RETURNING id`,
        [p.tenantId, p.productId, p.sku, JSON.stringify(p.attributes), p.price.toString(), p.weightG, p.sellableQty],
      );
      if (!r) throw new Error('variant insert returned no id');
      return r.id;
    } catch (err) {
      if (pgCode(err) === '23505') throw conflict('SKU_ALREADY_EXISTS', { sku: p.sku });
      throw err;
    }
  }

  private async variantsFor(tx: Tx, productIds: string[]): Promise<Map<string, VariantView[]>> {
    const rows = productIds.length ? await queryMany(tx, variantRow, `${VARIANT_SELECT} WHERE product_id = ANY($1) ORDER BY sku`, [productIds]) : [];
    const byProduct = new Map<string, VariantView[]>();
    for (const v of rows) byProduct.set(v.productId, [...(byProduct.get(v.productId) ?? []), v]);
    return byProduct;
  }

  async getProduct(tx: Tx, id: string): Promise<ProductView | undefined> {
    const p = await queryOne(tx, productRow, `${PRODUCT_SELECT} WHERE id = $1`, [id]);
    if (!p) return undefined;
    return { ...p, variants: (await this.variantsFor(tx, [p.id])).get(p.id) ?? [] };
  }

  async listProducts(tx: Tx, p: ProductQuery): Promise<{ items: ProductView[]; next: string | null }> {
    const rows = await queryMany(
      tx,
      productRow,
      `${PRODUCT_SELECT} p
        WHERE ($1::text IS NULL OR status = $1)
          AND ($2::uuid IS NULL OR (lower(name), id) > (SELECT lower(l.name), l.id FROM products l WHERE l.id = $2))
          AND ($3::text[] IS NULL OR ${hasWordsSql('p.name', '$3')} OR EXISTS (
                SELECT 1 FROM product_variants v
                 WHERE v.tenant_id = p.tenant_id AND v.product_id = p.id
                   AND ${hasWordsSql(`concat_ws(' ', p.name, v.sku, (SELECT string_agg(a.key || ' ' || a.value, ' ') FROM jsonb_each_text(v.attributes) a))`, '$3')}))
        ORDER BY lower(name), id LIMIT $4`,
      [p.status ?? null, p.after, p.words, p.limit + 1],
    );
    const page = rows.slice(0, p.limit);
    const variants = await this.variantsFor(tx, page.map((r) => r.id));
    return { items: page.map((r) => ({ ...r, variants: variants.get(r.id) ?? [] })), next: rows.length > p.limit ? page[page.length - 1]!.id : null };
  }

  async updateProduct(tx: Tx, id: string, expectedVersion: number, patch: { name?: string; description?: string | null; status?: CatalogStatus }): Promise<boolean> {
    const n = await execute(
      tx,
      `UPDATE products SET name = coalesce($3, name),
              description = CASE WHEN $4::boolean THEN $5 ELSE description END,
              status = coalesce($6, status), version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2`,
      [id, expectedVersion, patch.name ?? null, patch.description !== undefined, patch.description ?? null, patch.status ?? null],
    );
    return n === 1;
  }

  getVariant(tx: Tx, id: string): Promise<VariantView | undefined> {
    return queryOne(tx, variantRow, `${VARIANT_SELECT} WHERE id = $1`, [id]);
  }

  async updateVariant(tx: Tx, id: string, expectedVersion: number, patch: VariantPatch): Promise<boolean> {
    const n = await execute(
      tx,
      `UPDATE product_variants SET price = coalesce($3::numeric, price), sellable_qty = coalesce($4, sellable_qty + $9::int, sellable_qty),
              status = coalesce($5, status), attributes = coalesce($6::jsonb, attributes),
              weight_g = CASE WHEN $7::boolean THEN $8 ELSE weight_g END,
              version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2
          AND ($9::int IS NULL OR CASE WHEN $9 < 0 THEN sellable_qty + $9 >= 0 ELSE sellable_qty + $9 <= ${MOST_PIECES} END)`,
      [
        id,
        expectedVersion,
        patch.price?.toString() ?? null,
        patch.sellableQty ?? null,
        patch.status ?? null,
        patch.attributes ? JSON.stringify(patch.attributes) : null,
        patch.weightG !== undefined,
        patch.weightG ?? null,
        patch.stockChange ?? null,
      ],
    );
    return n === 1;
  }

  async takeStock(tx: Tx, variantId: string, quantity: number): Promise<boolean> {
    const n = await execute(tx, 'UPDATE product_variants SET sellable_qty = sellable_qty - $2, updated_at = now() WHERE id = $1 AND sellable_qty >= $2', [variantId, quantity]);
    return n === 1;
  }

  async returnStock(tx: Tx, variantId: string, quantity: number): Promise<void> {
    const n = await execute(tx, 'UPDATE product_variants SET sellable_qty = sellable_qty + $2, updated_at = now() WHERE id = $1', [variantId, quantity]);
    if (n !== 1) throw new Error('stock return: variant not found');
  }
}
