import { describe, expect, it } from 'vitest';
import {
  CALC_VERSION,
  DEFAULT_POLICY,
  InvalidFinancialInputError,
  calculate,
  isCounted,
  type FinancialInput,
  type FinancialPolicy,
  type LedgerTransaction,
  type OtherCharge,
} from '../src/modules/payments/domain/order-financial-calculator';
import { Money } from '../src/shared/domain/money';

/**
 * Example-based specification of FIN-1 (FINANCIAL_AND_COD_RULES §2–§8), field by field.
 * The property tests prove the invariants; this file pins the exact outputs, every status branch,
 * reason-code order, boundaries and validation, so the mutation gate (≥ 90 %) is meaningful.
 */
const m = (n: number) => Money.of(BigInt(n));
const T0 = Date.parse('2026-11-27T03:00:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const tx = (id: string, amount: number, at: number, p: Partial<Omit<LedgerTransaction, 'id' | 'amount' | 'occurredAt'>> = {}): LedgerTransaction => ({
  id,
  type: 'PAYMENT',
  purpose: 'DEPOSIT',
  status: 'VERIFIED',
  reconciliationStatus: 'MATCHED',
  method: 'BANK_TRANSFER',
  providerRef: `ref-${id}`,
  ...p,
  amount: m(amount),
  occurredAt: new Date(T0 + at),
});
const order = (total: number, transactions: LedgerTransaction[] = [], extra: Partial<FinancialInput> = {}): FinancialInput => ({
  items: [{ quantity: 1, unitPrice: m(total), lineDiscount: m(0) }],
  orderDiscount: m(0),
  transactions,
  shippingFee: m(0),
  otherCharges: [],
  policy: DEFAULT_POLICY,
  ...extra,
});
const policy = (p: Partial<FinancialPolicy> & { shipping?: Partial<FinancialPolicy['shipping']> } = {}): FinancialPolicy => ({
  ...DEFAULT_POLICY,
  ...p,
  shipping: { ...DEFAULT_POLICY.shipping, ...p.shipping },
});
/** Money fields as strings (Money.toJSON), for exact comparison. */
const plain = (i: FinancialInput) => JSON.parse(JSON.stringify(calculate(i))) as Record<string, unknown>;

