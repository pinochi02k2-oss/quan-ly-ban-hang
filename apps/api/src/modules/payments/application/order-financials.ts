import { invalid } from '../../../shared/application/errors';
import {
  calculate,
  DEFAULT_POLICY,
  InvalidFinancialInputError,
  type FinancialInput,
  type FinancialSummary,
} from '../domain/order-financial-calculator';

export type { FinancialPolicy, FinancialSummary, LedgerTransaction, OrderLine, PaymentStatus, ReasonCode } from '../domain/order-financial-calculator';
export { CALC_VERSION } from '../domain/order-financial-calculator';
/** The order reference customers write in transfers ("LSC <ref>"); exports show the same reference. */
export { orderRef } from '../domain/vietqr';

/**
 * The only entry point other modules use to compute order money (FINANCIAL_AND_COD_RULES §1).
 * Input the calculator refuses (e.g. an order discount above the subtotal) becomes a 400 for the caller,
 * so the mutation that caused it rolls back.
 */
export function computeOrderFinancials(input: Omit<FinancialInput, 'policy' | 'otherCharges'> & Partial<Pick<FinancialInput, 'policy' | 'otherCharges'>>): FinancialSummary {
  try {
    // Tenant automation policies (step 6.9) will replace DEFAULT_POLICY.
    return calculate({ otherCharges: [], policy: DEFAULT_POLICY, ...input });
  } catch (err) {
    if (err instanceof InvalidFinancialInputError) throw invalid('FINANCIAL_INPUT_INVALID', { reason: err.message });
    throw err;
  }
}
