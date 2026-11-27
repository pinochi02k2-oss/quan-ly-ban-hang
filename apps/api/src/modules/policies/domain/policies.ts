import { z } from 'zod';

/**
 * Policy catalog for Phase 6 (AUTOMATION_WORKFLOWS §9). Every schema is `strict`: an unknown field is
 * an error, so nothing can smuggle in a hard-rule override (e.g. "collect shipping when fully paid").
 * Defaults are what a shop gets before it approves any version.
 */
export const POLICY_SCHEMAS = {
  /** FINANCIAL_AND_COD_RULES §5. Fully paid ⇒ COD 0 is not configurable (🔒), whatever these say. */
  shipping_fee: z
    .object({
      collectFromRecipient: z.boolean(),
      appliesTo: z.enum(['UNPAID_ONLY', 'UNPAID_AND_PARTIAL']),
    })
    .strict(),
  /** FINANCIAL_AND_COD_RULES §4 rows 8–9. */
  payment_rules: z
    .object({
      depositRequired: z.boolean(),
      blockWithoutRequiredDeposit: z.boolean(),
      blockOnPaymentFailed: z.boolean(),
    })
    .strict(),
  /**
   * INTEGRATION_SPECIFICATION §5. Auto-match: an exact "LSC <ref>" + exact amount statement line is
   * MATCHED without a person. Auto-verify (owner-approved): it is also VERIFIED, attributed to the
   * owner who approved this policy version. Never for amount/time guesses.
   */
  reconciliation: z
    .object({
      autoMatchExactReference: z.boolean(),
      autoVerifyExactMatch: z.boolean(),
    })
    .strict()
    .refine((v) => v.autoMatchExactReference || !v.autoVerifyExactMatch, { message: 'autoVerifyExactMatch needs autoMatchExactReference', path: ['autoVerifyExactMatch'] }),
  /**
   * ORDER_APPROVAL §2 SoD-2: by default the approver must not be the user who generated the version.
   * A single-person shop's owner may waive it; every approval made under the waiver records it.
   * Nothing here can skip the approval itself (🔒).
   */
  approval: z.object({ sodWaiver: z.boolean() }).strict(),
} as const;

export type PolicyKey = keyof typeof POLICY_SCHEMAS;
export type PolicyValue<K extends PolicyKey> = z.infer<(typeof POLICY_SCHEMAS)[K]>;
export const POLICY_KEYS = Object.keys(POLICY_SCHEMAS) as PolicyKey[];

export const POLICY_DEFAULTS: { [K in PolicyKey]: PolicyValue<K> } = {
  shipping_fee: { collectFromRecipient: false, appliesTo: 'UNPAID_ONLY' },
  payment_rules: { depositRequired: false, blockWithoutRequiredDeposit: true, blockOnPaymentFailed: false },
  reconciliation: { autoMatchExactReference: false, autoVerifyExactMatch: false },
  approval: { sodWaiver: false },
};

export function isPolicyKey(k: string): k is PolicyKey {
  return k in POLICY_SCHEMAS;
}
