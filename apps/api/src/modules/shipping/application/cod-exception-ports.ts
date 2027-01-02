import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import type { CodAmounts, CodPlace, MoneyException } from '../domain/cod-exception';

/** Where the carrier holds a COD for an order: a live carrier row without a parcel, or a parcel that has not been cancelled and has not come back. */
export interface CodHolding {
  place: CodPlace;
  /** The carrier row, also of a parcel; for a kept late waybill the row it was created for. */
  resultId: string;
  resultStatus: string;
  shipmentId: string | null;
  shipmentStatus: string | null;
  sent: string;
  accepted: string | null;
}

/** An exception about the COD of an order, on the carrier row or on the parcel. Exactly one of the two ids is set. */
export interface CodCase {
  id: string;
  kind: 'POST_SUBMISSION_FINANCIAL_CHANGE' | 'CARRIER_COD_MISMATCH';
  resultId: string | null;
  shipmentId: string | null;
  /** The live COD that an open one names. */
  named: string | null;
  /** The values at the closing. Null while it is open. */
  closing: CodAmounts | null;
}

export type ExceptionHome = 'CARRIER_ROW' | 'PARCEL';

export interface MoneyExceptionRow {
  id: string;
  place: ExceptionHome;
  kind: MoneyException;
  status: 'OPEN' | 'RESOLVED';
  orderId: string;
  resultId: string;
  shipmentId: string | null;
  carrierCode: string;
  waybill: string | null;
  /** What the exception said when it was opened; only amounts, statuses and ids. */
  detail: Record<string, unknown>;
  codSent: string;
  codAccepted: string | null;
  openedAt: Date;
  closedAt: Date | null;
  closedBy: string | null;
  reason: string | null;
  closedLiveCod: string | null;
  closedCodSent: string | null;
  closedCodAccepted: string | null;
  evidenceStorageKey: string | null;
}

export abstract class CodExceptionRepository {
  /** What the check looks at, rows before parcels, each by id. A secondary parcel (ADR-016 K-7) is left out. */
  abstract holdings(tx: Tx, orderId: string): Promise<CodHolding[]>;
  /** The exceptions about the COD of an order, the latest closing first. Not the differences of a remittance. */
  abstract cases(tx: Tx, orderId: string): Promise<CodCase[]>;
  /** The id, or undefined when one was opened in the meantime. */
  abstract open(tx: Tx, e: { tenantId: string; holding: CodHolding; orderId: string; detail: Record<string, unknown>; dedupeKey: string }): Promise<string | undefined>;
  /** False when it was closed, or names this COD already. */
  abstract rename(tx: Tx, c: CodCase, liveCod: string): Promise<boolean>;
  /** The orders that the daily check looks at, by id after `after`: with a COD at a carrier, unless every parcel ended more than 30 days ago. */
  abstract ordersToSweep(tx: Tx, after: string | null, limit: number): Promise<string[]>;
  abstract list(tx: Tx, p: { status: 'OPEN' | 'RESOLVED'; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<MoneyExceptionRow>>;
  abstract get(tx: Tx, id: string): Promise<MoneyExceptionRow | undefined>;
  /** False when it is not open any more. */
  abstract close(tx: Tx, x: { id: string; place: ExceptionHome; by: string; reason: string; amounts: CodAmounts; evidenceStorageKey: string }): Promise<boolean>;
  /** Orders with a COD at a carrier whose payments need a person now (ONE-63), by order id. */
  abstract paymentReviews(tx: Tx, limit: number): Promise<{ orderId: string; paymentStatus: string }[]>;
}
