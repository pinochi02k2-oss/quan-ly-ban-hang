import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Money } from '../../../shared/domain/money';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { AppError, conflict, invalid } from '../../../shared/application/errors';
import { PiiCipher } from '../../../shared/application/pii';
import type { Tx } from '../../../shared/application/transaction';
import { CatalogRepository } from '../../catalog/application/ports';
import { CustomerRepository } from '../../customers/application/ports';
import { CustomerPii } from '../../customers/application/use-cases';
import { MONEY_POLICIES, PolicyReader } from '../../policies/application/policies';
import { computeOrderFinancials, type FinancialPolicy, type FinancialSummary, type LedgerTransaction, type PaymentStatus, type ReasonCode } from '../../payments/application/order-financials';
import { OrderRepository, type ItemRow, type ItemStatus, type NewLaterOrder, type NewOrderRow, type OrderRow, type OrderSource, type OrderStatus, type ShipAddressSnapshot } from './ports';

export interface ShipTo {
  addressId: string;
  recipientName: string;
  phone: string;
  provinceCode: string;
  districtCode: string | null;
  wardCode: string;
  line: string;
}

export interface ItemView {
  id: string;
  variantId: string;
  sku: string;
  productName: string;
  quantity: number;
  unitPrice: Money;
  lineDiscount: Money;
  sourceCommentId: string | null;
  status: ItemStatus;
}

/** The calculator's output, as the API shows it (money as decimal strings via Money.toJSON). */
export interface FinancialView {
  calcVersion: string;
  merchandiseTotal: Money;
  netVerifiedPaid: Money;
  outstandingMerchandise: Money;
  shippingFeeToCollect: Money;
  finalCod: Money;
  paymentStatus: PaymentStatus;
  blocksSubmission: boolean;
  reasonCodes: ReasonCode[];
}

export type OrderWarning = 'STOCK_SHORTAGE' | 'ADDRESS_MISSING' | 'NO_ITEMS';

export interface OrderView {
  id: string;
  customerId: string;
  livestreamId: string | null;
  source: OrderSource;
  sourceRef: string | null;
  status: OrderStatus;
  shipTo: ShipTo | null;
  shippingFee: Money;
  orderDiscount: Money;
  notes: string | null;
  exceptionCodes: string[];
  warnings: OrderWarning[];
  items: ItemView[];
  financial: FinancialView;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  cancelledAt: Date | null;
  cancelReason: string | null;
}

/** List view: no personal data. */
export type OrderSummaryView = Omit<OrderView, 'shipTo' | 'items' | 'notes'> & { itemCount: number };

export interface NewItemInput {
  variantId: string;
  quantity: number;
  lineDiscount: Money;
  sourceCommentId: string | null;
}

const shipToSnapshot = z.object({
  recipientName: z.string(),
  phone: z.string(),
  provinceCode: z.string(),
  districtCode: z.string().nullable(),
  wardCode: z.string(),
  line: z.string(),
});

/** Order mechanics need only the tenant, so system processing (webhooks) can use them without a user. */
export type TenantRef = Pick<AuthContext, 'tenantId'>;

const LOCKED = 'ORDER_LOCKED_AFTER_SUBMISSION';

export const versionConflict = () => new AppError('PRECONDITION_FAILED', 'VERSION_CONFLICT', 'The resource was changed by someone else');

/**
 * Shared order mechanics used by every order use case: stock reservation, address snapshots, the
 * financial view (always from OrderFinancialCalculator) and the edit guards.
 */
