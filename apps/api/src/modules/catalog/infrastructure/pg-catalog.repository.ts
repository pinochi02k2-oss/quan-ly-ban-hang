import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Money } from '../../../shared/domain/money';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { CatalogRepository, type CatalogStatus, type NewVariant, type ProductView, type VariantView } from '../application/ports';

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

/** The variants whose stock one transaction has locked. It has to ask for them from the lowest id to the highest. */
class StockLocks {
  private readonly held = new Set<string>();
  private highest = '';

  has(id: string): boolean {
    return this.held.has(id);
  }

  /** Before a lock: a transaction that has a higher id already could wait for one that waits for it. */
  ask(id: string): void {
    if (id < this.highest && !this.held.has(id)) throw new Error('the stock of several variants is locked by ascending id, all of them before the first change (lockVariants)');
    if (id > this.highest) this.highest = id;
  }

  add(id: string): void {
    this.held.add(id);
  }
}

@Injectable()
export class PgCatalogRepository extends CatalogRepository {
  private readonly stockLocks = new WeakMap<Tx, StockLocks>();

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

  async listProducts(tx: Tx, p: { status?: CatalogStatus; limit: number }): Promise<ProductView[]> {
    const rows = await queryMany(tx, productRow, `${PRODUCT_SELECT} WHERE ($1::text IS NULL OR status = $1) ORDER BY lower(name), id LIMIT $2`, [p.status ?? null, p.limit]);
    const variants = await this.variantsFor(tx, rows.map((r) => r.id));
    return rows.map((r) => ({ ...r, variants: variants.get(r.id) ?? [] }));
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

  async updateVariant(
    tx: Tx,
    id: string,
    expectedVersion: number,
    patch: { price?: Money; sellableQty?: number; status?: CatalogStatus; attributes?: Record<string, string>; weightG?: number | null },
  ): Promise<boolean> {
    const n = await execute(
      tx,
      `UPDATE product_variants SET price = coalesce($3::numeric, price), sellable_qty = coalesce($4, sellable_qty),
              status = coalesce($5, status), attributes = coalesce($6::jsonb, attributes),
              weight_g = CASE WHEN $7::boolean THEN $8 ELSE weight_g END,
              version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2`,
      [
        id,
        expectedVersion,
        patch.price?.toString() ?? null,
        patch.sellableQty ?? null,
        patch.status ?? null,
        patch.attributes ? JSON.stringify(patch.attributes) : null,
        patch.weightG !== undefined,
        patch.weightG ?? null,
      ],
    );
    return n === 1;
  }

  async lockVariants(tx: Tx, variantIds: readonly string[]): Promise<void> {
    const locks = this.locksOf(tx);
    const wanted = [...new Set(variantIds.map((id) => id.toLowerCase()))].filter((id) => !locks.has(id)).sort(); // the order of the database
    if (wanted.length === 0) return;
    for (const id of wanted) locks.ask(id);
    // Not FOR UPDATE: a transaction that only refers to a variant, such as a new line that waits for stock, goes on.
    const rows = await queryMany(tx, z.object({ id: z.string() }), 'SELECT id FROM product_variants WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE', [wanted]);
    for (const { id } of rows) locks.add(id);
  }

  async takeStock(tx: Tx, variantId: string, quantity: number): Promise<boolean> {
    return this.changeStock(tx, variantId, 'UPDATE product_variants SET sellable_qty = sellable_qty - $2, updated_at = now() WHERE id = $1 AND sellable_qty >= $2', quantity);
  }

  async returnStock(tx: Tx, variantId: string, quantity: number): Promise<void> {
    const found = await this.changeStock(tx, variantId, 'UPDATE product_variants SET sellable_qty = sellable_qty + $2, updated_at = now() WHERE id = $1', quantity);
    if (!found) throw new Error('stock return: variant not found');
  }

  private async changeStock(tx: Tx, variantId: string, sql: string, quantity: number): Promise<boolean> {
    const locks = this.locksOf(tx);
    locks.ask(variantId);
    const changed = (await execute(tx, sql, [variantId, quantity])) === 1;
    if (changed) locks.add(variantId); // without a change the row is locked only if the statement had to wait for it
    return changed;
  }

  /** The handle of a transaction is never used again, so nothing is left over from an earlier one. */
  private locksOf(tx: Tx): StockLocks {
    const locks = this.stockLocks.get(tx) ?? new StockLocks();
    this.stockLocks.set(tx, locks);
    return locks;
  }
}
