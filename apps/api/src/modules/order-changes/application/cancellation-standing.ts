import { Injectable } from '@nestjs/common';
import type { Tx } from '../../../shared/application/transaction';
import { OrderCancellation } from '../../orders/application/cancel';
import type { OrderRow } from '../../orders/application/ports';
import { OrderParcels, type OrderParcel } from '../../shipping/application/parcel';
import { standingOf, waitsFor, type Standing, type StateNow, type WaitsFor } from '../domain/cancellation';
import { sameParcel, type ParcelRef } from '../domain/change';
import { ChangeRequestRepository, type ChangeRequestRow } from './ports';

export function stateOf(p: OrderParcel): StateNow {
  if (p.kind === 'PARCEL') return p.status ?? 'NO_SHIPMENT';
  return p.kind === 'FAILED' ? 'SENDING_FAILED' : p.kind === 'NONE' ? 'NO_PARCEL' : 'UNKNOWN';
}

/** Another parcel of the order is on its way (K-4.5). There can be one only beside a parcel that counts. */
export const othersMoving = (p: OrderParcel): boolean => p.kind === 'PARCEL' && p.othersMoving;

export interface CancellationNow {
  parcel: OrderParcel;
  /** What an outcome is about: the parcel that counts at this moment, or without one the parcel that somebody asked about. */
  about: ParcelRef;
  state: StateNow;
  standing: Standing;
  /** It is written down already how the parcel ended. */
  endKnown: boolean;
  moneyHeld: boolean;
  waitsFor: WaitsFor | null;
}

/** Where an approved cancellation stands at this moment (ADR-016 §3.3): what people see of it, and what its end is decided by. */
@Injectable()
export class CancellationStanding {
  constructor(
    private readonly parcels: OrderParcels,
    private readonly requests: ChangeRequestRepository,
    private readonly cancellation: OrderCancellation,
  ) {}

  /** A caller that writes holds the locks of the order and of the request. */
  async of(t: Tx, o: OrderRow, r: ChangeRequestRow): Promise<CancellationNow> {
    const parcel = await this.parcels.of(t, o.id);
    const about: ParcelRef = parcel.kind === 'PARCEL' || parcel.kind === 'FAILED' ? parcel : r;
    const last = await this.requests.lastOutcome(t, r.id, about);
    const state = stateOf(parcel);
    const standing = standingOf(state, last?.parcelEnd === 'RETURNED' || (r.parcelState === 'RETURNED' && sameParcel(r, about)));
    const moneyHeld = (await this.cancellation.moneyHeld(t, o)) !== null;
    return {
      parcel,
      about,
      state,
      standing,
      endKnown: last?.outcome === 'SUCCEEDED',
      moneyHeld,
      waitsFor: waitsFor({
        standing,
        unanswered: state === 'UNKNOWN' || last?.outcome === 'UNKNOWN',
        onHold: await this.parcels.onHold(t, o.id),
        othersMoving: othersMoving(parcel),
        moneyHeld,
      }),
    };
  }
}
