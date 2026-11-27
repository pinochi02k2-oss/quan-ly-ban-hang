import { createHash } from 'node:crypto';
import { Money } from '../../../shared/domain/money';

/**
 * OrderFinancialCalculator — the single authoritative implementation of docs/FINANCIAL_AND_COD_RULES.md
 * (calculation version FIN-1). Pure and deterministic: no I/O, no clock, no randomness.
 * Every other part of the system (UI, Excel, carrier adapters, AI) READS its output; none recomputes money.
 */
export const CALC_VERSION = 'FIN-1' as const;

export type TransactionType = 'PAYMENT' | 'REFUND' | 'REVERSAL' | 'CHARGEBACK' | 'TRANSFER_IN' | 'TRANSFER_OUT';
export type TransactionPurpose = 'DEPOSIT' | 'BALANCE' | 'FULL' | 'OTHER';
export type TransactionStatus = 'PENDING' | 'VERIFIED' | 'FAILED' | 'REJECTED' | 'DISPUTED';
export type ReconciliationStatus = 'UNRECONCILED' | 'MATCHED' | 'MISMATCH' | 'MANUALLY_CONFIRMED';

export interface LedgerTransaction {
  id: string;
  type: TransactionType;
  purpose: TransactionPurpose;
  status: TransactionStatus;
  reconciliationStatus: ReconciliationStatus;
  /** Always positive; the type gives the direction. */
  amount: Money;
  method: string;
  providerRef: string | null;
  occurredAt: Date;
}

export interface OrderLine {
  quantity: number;
  unitPrice: Money;
  lineDiscount: Money;
}

export interface ShippingPolicy {
  /** Collect the shipping fee from the recipient through COD (never when nothing is outstanding). */
  collectFromRecipient: boolean;
  appliesTo: 'UNPAID_ONLY' | 'UNPAID_AND_PARTIAL';
}

export interface FinancialPolicy {
  shipping: ShippingPolicy;
  depositRequired: boolean;
  blockOnPaymentFailed: boolean;
  blockWithoutRequiredDeposit: boolean;
}

export const DEFAULT_POLICY: FinancialPolicy = {
  shipping: { collectFromRecipient: false, appliesTo: 'UNPAID_ONLY' },
  depositRequired: false,
  blockOnPaymentFailed: false,
  blockWithoutRequiredDeposit: true,
};

export interface OtherCharge {
  code: string;
  amount: Money;
  collectViaCod: boolean;
  approved: boolean;
}

export interface FinancialInput {
  items: readonly OrderLine[];
  orderDiscount: Money;
  transactions: readonly LedgerTransaction[];
  shippingFee: Money;
  otherCharges: readonly OtherCharge[];
  policy: FinancialPolicy;
}

export type PaymentStatus =
  | 'UNPAID'
  | 'DEPOSIT_PENDING'
  | 'PARTIALLY_PAID'
  | 'DEPOSIT_PAID'
  | 'FULLY_PAID'
  | 'PAYMENT_FAILED'
  | 'PAYMENT_REVIEW_REQUIRED'
  | 'REFUND_PENDING'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED';

export type ReasonCode =
  | 'COD_REMAINING_BALANCE'
  | 'COD_ZERO_FULLY_PAID'
  | 'COD_FULL_UNPAID'
  | 'SHIPPING_FEE_EXCLUDED_FULLY_PAID'
  | 'SHIPPING_FEE_COLLECTED_BY_POLICY'
  | 'OTHER_CHARGES_COLLECTED_BY_POLICY'
  | 'PENDING_TXN_IGNORED'
  | 'UNRECONCILED_TXN_IGNORED'
  | 'DISPUTED_TXN_IGNORED'
  | 'FAILED_TXN_IGNORED'
  | 'REJECTED_TXN_IGNORED'
  | 'MISMATCH_TXN_IGNORED'
  | 'SUSPECTED_DUPLICATE'
  | 'OVERPAYMENT_DETECTED'
  | 'REFUND_APPLIED'
  | 'REFUND_PENDING'
  | 'REVERSAL_APPLIED'
  | 'TRANSFER_APPLIED'
  | 'DEPOSIT_REQUIRED_MISSING'
  | 'ZERO_VALUE_ORDER';

