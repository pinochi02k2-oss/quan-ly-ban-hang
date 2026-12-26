import { Injectable } from '@nestjs/common';
import type { Tx } from '../../../shared/application/transaction';
import { AddressValidator } from '../../orders/application/address-validation';
import { OrderService, type TenantRef } from '../../orders/application/order-service';
import { OrderRepository, type OrderRow } from '../../orders/application/ports';
import { orderRef } from '../../payments/application/order-financials';
import { exceptionCodes, type FrozenItem } from '../domain/snapshot';
import { ExportRepository } from './ports';

/**
 * Builds the frozen items of a livestream's export from live data: the order (items, frozen address),
 * the calculator summary under the active policy, and the address judgement. Used both to generate a
 * version and to re-check one (V-5 / staleness); the result is deterministic for unchanged data.
 */
@Injectable()
export class SnapshotBuilder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly addresses: AddressValidator,
    private readonly exports: ExportRepository,
  ) {}

  /**
   * `forVersionId`: the version these items are compared with (null when generating a new one). Its own carrier
   * submissions do not count towards ALREADY_SUBMITTED, so a version never looks changed because it was submitted.
   */
  async build(tx: Tx, auth: TenantRef, livestreamId: string, forVersionId: string | null): Promise<FrozenItem[]> {
    return this.freeze(tx, auth, await this.orders.livestreamOrders(tx, livestreamId), forVersionId);
  }

  /** The items of a new version: edits and payments of its orders wait until the commit (`livestreamOrders`). */
  async buildLocked(tx: Tx, auth: TenantRef, livestreamId: string): Promise<FrozenItem[]> {
    return this.freeze(tx, auth, await this.orders.livestreamOrders(tx, livestreamId, true), null);
  }

  /** One order's frozen item from live data (the per-item recheck before a carrier call, ORDER_APPROVAL §7 layer 2). */
  async buildOrder(tx: Tx, auth: TenantRef, orderId: string, forVersionId: string | null): Promise<FrozenItem | undefined> {
    const o = await this.orders.getOrder(tx, orderId);
    return o && (await this.freeze(tx, auth, [o], forVersionId))[0];
  }

  /**
   * The items of these orders, in the same order. The worker rebuilds a whole livestream for every order and payment
   * event while it holds the batch, so the number of statements does not depend on the number of orders (EXP-14).
   */
  async freeze(tx: Tx, auth: TenantRef, orders: OrderRow[], forVersionId: string | null): Promise<FrozenItem[]> {
    const ids = orders.map((o) => o.id);
    const policy = await this.service.financialPolicy(tx);
    const itemsOf = Map.groupBy(await this.orders.itemsFor(tx, ids), (i) => i.orderId);
    const ledgerOf = Map.groupBy(await this.orders.ledgerFor(tx, ids), (l) => l.orderId);
    const shipTos = orders.map((o) => this.service.shipTo(auth, o));
    const judgements = await this.addresses.judge(tx, shipTos);
    const carrierLocked = await this.exports.carrierLockedOrders(tx, ids, forVersionId);
    return orders.map((o, n) => {
      const items = itemsOf.get(o.id) ?? [];
      const s = this.service.summarize(o, items, ledgerOf.get(o.id) ?? [], policy);
      const shipTo = shipTos[n];
      const address = judgements[n]!;
      const active = items.filter((i) => i.status === 'ACTIVE');
      const money = {
        merchandiseTotal: s.merchandiseTotal.toString(),
        verifiedDeposits: s.verifiedDeposits.toString(),
        netVerifiedPaid: s.netVerifiedPaid.toString(),
        outstandingMerchandise: s.outstandingMerchandise.toString(),
        finalCod: s.finalCod.toString(),
        paymentStatus: s.paymentStatus,
        blocksSubmission: s.blocksSubmission,
        calcVersion: s.calcVersion,
        reasonCodes: [...s.reasonCodes],
      };
      return {
        orderId: o.id,
        orderVersion: o.contentVersion,
        row: {
          orderRef: orderRef(o.id),
          customerName: shipTo?.recipientName ?? '',
          phone: shipTo?.phone ?? '',
          provinceCode: shipTo?.provinceCode ?? '',
          provinceName: address.provinceName ?? '',
          districtCode: shipTo?.districtCode ?? '',
          wardCode: shipTo?.wardCode ?? '',
          wardName: address.wardName ?? '',
          addressLine: shipTo?.line ?? '',
          products: active.map((i) => i.productName),
          variants: active.map((i) => i.sku),
          quantities: active.map((i) => i.quantity),
          deliveryNotes: o.notes ?? '',
          shippingPreference: '',
        },
        money,
        addressResult: address.result,
        exceptionCodes: exceptionCodes({
          addressResult: address.result,
          money,
          hasWaitlistedItems: items.some((i) => i.status === 'WAITLISTED'),
          hasActiveItems: active.length > 0,
          carrierLocked: carrierLocked.has(o.id),
        }),
      };
    });
  }
}
