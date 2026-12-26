import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import type { FailureReason, Outcome, ParcelRef, ParcelState, Part } from '../domain/change';

export type RequestKind = 'CHANGE' | 'CANCEL_AFTER_SUBMISSION';
export type RequestStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'APPLIED' | 'FAILED';

/** What a request says from its first moment on. `before` and `proposed` are in clear; the address and the notes of both are sealed (B-11). */
interface Facts extends ParcelRef {
  orderId: string;
  /** The order that the person saw. */
  orderVersion: number;
  exportItemId: string;
  carrierCode: string;
  /** Null exactly when the last sending failed. */
  waybill: string | null;
  codSent: string;
  parcelState: ParcelState;
  parcelTracked: boolean;
  noPickupStated: boolean;
  parts: readonly Part[];
  undoParts: readonly Part[];
  before: unknown;
  proposed: unknown;
  reason: string;
  requestedBy: string;
}

export interface NewChangeRequest extends Facts {
  tenantId: string;
  itemHash: string;
  beforeEnc: string;
  proposedEnc: string;
}

export interface ChangeRequestRow extends Facts {
  id: string;
  kind: RequestKind;
  status: RequestStatus;
  /** Null once the buyer has been erased. */
  beforeEnc: string | null;
  proposedEnc: string | null;
  requestedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  withdrawnBy: string | null;
  withdrawnAt: Date | null;
  withdrawReason: string | null;
  appliedAt: Date | null;
  codAfter: string | null;
}

/** One part of an applied change on the portal of the carrier, for the parcel that counts now. */
export interface PortalPart {
  part: Part;
  /** The outcome that was recorded last. */
  outcome: Outcome | null;
  reason: string | null;
  codOnPortal: string | null;
  recordedAt: Date | null;
  /** Somebody still has to change it there, or to say that they did. */
  toDo: boolean;
}

export interface OutcomeRow {
  id: string;
  part: Part | null;
  outcome: Outcome;
  reason: string | null;
  codOnPortal: string | null;
  note: string | null;
  recordedBy: string | null;
  recordedAt: Date;
}

export interface NewOutcome extends ParcelRef {
  tenantId: string;
  requestId: string;
  orderId: string;
  part: Part;
  outcome: Outcome;
  reason: FailureReason | null;
  codOnPortal: string | null;
  note: string | null;
  recordedBy: string;
}

/** `to_decide`: nobody has decided yet. `on_portal`: applied, and at least one part is still to do on the portal of the carrier. */
export type WorkList = 'to_decide' | 'on_portal';

/** Everybody who writes a request holds the lock of its order. */
export abstract class ChangeRequestRepository {
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<ChangeRequestRow | undefined>;
  /** The open request of an order; there is at most one. */
  abstract openOf(tx: Tx, orderId: string): Promise<{ id: string } | undefined>;
  /** The latest first. */
  abstract ofOrder(tx: Tx, orderId: string): Promise<ChangeRequestRow[]>;
  /** The oldest first. */
  abstract page(tx: Tx, list: WorkList, after: KeysetPosition | null, limit: number): Promise<KeysetPage<ChangeRequestRow>>;
  /** The changes that were applied to the order after this content of it, the oldest first. */
  abstract appliedSince(tx: Tx, orderId: string, contentVersion: number): Promise<ChangeRequestRow[]>;
  /** By request. Empty for one that was not applied, and when no carrier has a parcel with older content of the order. */
  abstract portalOf(tx: Tx, ids: readonly string[]): Promise<Map<string, PortalPart[]>>;
  /** The oldest first. */
  abstract outcomesOf(tx: Tx, id: string): Promise<OutcomeRow[]>;

  abstract insert(tx: Tx, r: NewChangeRequest): Promise<string>;
  abstract decide(tx: Tx, id: string, p: { status: 'APPROVED' | 'REJECTED'; by: string; note: string | null }): Promise<void>;
  abstract markApplied(tx: Tx, id: string, p: { contentVersion: number; codAfter: string }): Promise<void>;
  abstract withdraw(tx: Tx, id: string, p: { by: string; reason: string }): Promise<void>;
  /** Also puts it on the request as its latest outcome. */
  abstract addOutcome(tx: Tx, o: NewOutcome): Promise<void>;
}
