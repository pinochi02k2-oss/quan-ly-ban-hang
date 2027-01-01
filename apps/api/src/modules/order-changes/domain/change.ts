import { Money } from '../../../shared/domain/money';

/**
 * What a request may change on an order that a carrier has (ADR-016 §3.3 point 6 and §3.10, 11.E-B9 and B10). Pure.
 *
 * A change has four parts. Goods are quantities and removed lines; money is the shipping fee, the discount of the order and those of its
 * lines. The carrier can take over one part and refuse another, so every rule below is about one part.
 */
export const PARTS = ['ADDRESS', 'NOTES', 'GOODS', 'MONEY'] as const;
export type Part = (typeof PARTS)[number];

/** The parcel as a request sees it: the last sending failed for certain, there is no shipment yet, or the state of the shipment. */
export const PARCEL_STATES = [
  'SENDING_FAILED',
  'NO_SHIPMENT',
  'CREATED',
  'PICKUP_PENDING',
  'PICKED_UP',
  'IN_TRANSIT',
  'AT_DELIVERY_HUB',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'DELIVERY_FAILED',
  'RETURNING',
  'RETURNED',
  'CANCELLED',
] as const;
export type ParcelState = (typeof PARCEL_STATES)[number];

interface Allowed {
  /** Another address, other notes, other money. */
  change: boolean;
  /** Less of a product, or a line taken out. */
  lessGoods: boolean;
  /** Back to what the parcel holds, for a part that the carrier did not carry out. */
  undo: boolean;
}
const NOT_PICKED_UP: Allowed = { change: true, lessGoods: true, undo: true };
const ON_ITS_WAY: Allowed = { change: true, lessGoods: false, undo: true };
const ENDED: Allowed = { change: false, lessGoods: false, undo: false };

/** 11.E-B9, the table. */
export const ALLOWED: Readonly<Record<ParcelState, Allowed>> = {
  SENDING_FAILED: { change: true, lessGoods: true, undo: false }, // nothing is at the carrier, so there is nothing to go back to
  NO_SHIPMENT: NOT_PICKED_UP,
  CREATED: NOT_PICKED_UP,
  PICKUP_PENDING: NOT_PICKED_UP,
  PICKED_UP: ON_ITS_WAY,
  IN_TRANSIT: ON_ITS_WAY,
  AT_DELIVERY_HUB: ON_ITS_WAY,
  OUT_FOR_DELIVERY: ON_ITS_WAY,
  DELIVERY_FAILED: ON_ITS_WAY,
  DELIVERED: { change: false, lessGoods: false, undo: true },
  RETURNING: ENDED,
  RETURNED: ENDED,
  CANCELLED: ENDED,
};

export type Outcome = 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';

/** Exactly one of the two: a carrier row, or a late waybill that was kept. */
export interface ParcelRef {
  resultId: string | null;
  adoptionId: string | null;
}
export const sameParcel = (a: ParcelRef, b: ParcelRef): boolean => a.resultId === b.resultId && a.adoptionId === b.adoptionId;

/** A change that was applied to the order after the content of the parcel had been frozen. */
export interface AppliedChange {
  id: string;
  parts: readonly Part[];
  undoParts: readonly Part[];
  /** The parcel that it was asked about. */
  parcel: ParcelRef;
  /** The latest outcome of each part on the portal, for the parcel that counts now. */
  outcomes: Partial<Record<Part, Outcome>>;
}

const isAbout = (part: Part) => (c: AppliedChange) => c.parts.includes(part) || c.undoParts.includes(part);
/** The latest of these changes that touched the part. `applied` has the oldest change first. */
export const lastAbout = (part: Part, applied: readonly AppliedChange[]): AppliedChange | undefined => applied.findLast(isAbout(part));

/**
 * Where to read what the parcel holds of this part: `ORDER` for the order as it is, `UNKNOWN` when nobody has said yet what the carrier
 * did, otherwise the id of the request whose `before` it is.
 */
