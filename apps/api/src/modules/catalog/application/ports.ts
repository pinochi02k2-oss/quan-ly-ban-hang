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

export interface ProductQuery {
  status?: CatalogStatus;
  words: string[] | null;
  after: string | null;
  limit: number;
}

/** `stockChange` adds to what is left at that moment; `sellableQty` takes its place. Never both. */
export interface VariantPatch {
  price?: Money;
  sellableQty?: number;
  stockChange?: number;
  status?: CatalogStatus;
  attributes?: Record<string, string>;
  weightG?: number | null;
}
/** More pieces than this cannot be entered for one variant. */
export const MOST_PIECES = 1_000_000;

export abstract class CatalogRepository {
  abstract createProduct(tx: Tx, p: { tenantId: string; name: string; description: string | null; createdBy: string }): Promise<string>;
  /** Throws a conflict for a duplicate SKU within the tenant. */
  abstract addVariant(tx: Tx, p: NewVariant & { tenantId: string; productId: string }): Promise<string>;
  abstract getProduct(tx: Tx, id: string): Promise<ProductView | undefined>;
  /**
   * By name. With `words`: products of which one variant has all of them somewhere in name, SKU or attributes, accents ignored. `after`: the
   * product after which the page begins.
   */
  abstract listProducts(tx: Tx, p: ProductQuery): Promise<{ items: ProductView[]; next: string | null }>;
  /** Returns false when the version does not match (optimistic concurrency). */
  abstract updateProduct(tx: Tx, id: string, expectedVersion: number, patch: { name?: string; description?: string | null; status?: CatalogStatus }): Promise<boolean>;
  abstract getVariant(tx: Tx, id: string): Promise<VariantView | undefined>;
  /** Returns false when the version does not match, or when `stockChange` would leave less than 0 or more than `MOST_PIECES`. */
  abstract updateVariant(tx: Tx, id: string, expectedVersion: number, patch: VariantPatch): Promise<boolean>;

  /**
   * Moves `quantity` units out of sellable stock, atomically: returns false (and changes nothing) when
   * fewer units are available, so concurrent orders can never oversell. Does not bump the variant version.
   */
  abstract takeStock(tx: Tx, variantId: string, quantity: number): Promise<boolean>;
  /** Returns units to sellable stock (cancelled order, removed item, lower quantity). */
  abstract returnStock(tx: Tx, variantId: string, quantity: number): Promise<void>;
}
