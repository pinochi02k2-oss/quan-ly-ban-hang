import { FAILURE_REASONS, type ParcelState, type Refusal } from './change';

/**
 * Cancelling an order that a carrier has (ADR-016 §3.3 and §3.10, 11.E-B3 to B6, B12, B13, B15, B16). Pure.
 *
 * A second person approves, somebody cancels the parcel on the portal of the carrier, the money goes back, and only then the order ends.
 */

/** How a parcel ends without reaching the buyer. A return is recorded by hand only for a parcel that LSC does not track (B-6). */
export const PARCEL_ENDS = ['CANCELLED', 'RETURNED'] as const;
export type ParcelEnd = (typeof PARCEL_ENDS)[number];

/** MONEY_KEPT: the parcel is no longer at the carrier, but the shop keeps the money, so the order cannot be cancelled (B-12). */
export const CANCELLATION_FAILURES = [...FAILURE_REASONS, 'MONEY_KEPT'] as const;
export type CancellationFailure = (typeof CANCELLATION_FAILURES)[number];

export type CancellationOutcome = { outcome: 'SUCCEEDED'; parcelEnd: ParcelEnd } | { outcome: 'FAILED'; reason: CancellationFailure } | { outcome: 'UNKNOWN' };

/** The parcel that counts at this moment. NO_PARCEL: no carrier has the order, and none may have it. UNKNOWN: nobody can tell. */
export type StateNow = ParcelState | 'NO_PARCEL' | 'UNKNOWN';

const refuse = (code: string, details: Record<string, unknown> = {}): Refusal => ({ kind: 'conflict', code, details });

/** Whether a cancellation can be asked for and approved: before the pickup, or when nothing is at the carrier (any more). */
export function cancelRefusal(state: ParcelState): Refusal | null {
  if (state === 'NO_SHIPMENT') return refuse('SHIPMENT_NOT_READY');
  if (['SENDING_FAILED', 'CREATED', 'PICKUP_PENDING', 'CANCELLED', 'RETURNED'].includes(state)) return null;
  return refuse('CANCEL_NOT_POSSIBLE_AFTER_PICKUP', { parcelState: state });
}

/** AT_CARRIER: it still has to be cancelled there. ENDED: the carrier has nothing that could reach the buyer. MOVED: too late (3d). */
export type Standing = 'AT_CARRIER' | 'ENDED' | 'MOVED';

/**
 * Where an approved cancellation stands. `returned`: the return is what the request is about, because somebody asked after the parcel
 * had come back, or recorded it. Any other return means that the parcel was picked up in the middle of the request.
 */
export function standingOf(state: StateNow, returned: boolean): Standing {
  if (['NO_PARCEL', 'SENDING_FAILED', 'CANCELLED'].includes(state) || (state === 'RETURNED' && returned)) return 'ENDED';
  return ['UNKNOWN', 'NO_SHIPMENT', 'CREATED', 'PICKUP_PENDING'].includes(state) ? 'AT_CARRIER' : 'MOVED';
}

export type WaitsFor = 'DECISION' | 'PORTAL' | 'CARRIER' | 'HOLD' | 'REFUND';

/** What the end of an approved cancellation waits for, or null when the order can be cancelled now or the request has failed. */
export function waitsFor(p: { standing: Standing; /** The last word about the parcel was that nobody knows. */ unanswered: boolean; onHold: boolean; othersMoving: boolean; moneyHeld: boolean }): WaitsFor | null {
  if (p.standing === 'MOVED') return null;
  if (p.standing === 'AT_CARRIER') return p.unanswered ? 'CARRIER' : 'PORTAL';
  if (p.onHold) return 'HOLD';
  if (p.othersMoving) return 'CARRIER'; // K-4.5
  return p.moneyHeld ? 'REFUND' : null;
}

/**
 * Whether money must stay where it is while a cancellation is open (U-1, U-4, U-5): until the parcel was cancelled or came back, without a
 * parcel until the approval (B-3). In any case while an open hold says that there may be one more, or while another one of the order is
 * moving (B-16). So the money of an approved cancellation can go back exactly when `waitsFor` names the refund.
 */
export function blocksRefund(p: { state: StateNow; approved: boolean; onHold: boolean; othersMoving: boolean }): boolean {
  if (p.onHold || p.othersMoving) return true;
  if (p.state === 'CANCELLED' || p.state === 'RETURNED') return false;
  return (p.state !== 'SENDING_FAILED' && p.state !== 'NO_PARCEL') || !p.approved;
}

/** Why an outcome cannot be recorded about an approved cancellation, or null when it can. `pickupReported`: by the carrier, at any time. */
export function outcomeRefusal(o: CancellationOutcome, p: { state: StateNow; standing: Standing; tracked: boolean; pickupReported: boolean; moneyHeld: boolean }): Refusal | null {
  const parcelState = p.state;
  if (o.outcome === 'FAILED' && o.reason === 'NOT_CARRIED_OUT') return null;
  if (o.outcome === 'FAILED' && o.reason === 'MONEY_KEPT') {
    if (p.standing !== 'ENDED') return refuse('PARCEL_NOT_ENDED', { parcelState });
    return p.moneyHeld ? null : refuse('NO_MONEY_HELD');
  }
  if (p.standing === 'MOVED') return refuse('CANCEL_NOT_POSSIBLE_AFTER_PICKUP', { parcelState });
  if (p.standing === 'ENDED') return refuse('NOTHING_ON_PORTAL', { parcelState });
  if (o.outcome !== 'SUCCEEDED') return null;
  if (p.state === 'NO_SHIPMENT' || p.state === 'UNKNOWN') return refuse('SHIPMENT_NOT_READY');
  if (o.parcelEnd === 'RETURNED' && p.tracked) return refuse('PARCEL_IS_TRACKED');
  return p.pickupReported ? refuse('CANCEL_NOT_POSSIBLE_AFTER_PICKUP', { parcelState }) : null;
}
