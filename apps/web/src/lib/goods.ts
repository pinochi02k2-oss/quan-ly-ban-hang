import { typedVnd } from './change-form';
import { formatVnd } from './format';
import { isUuid } from './holds';
import { kindText } from './review-queue';

/** Goods as the API gives them, what the forms about them send, and the words of the pages. Pure. Every rule is the API's; a price stays a text. */
export interface Variant {
  id: string;
  sku: string;
  attributes: Record<string, string>;
  price: string;
  weightG: number | null;
  sellableQty: number;
  status: 'active' | 'archived';
  version: number;
}
export interface Product {
  id: string;
  name: string;
  description: string | null;
  status: 'active' | 'archived';
  version: number;
  variants: Variant[];
}

export const GOODS_PATH = '/app/goods';
export const productHref = (id: string): string => `${GOODS_PATH}/product?id=${id}`;
export const skuHref = (sku: string): string => `${GOODS_PATH}?${new URLSearchParams({ q: sku }).toString()}`;
export const GOODS_TABS: Readonly<Record<Product['status'], string>> = { active: 'Đang bán', archived: 'Đã ngừng bán' };

/** The query for the list: the tab (`active` by default), the words and the cursor, each only as the API takes it. */
export function goodsListQuery(p: Record<string, string | string[] | undefined>): URLSearchParams {
  const q = new URLSearchParams({ status: p.status === 'archived' ? 'archived' : 'active' });
  const words = typeof p.q === 'string' ? p.q.trim().slice(0, 100) : '';
  if (words) q.set('q', words);
  if (typeof p.cursor === 'string' && isUuid(p.cursor)) q.set('cursor', p.cursor);
  return q;
}

/** "AO-M (Đỏ, M)" */
export const variantText = (v: Pick<Variant, 'sku' | 'attributes'>): string => `${v.sku}${kindText(v.attributes) && ` (${kindText(v.attributes)})`}`;
/** Whether orders can take it now. */
export const isSold = (p: Pick<Product, 'status'>, v: Pick<Variant, 'status'>): boolean => p.status === 'active' && v.status === 'active';
export const leftText = (left: number): string => (left > 0 ? `Còn ${left.toLocaleString('vi-VN')}` : 'Hết hàng');
/** "150.000 ₫", or "150.000 ₫ – 180.000 ₫" for variants with different prices. The texts are compared, never the amounts as numbers. */
export function priceText(variants: readonly Pick<Variant, 'price'>[]): string {
  const prices = [...new Set(variants.map((v) => v.price))].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  if (prices.length === 0) return '—';
  return prices.length === 1 ? formatVnd(prices[0]!) : `${formatVnd(prices[0]!)} – ${formatVnd(prices[prices.length - 1]!)}`;
}

/** The names that the variants of a product have, each once. Two that most goods need where there are none yet. */
export function attributeNames(variants: readonly Pick<Variant, 'attributes'>[]): string[] {
  const names = [...new Set(variants.flatMap((v) => Object.keys(v.attributes)))];
  return names.length > 0 ? names : ['Màu', 'Size'];
}

const MOST_PIECES = 1_000_000;
const pieces = (text: string): number | null => {
  const t = text.trim();
  const n = /^(\d{1,7}|\d{1,3}(\.\d{3})+)$/.test(t) ? Number(t.replaceAll('.', '')) : NaN;
  return n <= MOST_PIECES ? n : null;
};
/** "+5", "5", "-3", "1.000"; null when it is no number of pieces. Nothing typed is 0. */
export function typedStockChange(text: string): number | null {
  const t = text.trim();
  if (t === '') return 0;
  const n = pieces(t.replace(/^[+\-−–]\s*/, ''));
  return n === null ? null : /^[\-−–]/.test(t) ? -n : n;
}

export type GoodsProblem = 'NOTHING' | 'NAME' | 'SKU' | 'SKU_TWICE' | 'PRICE' | 'STOCK' | 'STOCK_CHANGE' | 'BELOW_ZERO' | 'WEIGHT' | 'ATTRIBUTES';
export const GOODS_PROBLEM_TEXT: Readonly<Record<GoodsProblem, string>> = {
  NOTHING: '',
  NAME: 'Nhập tên hàng.',
  SKU: 'SKU gồm chữ không dấu, số, dấu chấm, gạch ngang hoặc gạch dưới, ví dụ AO-DO-M.',
  SKU_TWICE: 'Hai loại đang có cùng một SKU. Mỗi loại cần một SKU riêng.',
  PRICE: 'Giá phải là số đồng tròn, ví dụ 150000.',
  STOCK: 'Số lượng phải là số nguyên từ 0 tới 1.000.000.',
  STOCK_CHANGE: 'Gõ số cái thêm vào hoặc bớt đi, ví dụ +5 hoặc -3.',
  BELOW_ZERO: 'Kho không còn đủ để bớt chừng đó.',
  WEIGHT: 'Cân nặng là số gam tròn, từ 1 tới 100.000. Chưa biết thì để trống.',
  ATTRIBUTES: 'Mỗi đặc điểm chỉ tới 100 chữ.',
};
type Asked = { body: Record<string, unknown> } | { problem: GoodsProblem };
const asked = (body: Record<string, unknown>): Asked => (Object.keys(body).length === 0 ? { problem: 'NOTHING' } : { body });