export interface FinancialSummary {
  calcVersion: typeof CALC_VERSION;
  merchandiseTotal: Money;
  verifiedPaid: Money;
  verifiedRefunded: Money;
  netVerifiedPaid: Money;
  verifiedDeposits: Money;
  /** Informational only — NEVER subtracted (Rule D). */
  pendingAmount: Money;
  outstandingMerchandise: Money;
  overpayment: Money;
  shippingFeeToCollect: Money;
  otherChargesToCollect: Money;
  finalCod: Money;
  paymentStatus: PaymentStatus;
  blocksSubmission: boolean;
  reasonCodes: ReasonCode[];
  countedTransactionIds: string[];
  ignoredTransactions: { id: string; reason: ReasonCode }[];
  inputHash: string;
}

export class InvalidFinancialInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidFinancialInputError';
  }
}

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
const OUTFLOW: ReadonlySet<TransactionType> = new Set(['REFUND', 'REVERSAL', 'CHARGEBACK']);

/** Counted = VERIFIED and reconciled (FINANCIAL §2). Only counted transactions affect money. */
export function isCounted(t: LedgerTransaction): boolean {
  return t.status === 'VERIFIED' && (t.reconciliationStatus === 'MATCHED' || t.reconciliationStatus === 'MANUALLY_CONFIRMED');
}

function ignoreReason(t: LedgerTransaction): ReasonCode | undefined {
  if (isCounted(t)) return undefined;
  switch (t.status) {
    case 'PENDING':
      return 'PENDING_TXN_IGNORED';
    case 'DISPUTED':
      return 'DISPUTED_TXN_IGNORED';
    case 'FAILED':
      return 'FAILED_TXN_IGNORED';
    case 'REJECTED':
      return 'REJECTED_TXN_IGNORED';
    case 'VERIFIED':
      return t.reconciliationStatus === 'MISMATCH' ? 'MISMATCH_TXN_IGNORED' : 'UNRECONCILED_TXN_IGNORED';
  }
}

/** Deterministic order so the result never depends on input order (F-3). */
function byTimeThenId(a: LedgerTransaction, b: LedgerTransaction): number {
  const d = a.occurredAt.getTime() - b.occurredAt.getTime();
  return d !== 0 ? d : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** D-2: same order, same amount and method within 10 minutes, at least one without a provider reference. */
function suspectedDuplicates(txs: readonly LedgerTransaction[]): boolean {
  const live = txs.filter((t) => t.type === 'PAYMENT' && t.status !== 'REJECTED' && t.status !== 'FAILED').sort(byTimeThenId);
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const a = live[i]!;
      const b = live[j]!;
      if (b.occurredAt.getTime() - a.occurredAt.getTime() > DUPLICATE_WINDOW_MS) break;
      if (a.amount.equals(b.amount) && a.method === b.method && (a.providerRef === null || b.providerRef === null)) return true;
    }
  }
  return false;
}

