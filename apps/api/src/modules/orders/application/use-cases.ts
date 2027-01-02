import { Injectable } from '@nestjs/common';
import type { Money } from '../../../shared/domain/money';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { containsContactData } from '../../../shared/domain/contact-data';
import { conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { Outbox } from '../../outbox/application/outbox.port';
import { holdCustomer } from '../../customers/application/hold-customer';
import { CustomerRepository } from '../../customers/application/ports';
import { confirmerRefusal, type ConfirmerRefusal } from '../domain/manual-confirmation';
import { AddressValidator, type AddressJudgement } from './address-validation';
import { OrderCancellation } from './cancel';
import { OrderService, versionConflict, type NewItemInput, type OrderSummaryView, type OrderView } from './order-service';
import { OrderRepository, type OrderSource, type OrderStatus } from './ports';

/** Every order mutation: audit record + outbox event in the same transaction, then the fresh view. */
export async function finish(
  tx: Tx,
  auth: AuthContext,
  deps: { audit: AuditLog; outbox: Outbox; service: OrderService },
  orderId: string,
  action: string,
  topic: string,
  data: Record<string, unknown>,
): Promise<OrderView> {
  // Computing the view also runs the financial calculator, which rejects inconsistent money
  // (e.g. an order discount above the subtotal) and so rolls the whole change back.
  await deps.service.refresh(tx, auth, orderId);
  const view = await deps.service.view(tx, auth, orderId);
  if (!view) throw notFound();
  await deps.audit.record(tx, { tenantId: auth.tenantId, actorUserId: auth.userId, action, entityType: 'order', entityId: orderId, data });
  await deps.outbox.enqueue(tx, auth.tenantId, topic, { orderId, version: view.version });
  return view;
}

export interface CreateOrderInput {
  customerId: string;
  /** undefined → the customer's default address (if any); null → no address yet. */
  addressId: string | null | undefined;
  source: OrderSource;
  sourceRef: string | null;
  items: NewItemInput[];
  shippingFee: Money;
  orderDiscount: Money;
  notes: string | null;
}

@Injectable()
export class CreateOrder {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly customers: CustomerRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /** Idempotent per (source, sourceRef): a repeat returns the existing order with `created: false`. */
  execute(auth: AuthContext, p: CreateOrderInput): Promise<{ order: OrderView; created: boolean }> {
    return this.tx.inTenant(auth, async (t) => {
      const existing = p.sourceRef ? await this.orders.findBySource(t, p.source, p.sourceRef) : undefined;
      const replay = async (id: string) => {
        const order = await this.service.view(t, auth, id);
        if (!order) throw notFound();
        return { order, created: false };
      };
      if (existing) return replay(existing.id);

      await this.service.lockPaymentPolicies(t);
      await holdCustomer(this.customers, t, p.customerId, { missing: () => invalid('UNKNOWN_CUSTOMER', { customerId: p.customerId }) });
      const addressId = p.addressId === undefined ? await this.service.defaultAddressId(t, p.customerId) : p.addressId;
      const shipAddress = addressId ? await this.service.snapshotAddress(t, auth, p.customerId, addressId) : null;
      const id = await this.service.insertOrder(t, {
        tenantId: auth.tenantId,
        customerId: p.customerId,
        livestreamId: null,
        source: p.source,
        sourceRef: p.sourceRef,
        shipAddress,
        shippingFee: p.shippingFee,
        orderDiscount: p.orderDiscount,
        notes: p.notes,
        createdBy: auth.userId,
      });
      if (!id) {
        // Lost a race with a concurrent create for the same source: return the winner.
        const winner = p.sourceRef ? await this.orders.findBySource(t, p.source, p.sourceRef) : undefined;
        if (!winner) throw new Error('order insert skipped without a conflicting order');
        return replay(winner.id);
      }
      await this.service.lockStock(t, p.items.map((i) => i.variantId)); // the lines keep their order
      const statuses: string[] = [];
      for (const item of p.items) statuses.push((await this.service.addItem(t, auth, id, item)).status);
      const order = await finish(t, auth, { audit: this.audit, outbox: this.outbox, service: this.service }, id, 'order.created', 'order.created', {
        source: p.source,
        sourceRef: p.sourceRef,
        items: statuses.length,
        waitlisted: statuses.filter((s) => s === 'WAITLISTED').length,
        hasAddress: shipAddress !== null,
      });
      return { order, created: true };
    });
  }
}

@Injectable()
export class ListOrders {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
  ) {}

  execute(auth: AuthContext, p: { status?: OrderStatus; customerId?: string; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<OrderSummaryView>> {
    return this.tx.inTenant(auth, async (t) => {
      const { items, next } = await this.orders.listOrders(t, p);
      return { items: await this.service.summaries(t, items), next };
    });
  }
}

/** One order with the others that the same buyer has in the livestream because goods came after the sending (ADR-016 §3.3, T-11). */
export type OrderDetail = OrderView & {
  /** What the check of an export version would say about the address now. INVALID blocks the approval of the order. */
  addressCheck: Pick<AddressJudgement, 'result' | 'reasons'>;
  /** Set for a later order: beside which one it was opened, why, by whom and when. `no` is 2 for the second order of the buyer. */
  follows: { orderId: string; no: number; reason: string | null; by: string; at: Date } | null;
  /** The later orders beside this one. */
  followedBy: { orderId: string; no: number; status: OrderStatus; at: Date }[];
};

@Injectable()
export class GetOrder {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly addresses: AddressValidator,
  ) {}

  execute(auth: AuthContext, id: string): Promise<OrderDetail> {
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.service.view(t, auth, id);
      if (!o) throw notFound();
      const later = await this.orders.laterOrders(t, id);
      const own = later.find((l) => l.orderId === id);
      const { result, reasons } = (await this.addresses.judge(t, [o.shipTo]))[0]!;
      return {
        ...o,
        addressCheck: { result, reasons },
        follows: own ? { orderId: own.originalOrderId, no: own.no, reason: own.reason, by: own.createdBy, at: own.createdAt } : null,
        followedBy: later.filter((l) => l.originalOrderId === id).map((l) => ({ orderId: l.orderId, no: l.no, status: l.status, at: l.createdAt })),
      };
    });
  }
}

