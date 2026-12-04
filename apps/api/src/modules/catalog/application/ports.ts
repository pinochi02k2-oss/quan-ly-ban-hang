import type { Money } from '../../../shared/domain/money';
import type { Tx } from '../../../shared/application/transaction';

export type CatalogStatus = 'active' | 'archived';

export interface VariantView {
  id: string;
  productId: string;
  sku: string;
  attributes: Record<string, string>;
  price: Money;
  currency: 'VND';
  weightG: number | null;
  sellableQty: number;
  status: CatalogStatus;
  version: number;
}

export interface ProductView {
  id: string;
  name: string;
  description: string | null;
  status: CatalogStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  variants: VariantView[];
}

export interface NewVariant {
  sku: string;
  attributes: Record<string, string>;
  price: Money;
  weightG: number | null;
  sellableQty: number;
}

export abstract class CatalogRepository {
  abstract createProduct(tx: Tx, p: { tenantId: string; name: string; description: string | null; createdBy: string }): Promise<string>;
  /** Throws a conflict for a duplicate SKU within the tenant. */
  abstract addVariant(tx: Tx, p: NewVariant & { tenantId: string; productId: string }): Promise<string>;
  abstract getProduct(tx: Tx, id: string): Promise<ProductView | undefined>;
  abstract listProducts(tx: Tx, p: { status?: CatalogStatus; limit: number }): Promise<ProductView[]>;
  /** Returns false when the version does not match (optimistic concurrency). */
  abstract updateProduct(tx: Tx, id: string, expectedVersion: number, patch: { name?: string; description?: string | null; status?: CatalogStatus }): Promise<boolean>;
  abstract getVariant(tx: Tx, id: string): Promise<VariantView | undefined>;
  abstract updateVariant(
    tx: Tx,
    id: string,
    expectedVersion: number,
    patch: { price?: Money; sellableQty?: number; status?: CatalogStatus; attributes?: Record<string, string>; weightG?: number | null },
  ): Promise<boolean>;

  /**
   * Moves `quantity` units out of sellable stock, atomically: returns false (and changes nothing) when
   * fewer units are available, so concurrent orders can never oversell. Does not bump the variant version.
   */
  abstract takeStock(tx: Tx, variantId: string, quantity: number): Promise<boolean>;
  /** Returns units to sellable stock (cancelled order, removed item, lower quantity). */
  abstract returnStock(tx: Tx, variantId: string, quantity: number): Promise<void>;
}