function canonicalHash(input: FinancialInput): string {
  const canonical = {
    v: CALC_VERSION,
    items: input.items.map((i) => [i.quantity, i.unitPrice.toString(), i.lineDiscount.toString()]),
    orderDiscount: input.orderDiscount.toString(),
    shippingFee: input.shippingFee.toString(),
    otherCharges: [...input.otherCharges]
      .map((c) => [c.code, c.amount.toString(), c.collectViaCod, c.approved] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
    policy: input.policy,
    transactions: [...input.transactions]
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((t) => [t.id, t.type, t.purpose, t.status, t.reconciliationStatus, t.amount.toString(), t.method, t.providerRef, t.occurredAt.toISOString()]),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function validate(input: FinancialInput): void {
  for (const line of input.items) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) throw new InvalidFinancialInputError('quantity must be an integer ≥ 1');
    if (line.unitPrice.isNegative() || line.lineDiscount.isNegative()) throw new InvalidFinancialInputError('prices and discounts must not be negative');
    if (line.lineDiscount.compare(line.unitPrice.times(line.quantity)) > 0) throw new InvalidFinancialInputError('line discount exceeds line subtotal');
  }
  if (input.orderDiscount.isNegative() || input.shippingFee.isNegative()) throw new InvalidFinancialInputError('discount and shipping fee must not be negative');
  for (const t of input.transactions) {
    if (!t.amount.isPositive()) throw new InvalidFinancialInputError(`transaction ${t.id} amount must be positive`);
  }
  for (const c of input.otherCharges) {
    if (c.amount.isNegative()) throw new InvalidFinancialInputError('other charges must not be negative');
  }
}

export function calculate(input: FinancialInput): FinancialSummary {
  validate(input);
  const zero = Money.zero();

  const subtotal = Money.sum(input.items.map((i) => i.unitPrice.times(i.quantity).subtract(i.lineDiscount)));
  if (input.orderDiscount.compare(subtotal) > 0) throw new InvalidFinancialInputError('order discount exceeds merchandise subtotal');
  const merchandiseTotal = subtotal.subtract(input.orderDiscount);

  const counted = input.transactions.filter(isCounted);
  const sumOf = (pred: (t: LedgerTransaction) => boolean, list: readonly LedgerTransaction[] = counted) => Money.sum(list.filter(pred).map((t) => t.amount));

  const verifiedPaid = sumOf((t) => t.type === 'PAYMENT');
  const verifiedRefunded = sumOf((t) => OUTFLOW.has(t.type));
  const transferIn = sumOf((t) => t.type === 'TRANSFER_IN');
  const transferOut = sumOf((t) => t.type === 'TRANSFER_OUT');
  const netVerifiedPaid = verifiedPaid.subtract(verifiedRefunded).add(transferIn).subtract(transferOut);
  const verifiedDeposits = sumOf((t) => t.type === 'PAYMENT' && t.purpose === 'DEPOSIT');
  const pendingAmount = sumOf((t) => t.type === 'PAYMENT' && t.status === 'PENDING', input.transactions);

  // A negative net (more refunded than paid) is an anomaly that blocks submission; for COD it counts
  // as nothing paid, so the outstanding amount never exceeds the merchandise total (F-1, F-6).
  const effectivePaid = netVerifiedPaid.max0();
  const outstandingMerchandise = merchandiseTotal.subtract(effectivePaid).max0();
  const overpayment = netVerifiedPaid.subtract(merchandiseTotal).max0();

  const reasons: ReasonCode[] = [];
  const ignoredTransactions = [...input.transactions]
    .sort(byTimeThenId)
    .flatMap((t) => {
      const reason = ignoreReason(t);
      return reason ? [{ id: t.id, reason }] : [];
    });

  const refundPending = input.transactions.some((t) => t.type === 'REFUND' && t.status === 'PENDING');
  const duplicate = suspectedDuplicates(input.transactions);
  const uncertain =
    duplicate ||
    overpayment.isPositive() ||
    netVerifiedPaid.isNegative() || // more refunded than paid: never silently treated as unpaid

    input.transactions.some(
      (t) => t.status === 'PENDING' || t.status === 'DISPUTED' || t.reconciliationStatus === 'MISMATCH' || (t.status === 'VERIFIED' && t.reconciliationStatus === 'UNRECONCILED'),
    );
  const hasCountedOutflow = counted.some((t) => OUTFLOW.has(t.type));
  const allCountedPaymentsAreDeposits = counted.filter((t) => t.type === 'PAYMENT').every((t) => t.purpose === 'DEPOSIT');
  const attempts = input.transactions.filter((t) => t.type === 'PAYMENT').sort(byTimeThenId);
  const latestAttempt = attempts[attempts.length - 1];

  let paymentStatus: PaymentStatus;
  let blocksSubmission: boolean;
  if (refundPending) {
    paymentStatus = 'REFUND_PENDING';
    blocksSubmission = true;
  } else if (uncertain) {
    paymentStatus = 'PAYMENT_REVIEW_REQUIRED';
    blocksSubmission = true;
  } else if (hasCountedOutflow && netVerifiedPaid.isZero()) {
    paymentStatus = 'REFUNDED';
    blocksSubmission = true;
  } else if (hasCountedOutflow && netVerifiedPaid.isPositive()) {
    paymentStatus = 'PARTIALLY_REFUNDED';
    blocksSubmission = false;
  } else if (netVerifiedPaid.equals(merchandiseTotal)) {
    paymentStatus = 'FULLY_PAID';
    blocksSubmission = false;
  } else if (netVerifiedPaid.isPositive()) {
    paymentStatus = allCountedPaymentsAreDeposits ? 'DEPOSIT_PAID' : 'PARTIALLY_PAID';
    blocksSubmission = false;
  } else if (latestAttempt?.status === 'FAILED') {
    paymentStatus = 'PAYMENT_FAILED';
    blocksSubmission = input.policy.blockOnPaymentFailed;
  } else if (input.policy.depositRequired) {
    paymentStatus = 'DEPOSIT_PENDING';
    blocksSubmission = input.policy.blockWithoutRequiredDeposit;
    reasons.push('DEPOSIT_REQUIRED_MISSING');
  } else {
    paymentStatus = 'UNPAID';
    blocksSubmission = false;
  }

  // Rule B: fully paid ⇒ nothing extra is ever collected, whatever the policy says.
  let shippingFeeToCollect = zero;
  let otherChargesToCollect = zero;
  if (outstandingMerchandise.isZero()) {
    if (input.shippingFee.isPositive() || input.policy.shipping.collectFromRecipient) reasons.push('SHIPPING_FEE_EXCLUDED_FULLY_PAID');
  } else {
    const shippingApplies =
      input.policy.shipping.collectFromRecipient && (input.policy.shipping.appliesTo === 'UNPAID_AND_PARTIAL' || effectivePaid.isZero());
    if (shippingApplies && input.shippingFee.isPositive()) {
      shippingFeeToCollect = input.shippingFee;
      reasons.push('SHIPPING_FEE_COLLECTED_BY_POLICY');
    }
    otherChargesToCollect = Money.sum(input.otherCharges.filter((c) => c.approved && c.collectViaCod).map((c) => c.amount));
    if (otherChargesToCollect.isPositive()) reasons.push('OTHER_CHARGES_COLLECTED_BY_POLICY');
  }
  const finalCod = outstandingMerchandise.add(shippingFeeToCollect).add(otherChargesToCollect);

  // COD reason first, then the rest in a fixed order.
  const codReason: ReasonCode = outstandingMerchandise.isZero() ? 'COD_ZERO_FULLY_PAID' : effectivePaid.isZero() ? 'COD_FULL_UNPAID' : 'COD_REMAINING_BALANCE';
  if (merchandiseTotal.isZero()) reasons.push('ZERO_VALUE_ORDER');
  if (counted.some((t) => t.type === 'REFUND')) reasons.push('REFUND_APPLIED');
  if (counted.some((t) => t.type === 'REVERSAL' || t.type === 'CHARGEBACK')) reasons.push('REVERSAL_APPLIED');
  if (counted.some((t) => t.type === 'TRANSFER_IN' || t.type === 'TRANSFER_OUT')) reasons.push('TRANSFER_APPLIED');
  if (refundPending) reasons.push('REFUND_PENDING');
  if (duplicate) reasons.push('SUSPECTED_DUPLICATE');
  if (overpayment.isPositive()) reasons.push('OVERPAYMENT_DETECTED');
  for (const r of ignoredTransactions) if (!reasons.includes(r.reason)) reasons.push(r.reason);

  return {
    calcVersion: CALC_VERSION,
    merchandiseTotal,
    verifiedPaid,
    verifiedRefunded,
    netVerifiedPaid,
    verifiedDeposits,
    pendingAmount,
    outstandingMerchandise,
    overpayment,
    shippingFeeToCollect,
    otherChargesToCollect,
    finalCod,
    paymentStatus,
    blocksSubmission,
    reasonCodes: [codReason, ...reasons],
    countedTransactionIds: [...counted].sort(byTimeThenId).map((t) => t.id),
    ignoredTransactions,
    inputHash: canonicalHash(input),
  };
}