@Injectable()
export class OrderService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogRepository,
    private readonly customers: CustomerRepository,
    private readonly customerPii: CustomerPii,
    private readonly pii: PiiCipher,
    private readonly policies: PolicyReader,
  ) {}

  assertMutable(o: OrderRow): void {
    if (o.status === 'CANCELLED') throw conflict('ORDER_CANCELLED');
  }

  /**
   * Locks the order, checks it can change and that the caller saw the current version. When a carrier has it or may have it, it can only be
   * changed by a request that a second person approves (ADR-016 D2.4, §3.3 point 6).
   */
  async lockForChange(tx: Tx, id: string, expectedVersion: number): Promise<OrderRow | undefined> {
    const o = await this.lockAsSeen(tx, id, expectedVersion);
    if (o && (await this.orders.lockedOrders(tx, [id])).size > 0) throw conflict(LOCKED);
    return o;
  }

  /**
   * The same before a cancellation. It stays possible once the carrier itself has reported that the parcel was cancelled or came back
   * (11.E-B5); before that it takes a request, too.
   */
  async lockToCancel(tx: Tx, id: string, expectedVersion: number): Promise<OrderRow | undefined> {
    const o = await this.lockAsSeen(tx, id, expectedVersion);
    if (!o) return undefined;
    const { requestId, locked } = await this.orders.cancelLock(tx, id);
    if (requestId) throw conflict('CHANGE_REQUEST_OPEN', { changeRequestId: requestId });
    if (locked) throw conflict(LOCKED);
    return o;
  }

  private async lockAsSeen(tx: Tx, id: string, expectedVersion: number): Promise<OrderRow | undefined> {
    const o = await this.orders.getOrder(tx, id, true);
    if (!o) return undefined;
    this.assertMutable(o);
    if (o.version !== expectedVersion) throw versionConflict();
    return o;
  }

  async bumpVersion(tx: Tx, o: OrderRow): Promise<void> {
    if (!(await this.orders.updateOrder(tx, o.id, o.version, {}))) throw versionConflict();
  }

  /** One of the buyer's addresses that is in use, opened (personal data). */
  async addressOf(tx: Tx, auth: TenantRef, customerId: string, addressId: string): Promise<ShipTo> {
    const a = await this.customers.getAddress(tx, addressId);
    if (!a || a.customerId !== customerId || a.status !== 'active') throw invalid('ADDRESS_NOT_USABLE', { addressId });
    const { recipientName, phone, provinceCode, districtCode, wardCode, line } = this.customerPii.address(auth.tenantId, a);
    return { addressId, recipientName, phone, provinceCode, districtCode, wardCode, line };
  }

  sealAddress(auth: TenantRef, { addressId, ...to }: ShipTo): ShipAddressSnapshot {
    return {
      addressId,
      enc: this.pii.seal(auth.tenantId, 'order.ship_address', JSON.stringify(to)),
      provinceCode: to.provinceCode,
      wardCode: to.wardCode,
      phoneHmac: this.pii.lookupHash(auth.tenantId, 'phone', to.phone),
    };
  }

  async snapshotAddress(tx: Tx, auth: TenantRef, customerId: string, addressId: string): Promise<ShipAddressSnapshot> {
    return this.sealAddress(auth, await this.addressOf(tx, auth, customerId, addressId));
  }

  /**
   * A transaction that can create an order calls this before it touches a customer, an order or the stock (ADR-023 §2). A policy is then
   * approved before it or after its commit, so the refresh that follows the approval finds the new order.
   */
  lockPaymentPolicies(tx: Tx): Promise<void> {
    return this.policies.lock(tx, MONEY_POLICIES);
  }

  /** The one place that stores a new order. Undefined when there is one with this source already. */
  async insertOrder(tx: Tx, p: NewOrderRow): Promise<string | undefined> {
    if (!this.policies.isLocked(tx, MONEY_POLICIES)) throw new Error('a new order needs the lock on the payment policies first (lockPaymentPolicies)');
    return this.orders.insertOrder(tx, p);
  }

  /**
   * The first order of a customer in a livestream, which their comments go into (AUTOMATION_WORKFLOWS §1), made as a draft when there is
   * none. It may be confirmed by now, or cancelled: the caller looks whether it still takes a line. Later ones: `openLater`.
   * Idempotent through (source COMMENT, sourceRef live:<livestream>:<customer>). Returned locked.
   */
  async ensureLiveDraft(tx: Tx, auth: TenantRef & { userId: string | null }, customerId: string, livestreamId: string): Promise<OrderRow> {
    const sourceRef = `live:${livestreamId}:${customerId}`;
    let found = await this.orders.findBySource(tx, 'COMMENT', sourceRef);
    if (!found) {
      const addressId = await this.defaultAddressId(tx, customerId);
      const shipAddress = addressId ? await this.snapshotAddress(tx, auth, customerId, addressId) : null;
      await this.insertOrder(tx, {
        tenantId: auth.tenantId,
        customerId,
        livestreamId,
        source: 'COMMENT',
        sourceRef,
        shipAddress,
        shippingFee: Money.zero(),
        orderDiscount: Money.zero(),
        notes: null,
        createdBy: auth.userId,
      });
      found = await this.orders.findBySource(tx, 'COMMENT', sourceRef);
      if (!found) throw new Error('live draft order vanished after insert');
    }
    const locked = await this.orders.getOrder(tx, found.id, true);
    if (!locked) throw new Error('live draft order vanished');
    return locked;
  }

  /**
   * X-2 (ADR-016 §3.1): a flow that writes several orders of a livestream locks them here first, before it writes any order or
   * stock. The caller holds the livestream, so nobody adds an order to it meanwhile.
   */
  lockLiveOrders(tx: Tx, livestreamId: string, customerIds?: readonly string[]): Promise<void> {
    return this.orders.lockLivestreamOrders(tx, livestreamId, customerIds);
  }

  /** LO-3 (ADR-023 §2): a flow that takes the stock of several variants locks them here first, after the orders and before its first line. */
  lockStock(tx: Tx, variantIds: readonly string[]): Promise<void> {
    return this.catalog.lockVariants(tx, variantIds);
  }

  /** The orders of one buyer in a livestream, locked as above, the newest first. The last one is their first one. */
  async lockOrdersOfBuyer(tx: Tx, livestreamId: string, customerId: string): Promise<OrderRow[]> {
    await this.lockLiveOrders(tx, livestreamId, [customerId]);
    return this.ordersOfBuyer(tx, livestreamId, customerId);
  }

  /** The same without the locks, to show them. */
  ordersOfBuyer(tx: Tx, livestreamId: string, customerId: string): Promise<OrderRow[]> {
    return this.orders.ordersOfBuyer(tx, livestreamId, customerId);
  }

  /**
   * One more order of a buyer in a livestream, for goods that none of their orders there takes, with the record of who opened it beside
   * which one (ADR-016 §3.3, T-11). It goes to the address that the first order names, as the buyer has it today, or else to their default
   * one. Fee, discount, notes and money stay with the first order.
   */
  async openLater(tx: Tx, auth: TenantRef & { userId: string }, p: { first: OrderRow; livestreamId: string; reviewItemId: string }): Promise<{ order: OrderRow; original: NewLaterOrder['original']; no: number }> {
    const { id: firstId, customerId, contentVersion, status, shipAddressId } = p.first;
    const addresses = (await this.customers.addressesFor(tx, customerId)).filter((a) => a.status === 'active');
    const address = addresses.find((a) => a.id === shipAddressId) ?? addresses.find((a) => a.isDefault);
    const id = await this.insertOrder(tx, {
      tenantId: auth.tenantId,
      customerId,
      livestreamId: p.livestreamId,
      source: 'REVIEW',
      sourceRef: `review:${p.reviewItemId}`,
      shipAddress: address ? await this.snapshotAddress(tx, auth, customerId, address.id) : null,
      shippingFee: Money.zero(),
      orderDiscount: Money.zero(),
      notes: null,
      createdBy: auth.userId,
    });
    if (!id) throw new Error(`review item ${p.reviewItemId} has an order already`);
    const original = { id: firstId, contentVersion, was: status === 'CANCELLED' ? ('CANCELLED' as const) : ('SUBMITTED' as const) };
    const no = await this.orders.addLaterOrder(tx, { tenantId: auth.tenantId, orderId: id, original, livestreamId: p.livestreamId, reviewItemId: p.reviewItemId, createdBy: auth.userId });
    const order = await this.orders.getOrder(tx, id);
    if (!order) throw new Error('later order vanished after insert');
    return { order, original, no };
  }

  /** Whether there is a parcel for this order, or may be one now or in a moment. The caller holds the lock of the order. */
  mayHaveParcel(tx: Tx, orderId: string): Promise<boolean> {
    return this.orders.mayHaveParcel(tx, orderId);
  }

  async defaultAddressId(tx: Tx, customerId: string): Promise<string | undefined> {
    return (await this.customers.addressesFor(tx, customerId)).find((a) => a.isDefault && a.status === 'active')?.id;
  }

  /**
   * Adds an item at the variant's current price and reserves its full quantity. When the stock is
   * short the item is WAITLISTED with no reservation (FR-PRD-2); partial reservations are not made.
   * With `waitlist` false a short stock adds nothing: the result is then undefined.
   */
  addItem(tx: Tx, auth: TenantRef, orderId: string, input: NewItemInput): Promise<{ id: string; status: ItemStatus }>;
  addItem(tx: Tx, auth: TenantRef, orderId: string, input: NewItemInput, waitlist: boolean): Promise<{ id: string; status: ItemStatus } | undefined>;
  async addItem(tx: Tx, auth: TenantRef, orderId: string, input: NewItemInput, waitlist = true): Promise<{ id: string; status: ItemStatus } | undefined> {
    const variant = await this.catalog.getVariant(tx, input.variantId);
    const product = variant ? await this.catalog.getProduct(tx, variant.productId) : undefined;
    if (!variant || !product || variant.status !== 'active' || product.status !== 'active') throw invalid('VARIANT_NOT_SELLABLE', { variantId: input.variantId });
    if (input.lineDiscount.compare(variant.price.times(input.quantity)) > 0) throw invalid('LINE_DISCOUNT_TOO_LARGE', { variantId: input.variantId });
    const reserved = await this.catalog.takeStock(tx, variant.id, input.quantity);
    if (!reserved && !waitlist) return undefined;
    const status: ItemStatus = reserved ? 'ACTIVE' : 'WAITLISTED';
    const id = await this.orders.addItem(tx, {
      tenantId: auth.tenantId,
      orderId,
      variantId: variant.id,
      sku: variant.sku,
      productName: product.name,
      quantity: input.quantity,
      unitPrice: variant.price,
      lineDiscount: input.lineDiscount,
      sourceCommentId: input.sourceCommentId,
      status,
    });
    if (reserved) await this.orders.createReservation(tx, { tenantId: auth.tenantId, variantId: variant.id, itemId: id, quantity: input.quantity });
    return { id, status };
  }

  /**
   * Changes an item's quantity and its reservation together. A new discount goes with them, because the table refuses one that is above
   * the value of the line. A short stock refuses the increase (409).
   */
  async changeQuantity(tx: Tx, auth: TenantRef, item: ItemRow, quantity: number, lineDiscount?: Money): Promise<ItemStatus> {
    if (item.status === 'WAITLISTED') {
      // A waitlisted item tries again with the new quantity.
      const reserved = await this.catalog.takeStock(tx, item.variantId, quantity);
      await this.orders.updateItem(tx, item.id, { quantity, lineDiscount, status: reserved ? 'ACTIVE' : 'WAITLISTED' });
      if (reserved) await this.orders.createReservation(tx, { tenantId: auth.tenantId, variantId: item.variantId, itemId: item.id, quantity });
      return reserved ? 'ACTIVE' : 'WAITLISTED';
    }
    const r = await this.orders.activeReservation(tx, item.id);
    if (!r) throw new Error(`active item ${item.id} has no reservation`);
    const delta = quantity - item.quantity;
    if (delta > 0 && !(await this.catalog.takeStock(tx, item.variantId, delta))) throw conflict('INSUFFICIENT_STOCK', { sku: item.sku, requested: delta });
    if (delta < 0) await this.catalog.returnStock(tx, item.variantId, -delta);
    await this.orders.setReservationQuantity(tx, r.id, quantity);
    await this.orders.updateItem(tx, item.id, { quantity, lineDiscount });
    return 'ACTIVE';
  }

  /**
   * Moves an item between ACTIVE (stock reserved) and WAITLISTED (none). Promotion takes stock with
   * the guarded decrement and returns false when the stock is no longer there.
   */
  async setAllocation(tx: Tx, auth: TenantRef, item: ItemRow, want: 'ACTIVE' | 'WAITLISTED'): Promise<boolean> {
    if (item.status === want) return true;
    if (want === 'WAITLISTED') {
      await this.release(tx, item);
      await this.orders.updateItem(tx, item.id, { status: 'WAITLISTED' });
      return true;
    }
    if (!(await this.catalog.takeStock(tx, item.variantId, item.quantity))) return false;
    await this.orders.createReservation(tx, { tenantId: auth.tenantId, variantId: item.variantId, itemId: item.id, quantity: item.quantity });
    await this.orders.updateItem(tx, item.id, { status: 'ACTIVE' });
    return true;
  }

  /** Puts a removed line back with this quantity, at the price it had. A short stock refuses it (409); it never goes on the waiting list. */
  async restoreLine(tx: Tx, auth: TenantRef, item: ItemRow, quantity: number, lineDiscount?: Money): Promise<void> {
    if (!(await this.catalog.takeStock(tx, item.variantId, quantity))) throw conflict('INSUFFICIENT_STOCK', { sku: item.sku, requested: quantity });
    await this.orders.updateItem(tx, item.id, { quantity, lineDiscount, status: 'ACTIVE' });
    await this.orders.createReservation(tx, { tenantId: auth.tenantId, variantId: item.variantId, itemId: item.id, quantity });
  }

  /** Gives an item's reserved units back to sellable stock. */
  async release(tx: Tx, item: ItemRow): Promise<void> {
    const r = await this.orders.activeReservation(tx, item.id);
    if (!r) return;
    await this.orders.releaseReservation(tx, r.id);
    await this.catalog.returnStock(tx, item.variantId, r.quantity);
  }

  /** The shop's active financial policy (owner-approved versions of shipping_fee and payment_rules; defaults otherwise). */
  async financialPolicy(tx: Tx): Promise<FinancialPolicy> {
    const shipping = (await this.policies.get(tx, 'shipping_fee')).value;
    const rules = (await this.policies.get(tx, 'payment_rules')).value;
    return { shipping, ...rules };
  }

  /** The one place order money is computed: active items + the full payment ledger + the policy → OrderFinancialCalculator. */
  summarize(o: OrderRow, items: readonly ItemRow[], ledger: readonly LedgerTransaction[], policy: FinancialPolicy): FinancialSummary {
    return computeOrderFinancials({
      policy,
      items: items.filter((i) => i.status === 'ACTIVE').map((i) => ({ quantity: i.quantity, unitPrice: i.unitPrice, lineDiscount: i.lineDiscount })),
      orderDiscount: o.orderDiscount,
      shippingFee: o.shippingFee,
      transactions: ledger,
    });
  }

  /** Recomputes the summary of an order and stores the projection (same transaction as the change). */
  async refresh(tx: Tx, auth: TenantRef, orderId: string): Promise<FinancialSummary> {
    const s = (await this.refreshAll(tx, auth, [orderId])).get(orderId);
    if (!s) throw new Error(`order ${orderId} vanished during refresh`);
    return s;
  }

  /**
   * As `refresh`, with the same few statements for any number of orders. The caller holds their row locks: a payment or an
   * edit that came between the reads and the write would otherwise be missing from the stored summary.
   */
  async refreshAll(tx: Tx, auth: TenantRef, orderIds: readonly string[]): Promise<Map<string, FinancialSummary>> {
    if (orderIds.length === 0) return new Map();
    const orders = await this.orders.getOrders(tx, orderIds);
    const ids = orders.map((o) => o.id);
    const itemsOf = Map.groupBy(await this.orders.itemsFor(tx, ids), (i) => i.orderId);
    const ledgerOf = Map.groupBy(await this.orders.ledgerFor(tx, ids), (l) => l.orderId);
    const policy = await this.financialPolicy(tx);
    const summaries = new Map(orders.map((o) => [o.id, this.summarize(o, itemsOf.get(o.id) ?? [], ledgerOf.get(o.id) ?? [], policy)]));
    await this.orders.saveSummaries(tx, auth.tenantId, summaries);
    return summaries;
  }

  financialView(s: FinancialSummary): FinancialView {
    return {
      calcVersion: s.calcVersion,
      merchandiseTotal: s.merchandiseTotal,
      netVerifiedPaid: s.netVerifiedPaid,
      outstandingMerchandise: s.outstandingMerchandise,
      shippingFeeToCollect: s.shippingFeeToCollect,
      finalCod: s.finalCod,
      paymentStatus: s.paymentStatus,
      blocksSubmission: s.blocksSubmission,
      reasonCodes: s.reasonCodes,
    };
  }

  warnings(o: OrderRow, items: readonly ItemRow[]): OrderWarning[] {
    const w: OrderWarning[] = [];
    if (items.some((i) => i.status === 'WAITLISTED')) w.push('STOCK_SHORTAGE');
    if (!o.shipAddressEnc) w.push('ADDRESS_MISSING');
    if (!items.some((i) => i.status === 'ACTIVE')) w.push('NO_ITEMS');
    return w;
  }

  /** The order's frozen delivery address, opened (personal data), or null when it has none. */
  shipTo(auth: TenantRef, o: OrderRow): ShipTo | null {
    if (!o.shipAddressEnc || !o.shipAddressId) return null;
    return { addressId: o.shipAddressId, ...shipToSnapshot.parse(JSON.parse(this.pii.open(auth.tenantId, 'order.ship_address', o.shipAddressEnc))) };
  }

  async view(tx: Tx, auth: TenantRef, id: string): Promise<OrderView | undefined> {
    const o = await this.orders.getOrder(tx, id);
    if (!o) return undefined;
    const items = await this.orders.itemsFor(tx, [o.id]);
    const ledger = await this.orders.ledgerFor(tx, [o.id]);
    return {
      id: o.id,
      customerId: o.customerId,
      livestreamId: o.livestreamId,
      source: o.source,
      sourceRef: o.sourceRef,
      status: o.status,
      shipTo: this.shipTo(auth, o),
      shippingFee: o.shippingFee,
      orderDiscount: o.orderDiscount,
      notes: o.notes,
      exceptionCodes: o.exceptionCodes,
      warnings: this.warnings(o, items),
      items: items.map(({ orderId: _orderId, ...i }) => i),
      financial: this.financialView(this.summarize(o, items, ledger, await this.financialPolicy(tx))),
      version: o.version,
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
      cancelledAt: o.cancelledAt,
      cancelReason: o.cancelReason,
    };
  }

  async summaries(tx: Tx, rows: OrderRow[]): Promise<OrderSummaryView[]> {
    const ids = rows.map((r) => r.id);
    const items = await this.orders.itemsFor(tx, ids);
    const ledger = await this.orders.ledgerFor(tx, ids);
    const policy = await this.financialPolicy(tx);
    return rows.map((o) => {
      const mine = items.filter((i) => i.orderId === o.id);
      return {
        id: o.id,
        customerId: o.customerId,
        livestreamId: o.livestreamId,
        source: o.source,
        sourceRef: o.sourceRef,
        status: o.status,
        shippingFee: o.shippingFee,
        orderDiscount: o.orderDiscount,
        exceptionCodes: o.exceptionCodes,
        warnings: this.warnings(o, mine),
        itemCount: mine.filter((i) => i.status !== 'REMOVED').length,
        financial: this.financialView(this.summarize(o, mine, ledger.filter((t) => t.orderId === o.id), policy)),
        version: o.version,
        createdAt: o.createdAt,
        updatedAt: o.updatedAt,
        cancelledAt: o.cancelledAt,
        cancelReason: o.cancelReason,
      };
    });
  }
}