export function basisOf(part: Part, applied: readonly AppliedChange[], parcel: ParcelRef): string {
  const last = lastAbout(part, applied);
  if (!last || last.undoParts.includes(part)) return 'ORDER';
  const outcome = last.outcomes[part];
  if (outcome === 'SUCCEEDED') return 'ORDER';
  if (outcome !== 'FAILED') return 'UNKNOWN';
  if (sameParcel(last.parcel, parcel)) return last.id;
  // A late waybill was kept since. None of these changes were asked for with it in mind, so it holds what was there before the first one.
  return applied.find((c) => c.parts.includes(part))!.id;
}

export interface Address {
  addressId: string;
  recipientName: string;
  phone: string;
  provinceCode: string;
  districtCode: string | null;
  wardCode: string;
  line: string;
}

export interface Line {
  itemId: string;
  sku: string;
  name: string;
  unitPrice: Money;
  quantity: number;
  lineDiscount: Money;
  status: 'ACTIVE' | 'WAITLISTED' | 'REMOVED';
}

/** The order as it is, with every line, removed ones too. */
export interface OrderContent {
  address: Address | null;
  notes: string | null;
  lines: readonly Line[];
  shippingFee: Money;
  orderDiscount: Money;
}

/** What the parcel holds. A line that is not here is not in it. */
export interface HeldContent {
  ADDRESS: Address | null;
  NOTES: string | null;
  GOODS: readonly { itemId: string; quantity: number }[];
  MONEY: { shippingFee: Money; orderDiscount: Money; lines: readonly { itemId: string; discount: Money }[] };
}

export function heldAsOrdered(o: OrderContent): HeldContent {
  const active = o.lines.filter((l) => l.status === 'ACTIVE');
  return {
    ADDRESS: o.address,
    NOTES: o.notes,
    GOODS: active.map((l) => ({ itemId: l.itemId, quantity: l.quantity })),
    MONEY: { shippingFee: o.shippingFee, orderDiscount: o.orderDiscount, lines: active.map((l) => ({ itemId: l.itemId, discount: l.lineDiscount })) },
  };
}

/** What somebody asks for. A part is either changed or undone. */
export interface Wish {
  address?: Address;
  notes?: string | null;
  shippingFee?: Money;
  orderDiscount?: Money;
  lines: readonly { itemId: string; quantity?: number; remove?: boolean; lineDiscount?: Money }[];
  undo: readonly Part[];
}

/** The parts that a wish names, whether or not they differ from the order. */
export function changedParts(w: Wish): Part[] {
  const named: Record<Part, boolean> = {
    ADDRESS: w.address !== undefined,
    NOTES: w.notes !== undefined,
    GOODS: w.lines.some((l) => l.quantity !== undefined || l.remove === true),
    MONEY: w.shippingFee !== undefined || w.orderDiscount !== undefined || w.lines.some((l) => l.lineDiscount !== undefined),
  };
  return PARTS.filter((p) => named[p]);
}

interface Step<T> {
  from: T;
  to: T;
}
/** What the approval stores, value by value. A quantity of 0 is a line that is not in the order. */
export interface Proposal {
  address?: Address;
  notes?: string | null;
  goods?: ({ itemId: string } & Step<number>)[];
  money?: { shippingFee?: Step<Money>; orderDiscount?: Step<Money>; lines?: ({ itemId: string } & Step<Money>)[] };
}

export interface Refusal {
  /** `invalid`: this body is wrong for every order. `conflict`: it does not fit the order or the parcel. */
  kind: 'invalid' | 'conflict';
  code: string;
  details: Record<string, unknown>;
}
export type Proposed = { ok: true; parts: Part[]; undoParts: Part[]; proposal: Proposal; after: OrderContent } | ({ ok: false } & Refusal);

const refuse = (code: string, details: Record<string, unknown> = {}, kind: Refusal['kind'] = 'conflict') => ({ ok: false as const, kind, code, details });
/** For the parcel only the text counts, not which address of the buyer it came from. */
const sameAddress = (a: Address | null, b: Address) => a !== null && (['recipientName', 'phone', 'provinceCode', 'districtCode', 'wardCode', 'line'] as const).every((k) => a[k] === b[k]);
const step = (from: Money, to: Money | undefined): Step<Money> | undefined => (to === undefined || to.equals(from) ? undefined : { from, to });