describe('FIN-1 specification', () => {
  it('SPEC-01 constants: calculation version and the default policy', () => {
    expect(CALC_VERSION).toBe('FIN-1');
    expect(DEFAULT_POLICY).toEqual({ shipping: { collectFromRecipient: false, appliesTo: 'UNPAID_ONLY' }, depositRequired: false, blockOnPaymentFailed: false, blockWithoutRequiredDeposit: true });
  });

  it('SPEC-02 a full ledger: every amount, list and reason code, independent of input order', () => {
    const ledger = [
      tx('c1', 200_000, 1 * HOUR),
      tx('c2', 100_000, 2 * HOUR, { purpose: 'BALANCE', reconciliationStatus: 'MANUALLY_CONFIRMED' }),
      tx('p1', 50_000, 3 * HOUR, { status: 'PENDING', reconciliationStatus: 'UNRECONCILED' }),
      tx('f1', 70_000, 4 * HOUR, { status: 'FAILED', reconciliationStatus: 'UNRECONCILED' }),
      tx('r1', 80_000, 5 * HOUR, { status: 'REJECTED', reconciliationStatus: 'UNRECONCILED' }),
      tx('d1', 90_000, 6 * HOUR, { status: 'DISPUTED' }),
      tx('u1', 11_000, 7 * HOUR, { reconciliationStatus: 'UNRECONCILED' }),
      tx('x1', 12_000, 8 * HOUR, { reconciliationStatus: 'MISMATCH' }),
      tx('rf', 30_000, 9 * HOUR, { type: 'REFUND', purpose: 'OTHER' }),
      tx('rv', 20_000, 10 * HOUR, { type: 'REVERSAL', purpose: 'OTHER' }),
      tx('cb', 10_000, 11 * HOUR, { type: 'CHARGEBACK', purpose: 'OTHER' }),
      tx('ti', 15_000, 12 * HOUR, { type: 'TRANSFER_IN', purpose: 'OTHER' }),
      tx('to', 5_000, 13 * HOUR, { type: 'TRANSFER_OUT', purpose: 'OTHER' }),
    ];
    const input: FinancialInput = {
      items: [
        { quantity: 2, unitPrice: m(300_000), lineDiscount: m(50_000) },
        { quantity: 1, unitPrice: m(100_000), lineDiscount: m(0) },
      ],
      orderDiscount: m(50_000),
      transactions: [...ledger].reverse(),
      shippingFee: m(30_000),
      otherCharges: [],
      policy: DEFAULT_POLICY,
    };
    const s = plain(input);
    expect(s).toMatchObject({
      calcVersion: 'FIN-1',
      merchandiseTotal: '600000',
      verifiedPaid: '300000',
      verifiedRefunded: '60000',
      netVerifiedPaid: '250000',
      verifiedDeposits: '200000',
      pendingAmount: '50000',
      outstandingMerchandise: '350000',
      overpayment: '0',
      shippingFeeToCollect: '0',
      otherChargesToCollect: '0',
      finalCod: '350000',
      paymentStatus: 'PAYMENT_REVIEW_REQUIRED',
      blocksSubmission: true,
      countedTransactionIds: ['c1', 'c2', 'rf', 'rv', 'cb', 'ti', 'to'],
      ignoredTransactions: [
        { id: 'p1', reason: 'PENDING_TXN_IGNORED' },
        { id: 'f1', reason: 'FAILED_TXN_IGNORED' },
        { id: 'r1', reason: 'REJECTED_TXN_IGNORED' },
        { id: 'd1', reason: 'DISPUTED_TXN_IGNORED' },
        { id: 'u1', reason: 'UNRECONCILED_TXN_IGNORED' },
        { id: 'x1', reason: 'MISMATCH_TXN_IGNORED' },
      ],
    });
    expect(s.reasonCodes).toEqual([
      'COD_REMAINING_BALANCE',
      'REFUND_APPLIED',
      'REVERSAL_APPLIED',
      'TRANSFER_APPLIED',
      'PENDING_TXN_IGNORED',
      'FAILED_TXN_IGNORED',
      'REJECTED_TXN_IGNORED',
      'DISPUTED_TXN_IGNORED',
      'UNRECONCILED_TXN_IGNORED',
      'MISMATCH_TXN_IGNORED',
    ]);
    expect(s.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(plain({ ...input, transactions: ledger })).toEqual(s);
  });

  it('SPEC-03 counted = VERIFIED and (MATCHED or MANUALLY_CONFIRMED), nothing else', () => {
    const statuses = ['PENDING', 'VERIFIED', 'FAILED', 'REJECTED', 'DISPUTED'] as const;
    const recons = ['UNRECONCILED', 'MATCHED', 'MISMATCH', 'MANUALLY_CONFIRMED'] as const;
    for (const status of statuses)
      for (const reconciliationStatus of recons)
        expect(isCounted(tx('t', 1, 0, { status, reconciliationStatus })), `${status}/${reconciliationStatus}`).toBe(status === 'VERIFIED' && (reconciliationStatus === 'MATCHED' || reconciliationStatus === 'MANUALLY_CONFIRMED'));
  });

  it('SPEC-04 ties in time are ordered by id; amounts only count payments of the right kind', () => {
    const s = calculate(order(800_000, [tx('b', 100_000, 0), tx('a', 100_000, 0, { purpose: 'BALANCE', providerRef: 'x' }), tx('z', 5_000, -HOUR, { status: 'PENDING', type: 'REFUND' }), tx('y', 5_000, -HOUR, { status: 'PENDING', type: 'REFUND' })]));
    expect(s.countedTransactionIds).toEqual(['a', 'b']);
    expect(s.ignoredTransactions).toEqual([
      { id: 'y', reason: 'PENDING_TXN_IGNORED' },
      { id: 'z', reason: 'PENDING_TXN_IGNORED' },
    ]);
    expect(s.pendingAmount.toString()).toBe('0'); // pending refunds are not pending payments
    expect(s.verifiedDeposits.toString()).toBe('100000'); // BALANCE is not a deposit
    expect(s.reasonCodes.filter((r) => r === 'PENDING_TXN_IGNORED')).toHaveLength(1);
  });
});

describe('FIN-1 payment status, branch by branch (FINANCIAL §4)', () => {
  const status = (i: FinancialInput) => {
    const s = calculate(i);
    return [s.paymentStatus, s.blocksSubmission] as const;
  };

  it('SPEC-10 REFUND_PENDING only for a pending REFUND (a pending reversal is a review case)', () => {
    const paid = tx('p', 100_000, 0);
    const s = calculate(order(800_000, [paid, tx('r', 10_000, HOUR, { type: 'REFUND', status: 'PENDING' })]));
    expect([s.paymentStatus, s.blocksSubmission]).toEqual(['REFUND_PENDING', true]);
    expect(s.reasonCodes).toContain('REFUND_PENDING');
    expect(status(order(800_000, [paid, tx('r', 10_000, HOUR, { type: 'REVERSAL', status: 'PENDING' })]))).toEqual(['PAYMENT_REVIEW_REQUIRED', true]);
    expect(calculate(order(800_000, [paid, tx('r', 10_000, HOUR, { type: 'REVERSAL', status: 'PENDING' })])).reasonCodes).not.toContain('REFUND_PENDING');
  });

  it.each([
    ['pending', { status: 'PENDING', reconciliationStatus: 'UNRECONCILED' }],
    ['pending though confirmed', { status: 'PENDING', reconciliationStatus: 'MANUALLY_CONFIRMED' }],
    ['disputed', { status: 'DISPUTED', reconciliationStatus: 'MATCHED' }],
    ['mismatch', { status: 'VERIFIED', reconciliationStatus: 'MISMATCH' }],
    ['mismatch though rejected', { status: 'REJECTED', reconciliationStatus: 'MISMATCH' }],
    ['verified but unreconciled', { status: 'VERIFIED', reconciliationStatus: 'UNRECONCILED' }],
  ] as const)('SPEC-11 a %s transaction alone → PAYMENT_REVIEW_REQUIRED, blocked, COD unchanged', (_name, p) => {
    const s = calculate(order(800_000, [tx('t', 200_000, 0, p)]));
    expect([s.paymentStatus, s.blocksSubmission, s.finalCod.toString()]).toEqual(['PAYMENT_REVIEW_REQUIRED', true, '800000']);
  });

  it('SPEC-12 failed or rejected alone are not review cases', () => {
    expect(status(order(800_000, [tx('f', 200_000, 0, { status: 'FAILED', reconciliationStatus: 'UNRECONCILED' })]))).toEqual(['PAYMENT_FAILED', false]);
    expect(status(order(800_000, [tx('r', 200_000, 0, { status: 'REJECTED', reconciliationStatus: 'UNRECONCILED' })]))).toEqual(['UNPAID', false]);
    expect(status(order(800_000, [tx('v', 200_000, 0, { reconciliationStatus: 'MANUALLY_CONFIRMED' })]))).toEqual(['DEPOSIT_PAID', false]);
  });

  it('SPEC-13 overpayment and a negative net are review cases with exact amounts', () => {
    const over = calculate(order(800_000, [tx('a', 900_000, 0, { purpose: 'FULL' })]));
    expect([over.paymentStatus, over.blocksSubmission, over.overpayment.toString(), over.finalCod.toString(), over.outstandingMerchandise.toString()]).toEqual(['PAYMENT_REVIEW_REQUIRED', true, '100000', '0', '0']);
    expect(over.reasonCodes).toEqual(['COD_ZERO_FULLY_PAID', 'OVERPAYMENT_DETECTED']);
    const exact = calculate(order(800_000, [tx('a', 800_000, 0, { purpose: 'FULL' })]));
    expect(exact.overpayment.toString()).toBe('0');
    const negative = calculate(order(800_000, [tx('a', 100_000, 0), tx('b', 200_000, HOUR, { type: 'REFUND' })]));
    expect([negative.paymentStatus, negative.blocksSubmission, negative.netVerifiedPaid.toString(), negative.outstandingMerchandise.toString(), negative.overpayment.toString()]).toEqual([
      'PAYMENT_REVIEW_REQUIRED',
      true,
      '-100000',
      '800000',
      '0',
    ]);
    expect(negative.reasonCodes[0]).toBe('COD_FULL_UNPAID');
  });

  it('SPEC-14 REFUNDED (blocked) vs PARTIALLY_REFUNDED (not blocked), for each outflow type', () => {
    for (const type of ['REFUND', 'REVERSAL', 'CHARGEBACK'] as const) {
      const full = calculate(order(800_000, [tx('a', 300_000, 0), tx('b', 300_000, HOUR, { type })]));
      expect([full.paymentStatus, full.blocksSubmission, full.finalCod.toString(), full.reasonCodes[0]], type).toEqual(['REFUNDED', true, '800000', 'COD_FULL_UNPAID']);
      expect(full.reasonCodes).toContain(type === 'REFUND' ? 'REFUND_APPLIED' : 'REVERSAL_APPLIED');
      expect(full.reasonCodes).not.toContain(type === 'REFUND' ? 'REVERSAL_APPLIED' : 'REFUND_APPLIED');
      const part = calculate(order(800_000, [tx('a', 300_000, 0), tx('b', 100_000, HOUR, { type })]));
      expect([part.paymentStatus, part.blocksSubmission, part.finalCod.toString(), part.verifiedRefunded.toString()], type).toEqual(['PARTIALLY_REFUNDED', false, '600000', '100000']);
    }
  });

  it('SPEC-15 FULLY_PAID, DEPOSIT_PAID and PARTIALLY_PAID; transfers count but are not refunds', () => {
    expect(status(order(800_000, [tx('a', 800_000, 0, { purpose: 'FULL' })]))).toEqual(['FULLY_PAID', false]);
    expect(status(order(800_000, [tx('a', 100_000, 0), tx('b', 100_000, HOUR)]))).toEqual(['DEPOSIT_PAID', false]);
    expect(status(order(800_000, [tx('a', 100_000, 0), tx('b', 100_000, HOUR, { purpose: 'BALANCE' })]))).toEqual(['PARTIALLY_PAID', false]);
    const tin = calculate(order(800_000, [tx('a', 800_000, 0, { type: 'TRANSFER_IN', purpose: 'OTHER' })]));
    expect([tin.paymentStatus, tin.netVerifiedPaid.toString(), tin.verifiedPaid.toString()]).toEqual(['FULLY_PAID', '800000', '0']);
    expect(tin.reasonCodes).toEqual(['COD_ZERO_FULLY_PAID', 'TRANSFER_APPLIED']);
    const tout = calculate(order(800_000, [tx('a', 800_000, 0, { purpose: 'FULL' }), tx('b', 300_000, HOUR, { type: 'TRANSFER_OUT', purpose: 'OTHER' })]));
    expect([tout.paymentStatus, tout.netVerifiedPaid.toString(), tout.verifiedRefunded.toString(), tout.finalCod.toString()]).toEqual(['PARTIALLY_PAID', '500000', '0', '300000']);
    expect(tout.reasonCodes).toEqual(['COD_REMAINING_BALANCE', 'TRANSFER_APPLIED']);
  });

  it('SPEC-16 PAYMENT_FAILED depends on the LATEST attempt and on block_on_payment_failed', () => {
    const failed = tx('f', 200_000, 2 * HOUR, { status: 'FAILED', reconciliationStatus: 'UNRECONCILED' });
    const rejected = tx('r', 200_000, HOUR, { status: 'REJECTED', reconciliationStatus: 'UNRECONCILED' });
    expect(status(order(800_000, [failed, rejected]))).toEqual(['PAYMENT_FAILED', false]);
    expect(status(order(800_000, [failed, rejected], { policy: policy({ blockOnPaymentFailed: true }) }))).toEqual(['PAYMENT_FAILED', true]);
    const laterRejected = tx('r2', 200_000, 3 * HOUR, { status: 'REJECTED', reconciliationStatus: 'UNRECONCILED' });
    expect(status(order(800_000, [laterRejected, failed]))).toEqual(['UNPAID', false]);
    // A later non-payment row does not count as an attempt.
    expect(status(order(800_000, [failed, tx('x', 1_000, 4 * HOUR, { type: 'TRANSFER_OUT', status: 'REJECTED', reconciliationStatus: 'UNRECONCILED' })]))).toEqual(['PAYMENT_FAILED', false]);
    // A failed attempt wins over a required deposit.
    expect(status(order(800_000, [failed], { policy: policy({ depositRequired: true }) }))).toEqual(['PAYMENT_FAILED', false]);
  });

  it('SPEC-17 DEPOSIT_PENDING blocks per block_without_required_deposit; otherwise UNPAID with exactly one reason', () => {
    const blocked = calculate(order(800_000, [], { policy: policy({ depositRequired: true }) }));
    expect([blocked.paymentStatus, blocked.blocksSubmission, blocked.reasonCodes]).toEqual(['DEPOSIT_PENDING', true, ['COD_FULL_UNPAID', 'DEPOSIT_REQUIRED_MISSING']]);
    expect(status(order(800_000, [], { policy: policy({ depositRequired: true, blockWithoutRequiredDeposit: false }) }))).toEqual(['DEPOSIT_PENDING', false]);
    const unpaid = calculate(order(800_000));
    expect([unpaid.paymentStatus, unpaid.blocksSubmission, unpaid.reasonCodes, unpaid.finalCod.toString()]).toEqual(['UNPAID', false, ['COD_FULL_UNPAID'], '800000']);
    expect(calculate(order(800_000, [tx('a', 100_000, 0)], { policy: policy({ depositRequired: true }) })).reasonCodes).not.toContain('DEPOSIT_REQUIRED_MISSING');
  });
});

describe('FIN-1 duplicates (D-2): same amount and method within 10 minutes, at least one without a provider ref', () => {
  const dup = (txs: LedgerTransaction[]) => calculate(order(800_000, txs)).reasonCodes.includes('SUSPECTED_DUPLICATE');
  const a = (p: Partial<LedgerTransaction> = {}) => tx('a', 100_000, 0, { providerRef: null, ...p });

  it('SPEC-20 window boundaries and conditions', () => {
    expect(dup([a(), tx('b', 100_000, 10 * MIN)])).toBe(true);
    expect(dup([a(), tx('b', 100_000, 10 * MIN + 1)])).toBe(false);
    expect(dup([tx('b', 100_000, 10 * MIN), a()])).toBe(true); // order-independent
    expect(dup([tx('a', 100_000, 0), tx('b', 100_000, MIN, { providerRef: null })])).toBe(true); // either side may lack the ref
    expect(dup([tx('a', 100_000, 0), tx('b', 100_000, MIN)])).toBe(false); // both have refs
    expect(dup([a(), tx('b', 100_000, MIN, { method: 'CASH' })])).toBe(false);
    expect(dup([a(), tx('b', 100_001, MIN)])).toBe(false);
    expect(dup([a(), tx('b', 100_000, MIN, { status: 'REJECTED' })])).toBe(false);
    expect(dup([a(), tx('b', 100_000, MIN, { status: 'FAILED' })])).toBe(false);
    expect(dup([a({ status: 'REJECTED' }), tx('b', 100_000, MIN)])).toBe(false);
    expect(dup([a({ type: 'REFUND' }), tx('b', 100_000, MIN, { type: 'REFUND' })])).toBe(false);
    expect(dup([a({ status: 'PENDING' }), tx('b', 100_000, MIN, { status: 'PENDING' })])).toBe(true);
    // A different payment in between does not stop the search.
    expect(dup([a(), tx('m', 200_000, 5 * MIN), tx('c', 100_000, 9 * MIN)])).toBe(true);
    expect(dup([a(), tx('m', 200_000, 5 * MIN), tx('c', 100_000, 11 * MIN)])).toBe(false);
    const s = calculate(order(800_000, [a(), tx('b', 100_000, MIN)]));
    expect([s.paymentStatus, s.blocksSubmission, s.finalCod.toString()]).toEqual(['PAYMENT_REVIEW_REQUIRED', true, '600000']);
  });
});

describe('FIN-1 shipping and other charges (FINANCIAL §5, Rule B)', () => {
  const collect = (appliesTo: 'UNPAID_ONLY' | 'UNPAID_AND_PARTIAL') => policy({ shipping: { collectFromRecipient: true, appliesTo } });
  const fee = m(30_000);

  it('SPEC-30 fully paid: nothing extra, and the exclusion is explained only when something was excluded', () => {
    const paid = [tx('a', 800_000, 0, { purpose: 'FULL' })];
    expect(calculate(order(800_000, paid, { shippingFee: fee })).reasonCodes).toEqual(['COD_ZERO_FULLY_PAID', 'SHIPPING_FEE_EXCLUDED_FULLY_PAID']);
    expect(calculate(order(800_000, paid, { policy: collect('UNPAID_AND_PARTIAL') })).reasonCodes).toEqual(['COD_ZERO_FULLY_PAID', 'SHIPPING_FEE_EXCLUDED_FULLY_PAID']);
    expect(calculate(order(800_000, paid)).reasonCodes).toEqual(['COD_ZERO_FULLY_PAID']);
    const all = calculate(order(800_000, paid, { shippingFee: fee, policy: collect('UNPAID_AND_PARTIAL'), otherCharges: [{ code: 'BOX', amount: m(5_000), collectViaCod: true, approved: true }] }));
    expect([all.finalCod.toString(), all.shippingFeeToCollect.toString(), all.otherChargesToCollect.toString()]).toEqual(['0', '0', '0']);
    expect(all.reasonCodes).not.toContain('OTHER_CHARGES_COLLECTED_BY_POLICY');
  });

  it('SPEC-31 unpaid and partial orders, per appliesTo', () => {
    const unpaid = calculate(order(800_000, [], { shippingFee: fee, policy: collect('UNPAID_ONLY') }));
    expect([unpaid.shippingFeeToCollect.toString(), unpaid.finalCod.toString(), unpaid.reasonCodes]).toEqual(['30000', '830000', ['COD_FULL_UNPAID', 'SHIPPING_FEE_COLLECTED_BY_POLICY']]);
    const partial = [tx('a', 200_000, 0)];
    expect(calculate(order(800_000, partial, { shippingFee: fee, policy: collect('UNPAID_ONLY') })).finalCod.toString()).toBe('600000');
    const both = calculate(order(800_000, partial, { shippingFee: fee, policy: collect('UNPAID_AND_PARTIAL') }));
    expect([both.shippingFeeToCollect.toString(), both.finalCod.toString()]).toEqual(['30000', '630000']);
    const noFee = calculate(order(800_000, [], { policy: collect('UNPAID_ONLY') }));
    expect([noFee.shippingFeeToCollect.toString(), noFee.reasonCodes]).toEqual(['0', ['COD_FULL_UNPAID']]);
    expect(calculate(order(800_000, [], { shippingFee: fee, policy: policy({ shipping: { collectFromRecipient: false, appliesTo: 'UNPAID_AND_PARTIAL' } }) })).finalCod.toString()).toBe('800000');
  });

  it('SPEC-32 other charges: only approved ones marked collectViaCod, and only when something is outstanding', () => {
    const charges: OtherCharge[] = [
      { code: 'BOX', amount: m(10_000), collectViaCod: true, approved: true },
      { code: 'GIFT', amount: m(20_000), collectViaCod: true, approved: false },
      { code: 'INSURE', amount: m(40_000), collectViaCod: false, approved: true },
    ];
    const s = calculate(order(800_000, [], { otherCharges: charges }));
    expect([s.otherChargesToCollect.toString(), s.finalCod.toString(), s.reasonCodes]).toEqual(['10000', '810000', ['COD_FULL_UNPAID', 'OTHER_CHARGES_COLLECTED_BY_POLICY']]);
    const zero = calculate(order(800_000, [], { otherCharges: [{ code: 'FREE', amount: m(0), collectViaCod: true, approved: true }] }));
    expect(zero.reasonCodes).toEqual(['COD_FULL_UNPAID']);
  });

  it('SPEC-33 COD reason codes and the zero-value order', () => {
    expect(calculate(order(800_000, [tx('a', 1, 0)])).reasonCodes[0]).toBe('COD_REMAINING_BALANCE');
    const free = calculate(order(0));
    expect([free.paymentStatus, free.finalCod.toString(), free.reasonCodes]).toEqual(['FULLY_PAID', '0', ['COD_ZERO_FULLY_PAID', 'ZERO_VALUE_ORDER']]);
    const discounted = calculate(order(100_000, [], { orderDiscount: m(100_000) }));
    expect(discounted.reasonCodes).toEqual(['COD_ZERO_FULLY_PAID', 'ZERO_VALUE_ORDER']);
  });
});

describe('FIN-1 input validation (rejected, never silently corrected)', () => {
  const bad = (i: FinancialInput, message: string | RegExp) => {
    expect(() => calculate(i)).toThrow(InvalidFinancialInputError);
    expect(() => calculate(i)).toThrow(message);
  };
  const line = (quantity: number, unitPrice: number, lineDiscount = 0) => ({ items: [{ quantity, unitPrice: m(unitPrice), lineDiscount: m(lineDiscount) }] });

  it('SPEC-40 items', () => {
    bad(order(1, [], line(0, 100)), 'quantity must be an integer ≥ 1');
    bad(order(1, [], line(1.5, 100)), 'quantity must be an integer ≥ 1');
    bad(order(1, [], line(Number.MAX_SAFE_INTEGER + 1, 1)), 'quantity must be an integer ≥ 1');
    bad(order(1, [], line(1, -1)), 'prices and discounts must not be negative');
    bad(order(1, [], line(1, 100, -1)), 'prices and discounts must not be negative');
    bad(order(1, [], line(2, 100, 201)), 'line discount exceeds line subtotal');
    expect(calculate(order(1, [], line(2, 100, 200))).merchandiseTotal.toString()).toBe('0');
    expect(calculate(order(1, [], line(1, 100))).merchandiseTotal.toString()).toBe('100');
  });

  it('SPEC-41 order-level amounts, transactions and charges', () => {
    bad(order(100, [], { orderDiscount: m(-1) }), 'discount and shipping fee must not be negative');
    bad(order(100, [], { shippingFee: m(-1) }), 'discount and shipping fee must not be negative');
    bad(order(100, [], { orderDiscount: m(101) }), 'order discount exceeds merchandise subtotal');
    expect(calculate(order(100, [], { orderDiscount: m(100) })).merchandiseTotal.toString()).toBe('0');
    bad(order(100, [tx('zero', 0, 0)]), 'transaction zero amount must be positive');
    bad(order(100, [tx('neg', -5, 0)]), 'transaction neg amount must be positive');
    bad(order(100, [], { otherCharges: [{ code: 'X', amount: m(-1), collectViaCod: true, approved: true }] }), 'other charges must not be negative');
    try {
      calculate(order(100, [], { shippingFee: m(-1) }));
    } catch (e) {
      expect((e as Error).name).toBe('InvalidFinancialInputError');
    }
  });
});

describe('FIN-1 input hash (F-8): changes with every input field, not with ordering', () => {
  const base = (): FinancialInput => ({
    items: [{ quantity: 2, unitPrice: m(100_000), lineDiscount: m(5_000) }],
    orderDiscount: m(1_000),
    transactions: [tx('a', 50_000, 0), tx('b', 20_000, HOUR, { status: 'PENDING', reconciliationStatus: 'UNRECONCILED' })],
    shippingFee: m(30_000),
    otherCharges: [
      { code: 'A', amount: m(1_000), collectViaCod: true, approved: true },
      { code: 'B', amount: m(2_000), collectViaCod: false, approved: true },
      { code: 'C', amount: m(3_000), collectViaCod: true, approved: false },
    ],
    policy: DEFAULT_POLICY,
  });
  const hash = (i: FinancialInput) => calculate(i).inputHash;

  it('SPEC-50 sensitivity to each field', () => {
    const h0 = hash(base());
    const variants: [string, (i: FinancialInput) => FinancialInput][] = [
      ['quantity', (i) => ({ ...i, items: [{ ...i.items[0]!, quantity: 3 }] })],
      ['unitPrice', (i) => ({ ...i, items: [{ ...i.items[0]!, unitPrice: m(100_001) }] })],
      ['lineDiscount', (i) => ({ ...i, items: [{ ...i.items[0]!, lineDiscount: m(5_001) }] })],
      ['orderDiscount', (i) => ({ ...i, orderDiscount: m(1_001) })],
      ['shippingFee', (i) => ({ ...i, shippingFee: m(30_001) })],
      ['charge code', (i) => ({ ...i, otherCharges: [{ ...i.otherCharges[0]!, code: 'Z' }, ...i.otherCharges.slice(1)] })],
      ['charge amount', (i) => ({ ...i, otherCharges: [{ ...i.otherCharges[0]!, amount: m(1_001) }, ...i.otherCharges.slice(1)] })],
      ['charge collectViaCod', (i) => ({ ...i, otherCharges: [{ ...i.otherCharges[0]!, collectViaCod: false }, ...i.otherCharges.slice(1)] })],
      ['charge approved', (i) => ({ ...i, otherCharges: [{ ...i.otherCharges[0]!, approved: false }, ...i.otherCharges.slice(1)] })],
      ['policy', (i) => ({ ...i, policy: policy({ depositRequired: true }) })],
      ['tx id', (i) => ({ ...i, transactions: [{ ...i.transactions[0]!, id: 'a2' }, i.transactions[1]!] })],
      ['tx type', (i) => ({ ...i, transactions: [{ ...i.transactions[0]!, type: 'TRANSFER_IN' }, i.transactions[1]!] })],
      ['tx purpose', (i) => ({ ...i, transactions: [{ ...i.transactions[0]!, purpose: 'FULL' }, i.transactions[1]!] })],
      ['tx status', (i) => ({ ...i, transactions: [{ ...i.transactions[0]!, status: 'DISPUTED' }, i.transactions[1]!] })],
      ['tx reconciliation', (i) => ({ ...i, transactions: [{ ...i.transactions[0]!, reconciliationStatus: 'MANUALLY_CONFIRMED' }, i.transactions[1]!] })],
      ['tx amount', (i) => ({ ...i, transactions: [{ ...i.transactions[0]!, amount: m(50_001) }, i.transactions[1]!] })],
      ['tx method', (i) => ({ ...i, transactions: [{ ...i.transactions[0]!, method: 'CASH' }, i.transactions[1]!] })],
      ['tx providerRef', (i) => ({ ...i, transactions: [{ ...i.transactions[0]!, providerRef: 'other' }, i.transactions[1]!] })],
      ['tx occurredAt', (i) => ({ ...i, transactions: [{ ...i.transactions[0]!, occurredAt: new Date(T0 + 1) }, i.transactions[1]!] })],
    ];
    for (const [name, change] of variants) expect(hash(change(base())), name).not.toBe(h0);
  });

  it('SPEC-51 invariance to the order of transactions and charges', () => {
    const b = base();
    const h0 = hash(b);
    expect(hash({ ...b, transactions: [...b.transactions].reverse() })).toBe(h0);
    expect(hash({ ...b, otherCharges: [b.otherCharges[2]!, b.otherCharges[0]!, b.otherCharges[1]!] })).toBe(h0);
    expect(hash({ ...b, otherCharges: [b.otherCharges[1]!, b.otherCharges[2]!, b.otherCharges[0]!] })).toBe(h0);
    expect(hash({ ...b, transactions: [tx('b', 20_000, HOUR, { status: 'PENDING', reconciliationStatus: 'UNRECONCILED' }), tx('a', 50_000, 0)] })).toBe(h0);
  });
});
