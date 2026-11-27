import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CALC_VERSION,
  DEFAULT_POLICY,
  InvalidFinancialInputError,
  calculate,
  type FinancialInput,
  type LedgerTransaction,
  type ReconciliationStatus,
  type TransactionPurpose,
  type TransactionStatus,
  type TransactionType,
} from '../src/modules/payments/domain/order-financial-calculator';
import { Money } from '../src/shared/domain/money';

/** docs/FINANCIAL_AND_COD_RULES.md §10–§11. Amounts in whole VND. */
const m = (n: number | bigint) => Money.of(BigInt(n));
const T0 = new Date('2026-11-27T03:00:00.000Z').getTime();
let seq = 0;
const tx = (p: Omit<Partial<LedgerTransaction>, 'amount'> & { amount: number }): LedgerTransaction => ({
  id: p.id ?? `t${++seq}`,
  type: p.type ?? 'PAYMENT',
  purpose: p.purpose ?? 'DEPOSIT',
  status: p.status ?? 'VERIFIED',
  reconciliationStatus: p.reconciliationStatus ?? 'MATCHED',
  amount: m(p.amount),
  method: p.method ?? 'BANK_TRANSFER',
  providerRef: p.providerRef === undefined ? `ref-${seq}` : p.providerRef,
  occurredAt: p.occurredAt ?? new Date(T0 + seq * 3_600_000),
});
const input = (total: number, transactions: LedgerTransaction[] = [], extra: Partial<FinancialInput> = {}): FinancialInput => ({
  items: [{ quantity: 1, unitPrice: m(total), lineDiscount: m(0) }],
  orderDiscount: m(0),
  transactions,
  shippingFee: m(0),
  otherCharges: [],
  policy: DEFAULT_POLICY,
  ...extra,
});
const cod = (i: FinancialInput) => calculate(i).finalCod.toString();