/** A weight as it is typed: null for none, undefined when it is no weight. */
const typedWeight = (text: string): number | null | undefined => {
  if (text.trim() === '') return null;
  const n = pieces(text);
  return n !== null && n >= 1 && n <= 100_000 ? n : undefined;
};
/** Only those that say something. */
const saidOf = (attributes: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(attributes).flatMap(([name, text]) => (text.trim() ? [[name, text.trim()]] : [])));
const sameAttributes = (a: Record<string, string>, b: Record<string, string>): boolean => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);

export type ProductDraft = Record<'name' | 'description', string>;
export const productDraft = (p: Product): ProductDraft => ({ name: p.name, description: p.description ?? '' });
/** Only what differs. */
export function productPatch(p: Product, typed: ProductDraft): Asked {
  const name = typed.name.trim();
  const description = typed.description.trim() || null;
  if (!name) return { problem: 'NAME' };
  return asked({ ...(name === p.name ? {} : { name }), ...(description === (p.description?.trim() || null) ? {} : { description }) });
}

/** The fields of a variant as they are typed; `attributes` has one text for each name that the form shows. */
export interface VariantDraft {
  price: string;
  weightG: string;
  attributes: Record<string, string>;
}
/** Only what differs. The stock goes as a change, so pieces that were sold since the page was loaded are not lost. */
export function variantPatch(v: Variant, typed: VariantDraft & { stockChange: string }): Asked {
  const price = typedVnd(typed.price);
  if (price === null) return { problem: 'PRICE' };
  const weightG = typedWeight(typed.weightG);
  if (weightG === undefined) return { problem: 'WEIGHT' };
  // One that the form does not show stays.
  const attributes = saidOf({ ...v.attributes, ...typed.attributes });
  if (Object.values(attributes).some((a) => a.length > 100)) return { problem: 'ATTRIBUTES' };
  const stockChange = typedStockChange(typed.stockChange);
  if (stockChange === null) return { problem: 'STOCK_CHANGE' };
  if (v.sellableQty + stockChange < 0) return { problem: 'BELOW_ZERO' };
  return asked({
    ...(price === v.price ? {} : { price }),
    ...(weightG === v.weightG ? {} : { weightG }),
    ...(sameAttributes(attributes, saidOf(v.attributes)) ? {} : { attributes }),
    ...(stockChange === 0 ? {} : { stockChange }),
  });
}

export interface NewVariantDraft extends VariantDraft {
  sku: string;
  stock: string;
}
export const emptyVariant = (names: readonly string[]): NewVariantDraft => ({ sku: '', stock: '', price: '', weightG: '', attributes: Object.fromEntries(names.map((n) => [n, ''])) });
/** With a box for each of these names, which another variant may have got since the form was opened. */
export const withNames = (d: NewVariantDraft, names: readonly string[]): NewVariantDraft => ({ ...d, attributes: { ...emptyVariant(names).attributes, ...d.attributes } });
export function newVariantBody(d: NewVariantDraft): Asked {
  const sku = d.sku.trim();
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(sku)) return { problem: 'SKU' };
  const price = typedVnd(d.price);
  if (price === null) return { problem: 'PRICE' };
  const sellableQty = pieces(d.stock);
  if (sellableQty === null) return { problem: 'STOCK' };
  const weightG = typedWeight(d.weightG);
  if (weightG === undefined) return { problem: 'WEIGHT' };
  const attributes = saidOf(d.attributes);
  if (Object.values(attributes).some((a) => a.length > 100)) return { problem: 'ATTRIBUTES' };
  return { body: { sku, attributes, price, weightG, sellableQty } };
}
/** A product goes out with its variants in one call, so a repeat is refused because its SKUs are taken. `at`: the variant that is not ready. */
export function newProductBody(d: ProductDraft & { variants: NewVariantDraft[] }): { body: Record<string, unknown> } | { problem: GoodsProblem; at?: number } {
  const name = d.name.trim();
  if (!name) return { problem: 'NAME' };
  const variants: Record<string, unknown>[] = [];
  for (const [at, v] of d.variants.entries()) {
    const made = newVariantBody(v);
    if ('problem' in made) return { ...made, at };
    if (variants.some((other) => other.sku === made.body.sku)) return { problem: 'SKU_TWICE', at };
    variants.push(made.body);
  }
  return { body: { name, description: d.description.trim() || null, variants } };
}

/** Goods that a live code can stand for, as little of them as the form shows. */
export interface FoundProduct {
  id: string;
  name: string;
  /** "AO-M (Đỏ, M) · 150.000 ₫ · Còn 5" */
  variants: string[];
}
export const foundProduct = (p: Product): FoundProduct => ({
  id: p.id,
  name: p.name,
  variants: p.variants.filter((v) => isSold(p, v)).map((v) => `${variantText(v)} · ${formatVnd(v.price)} · ${leftText(v.sellableQty)}`),
});
