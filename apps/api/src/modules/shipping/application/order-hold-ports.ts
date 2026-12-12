import type { Tx } from '../../../shared/application/transaction';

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
    e: { tenantId: string; holdId: string; caseNo: number; kind: 'OPENED' | 'REOPENED' | 'EVIDENCE_ADDED'; actorUserId: string | null; reason: string | null; detail: Record<string, unknown>; evidenceStorageKey: string | null },
  ): Promise<string>;
  abstract liveRows(tx: Tx, orderId: string): Promise<HoldLiveRow[]>;
}