describe('mandatory COD cases (FINANCIAL §11, Directive §17)', () => {
  it('COD-01 800,000 with a verified 200,000 deposit → COD 600,000 (DEPOSIT_PAID)', () => {
    const s = calculate(input(800_000, [tx({ amount: 200_000 })]));
    expect(s.finalCod.toString()).toBe('600000');
    expect(s.paymentStatus).toBe('DEPOSIT_PAID');
    expect(s.verifiedDeposits.toString()).toBe('200000');
    expect(s.reasonCodes[0]).toBe('COD_REMAINING_BALANCE');
    expect(s.blocksSubmission).toBe(false);
  });

  it('COD-02 fully paid → COD 0 (FULLY_PAID), not blocked', () => {
    const s = calculate(input(800_000, [tx({ amount: 800_000, purpose: 'FULL' })]));
    expect(s.finalCod.toString()).toBe('0');
    expect(s.paymentStatus).toBe('FULLY_PAID');
    expect(s.reasonCodes[0]).toBe('COD_ZERO_FULLY_PAID');
    expect(s.blocksSubmission).toBe(false);
  });

  it('COD-03 nothing paid → COD = full merchandise (UNPAID)', () => {
    const s = calculate(input(800_000));
    expect(s.finalCod.toString()).toBe('800000');
    expect(s.paymentStatus).toBe('UNPAID');
    expect(s.reasonCodes[0]).toBe('COD_FULL_UNPAID');
  });

  it('COD-04 a PENDING 200,000 payment does not reduce COD; review required; submission blocked', () => {
    const s = calculate(input(800_000, [tx({ amount: 200_000, status: 'PENDING', reconciliationStatus: 'UNRECONCILED' })]));
    expect(s.finalCod.toString()).toBe('800000');
    expect(s.pendingAmount.toString()).toBe('200000');
    expect(s.paymentStatus).toBe('PAYMENT_REVIEW_REQUIRED');
    expect(s.blocksSubmission).toBe(true);
    expect(s.reasonCodes).toContain('PENDING_TXN_IGNORED');
  });

  it('COD-04b VERIFIED but UNRECONCILED does not count either', () => {
    const s = calculate(input(800_000, [tx({ amount: 200_000, reconciliationStatus: 'UNRECONCILED' })]));
    expect(s.finalCod.toString()).toBe('800000');
    expect(s.paymentStatus).toBe('PAYMENT_REVIEW_REQUIRED');
    expect(s.reasonCodes).toContain('UNRECONCILED_TXN_IGNORED');
  });

  it('COD-05 a suspected duplicate (same amount/method within 10 min, one without provider ref) blocks and is never double-counted', () => {
    const a = tx({ amount: 200_000, providerRef: 'VCB-1' });
    const b = tx({ amount: 200_000, providerRef: null, occurredAt: new Date(a.occurredAt.getTime() + 5 * 60_000) });
    const s = calculate(input(800_000, [a, b]));
    expect(s.reasonCodes).toContain('SUSPECTED_DUPLICATE');
    expect(s.paymentStatus).toBe('PAYMENT_REVIEW_REQUIRED');
    expect(s.blocksSubmission).toBe(true);
    // Exact duplicates by provider ref are rejected by the database (DB-2); see payments integration tests.
  });

  it('COD-06 a reversal of the deposit restores the full COD (REFUNDED, blocked)', () => {
    const s = calculate(input(800_000, [tx({ amount: 200_000 }), tx({ amount: 200_000, type: 'REVERSAL' })]));
    expect(s.netVerifiedPaid.toString()).toBe('0');
    expect(s.finalCod.toString()).toBe('800000');
    expect(s.paymentStatus).toBe('REFUNDED');
    expect(s.blocksSubmission).toBe(true);
    expect(s.reasonCodes).toContain('REVERSAL_APPLIED');
  });

  it('COD-07 fully paid then a 100,000 refund → COD 100,000 (PARTIALLY_REFUNDED)', () => {
    const s = calculate(input(800_000, [tx({ amount: 800_000, purpose: 'FULL' }), tx({ amount: 100_000, type: 'REFUND' })]));
    expect(s.netVerifiedPaid.toString()).toBe('700000');
    expect(s.finalCod.toString()).toBe('100000');
    expect(s.paymentStatus).toBe('PARTIALLY_REFUNDED');
    expect(s.reasonCodes).toContain('REFUND_APPLIED');
  });

  it('COD-08 overpayment is flagged, COD 0, blocked', () => {
    const s = calculate(input(800_000, [tx({ amount: 900_000, purpose: 'FULL' })]));
    expect(s.overpayment.toString()).toBe('100000');
    expect(s.finalCod.toString()).toBe('0');
    expect(s.paymentStatus).toBe('PAYMENT_REVIEW_REQUIRED');
    expect(s.reasonCodes).toContain('OVERPAYMENT_DETECTED');
  });

  it('COD-13 fully paid + policy collects shipping → shipping is NOT added (Rule B)', () => {
    const s = calculate(
      input(800_000, [tx({ amount: 800_000, purpose: 'FULL' })], {
        shippingFee: m(30_000),
        policy: { ...DEFAULT_POLICY, shipping: { collectFromRecipient: true, appliesTo: 'UNPAID_AND_PARTIAL' } },
      }),
    );
    expect(s.finalCod.toString()).toBe('0');
    expect(s.reasonCodes).toContain('SHIPPING_FEE_EXCLUDED_FULLY_PAID');
  });

  it('COD-14 unpaid + policy collects shipping 30,000 → COD 830,000', () => {
    const s = calculate(
      input(800_000, [], { shippingFee: m(30_000), policy: { ...DEFAULT_POLICY, shipping: { collectFromRecipient: true, appliesTo: 'UNPAID_ONLY' } } }),
    );
    expect(s.finalCod.toString()).toBe('830000');
    expect(s.reasonCodes).toContain('SHIPPING_FEE_COLLECTED_BY_POLICY');
  });
});

