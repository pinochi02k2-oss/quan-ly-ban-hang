import type { Money } from '../../../shared/domain/money';
import type { Tx } from '../../../shared/application/transaction';
import type { StatementLine } from '../domain/bank-statement';
import type { MatchRule, OpenPayment } from '../domain/statement-matching';

export type ItemStatus = 'UNMATCHED' | 'PROPOSED' | 'CONFIRMED' | 'REJECTED' | 'MISMATCH';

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

/** The outcome of a line, as its item stores it. */
export type ItemMatch = Pick<ItemRow, 'id' | 'status' | 'matchRule' | 'note' | 'orderId' | 'transactionId' | 'createdTransaction'>;

export abstract class ReconciliationRepository {
  /** Throws a conflict when the same file (by SHA-256) was imported before. */
  abstract createRun(tx: Tx, p: { tenantId: string; format: string; filename: string; fileSha256: string; lineCount: number; uploadedBy: string }): Promise<string>;
  abstract setRunCounts(tx: Tx, runId: string, c: { credit: number; proposed: number; duplicate: number }): Promise<void>;
  abstract getRun(tx: Tx, id: string): Promise<RunRow | undefined>;
  /**
   * One item per line, by line number, without the lines that were already imported (by line key, D-3; of two equal ones in
   * the file the first counts). Inserted in line-key order: a second import waits at the first key it shares with an open one.
   */
  abstract insertItems(tx: Tx, run: { tenantId: string; runId: string }, lines: readonly StatementLine[]): Promise<Map<number, string>>;
  abstract setMatches(tx: Tx, items: readonly ItemMatch[]): Promise<void>;
  abstract decide(tx: Tx, id: string, p: { status: 'CONFIRMED' | 'REJECTED'; decidedBy: string; note: string | null }): Promise<void>;
  abstract getItem(tx: Tx, id: string, lock?: boolean): Promise<ItemRow | undefined>;
  abstract itemsForRun(tx: Tx, runId: string): Promise<ItemRow[]>;
  abstract listItems(tx: Tx, p: { status?: ItemStatus; limit: number }): Promise<ItemRow[]>;

  /** The orders whose id starts with each 10-hex reference; at most two of them, which is enough to know it is ambiguous. */
  abstract ordersByRefs(tx: Tx, refs: readonly string[]): Promise<Map<string, string[]>>;
  /** PENDING, UNRECONCILED payments of these orders that no live statement line claims yet, oldest first. */
  abstract openPaymentsOfOrders(tx: Tx, orderIds: readonly string[]): Promise<OpenPayment[]>;
  /** Same, across orders: BANK_TRANSFER payments of exactly one of the amounts within the time window. */
  abstract openPaymentsByAmount(tx: Tx, amounts: readonly Money[], from: Date, to: Date): Promise<OpenPayment[]>;

  /** Throws a conflict for an account already registered. */
  abstract createPayee(tx: Tx, p: { tenantId: string; bankBin: string; accountNumber: string; accountName: string; isDefault: boolean; createdBy: string }): Promise<string>;
  abstract clearDefaultPayee(tx: Tx): Promise<void>;
  abstract listPayees(tx: Tx): Promise<PayeeRow[]>;
  abstract defaultPayee(tx: Tx): Promise<PayeeRow | undefined>;
}