/** Whether the parcel allows these parts in this state (11.E-B9). */
export function parcelRefusal(state: ParcelState, parts: readonly Part[], undoParts: readonly Part[]): Refusal | null {
  const may = ALLOWED[state];
  for (const part of parts) if (!(part === 'GOODS' ? may.lessGoods : may.change)) return { kind: 'conflict', code: 'CHANGE_NOT_POSSIBLE', details: { part, parcelState: state } };
  if (undoParts.length > 0 && !may.undo) return { kind: 'conflict', code: state === 'SENDING_FAILED' ? 'UNDO_NOT_NEEDED' : 'CHANGE_NOT_POSSIBLE', details: { part: undoParts[0], parcelState: state } };
  return null;
}

/**
 * Turns a wish into the values that an approval would store. It never adds goods and never takes the last product out: goods on top are a
 * new order, and an order without a product is cancelled. An undo takes a part back to what the parcel holds, at the old price and discount.
 */
export function propose(order: OrderContent, held: HeldContent, wish: Wish): Proposed {
  const parts = changedParts(wish);
  const undoParts = PARTS.filter((p) => wish.undo.includes(p));
  if (parts.length + undoParts.length === 0) return refuse('CHANGE_WITHOUT_EFFECT', {}, 'invalid');
  const both = parts.find((p) => undoParts.includes(p));
  if (both) return refuse('PART_CHANGED_AND_UNDONE', { part: both }, 'invalid');

  const proposal: Proposal = {};
  const without = (part: Part) => refuse(undoParts.includes(part) ? 'UNDO_NOT_NEEDED' : 'CHANGE_WITHOUT_EFFECT', { part });
  const touches = (part: Part) => parts.includes(part) || undoParts.includes(part);

  if (touches('ADDRESS')) {
    const to = undoParts.includes('ADDRESS') ? held.ADDRESS : wish.address!;
    if (to === null || sameAddress(order.address, to)) return without('ADDRESS');
    proposal.address = to;
  }
  if (touches('NOTES')) {
    const to = undoParts.includes('NOTES') ? held.NOTES : (wish.notes ?? null);
    if ((to || null) === (order.notes || null)) return without('NOTES');
    proposal.notes = to || null;
  }

  const lines = new Map(order.lines.map((l) => [l.itemId, l]));
  for (const l of wish.lines) {
    const now = lines.get(l.itemId);
    if (!now) return refuse('UNKNOWN_ITEM', { itemId: l.itemId }, 'invalid');
    if (now.status !== 'ACTIVE') return refuse('ITEM_NOT_ACTIVE', { itemId: l.itemId, status: now.status });
  }
  if (touches('GOODS')) {
    const inOrder = (l: Line) => (l.status === 'ACTIVE' ? l.quantity : 0);
    const wanted = undoParts.includes('GOODS')
      ? order.lines.map((l) => ({ l, to: held.GOODS.find((h) => h.itemId === l.itemId)?.quantity ?? 0 }))
      : wish.lines.filter((l) => l.quantity !== undefined || l.remove).map((w) => ({ l: lines.get(w.itemId)!, to: w.remove ? 0 : w.quantity! }));
    const more = parts.includes('GOODS') && wanted.find(({ l, to }) => to > inOrder(l));
    if (more) return refuse('CHANGE_CANNOT_ADD_GOODS', { itemId: more.l.itemId });
    const goods = wanted.filter(({ l, to }) => to !== inOrder(l)).map(({ l, to }) => ({ itemId: l.itemId, from: inOrder(l), to }));
    if (goods.length === 0) return without('GOODS');
    proposal.goods = goods;
    for (const g of goods) lines.set(g.itemId, { ...lines.get(g.itemId)!, quantity: g.to || lines.get(g.itemId)!.quantity, status: g.to === 0 ? 'REMOVED' : 'ACTIVE' });
  }
  if (touches('MONEY')) {
    const undo = undoParts.includes('MONEY');
    // The discount of a line that is not in the order (any more) means nothing.
    const discounts = (undo ? held.MONEY.lines.map((l) => ({ itemId: l.itemId, to: l.discount })) : wish.lines.flatMap((l) => (l.lineDiscount ? [{ itemId: l.itemId, to: l.lineDiscount }] : []))).filter((l) => lines.get(l.itemId)?.status === 'ACTIVE');
    const money = {
      shippingFee: step(order.shippingFee, undo ? held.MONEY.shippingFee : wish.shippingFee),
      orderDiscount: step(order.orderDiscount, undo ? held.MONEY.orderDiscount : wish.orderDiscount),
      lines: discounts.flatMap(({ itemId, to }) => {
        const s = step(lines.get(itemId)!.lineDiscount, to);
        return s ? [{ itemId, ...s }] : [];
      }),
    };
    if (!money.shippingFee && !money.orderDiscount && money.lines.length === 0) return without('MONEY');
    proposal.money = money;
    for (const m of money.lines) lines.set(m.itemId, { ...lines.get(m.itemId)!, lineDiscount: m.to });
  }

  const after = [...lines.values()];
  if (!after.some((l) => l.status === 'ACTIVE')) return refuse('CHANGE_REMOVES_LAST_PRODUCT');
  const dear = after.find((l) => l.status === 'ACTIVE' && l.lineDiscount.compare(l.unitPrice.times(l.quantity)) > 0);
  if (dear) return refuse('LINE_DISCOUNT_TOO_LARGE', { itemId: dear.itemId });
  return {
    ok: true,
    parts,
    undoParts,
    proposal,
    after: {
      address: proposal.address ?? order.address,
      notes: proposal.notes === undefined ? order.notes : proposal.notes,
      lines: after,
      shippingFee: proposal.money?.shippingFee?.to ?? order.shippingFee,
      orderDiscount: proposal.money?.orderDiscount?.to ?? order.orderDiscount,
    },
  };
}

