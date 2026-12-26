import { Injectable } from '@nestjs/common';
import type { Tx } from '../../../shared/application/transaction';
import { nothingAtCarrier } from '../domain/late-waybill';
import type { ShipmentStatus } from '../domain/tracking';
import { OrderHoldRepository } from './order-hold-ports';
import { CarrierAdapters, CarrierResultRepository, ShippingAccountRepository } from './ports';
import { preSendErrorsOf } from './pre-send-errors';
import { ShipmentRepository } from './shipment-ports';

export type OrderParcel =
  /** No carrier has the order, and none may have it. */
  | { kind: 'NONE' }
  /** Nobody can tell: a sending without an answer, a File B that was not imported yet, or a failure without the evidence of C-2. */
  | { kind: 'UNKNOWN'; status: string }
  /** The last sending failed for certain; the row still locks the order (O-08). */
  | { kind: 'FAILED'; resultId: string; exportItemId: string; carrierCode: string; codSent: string }
  | {
      kind: 'PARCEL';
      /** Exactly one of the two. */
      resultId: string | null;
      adoptionId: string | null;
      exportItemId: string;
      carrierCode: string;
      waybill: string;
      codSent: string;
      /** False for a parcel without a shipping account, from a portal: LSC learns nothing about it. */
      tracked: boolean;
      /** Null until its shipment was made, a moment after the answer of the carrier. */
      status: ShipmentStatus | null;
    };

/**
 * What a carrier has of an order, for other modules (ADR-016 §3.3, step 11.E). A late waybill that was kept counts before the carrier
 * rows (K-2); without one it is the one row that has not failed for good. The caller holds the lock of the order: no sending of it is
 * under way then, and no hold is opened. A lookup can still settle an unknown row, and a pickup can be reported at any moment.
 */
@Injectable()
export class OrderParcels {
  constructor(
    private readonly results: CarrierResultRepository,
    private readonly shipments: ShipmentRepository,
    private readonly accounts: ShippingAccountRepository,
    private readonly adapters: CarrierAdapters,
    private readonly holds: OrderHoldRepository,
  ) {}

  async onHold(t: Tx, orderId: string): Promise<boolean> {
    return (await this.holds.get(t, orderId))?.state === 'OPEN';
  }

  async of(t: Tx, orderId: string): Promise<OrderParcel> {
    const kept = await this.results.adoptionOfOrder(t, orderId);
    if (kept) {
      const { id: adoptionId, ...facts } = kept;
      const shipment = (await this.shipments.forOrder(t, orderId)).find((s) => s.adoptionId === adoptionId);
      return { kind: 'PARCEL', resultId: null, adoptionId, ...facts, tracked: true, status: shipment?.status ?? null };
    }
    const row = await this.results.liveForOrder(t, orderId);
    if (!row) return { kind: 'NONE' };
    const { id: resultId, exportItemId, carrierCode, codSent } = row;
    if (row.status === 'FAILED_RETRYABLE' && nothingAtCarrier(row, await preSendErrorsOf(t, row, this.accounts, this.adapters)).ok) return { kind: 'FAILED', resultId, exportItemId, carrierCode, codSent };
    if (row.waybill === null) return { kind: 'UNKNOWN', status: row.status }; // a row has a waybill exactly when it succeeded (0027)
    const shipment = await this.shipments.forResult(t, resultId);
    return { kind: 'PARCEL', resultId, adoptionId: null, exportItemId, carrierCode, waybill: row.waybill, codSent, tracked: row.shippingAccountId !== null, status: shipment?.status ?? null };
  }
}
