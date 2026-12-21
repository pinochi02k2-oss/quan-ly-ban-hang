import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import type { HoldSodRule } from '../domain/hold-resolution';

export interface OrderHoldRow {
  id: string;
  orderId: string;
  state: 'OPEN' | 'RESOLVED';
  caseNo: number;
}

/** A live carrier row of the order at the moment a hold opens: the evidence of an in-flight duplicate risk (HD-6). */
export interface HoldLiveRow {
  id: string;
  status: string;
  waybill: string | null;
  carrierCode: string;
  clientOrderCode: string;
}

/**
 * The durable reconciliation hold of an order (docs/phase-11/HOLD_DESIGN_12A.md, HD-1 … HD-8). One row per order holds the
 * current state; CLEAR is the absence of a row. The lock that serialises a submission and the opening of a hold is the
 * ORDER row (`SubmissionGate.lockOrderShared` / `lockOrderExclusive`), taken before any method here.
 */
export abstract class OrderHoldRepository {
  /**
   * The hold of the order, if any, read after the order lock; `lock` is FOR SHARE for a gate and FOR UPDATE for a writer that
   * will update it (no share-to-update upgrade). It never reads the audit log (HD-4).
   */
  abstract get(tx: Tx, orderId: string, lock?: 'SHARE' | 'UPDATE'): Promise<OrderHoldRow | undefined>;
  /** Creates the hold OPEN as case 1. */
  abstract insert(tx: Tx, e: { tenantId: string; orderId: string }): Promise<OrderHoldRow>;
  /** RESOLVED -> OPEN as the next case. */
  abstract reopen(tx: Tx, hold: OrderHoldRow): Promise<OrderHoldRow>;
  abstract addEvent(
    tx: Tx,
    e: { tenantId: string; holdId: string; caseNo: number; kind: 'OPENED' | 'REOPENED' | 'EVIDENCE_ADDED' | 'RESOLVED'; actorUserId: string | null; reason: string | null; detail: Record<string, unknown>; evidenceStorageKey: string | null },
  ): Promise<string>;
  abstract liveRows(tx: Tx, orderId: string): Promise<HoldLiveRow[]>;
  /** The order exists in this tenant (RLS): 404 for anything else, before any permission or role is looked at. */
  abstract orderExists(tx: Tx, orderId: string): Promise<boolean>;
  /** OPEN -> RESOLVED by `resolvedBy`; the database requires the RESOLVED event of this case by the same person to exist first (HD-5). */
  abstract resolve(tx: Tx, hold: OrderHoldRow, resolvedBy: string): Promise<OrderHoldRow>;
  /**
   * H-3, A-5: why this person may not resolve the case, or null. The persons excluded are the creators of the order's carrier rows
   * (File B starters included), the requesters of their reconciliation requests, the requesters of the dispatches that
   * sent them, and everyone with an event on the case being resolved (the reporter).
   */
  abstract sodRefusal(tx: Tx, hold: OrderHoldRow, userId: string): Promise<HoldSodRule | null>;
  /** Is there another active, enrolled member with the resolver role and a base role, not excluded, not on an operator assignment (O-25)? */
  abstract anotherEligibleResolver(tx: Tx, hold: OrderHoldRow, exceptUserId: string): Promise<boolean>;
  /** The events of the hold, oldest first, with the evidence reference of each. */
  abstract events(tx: Tx, holdId: string): Promise<HoldEventRow[]>;
  /** One event of this order's hold (null evidence key when it has no file); undefined when the order has no hold or the event is of another hold. */
  abstract eventOfOrder(tx: Tx, orderId: string, eventId: string): Promise<HoldEventRow | undefined>;
  abstract rowOf(tx: Tx, orderId: string): Promise<(OrderHoldRow & { openedAt: Date; resolvedAt: Date | null; resolvedBy: string | null }) | undefined>;
  /** The holds of this tenant (RLS) in one state, oldest `opened_at` first (the current case), keyset paginated after `after`. */
  abstract listPage(tx: Tx, q: { state: 'OPEN' | 'RESOLVED'; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<HoldListRow>>;
}

/** One hold in the list: the hold row and counts of its current case. No reason text, no evidence, no detail (the order's hold route has them). */
export interface HoldListRow extends OrderHoldRow {
  openedAt: Date;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  /** Events of the current case (the OPENED or REOPENED event and any evidence added since). */
  eventsInCase: number;
  lastEventAt: Date | null;
}

export interface HoldEventRow {
  id: string;
  caseNo: number;
  kind: 'OPENED' | 'REOPENED' | 'EVIDENCE_ADDED' | 'RESOLVED';
  actorUserId: string | null;
  reason: string | null;
  detail: Record<string, unknown>;
  evidenceStorageKey: string | null;
  createdAt: Date;
}
