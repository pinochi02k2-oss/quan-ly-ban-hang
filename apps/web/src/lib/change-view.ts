import { formatVnd } from './format';
import { activeItems } from './change-form';
import type { Obstacle, OrderContent, Part, RequestDetail, ShipTo } from './order-changes';

/** What the pages about a request show of an order, line by line (step E4 of 11.E). Display only: no amount is computed here. */

interface Content {
  /** The buyer was erased, and with it the address and the notes. */
  erased: boolean;
  address: ShipTo | null;
  notes: string | null;
  goods: { name: string; sku: string; quantity: number }[];
  shippingFee: string;
  orderDiscount: string;
  lineDiscounts: { itemId: string; name: string; amount: string }[];
}

/** The order as it is now. */
export const contentOf = (o: OrderContent): Content => ({
  erased: false,
  address: o.shipTo,
  notes: o.notes,
  goods: activeItems(o).map((i) => ({ name: i.productName, sku: i.sku, quantity: i.quantity })),
  shippingFee: o.shippingFee,
  orderDiscount: o.orderDiscount,
  lineDiscounts: activeItems(o).map((i) => ({ itemId: i.id, name: i.productName, amount: i.lineDiscount })),
});

/** What the parcel holds, as the request knows it. */
export const heldContent = ({ address, notes, goods, money }: NonNullable<RequestDetail['before']>, erased: boolean): Content => ({
  erased,
  address,
  notes,
  goods,
  shippingFee: money.shippingFee,
  orderDiscount: money.orderDiscount,
  lineDiscounts: money.lineDiscounts.map((l) => ({ itemId: l.itemId, name: goods.find((g) => g.itemId === l.itemId)?.name ?? 'một dòng hàng', amount: l.lineDiscount })),
});

/** `street` is the address in one line, with the names of its ward and province. */
const addressLines = (a: ShipTo | null, street: string): string[] => (a ? [a.recipientName, a.phone, street] : ['Chưa có địa chỉ']);
const isGone = (part: Part, erased: boolean) => erased && (part === 'ADDRESS' || part === 'NOTES');
const GONE = 'Đã xoá';

/** A whole part, as somebody types it on the portal of the carrier. A line without a discount is left out, unless it has one in `beside`. */
export function partLines(part: Part, c: Content, street: string, beside: Content = c): string[] {
  if (isGone(part, c.erased)) return [GONE];
  if (part === 'ADDRESS') return addressLines(c.address, street);
  if (part === 'NOTES') return [c.notes ?? 'Không có ghi chú'];
  if (part === 'GOODS') return c.goods.map((g) => `${g.name} (${g.sku}) × ${g.quantity}`);
  const discounted = new Set([...c.lineDiscounts, ...beside.lineDiscounts].filter((l) => l.amount !== '0').map((l) => l.itemId));
  return [`Phí giao: ${formatVnd(c.shippingFee)}`, `Giảm cả đơn: ${formatVnd(c.orderDiscount)}`, ...c.lineDiscounts.filter((l) => discounted.has(l.itemId)).map((l) => `Giảm ${l.name}: ${formatVnd(l.amount)}`)];
}

/** What a request asks for in one part. */
export function changeLines(part: Part, { change, before, erased }: Pick<RequestDetail, 'change' | 'before' | 'erased'>, street: string): string[] {
  if (!change || !before) return [];
  if (isGone(part, erased)) return [GONE];
  if (part === 'ADDRESS') return change.address ? addressLines(change.address, street) : [];
  if (part === 'NOTES') return [change.notes ?? 'Bỏ ghi chú'];
  if (part === 'GOODS') return (change.goods ?? []).map((g) => `${g.name} (${g.sku}): ${g.from} → ${g.to === 0 ? 'bỏ khỏi đơn' : g.to}`);
  const step = (what: string, s: { from: string; to: string } | undefined) => (s ? [`${what}: ${formatVnd(s.from)} → ${formatVnd(s.to)}`] : []);
  const nameOf = (itemId: string) => [...before.goods, ...(change.goods ?? [])].find((g) => g.itemId === itemId)?.name ?? 'một dòng hàng';
  return [...step('Phí giao', change.money?.shippingFee), ...step('Giảm cả đơn', change.money?.orderDiscount), ...(change.money?.lineDiscounts ?? []).flatMap((l) => step(`Giảm ${nameOf(l.itemId)}`, l))];
}

/** The request that stands in the way, for a link to it. */
export const blockingRequest = (o: Obstacle | null): string | null => (typeof o?.details.changeRequestId === 'string' ? o.details.changeRequestId : null);
