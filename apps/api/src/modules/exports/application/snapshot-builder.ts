import { Injectable } from '@nestjs/common';
import type { Tx } from '../../../shared/application/transaction';
import { AddressValidator } from '../../orders/application/address-validation';
import { OrderService, type TenantRef } from '../../orders/application/order-service';
import { OrderRepository } from '../../orders/application/ports';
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
    const ids = await this.orders.livestreamOrderIds(tx, livestreamId);
    const policy = await this.service.financialPolicy(tx);
    const out: FrozenItem[] = [];
    for (const id of ids) {
      const item = await this.item(tx, auth, id, policy, forVersionId);
      if (item) out.push(item);
    }
    return out;
  }

  /** One order's frozen item from live data (the per-item recheck before a carrier call, ORDER_APPROVAL §7 layer 2). */
  async buildOrder(tx: Tx, auth: TenantRef, orderId: string, forVersionId: string | null): Promise<FrozenItem | undefined> {
    return this.item(tx, auth, orderId, await this.service.financialPolicy(tx), forVersionId);
  }

  private async item(tx: Tx, auth: TenantRef, id: string, policy: Awaited<ReturnType<OrderService['financialPolicy']>>, forVersionId: string | null): Promise<FrozenItem | undefined> {
    {
      const o = await this.orders.getOrder(tx, id);
      const view = await this.service.view(tx, auth, id);
      if (!o || !view) return undefined;
      const items = await this.orders.itemsFor(tx, [id]);
      const s = this.service.summarize(o, items, await this.orders.ledgerFor(tx, [id]), policy);
      const address = await this.addresses.judgeOrder(tx, auth, id);
      const active = view.items.filter((i) => i.status === 'ACTIVE');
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
        orderId: id,
        orderVersion: view.version,
        row: {
          orderRef: orderRef(id),
          customerName: view.shipTo?.recipientName ?? '',
          phone: view.shipTo?.phone ?? '',
          provinceCode: view.shipTo?.provinceCode ?? '',
          provinceName: address.provinceName ?? '',
          districtCode: view.shipTo?.districtCode ?? '',
          wardCode: view.shipTo?.wardCode ?? '',
          wardName: address.wardName ?? '',
          addressLine: view.shipTo?.line ?? '',
          products: active.map((i) => i.productName),
          variants: active.map((i) => i.sku),
          quantities: active.map((i) => i.quantity),
          deliveryNotes: view.notes ?? '',
          shippingPreference: '',
        },
        money,
        addressResult: address.result,
        exceptionCodes: exceptionCodes({
          addressResult: address.result,
          money,
          hasWaitlistedItems: view.items.some((i) => i.status === 'WAITLISTED'),
          carrierLocked: await this.exports.orderCarrierLocked(tx, id, forVersionId),
        }),
      };
    }
  }
}
