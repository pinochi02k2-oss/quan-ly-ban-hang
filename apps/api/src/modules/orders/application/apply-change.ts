import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { Money } from '../../../shared/domain/money';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { CatalogRepository } from '../../catalog/application/ports';
import { Outbox } from '../../outbox/application/outbox.port';
import { OrderService, versionConflict, type ShipTo } from './order-service';
import { OrderRepository, type ItemRow, type OrderRow } from './ports';

/** The values that an approved request puts into an order. A quantity of 0 takes the line out. */
export interface OrderChange {
  address?: ShipTo;
  notes?: string | null;
  goods?: readonly { itemId: string; from: number; to: number }[];
  money?: { shippingFee?: { to: Money }; orderDiscount?: { to: Money }; lines?: readonly { itemId: string; to: Money }[] };
}

/**
 * The change of an order that a carrier has (ADR-016 §3.3 point 6). This is the exemption from the lock on such an order: whoever calls it
 * holds the lock of its row and has just checked an approved request that asks for exactly these values. The entry in the audit log names
 * that request. The frozen records of the approval, of the carrier and of the parcel stay as they are.
 */
@Injectable()
export class ApplyOrderChange {
  constructor(
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly catalog: CatalogRepository,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /** The COD of the order with this change in it. Refuses money that the calculator refuses, and an undo that the stock does not allow at this moment. */
  async codWith(t: Tx, o: OrderRow, items: readonly ItemRow[], c: OrderChange): Promise<Money> {
    const changed = steps(items, c);
    const more = new Map<string, { sku: string; quantity: number }>();
    for (const { item, delta } of changed) more.set(item.variantId, { sku: item.sku, quantity: (more.get(item.variantId)?.quantity ?? 0) + delta });
    for (const [variantId, { sku, quantity }] of more) {
      if (quantity > 0 && ((await this.catalog.getVariant(t, variantId))?.sellableQty ?? 0) < quantity) throw conflict('INSUFFICIENT_STOCK', { sku, requested: quantity });
    }
    const after = items.map((i): ItemRow => {
      const s = changed.find(({ item }) => item === i);
      return s ? { ...i, lineDiscount: s.lineDiscount ?? i.lineDiscount, ...(s.to === 0 ? { status: 'REMOVED' } : { status: 'ACTIVE', quantity: s.to }) } : i;
    });
    const order = { ...o, shippingFee: c.money?.shippingFee?.to ?? o.shippingFee, orderDiscount: c.money?.orderDiscount?.to ?? o.orderDiscount };
    return this.service.summarize(order, after, await this.orders.ledgerFor(t, [o.id]), await this.service.financialPolicy(t)).finalCod;
  }

  /** Returns the content of the order with the change in it, and its COD. */
  async execute(t: Tx, auth: AuthContext, o: OrderRow, c: OrderChange, request: { id: string; parts: readonly string[]; undoParts: readonly string[] }): Promise<{ contentVersion: number; finalCod: Money }> {
    const items = await this.orders.itemsFor(t, [o.id]);
    const before = this.service.summarize(o, items, await this.orders.ledgerFor(t, [o.id]), await this.service.financialPolicy(t)).finalCod;
    for (const { item, to, delta, lineDiscount } of steps(items, c)) {
      if (to === 0) {
        await this.service.release(t, item);
        await this.orders.updateItem(t, item.id, { status: 'REMOVED' });
      } else if (delta === 0) await this.orders.updateItem(t, item.id, { lineDiscount });
      else if (item.status === 'ACTIVE') await this.service.changeQuantity(t, auth, item, to, lineDiscount);
      else await this.service.restoreLine(t, auth, item, to, lineDiscount);
    }
    // One statement for the row of the order: a second one would check its foreign keys again and lock its livestream (ADR-016 11.D-A1).
    const written = await this.orders.updateOrder(t, o.id, o.version, {
      ...(c.address ? { shipAddress: this.service.sealAddress(auth, c.address) } : {}),
      ...(c.notes === undefined ? {} : { notes: c.notes }),
      ...(c.money?.shippingFee ? { shippingFee: c.money.shippingFee.to } : {}),
      ...(c.money?.orderDiscount ? { orderDiscount: c.money.orderDiscount.to } : {}),
    });
    if (!written) throw versionConflict();
    const { finalCod } = await this.service.refresh(t, auth, o.id);
    const after = await this.orders.getOrder(t, o.id);
    if (!after) throw new Error(`order ${o.id} vanished while it was changed`);
    await this.audit.record(t, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action: 'order.change_applied',
      entityType: 'order',
      entityId: o.id,
      data: {
        changeRequestId: request.id,
        parts: request.parts,
        undoParts: request.undoParts,
        ...(c.goods ? { goods: c.goods } : {}),
        ...(c.money ? { money: { shippingFee: c.money.shippingFee, orderDiscount: c.money.orderDiscount, lineDiscounts: c.money.lines } } : {}),
        finalCod: { from: before, to: finalCod },
      },
    });
    await this.outbox.enqueue(t, auth.tenantId, 'order.changed', { orderId: o.id, version: after.version });
    return { contentVersion: after.contentVersion, finalCod };
  }
}

interface LineStep {
  item: ItemRow;
  to: number;
  /** 0 when only the discount changes. */
  delta: number;
  lineDiscount?: Money;
}
/**
 * The lines that change, each once: its quantity and its discount are stored together, because the table refuses a discount above the
 * value of the line. By product, so that two flows take their stock in the same order, and what goes back before what is taken.
 */
function steps(items: readonly ItemRow[], c: OrderChange): LineStep[] {
  const [goods, discounts] = [c.goods ?? [], c.money?.lines ?? []];
  return [...new Set([...goods, ...discounts].map((l) => l.itemId))]
    .map((id): LineStep => {
      const item = items.find((i) => i.id === id);
      if (!item) throw new Error(`order item ${id} not found`);
      const g = goods.find((l) => l.itemId === id);
      return { item, to: g?.to ?? item.quantity, delta: g ? g.to - g.from : 0, lineDiscount: discounts.find((l) => l.itemId === id)?.to };
    })
    .sort((a, b) => (a.item.variantId < b.item.variantId ? -1 : a.item.variantId > b.item.variantId ? 1 : a.delta - b.delta));
}
