import { Injectable } from '@nestjs/common';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { OrderParcels } from '../../shipping/application/parcel';
import { blocksRefund } from '../domain/cancellation';
import { othersMoving, stateOf } from './cancellation-standing';
import { ChangeRequestRepository } from './ports';

/**
 * No money goes back while a parcel of an order that somebody wants to cancel can still reach the buyer (ADR-016 §3.3, U-1, U-4 and U-5;
 * 11.E-B3, B15 and B16). For whoever records or verifies a refund or a reversal; the caller holds the lock of the order.
 */
@Injectable()
export class RefundRule {
  constructor(
    private readonly requests: ChangeRequestRepository,
    private readonly parcels: OrderParcels,
  ) {}

  async assertAllowed(t: Tx, orderId: string): Promise<void> {
    const r = await this.requests.openOf(t, orderId);
    if (r?.kind !== 'CANCEL_AFTER_SUBMISSION') return;
    const parcel = await this.parcels.of(t, orderId);
    const now = { state: stateOf(parcel), approved: r.status === 'APPROVED', onHold: await this.parcels.onHold(t, orderId), othersMoving: othersMoving(parcel) };
    if (blocksRefund(now)) throw conflict('REFUND_BLOCKED_BY_CANCELLATION', { changeRequestId: r.id });
  }
}