/**
 * Every way to take back nothing but some of these parts. One part may only go back beside another: the old discount of a line can be more
 * than what is left of its goods, or belong to a line that is out.
 */
export function waysBack(parts: readonly Part[], order: OrderContent, held: HeldContent): (Proposed & { ok: true })[] {
  const sets = parts.reduce<Part[][]>((all, part) => [...all, ...all.map((s) => [...s, part])], [[]]);
  return sets.map((undo) => propose(order, held, { lines: [], undo })).filter((p) => p.ok);
}

/** Whether a proposal takes something out of the parcel, so that it matters whether the carrier has picked it up. */
export const takesGoodsOut = (parts: readonly Part[]): boolean => parts.includes('GOODS');

export const FAILURE_REASONS = ['REFUSED', 'NOT_SUPPORTED', 'NOT_CARRIED_OUT', 'AFTER_PICKUP'] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/** Goods and money count as carried out only when the new COD is on the portal too (STEP_11E_PLAN §5, E1 point 6). */
export const needsCod = (part: Part): boolean => part === 'GOODS' || part === 'MONEY';

export type ApproverRefusal = 'OPERATOR_NOT_ALLOWED' | 'APPROVER_ROLE_MISSING' | 'APPROVER_NOT_ELIGIBLE' | 'SEPARATION_OF_DUTIES';
export const APPROVER_ROLE = 'order_change_approver';
export const APPROVER_PERMISSION = 'orders.change_request.approve';
/** Who may hold the role, and who must still be one of these when they use it (W-4). */
export const APPROVER_BASE_ROLES: readonly string[] = ['shop_owner', 'shop_manager'];

/**
 * Why somebody may not decide about a request, or null when they may (ADR-016 §3.6: X-1, Y-4, Z-3, W-4). `roles` are the roles of the
 * moment, read under the lock on the roles. Nobody decides about their own request, and that includes turning it down: whoever changed
 * their mind withdraws it.
 */
export function approverRefusal(p: { operator: boolean; mayApprove: boolean; roles: readonly string[]; userId: string; requestedBy: string }): ApproverRefusal | null {
  if (p.operator) return 'OPERATOR_NOT_ALLOWED';
  if (!p.mayApprove || !p.roles.includes(APPROVER_ROLE)) return 'APPROVER_ROLE_MISSING';
  if (!p.roles.some((r) => APPROVER_BASE_ROLES.includes(r))) return 'APPROVER_NOT_ELIGIBLE';
  if (p.userId === p.requestedBy) return 'SEPARATION_OF_DUTIES';
  return null;
}
