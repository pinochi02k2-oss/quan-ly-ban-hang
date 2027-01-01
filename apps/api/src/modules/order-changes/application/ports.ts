import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import type { CancellationFailure, ParcelEnd } from '../domain/cancellation';
import type { Outcome, ParcelRef, ParcelState, Part } from '../domain/change';

export type RequestKind = 'CHANGE' | 'CANCEL_AFTER_SUBMISSION';
export type RequestStatus = 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'APPLIED' | 'FAILED';

/** What a request says from its first moment on. */
interface Facts extends ParcelRef {
  orderId: string;
  kind: RequestKind;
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
  reason: string;
  requestedBy: string;
}

export interface NewChangeRequest extends Facts {
  tenantId: string;
  itemHash: string;
  /** Goods and money in clear, address and notes sealed (B-11). Null for a cancellation, which changes nothing in the order. */
  content: { before: unknown; beforeEnc: string; proposed: unknown; proposedEnc: string } | null;
}

export interface ChangeRequestRow extends Facts {
  id: string;
  status: RequestStatus;
  before: unknown;
  /** Null for a cancellation, and once the buyer has been erased. */
  beforeEnc: string | null;
  proposed: unknown;
  proposedEnc: string | null;
  erased: boolean;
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
  /** How the parcel ended, for a cancellation that was carried out. */
  parcelEnd: ParcelEnd | null;
  hasEvidence: boolean;
  note: string | null;
  /** Null for what the carrier itself reported. */
  recordedBy: string | null;
  recordedAt: Date;
}

/** An outcome of a change is about one part of it, one of a cancellation about the whole parcel. */
export interface NewOutcome extends ParcelRef {
  tenantId: string;
  requestId: string;
  orderId: string;
  id?: string;
  part?: Part;
  outcome: Outcome;
  reason?: CancellationFailure | null;
  codOnPortal?: string | null;
  parcelEnd?: ParcelEnd;
  evidence?: { storageKey: string; sha256: string } | null;
  note?: string | null;
  /** Either a person, or the event of the parcel in which the carrier reported it. */
  source: { recordedBy: string } | { shipmentEventId: string };
}

/**
 * `to_decide`: nobody has decided yet. `on_portal`: approved, and something is still to do on the portal of the carrier. `to_finish`: a
 * cancellation without a parcel there (any more), which waits for something else.
 */
export type WorkList = 'to_decide' | 'on_portal' | 'to_finish';

/** Everybody who writes a request holds the lock of its order. */
export abstract class ChangeRequestRepository {
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<ChangeRequestRow | undefined>;
  /** The open request of an order; there is at most one. */
  abstract openOf(tx: Tx, orderId: string): Promise<ChangeRequestRow | undefined>;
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
  /** What was recorded last about this parcel. */
  abstract lastOutcome(tx: Tx, id: string, parcel: ParcelRef): Promise<{ outcome: Outcome; parcelEnd: ParcelEnd | null } | undefined>;
  /** The file of an outcome of this request. */
  abstract evidenceOf(tx: Tx, id: string, outcomeId: string): Promise<{ storageKey: string; sha256: string } | undefined>;

  abstract insert(tx: Tx, r: NewChangeRequest): Promise<string>;
  abstract decide(tx: Tx, id: string, p: { status: 'APPROVED' | 'REJECTED'; by: string; note: string | null }): Promise<void>;
  /** `content`: what a change led to; null for a cancellation. */
  abstract markApplied(tx: Tx, id: string, content: { contentVersion: number; codAfter: string } | null): Promise<void>;
  abstract markFailed(tx: Tx, id: string): Promise<void>;
  abstract withdraw(tx: Tx, id: string, p: { by: string; reason: string }): Promise<void>;
  /** Also puts it on the request as its latest outcome. */
  abstract addOutcome(tx: Tx, o: NewOutcome): Promise<void>;
}