@Injectable()
export class UpdateOrder {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, id: string, expectedVersion: number, patch: { addressId?: string; shippingFee?: Money; orderDiscount?: Money; notes?: string | null }): Promise<OrderView> {
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.service.lockForChange(t, id, expectedVersion);
      if (!o) throw notFound();
      const shipAddress = patch.addressId ? await this.service.snapshotAddress(t, auth, o.customerId, patch.addressId) : undefined;
      const ok = await this.orders.updateOrder(t, id, expectedVersion, { shipAddress, shippingFee: patch.shippingFee, orderDiscount: patch.orderDiscount, notes: patch.notes });
      if (!ok) throw versionConflict();
      return finish(t, auth, { audit: this.audit, outbox: this.outbox, service: this.service }, id, 'order.updated', 'order.changed', {
        fields: Object.keys(patch),
        ...(patch.shippingFee ? { shippingFee: { before: o.shippingFee.toString(), after: patch.shippingFee.toString() } } : {}),
        ...(patch.orderDiscount ? { orderDiscount: { before: o.orderDiscount.toString(), after: patch.orderDiscount.toString() } } : {}),
      });
    });
  }
}

@Injectable()
export class AddOrderItem {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /** Short of stock, the line waits in a draft. In an order that is confirmed already nothing would ever give it its goods, and it would hold the order up. */
  execute(auth: AuthContext, orderId: string, expectedVersion: number, item: NewItemInput): Promise<OrderView> {
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.service.lockForChange(t, orderId, expectedVersion);
      if (!o) throw notFound();
      const added = await this.service.addItem(t, auth, orderId, item, o.status === 'DRAFT');
      if (!added) throw conflict('INSUFFICIENT_STOCK', { variantId: item.variantId, requested: item.quantity });
      await this.service.bumpVersion(t, o);
      return finish(t, auth, { audit: this.audit, outbox: this.outbox, service: this.service }, orderId, 'order.item_added', 'order.changed', { itemId: added.id, variantId: item.variantId, quantity: item.quantity, status: added.status });
    });
  }
}

@Injectable()
export class UpdateOrderItem {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /**
   * `expectedVersion` is the version of the order the item belongs to. For a line that waits, naming the quantity that it has means to try
   * the stock again: it gets the goods, or nothing changes (409). A person decides this, so nobody who has waited longer is asked for.
   */
  execute(auth: AuthContext, itemId: string, expectedVersion: number, patch: { quantity?: number; lineDiscount?: Money }): Promise<OrderView> {
    return this.tx.inTenant(auth, async (t) => {
      const item = await this.orders.getItem(t, itemId);
      if (!item) throw notFound();
      const o = await this.service.lockForChange(t, item.orderId, expectedVersion);
      if (!o) throw notFound();
      if (item.status === 'REMOVED') throw conflict('ITEM_REMOVED');
      const quantity = patch.quantity ?? item.quantity;
      const lineDiscount = patch.lineDiscount ?? item.lineDiscount;
      if (lineDiscount.compare(item.unitPrice.times(quantity)) > 0) throw invalid('LINE_DISCOUNT_TOO_LARGE', { itemId });
      const again = item.status === 'WAITLISTED' && patch.quantity === item.quantity;
      const status = quantity === item.quantity && !again ? item.status : await this.service.changeQuantity(t, auth, item, quantity, patch.lineDiscount);
      if (again && status === 'WAITLISTED') throw conflict('INSUFFICIENT_STOCK', { sku: item.sku, requested: quantity });
      if (patch.lineDiscount && quantity === item.quantity) await this.orders.updateItem(t, itemId, { lineDiscount });
      await this.service.bumpVersion(t, o);
      return finish(t, auth, { audit: this.audit, outbox: this.outbox, service: this.service }, o.id, 'order.item_updated', 'order.changed', {
        itemId,
        ...(patch.quantity !== undefined ? { quantity: { before: item.quantity, after: quantity } } : {}),
        ...(patch.lineDiscount ? { lineDiscount: { before: item.lineDiscount.toString(), after: lineDiscount.toString() } } : {}),
        status,
      });
    });
  }
}

