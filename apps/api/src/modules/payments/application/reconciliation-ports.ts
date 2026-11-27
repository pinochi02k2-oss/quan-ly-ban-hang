import type { Money } from '../../../shared/domain/money';
import type { Tx } from '../../../shared/application/transaction';

export type ItemStatus = 'UNMATCHED' | 'PROPOSED' | 'CONFIRMED' | 'REJECTED' | 'MISMATCH';
export type MatchRule = 'ORDER_REF' | 'AMOUNT_TIME';

export interface RunRow {
  id: string;
  source: 'BANK_STATEMENT' | 'PROVIDER' | 'CARRIER_REMITTANCE';
  format: string;
  filename: string;
  fileSha256: string;
  lineCount: number;
  creditCount: number;
  proposedCount: number;
  duplicateCount: number;
  uploadedBy: string;
  createdAt: Date;
}

export interface ItemRow {
  id: string;
  runId: string;
  lineNo: number;
  lineKey: string;
  bankRef: string | null;
  amount: Money;
  occurredAt: Date;
  description: string;
  status: ItemStatus;
  matchRule: MatchRule | null;
  note: string | null;
  orderId: string | null;
  transactionId: string | null;
  createdTransaction: boolean;
  decidedBy: string | null;
  decidedAt: Date | null;
}

export interface PayeeRow {
  id: string;
  bankBin: string;
  accountNumber: string;
  accountName: string;
  isDefault: boolean;
  status: 'active' | 'archived';
}

export interface Candidate {
  id: string;
  orderId: string;
  amount: Money;
}

export abstract class ReconciliationRepository {
  /** Throws a conflict when the same file (by SHA-256) was imported before. */
  abstract createRun(tx: Tx, p: { tenantId: string; format: string; filename: string; fileSha256: string; lineCount: number; uploadedBy: string }): Promise<string>;
  abstract setRunCounts(tx: Tx, runId: string, c: { credit: number; proposed: number; duplicate: number }): Promise<void>;
  abstract getRun(tx: Tx, id: string): Promise<RunRow | undefined>;
  /** Undefined when the statement line (by line key) was already imported (D-3). */
  abstract insertItem(tx: Tx, p: { tenantId: string; runId: string; lineNo: number; lineKey: string; bankRef: string | null; amount: Money; occurredAt: Date; description: string }): Promise<string | undefined>;
  abstract setMatch(tx: Tx, id: string, p: { status: ItemStatus; matchRule: MatchRule | null; note: string | null; orderId: string | null; transactionId: string | null; createdTransaction: boolean }): Promise<void>;
  abstract decide(tx: Tx, id: string, p: { status: 'CONFIRMED' | 'REJECTED'; decidedBy: string; note: string | null }): Promise<void>;
  abstract getItem(tx: Tx, id: string, lock?: boolean): Promise<ItemRow | undefined>;
  abstract itemsForRun(tx: Tx, runId: string): Promise<ItemRow[]>;
  abstract listItems(tx: Tx, p: { status?: ItemStatus; limit: number }): Promise<ItemRow[]>;

  /** Orders whose id starts with the 10-hex reference (case-insensitive). */
  abstract ordersByRef(tx: Tx, ref: string): Promise<{ id: string; status: string }[]>;
  /** PENDING, UNRECONCILED payments of an order that no live statement line claims yet. */
  abstract openPaymentsForOrder(tx: Tx, orderId: string): Promise<Candidate[]>;
  /** Same, across orders: BANK_TRANSFER payments of exactly `amount` within the time window. */
  abstract openPaymentsByAmount(tx: Tx, amount: Money, from: Date, to: Date): Promise<Candidate[]>;

  /** Throws a conflict for an account already registered. */
  abstract createPayee(tx: Tx, p: { tenantId: string; bankBin: string; accountNumber: string; accountName: string; isDefault: boolean; createdBy: string }): Promise<string>;
  abstract clearDefaultPayee(tx: Tx): Promise<void>;
  abstract listPayees(tx: Tx): Promise<PayeeRow[]>;
  abstract defaultPayee(tx: Tx): Promise<PayeeRow | undefined>;
}