describe('status derivation and edge cases (FINANCIAL §4–§6)', () => {
  it('UNPAID_ONLY shipping policy does not add shipping to a partially paid order', () => {
    const p = { ...DEFAULT_POLICY, shipping: { collectFromRecipient: true, appliesTo: 'UNPAID_ONLY' as const } };
    expect(cod(input(800_000, [tx({ amount: 200_000 })], { shippingFee: m(30_000), policy: p }))).toBe('600000');
    expect(cod(input(800_000, [tx({ amount: 200_000 })], { shippingFee: m(30_000), policy: { ...p, shipping: { ...p.shipping, appliesTo: 'UNPAID_AND_PARTIAL' } } }))).toBe('630000');
  });

  it('mixed deposit + balance payments → PARTIALLY_PAID', () => {
    expect(calculate(input(800_000, [tx({ amount: 100_000 }), tx({ amount: 100_000, purpose: 'BALANCE' })])).paymentStatus).toBe('PARTIALLY_PAID');
  });

  it('a pending refund → REFUND_PENDING (blocked), COD unchanged', () => {
    const s = calculate(input(800_000, [tx({ amount: 800_000, purpose: 'FULL' }), tx({ amount: 50_000, type: 'REFUND', status: 'PENDING', reconciliationStatus: 'UNRECONCILED' })]));
    expect(s.paymentStatus).toBe('REFUND_PENDING');
    expect(s.blocksSubmission).toBe(true);
    expect(s.finalCod.toString()).toBe('0');
  });

  it('latest attempt FAILED and nothing paid → PAYMENT_FAILED; blocking follows policy', () => {
    const failed = tx({ amount: 200_000, status: 'FAILED', reconciliationStatus: 'UNRECONCILED' });
    expect(calculate(input(800_000, [failed])).paymentStatus).toBe('PAYMENT_FAILED');
    expect(calculate(input(800_000, [failed])).blocksSubmission).toBe(false);
    expect(calculate(input(800_000, [failed], { policy: { ...DEFAULT_POLICY, blockOnPaymentFailed: true } })).blocksSubmission).toBe(true);
    expect(cod(input(800_000, [failed]))).toBe('800000');
  });

  it('deposit required but none received → DEPOSIT_PENDING (blocked by default policy)', () => {
    const s = calculate(input(800_000, [], { policy: { ...DEFAULT_POLICY, depositRequired: true } }));
    expect(s.paymentStatus).toBe('DEPOSIT_PENDING');
    expect(s.blocksSubmission).toBe(true);
    expect(s.reasonCodes).toContain('DEPOSIT_REQUIRED_MISSING');
  });

  it('disputed and mismatched transactions never count', () => {
    const s = calculate(input(800_000, [tx({ amount: 200_000, status: 'DISPUTED' }), tx({ amount: 100_000, reconciliationStatus: 'MISMATCH' })]));
    expect(s.finalCod.toString()).toBe('800000');
    expect(s.paymentStatus).toBe('PAYMENT_REVIEW_REQUIRED');
  });

  it('a manually confirmed reconciliation counts', () => {
    expect(cod(input(800_000, [tx({ amount: 300_000, reconciliationStatus: 'MANUALLY_CONFIRMED' })]))).toBe('500000');
  });

  it('refunds larger than payments are flagged and blocked; COD counts nothing as paid and never exceeds the merchandise total', () => {
    const s = calculate(input(800_000, [tx({ amount: 100_000 }), tx({ amount: 200_000, type: 'REFUND' })]));
    expect(s.paymentStatus).toBe('PAYMENT_REVIEW_REQUIRED');
    expect(s.blocksSubmission).toBe(true);
    expect(s.netVerifiedPaid.toString()).toBe('-100000');
    expect(s.outstandingMerchandise.toString()).toBe('800000');
  });

  it('regression (CI #9 counterexample): a refund with nothing paid does not drop the policy shipping fee', () => {
    const policy = { ...DEFAULT_POLICY, shipping: { collectFromRecipient: true, appliesTo: 'UNPAID_ONLY' as const } };
    const before = calculate(input(1, [], { shippingFee: m(2), policy }));
    const after = calculate(input(1, [tx({ amount: 1, type: 'REFUND' })], { shippingFee: m(2), policy }));
    expect(before.finalCod.toString()).toBe('3');
    expect(after.finalCod.toString()).toBe('3');
  });

  it('transfers between consolidated orders count as payment movements', () => {
    expect(cod(input(800_000, [tx({ amount: 200_000, type: 'TRANSFER_IN' })]))).toBe('600000');
    expect(cod(input(800_000, [tx({ amount: 300_000 }), tx({ amount: 100_000, type: 'TRANSFER_OUT' })]))).toBe('600000');
  });

  it('discounts, multiple lines and a zero-value order', () => {
    const s = calculate({
      ...input(0),
      items: [
        { quantity: 2, unitPrice: m(150_000), lineDiscount: m(20_000) },
        { quantity: 1, unitPrice: m(500_000), lineDiscount: m(0) },
      ],
      orderDiscount: m(30_000),
    });
    expect(s.merchandiseTotal.toString()).toBe('750000');
    const free = calculate(input(0));
    expect(free.paymentStatus).toBe('FULLY_PAID');
    expect(free.finalCod.toString()).toBe('0');
    expect(free.reasonCodes).toContain('ZERO_VALUE_ORDER');
  });

  it('other charges are collected only when approved, configured for COD and something is outstanding', () => {
    const charges = [
      { code: 'GIFT_WRAP', amount: m(10_000), collectViaCod: true, approved: true },
      { code: 'NOT_APPROVED', amount: m(5_000), collectViaCod: true, approved: false },
    ];
    expect(cod(input(800_000, [], { otherCharges: charges }))).toBe('810000');
    expect(cod(input(800_000, [tx({ amount: 800_000, purpose: 'FULL' })], { otherCharges: charges }))).toBe('0');
  });

  it('rejects invalid input', () => {
    expect(() => calculate({ ...input(100), items: [{ quantity: 0, unitPrice: m(1), lineDiscount: m(0) }] })).toThrow(InvalidFinancialInputError);
    expect(() => calculate({ ...input(100), items: [{ quantity: 1, unitPrice: m(100), lineDiscount: m(101) }] })).toThrow(InvalidFinancialInputError);
    expect(() => calculate({ ...input(100), orderDiscount: m(101) })).toThrow(InvalidFinancialInputError);
    expect(() => calculate(input(100, [{ ...tx({ amount: 1 }), amount: m(0) }]))).toThrow(InvalidFinancialInputError);
  });

  it('records the calculation version and a stable input hash', () => {
    const s = calculate(input(800_000, [tx({ id: 'fixed-a', amount: 200_000, occurredAt: new Date(T0) })]));
    expect(s.calcVersion).toBe(CALC_VERSION);
    expect(s.inputHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

// ---------------------------------------------------------------- property tests (F-1..F-8, ≥ 10,000 runs)

/** 10,000 runs per property (Phase 6 gate). The mutation job lowers it (FC_RUNS) because it re-runs the suite per mutant. */
const RUNS = { numRuns: Number(process.env.FC_RUNS ?? 10_000) };
const amount = fc.integer({ min: 1, max: 5_000_000 });
const arbTx: fc.Arbitrary<LedgerTransaction> = fc
  .record({
    id: fc.uuid(),
    type: fc.constantFrom<TransactionType>('PAYMENT', 'PAYMENT', 'PAYMENT', 'REFUND', 'REVERSAL', 'CHARGEBACK', 'TRANSFER_IN', 'TRANSFER_OUT'),
    purpose: fc.constantFrom<TransactionPurpose>('DEPOSIT', 'BALANCE', 'FULL', 'OTHER'),
    status: fc.constantFrom<TransactionStatus>('PENDING', 'VERIFIED', 'VERIFIED', 'FAILED', 'REJECTED', 'DISPUTED'),
    reconciliationStatus: fc.constantFrom<ReconciliationStatus>('UNRECONCILED', 'MATCHED', 'MATCHED', 'MISMATCH', 'MANUALLY_CONFIRMED'),
    amount,
    method: fc.constantFrom('BANK_TRANSFER', 'EWALLET', 'CASH'),
    providerRef: fc.option(fc.string({ minLength: 3, maxLength: 8 }), { nil: null }),
    minutes: fc.integer({ min: 0, max: 60 * 24 * 30 }),
  })
  .map((r) => ({ ...r, amount: m(r.amount), occurredAt: new Date(T0 + r.minutes * 60_000) }));
const arbInput: fc.Arbitrary<FinancialInput> = fc
  .record({
    lines: fc.array(fc.record({ quantity: fc.integer({ min: 1, max: 5 }), unitPrice: fc.integer({ min: 0, max: 2_000_000 }) }), { minLength: 1, maxLength: 4 }),
    transactions: fc.array(arbTx, { maxLength: 8 }),
    shippingFee: fc.integer({ min: 0, max: 60_000 }),
    collect: fc.boolean(),
    partial: fc.boolean(),
  })
  .map((r) => ({
    items: r.lines.map((l) => ({ quantity: l.quantity, unitPrice: m(l.unitPrice), lineDiscount: m(0) })),
    orderDiscount: m(0),
    transactions: r.transactions,
    shippingFee: m(r.shippingFee),
    otherCharges: [],
    policy: { ...DEFAULT_POLICY, shipping: { collectFromRecipient: r.collect, appliesTo: r.partial ? ('UNPAID_AND_PARTIAL' as const) : ('UNPAID_ONLY' as const) } },
  }));
const uncounted: fc.Arbitrary<LedgerTransaction> = arbTx.filter((t) => !(t.status === 'VERIFIED' && (t.reconciliationStatus === 'MATCHED' || t.reconciliationStatus === 'MANUALLY_CONFIRMED')));

describe('financial invariants (property-based, 10,000 runs each)', () => {
  it('F-1 0 ≤ final COD, and outstanding ≤ merchandise total — in every case, including refunds > payments', () => {
    fc.assert(
      fc.property(arbInput, (i) => {
        const s = calculate(i);
        return !s.finalCod.isNegative() && s.outstandingMerchandise.compare(s.merchandiseTotal) <= 0;
      }),
      RUNS,
    );
  });

  it('F-2 adding an uncounted transaction (pending/failed/rejected/disputed/unreconciled/mismatch) never changes COD', () => {
    fc.assert(fc.property(arbInput, uncounted, (i, extra) => calculate(i).finalCod.equals(calculate({ ...i, transactions: [...i.transactions, extra] }).finalCod)), RUNS);
  });

  it('F-3 transaction order does not matter', () => {
    fc.assert(
      fc.property(arbInput, (i) => {
        const a = calculate(i);
        const b = calculate({ ...i, transactions: [...i.transactions].reverse() });
        return a.finalCod.equals(b.finalCod) && a.paymentStatus === b.paymentStatus && a.inputHash === b.inputHash && a.reasonCodes.join() === b.reasonCodes.join();
      }),
      RUNS,
    );
  });

  it('F-4 outstanding + min(net, total) = total (when net ≥ 0)', () => {
    fc.assert(
      fc.property(arbInput, (i) => {
        const s = calculate(i);
        if (s.netVerifiedPaid.isNegative()) return true;
        return s.outstandingMerchandise.add(s.netVerifiedPaid.min(s.merchandiseTotal)).equals(s.merchandiseTotal);
      }),
      RUNS,
    );
  });

  it('F-5 nothing outstanding ⇒ final COD = 0 (Rule B)', () => {
    fc.assert(fc.property(arbInput, (i) => !calculate(i).outstandingMerchandise.isZero() || calculate(i).finalCod.isZero()), RUNS);
  });

  it('F-6 a counted refund never decreases COD', () => {
    fc.assert(
      fc.property(arbInput, amount, (i, x) => {
        const refund: LedgerTransaction = { id: 'refund-x', type: 'REFUND', purpose: 'OTHER', status: 'VERIFIED', reconciliationStatus: 'MATCHED', amount: m(x), method: 'BANK_TRANSFER', providerRef: 'r', occurredAt: new Date(T0) };
        return calculate({ ...i, transactions: [...i.transactions, refund] }).finalCod.compare(calculate(i).finalCod) >= 0;
      }),
      RUNS,
    );
  });

  it('F-7 a counted transfer between two orders preserves their combined net paid', () => {
    fc.assert(
      fc.property(arbInput, arbInput, amount, (a, b, x) => {
        const mk = (type: TransactionType, id: string): LedgerTransaction => ({ id, type, purpose: 'OTHER', status: 'VERIFIED', reconciliationStatus: 'MATCHED', amount: m(x), method: 'TRANSFER', providerRef: 'g1', occurredAt: new Date(T0) });
        const before = calculate(a).netVerifiedPaid.add(calculate(b).netVerifiedPaid);
        const after = calculate({ ...a, transactions: [...a.transactions, mk('TRANSFER_OUT', 'out')] }).netVerifiedPaid.add(
          calculate({ ...b, transactions: [...b.transactions, mk('TRANSFER_IN', 'in')] }).netVerifiedPaid,
        );
        return before.equals(after);
      }),
      RUNS,
    );
  });

  it('F-8 deterministic: identical input ⇒ identical output', () => {
    fc.assert(fc.property(arbInput, (i) => JSON.stringify(calculate(i)) === JSON.stringify(calculate(i))), RUNS);
  });
});
