import { createHash } from 'node:crypto';

/**
 * Frozen export rows and their hashes (EXCEL_EXPORT_SPECIFICATION §1–§3). Pure.
 * A row holds every field File A/B show for one order; money values are decimal strings copied from
 * the calculator output — nothing here computes money.
 */
export interface FrozenRow {
  orderRef: string;
  customerName: string;
  phone: string;
  provinceCode: string;
  provinceName: string;
  districtCode: string;
  wardCode: string;
  wardName: string;
  addressLine: string;
  products: string[];
  variants: string[];
  quantities: number[];
  deliveryNotes: string;
  shippingPreference: string;
}

export interface FrozenMoney {
  merchandiseTotal: string;
  verifiedDeposits: string;
  netVerifiedPaid: string;
  outstandingMerchandise: string;
  finalCod: string;
  paymentStatus: string;
  blocksSubmission: boolean;
  calcVersion: string;
  reasonCodes: string[];
}

export interface FrozenItem {
  orderId: string;
  /** How often the content of the order had changed (`content_version`, 0063). The name is older and part of the hash. */
  orderVersion: number;
  row: FrozenRow;
  money: FrozenMoney;
  addressResult: 'VALID' | 'NEEDS_REVIEW' | 'INVALID';
  exceptionCodes: ExceptionCode[];
}

export type ExceptionCode =
  | 'ALREADY_SUBMITTED'
  | 'ADDRESS_INVALID'
  | 'ADDRESS_NEEDS_REVIEW'
  | 'PAYMENT_REVIEW_REQUIRED'
  | 'REFUND_PENDING'
  | 'DEPOSIT_REQUIRED_MISSING'
  | 'STOCK_CONFLICT'
  | 'NO_ITEMS'
  | 'ZERO_VALUE_ORDER';

/** EXCEL §2.5 exception codes, sorted, from facts already computed elsewhere. */
export function exceptionCodes(p: { addressResult: FrozenItem['addressResult']; money: FrozenMoney; hasWaitlistedItems: boolean; hasActiveItems: boolean; carrierLocked: boolean }): ExceptionCode[] {
  const out = new Set<ExceptionCode>();
  // ADR-016 D2.3: the order already has a live carrier submission elsewhere: listed in File A, never approvable or in File B.
  if (p.carrierLocked) out.add('ALREADY_SUBMITTED');
  if (p.addressResult === 'INVALID') out.add('ADDRESS_INVALID');
  if (p.addressResult === 'NEEDS_REVIEW') out.add('ADDRESS_NEEDS_REVIEW');
  if (p.money.paymentStatus === 'PAYMENT_REVIEW_REQUIRED') out.add('PAYMENT_REVIEW_REQUIRED');
  if (p.money.paymentStatus === 'REFUND_PENDING') out.add('REFUND_PENDING');
  if (p.money.reasonCodes.includes('DEPOSIT_REQUIRED_MISSING') && p.money.blocksSubmission) out.add('DEPOSIT_REQUIRED_MISSING');
  if (p.hasWaitlistedItems) out.add('STOCK_CONFLICT');
  // Nothing to pack: no line at all, or every line waits for stock (the same rule as the warning NO_ITEMS of an order).
  if (!p.hasActiveItems) out.add('NO_ITEMS');
  if (p.money.reasonCodes.includes('ZERO_VALUE_ORDER')) out.add('ZERO_VALUE_ORDER');
  return [...out].sort();
}

/** JSON with object keys sorted at every level: the same data always gives the same bytes. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function itemHash(i: FrozenItem): string {
  return sha256(canonicalJson(i));
}

/** Whether an order is still what a version froze of it: its content, its money and what stands against it. */
export function sameAsFrozen(live: FrozenItem | undefined, frozen: { orderVersion: number; finalCod: string; itemHash: string }): boolean {
  return live !== undefined && live.orderVersion === frozen.orderVersion && live.money.finalCod === frozen.finalCod && itemHash(live) === frozen.itemHash;
}

/** content_hash: over the ordered (order id, item hash) list, so any change in any item, or in membership or order, shows. */
export function contentHash(items: readonly FrozenItem[]): string {
  return sha256(canonicalJson(items.map((i) => [i.orderId, itemHash(i)])));
}
