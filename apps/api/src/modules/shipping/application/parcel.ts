import { Injectable } from '@nestjs/common';
import type { Tx } from '../../../shared/application/transaction';
import { nothingAtCarrier } from '../domain/late-waybill';
import { pickedUp, type ShipmentStatus } from '../domain/tracking';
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
  | { kind: 'FAILED'; resultId: string; adoptionId: null; exportItemId: string; carrierCode: string; codSent: string }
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
      /** Both null until its shipment was made, a moment after the answer of the carrier. */
      shipmentId: string | null;
      status: ShipmentStatus | null;
      /** Another parcel of the order was picked up and has not come back (K-4.5): the order has two after a late waybill was kept. */
      othersMoving: boolean;
    };

/** What the carrier itself reported about a parcel. */
export interface CarrierReport {
  eventId: string;
  status: ShipmentStatus | null;
  /** The parcel had this state then. False for a report that came too late or did not fit. */
  taken: boolean;
  /** It says that the parcel was picked up, whether or not that was taken. */
  pickedUp: boolean;
}

/**
 * What a carrier has of an order, for other modules (ADR-016 §3.3, step 11.E). A late waybill that was kept counts before the carrier
 * rows (K-2); without one it is the one row that has not failed for good. A caller that writes holds the lock of the order. Then no sending
 * of it begins, no hold is opened, and its parcel stays as it is: a report of the carrier waits for the order (`holdOrder`). Only an unknown
 * row can still be settled, by the answer that it waits for or by a lookup.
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

  /** The oldest first. What a person recorded is not among them. */
  async reports(t: Tx, shipmentId: string): Promise<CarrierReport[]> {
    const events = await this.shipments.events(t, shipmentId);
    return events
      .filter((e) => e.source !== 'MANUAL')
      .map((e) => ({ eventId: e.id, status: e.normalizedStatus, taken: e.outcome === 'APPLIED' || e.outcome === 'NO_CHANGE', pickedUp: e.normalizedStatus !== null && pickedUp(e.normalizedStatus) }));
  }

  async of(t: Tx, orderId: string): Promise<OrderParcel> {
    const kept = await this.results.adoptionOfOrder(t, orderId);
    if (kept) {
      const { id: adoptionId, ...facts } = kept;
      return { kind: 'PARCEL', resultId: null, adoptionId, ...facts, tracked: true, ...(await this.shipmentOf(t, orderId, { adoptionId })) };
    }
    const row = await this.results.liveForOrder(t, orderId);
    if (!row) return { kind: 'NONE' };
    const { id: resultId, exportItemId, carrierCode, codSent } = row;
    if (row.status === 'FAILED_RETRYABLE' && nothingAtCarrier(row, await preSendErrorsOf(t, row, this.accounts, this.adapters)).ok) return { kind: 'FAILED', resultId, adoptionId: null, exportItemId, carrierCode, codSent };
    if (row.waybill === null) return { kind: 'UNKNOWN', status: row.status }; // a row has a waybill exactly when it succeeded (0027)
    return { kind: 'PARCEL', resultId, adoptionId: null, exportItemId, carrierCode, waybill: row.waybill, codSent, tracked: row.shippingAccountId !== null, ...(await this.shipmentOf(t, orderId, { resultId })) };
  }

  private async shipmentOf(t: Tx, orderId: string, origin: { resultId: string } | { adoptionId: string }): Promise<Pick<Extract<OrderParcel, { kind: 'PARCEL' }>, 'shipmentId' | 'status' | 'othersMoving'>> {
    const all = await this.shipments.forOrder(t, orderId);
    const shipment = all.find((s) => ('resultId' in origin ? s.resultId === origin.resultId : s.adoptionId === origin.adoptionId));
    return { shipmentId: shipment?.id ?? null, status: shipment?.status ?? null, othersMoving: all.some((s) => s.id !== shipment?.id && pickedUp(s.status) && s.status !== 'RETURNED') };
  }
}
