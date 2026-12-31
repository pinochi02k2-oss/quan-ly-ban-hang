import type { Money } from '../../../shared/domain/money';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import type { FinancialSummary, LedgerTransaction } from '../../payments/application/order-financials';

export type OrderStatus = 'DRAFT' | 'CONFIRMED' | 'CANCELLED';
export type OrderSource = 'MANUAL' | 'COMMENT' | 'REVIEW';
export type ItemStatus = 'ACTIVE' | 'WAITLISTED' | 'REMOVED';

export interface OrderRow {
  id: string;
  customerId: string;
  livestreamId: string | null;
  source: OrderSource;
  sourceRef: string | null;
  status: OrderStatus;
  shipAddressId: string | null;
  shipAddressEnc: string | null;
  shippingFee: Money;
  orderDiscount: Money;
  notes: string | null;
  exceptionCodes: string[];
  cancelReason: string | null;
  cancelledAt: Date | null;
  /** Every change raises it, a change of status too: the ETag. */
  version: number;
  /** Raised by the database when something changes that a snapshot freezes (0063). Only for comparing a snapshot with its order. */
  contentVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ItemRow {
  id: string;
  orderId: string;
  variantId: string;
  sku: string;
  productName: string;
  quantity: number;
  unitPrice: Money;
  lineDiscount: Money;
  sourceCommentId: string | null;
  status: ItemStatus;
}

/** Which orders the list with the names of the buyers shows, the newest first. */
export interface WorklistQuery {
  /** Only orders of a livestream that are not cancelled, have goods and no address. */
  withoutAddress: boolean;
  customerId: string | null;
  /** Only orders of buyers with this phone number, or with all these words in their name or in the name of one of their recipients. */
  buyer: { phoneHmac: string } | { words: string[] } | null;
  after: KeysetPosition | null;
  limit: number;
}
export interface WorklistRow {
  order: OrderRow;
  buyer: { name: string; platforms: string[] };
  livestreamTitle: string | null;
}

/** Frozen delivery address: encrypted as a whole; codes and phone hash kept clear for routing/search. */
export interface ShipAddressSnapshot {
  addressId: string;
  enc: string;
  provinceCode: string;
  wardCode: string;
  phoneHmac: string;
}

export interface NewOrderRow {
  tenantId: string;
  customerId: string;
  livestreamId: string | null;
  source: OrderSource;
  sourceRef: string | null;
  shipAddress: ShipAddressSnapshot | null;
  shippingFee: Money;
  orderDiscount: Money;
  notes: string | null;
  createdBy: string | null;
}

export interface NewItemRow {
  tenantId: string;
  orderId: string;
  variantId: string;
  sku: string;
  productName: string;
  quantity: number;
  unitPrice: Money;
  lineDiscount: Money;
  sourceCommentId: string | null;
  status: ItemStatus;
}

/** The record of one more order that a person opened for a buyer beside their first one in a livestream (ADR-016 T-11). Written once. */
export interface NewLaterOrder {
  tenantId: string;
  orderId: string;
  original: { id: string; contentVersion: number; was: 'SUBMITTED' | 'CANCELLED' };
  livestreamId: string;
  reviewItemId: string;
  createdBy: string;
}

export interface LaterOrderRow {
  orderId: string;
  originalOrderId: string;
  /** 2 for the second order of the buyer in the livestream, and so on. */
  no: number;
  status: OrderStatus;
  /** The note of the review item, where an erasure of the buyer reaches it. */
  reason: string | null;
  createdBy: string;
  createdAt: Date;
}

export interface CancelLock {
  /** An open request about the order. */
  requestId: string | null;
  /** Its content is locked, and the carrier has not reported the end of the parcel that counts, or something else of it is open (11.E-B5). */
  locked: boolean;
}

export abstract class OrderRepository {
  /** Returns undefined when an order with the same (source, sourceRef) already exists (idempotent creation). */
  abstract insertOrder(tx: Tx, p: NewOrderRow): Promise<string | undefined>;
  abstract findBySource(tx: Tx, source: OrderSource, sourceRef: string): Promise<OrderRow | undefined>;
  /** `lock` takes a row lock so concurrent edits of one order run one after another. */
  abstract getOrder(tx: Tx, id: string, lock?: boolean): Promise<OrderRow | undefined>;
  /** The orders by id; `lock` takes their row locks in that order. */
  abstract getOrders(tx: Tx, ids: readonly string[], lock?: boolean): Promise<OrderRow[]>;
  /**
   * The orders that a decision approves, locked by ascending id (R-05), as they are once the locks are held; a cancelled one is left out.
   * FOR NO KEY UPDATE: a change of one of them waits for the commit; a row that only refers to it, for example of a carrier, does not.
   */
  abstract lockForDecision(tx: Tx, ids: readonly string[]): Promise<OrderRow[]>;
  /** DRAFT → CONFIRMED, `version` + 1, for those of these orders that are drafts. Returns how many. The caller holds their locks. */
  abstract confirmDrafts(tx: Tx, ids: readonly string[]): Promise<number>;
  /**
   * Those of these orders whose content is locked (ADR-016 D2.4): a carrier has them or may have them, a late waybill was kept, or a hold is
   * open. The caller holds the locks of the orders. Each of these rows is written under the lock of its order, so it is seen here, or it
   * waits for the commit.
   */
  abstract lockedOrders(tx: Tx, ids: readonly string[]): Promise<ReadonlySet<string>>;
  /** What stands against a direct cancellation of this order. The caller holds the lock of the order. */
  abstract cancelLock(tx: Tx, id: string): Promise<CancelLock>;
  /**
   * Whether there is a parcel for this order, may be one, or may be one in a moment: its content is locked, or it is approved in a version
   * that is being sent and has no answer yet. The caller holds the lock of the order, so no submission of it is under way.
   */
  abstract mayHaveParcel(tx: Tx, id: string): Promise<boolean>;
  /** DRAFT and CONFIRMED orders (their payment summaries follow policy changes). */
  abstract openOrderIds(tx: Tx): Promise<string[]>;
  /**
   * Non-cancelled orders of a livestream, oldest first (the export scope, EXCEL §2.1). `lock` first locks them by ascending id
   * (R-05) FOR KEY SHARE, as the foreign key of an export item does: an edit or a payment of one of them (FOR UPDATE) waits for
   * the commit, and what was written to it before is in the result. An order added meanwhile is not.
   */
  abstract livestreamOrders(tx: Tx, livestreamId: string, lock?: boolean): Promise<OrderRow[]>;
  /** Locks orders of a livestream for change, whatever their status, by ascending id (R-05): all of them, or those of these customers. */
  abstract lockLivestreamOrders(tx: Tx, livestreamId: string, customerIds?: readonly string[]): Promise<void>;
  /** The orders of one buyer in a livestream, whatever their status, the newest first; so the first of all is the last one here. */
  abstract ordersOfBuyer(tx: Tx, livestreamId: string, customerId: string): Promise<OrderRow[]>;
  /** Returns the number of the new order. The caller holds the livestream, so two of them never take the same one. */
  abstract addLaterOrder(tx: Tx, p: NewLaterOrder): Promise<number>;
  /** The records that name this order: its own when it is a later one, or those of the orders beside it. By number. */
  abstract laterOrders(tx: Tx, orderId: string): Promise<LaterOrderRow[]>;
  /** The newest first. */
  abstract listOrders(tx: Tx, p: { status?: OrderStatus; customerId?: string; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<OrderRow>>;
  abstract worklist(tx: Tx, q: WorklistQuery): Promise<KeysetPage<WorklistRow>>;
  /** Where an order stands in these lists. */
  abstract positionOf(tx: Tx, id: string): Promise<KeysetPosition | undefined>;
  /** The live codes under which the goods of these orders were shown in their livestream, by line. A line without one is absent. */
  abstract liveCodesOf(tx: Tx, orderIds: string[]): Promise<Map<string, string[]>>;
  /** Returns false on a version mismatch. Always bumps the version. */
  abstract updateOrder(
    tx: Tx,
    id: string,
    expectedVersion: number,
    patch: {
      shipAddress?: ShipAddressSnapshot;
      shippingFee?: Money;
      orderDiscount?: Money;
      notes?: string | null;
      status?: OrderStatus;
      cancelReason?: string;
    },
  ): Promise<boolean>;

  abstract itemsFor(tx: Tx, orderIds: string[]): Promise<ItemRow[]>;
  abstract getItem(tx: Tx, id: string): Promise<ItemRow | undefined>;
  /** Throws a conflict when the source comment already produced an order item. */
  abstract addItem(tx: Tx, p: NewItemRow): Promise<string>;
  abstract updateItem(tx: Tx, id: string, patch: { quantity?: number; lineDiscount?: Money; status?: ItemStatus }): Promise<void>;

  abstract activeReservation(tx: Tx, itemId: string): Promise<{ id: string; quantity: number } | undefined>;
  abstract createReservation(tx: Tx, p: { tenantId: string; variantId: string; itemId: string; quantity: number }): Promise<void>;
  abstract setReservationQuantity(tx: Tx, reservationId: string, quantity: number): Promise<void>;
  abstract releaseReservation(tx: Tx, reservationId: string): Promise<void>;

  /** The payment ledger of the given orders (all statuses), as calculator input. Read-only here. */
  abstract ledgerFor(tx: Tx, orderIds: string[]): Promise<(LedgerTransaction & { orderId: string })[]>;
  /** Upserts the order_payment_summaries projection (FINANCIAL §4) of the given orders (by order id). */
  abstract saveSummaries(tx: Tx, tenantId: string, summaries: ReadonlyMap<string, FinancialSummary>): Promise<void>;
}
