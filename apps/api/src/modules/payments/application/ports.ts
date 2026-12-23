import type { Money } from '../../../shared/domain/money';
import type { Tx } from '../../../shared/application/transaction';
import type { ReconciliationStatus, TransactionPurpose, TransactionStatus, TransactionType } from '../domain/order-financial-calculator';

export type { ReconciliationStatus, TransactionPurpose, TransactionStatus, TransactionType };
export type PaymentMethod = 'BANK_TRANSFER' | 'EWALLET' | 'CASH' | 'PLATFORM' | 'CARRIER_COD_REMITTANCE' | 'OTHER';

export interface PaymentRow {
  id: string;
  orderId: string;
  customerId: string;
  provider: string;
  providerRef: string | null;
  amount: Money;
  method: PaymentMethod;
  type: TransactionType;
  purpose: TransactionPurpose;
  status: TransactionStatus;
  reconciliationStatus: ReconciliationStatus;
  occurredAt: Date;
  originalTransactionId: string | null;
  evidenceRef: string | null;
  note: string | null;
  recordedBy: string;
  verifiedBy: string | null;
  verifiedAt: Date | null;
  createdAt: Date;
}

export interface PaymentEventRow {
  id: string;
  transactionId: string;
  fromStatus: TransactionStatus | null;
  toStatus: TransactionStatus;
  fromReconciliation: ReconciliationStatus | null;
  toReconciliation: ReconciliationStatus;
  actorUserId: string;
  reason: string | null;
  evidenceRef: string | null;
  createdAt: Date;
}

export type NewPaymentEventRow = Omit<PaymentEventRow, 'id' | 'createdAt'> & { tenantId: string };

export interface NewPaymentRow {
  tenantId: string;
  orderId: string;
  customerId: string;
  provider: string;
  providerRef: string | null;
  amount: Money;
  method: PaymentMethod;
  type: 'PAYMENT' | 'REFUND' | 'REVERSAL';
  purpose: TransactionPurpose;
  occurredAt: Date;
  originalTransactionId: string | null;
  evidenceRef: string | null;
  note: string | null;
  recordedBy: string;
}

export abstract class PaymentRepository {
  /** Throws a conflict on a duplicate provider reference (L-2) or a refund above its payment (L-7). */
  abstract insert(tx: Tx, p: NewPaymentRow): Promise<string>;
  /** As `insert`, for any number of payments of one provider, with ids chosen by the caller. */
  abstract insertMany(tx: Tx, payments: readonly (NewPaymentRow & { id: string })[]): Promise<void>;
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<PaymentRow | undefined>;
  abstract listForOrder(tx: Tx, orderId: string): Promise<PaymentRow[]>;
  abstract eventsFor(tx: Tx, transactionIds: string[]): Promise<PaymentEventRow[]>;
  /** Projection update; the database trigger refuses anything but an allowed status transition. */
  abstract setStatus(
    tx: Tx,
    id: string,
    p: { status: TransactionStatus; reconciliationStatus: ReconciliationStatus; verifiedBy?: string; evidenceRef?: string },
  ): Promise<void>;
  abstract addEvent(tx: Tx, e: NewPaymentEventRow): Promise<void>;
  abstract addEvents(tx: Tx, events: readonly NewPaymentEventRow[]): Promise<void>;
  /** Sum of refunds/reversals already linked to a payment that are not rejected or failed. */
  abstract undoneAmount(tx: Tx, originalId: string): Promise<Money>;
}