@Injectable()
export class RemoveOrderItem {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, itemId: string, expectedVersion: number): Promise<OrderView> {
    return this.tx.inTenant(auth, async (t) => {
      const item = await this.orders.getItem(t, itemId);
      if (!item) throw notFound();
      const o = await this.service.lockForChange(t, item.orderId, expectedVersion);
      if (!o) throw notFound();
      if (item.status === 'REMOVED') throw conflict('ITEM_REMOVED');
      await this.service.release(t, item);
      await this.orders.updateItem(t, itemId, { status: 'REMOVED' });
      await this.service.bumpVersion(t, o);
      return finish(t, auth, { audit: this.audit, outbox: this.outbox, service: this.service }, o.id, 'order.item_removed', 'order.changed', { itemId, sku: item.sku, quantity: item.quantity });
    });
  }
}

@Injectable()
export class ConfirmOrder {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /**
   * DRAFT → CONFIRMED by hand, only with an address, at least one item, and nothing waitlisted. It gives no right to send the order: that
   * takes an approval, which confirms it as well. Only the role `order_confirmer` allows it; that is decided here and not at the route,
   * because such a refusal is audited (ADR-016 W-4).
   */
  async execute(auth: AuthContext, id: string, expectedVersion: number): Promise<OrderView> {
    const refusal = confirmerRefusal(auth);
    if (refusal) return this.refuse(auth, id, refusal);
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.service.lockForChange(t, id, expectedVersion);
      if (!o) throw notFound();
      if (o.status !== 'DRAFT') throw conflict('ORDER_NOT_DRAFT', { status: o.status });
      const reasons = this.service.warnings(o, await this.orders.itemsFor(t, [id]));
      if (reasons.length > 0) throw conflict('ORDER_NOT_CONFIRMABLE', { reasons });
      if (!(await this.orders.updateOrder(t, id, expectedVersion, { status: 'CONFIRMED' }))) throw versionConflict();
      return finish(t, auth, { audit: this.audit, outbox: this.outbox, service: this.service }, id, 'order.confirmed', 'order.confirmed', {});
    });
  }

  /** An order that is not of this shop is not found, whoever asks, and nothing is written about it. */
  private async refuse(auth: AuthContext, id: string, reason: ConfirmerRefusal): Promise<never> {
    await this.tx.inTenant(auth, async (t) => {
      if (!(await this.orders.getOrder(t, id))) throw notFound();
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'order.confirm_refused', entityType: 'order', entityId: id, data: { reason, actorKind: auth.actor.kind } });
    });
    throw forbidden(reason);
  }
}

@Injectable()
export class CancelOrder {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly service: OrderService,
    private readonly cancellation: OrderCancellation,
  ) {}

  /** Cancels and returns every reserved unit to stock. Refused while the order holds money (FR-ORD-4), and while a carrier has it or may have it. */
  execute(auth: AuthContext, id: string, expectedVersion: number, reason: string): Promise<OrderView> {
    if (containsContactData(reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.service.lockToCancel(t, id, expectedVersion);
      if (!o) throw notFound();
      await this.cancellation.execute(t, auth, o, reason, { reason });
      const view = await this.service.view(t, auth, id);
      if (!view) throw notFound();
      return view;
    });
  }
}

/** Outbox consumer for `policy.activated`: recompute the payment summaries of open orders under the new policy. */
@Injectable()
export class RefreshOrderSummaries {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
  ) {}

  async execute(tenantId: string): Promise<number> {
    const ids = await this.tx.inTenant({ tenantId, userId: null }, (t) => this.orders.openOrderIds(t));
    // In parts, each with its orders locked by ascending id (R-05): an edit or a payment never waits for all orders of the shop.
    for (let from = 0; from < ids.length; from += 500) {
      const part = ids.slice(from, from + 500);
      await this.tx.inTenant({ tenantId, userId: null }, async (t) => {
        await this.orders.getOrders(t, part, true);
        await this.service.refreshAll(t, { tenantId }, part);
      });
    }
    return ids.length;
  }
}
