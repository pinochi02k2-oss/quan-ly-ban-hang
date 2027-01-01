import { Injectable } from '@nestjs/common';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { Outbox } from '../../outbox/application/outbox.port';
import { OrderService, versionConflict } from './order-service';
import { OrderRepository, type OrderRow } from './ports';

/**
 * Ends an order and gives every reserved unit back to the stock: for a person (`CancelOrder`), and for an approved request about an order
 * that a carrier had (ADR-016 §3.3). The caller holds the lock of the order and has checked that it may end.
 */
@Injectable()
export class OrderCancellation {
  constructor(
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /** Money that was received or waits for a person, or null. The order is not cancelled before it was refunded or rejected (FR-ORD-4). */
  async moneyHeld(t: Tx, o: OrderRow): Promise<{ netVerifiedPaid: string; pendingAmount: string } | null> {
    const money = this.service.summarize(o, await this.orders.itemsFor(t, [o.id]), await this.orders.ledgerFor(t, [o.id]), await this.service.financialPolicy(t));
    if (!money.netVerifiedPaid.isPositive() && !money.pendingAmount.isPositive() && money.paymentStatus !== 'REFUND_PENDING') return null;
    return { netVerifiedPaid: money.netVerifiedPaid.toString(), pendingAmount: money.pendingAmount.toString() };
  }

  /** `entry`: what the audit log says about it, besides the number of released lines. */
  async execute(t: Tx, by: { tenantId: string; userId: string | null }, o: OrderRow, reason: string, entry: Record<string, unknown>): Promise<void> {
    const held = await this.moneyHeld(t, o);
    if (held) throw conflict('ORDER_HAS_PAYMENTS', held);
    // By product, so that two flows take their stock in the same order.
    const active = (await this.orders.itemsFor(t, [o.id])).filter((i) => i.status === 'ACTIVE').sort((a, b) => (a.variantId < b.variantId ? -1 : Number(a.variantId > b.variantId)));
    for (const item of active) await this.service.release(t, item);
    if (!(await this.orders.updateOrder(t, o.id, o.version, { status: 'CANCELLED', cancelReason: reason }))) throw versionConflict();
    await this.service.refresh(t, by, o.id);
    await this.audit.record(t, { tenantId: by.tenantId, actorUserId: by.userId, action: 'order.cancelled', entityType: 'order', entityId: o.id, data: { ...entry, releasedItems: active.length } });
    await this.outbox.enqueue(t, by.tenantId, 'order.cancelled', { orderId: o.id, version: o.version + 1 });
  }
}
