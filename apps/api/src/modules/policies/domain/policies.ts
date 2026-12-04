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
  /**
   * ADR-009: per-task confidence thresholds. At or above `autoAccept` a proposal is applied through the normal
   * use case (as `system:ai`); between `review` and `autoAccept` a person decides; below `review` it is
   * discarded. Nothing here can let the AI touch money, approvals or audit (🔒, enforced by architecture).
   */
  ai: z
    .object({
      thresholds: z
        .object({
          extractOrderIntent: z.object({ autoAccept: z.number().min(0).max(1), review: z.number().min(0).max(1) }).strict(),
        })
        .strict(),
    })
    .strict()
    .refine((v) => v.thresholds.extractOrderIntent.review <= v.thresholds.extractOrderIntent.autoAccept, { message: 'review must not exceed autoAccept', path: ['thresholds', 'extractOrderIntent'] }),
  /**
   * FR-MSG-3: templates the owner allows to be sent without a person (low-risk order updates only; the send
   * still checks consent and needs an automatic channel). Empty = every message is sent by a person.
   */
  messaging: z
    .object({ autoSendTemplates: z.array(z.string().regex(/^[a-z0-9_]{2,40}$/)).max(20) })
    .strict(),
  /**
   * Customer risk (directive §7): weights per event kind, the window, and the floors that keep one bad
   * delivery from ever making a customer high risk (minNegativeEvents can never go below 2).
   */
  risk: z
    .object({
      windowDays: z.number().int().min(7).max(730),
      minOrders: z.number().int().min(1).max(50),
      minNegativeEvents: z.number().int().min(2).max(20),
      thresholds: z.object({ medium: z.number().int().min(1).max(100), high: z.number().int().min(1).max(100) }).strict(),
      weights: z
        .object({
          DELIVERY_FAILED: z.number().int().min(0).max(20),
          RETURNED: z.number().int().min(0).max(20),
          UNREACHABLE_CONFIRMATION: z.number().int().min(0).max(20),
          PAID_ON_TIME: z.number().int().min(-20).max(0),
        })
        .strict(),
    })
    .strict()
    .refine((v) => v.thresholds.medium <= v.thresholds.high, { message: 'medium must not exceed high', path: ['thresholds'] }),
  /** Shipper follow-up timings (FR-FUP-1/2): when a stalled shipment starts it, and the wait after each of up to 3 levels. */
  followup: z
    .object({
      enabled: z.boolean(),
      triggerStatuses: z.array(z.enum(['PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERY_FAILED'])).min(1).max(5),
      idleHours: z.number().int().min(1).max(168),
      levelWaitsHours: z.array(z.number().int().min(1).max(72)).min(1).max(3),
    })
    .strict(),
  /** Retention of raw personal text (SECURITY_AND_PRIVACY §5; proposed to counsel). Financial and audit records are not in scope. */
  retention: z
    .object({
      liveCommentMonths: z.number().int().min(1).max(120),
      webhookPayloadMonths: z.number().int().min(1).max(120),
      messageMonths: z.number().int().min(1).max(120),
    })
    .strict(),
} as const;

export type PolicyKey = keyof typeof POLICY_SCHEMAS;
export type PolicyValue<K extends PolicyKey> = z.infer<(typeof POLICY_SCHEMAS)[K]>;
export const POLICY_KEYS = Object.keys(POLICY_SCHEMAS) as PolicyKey[];

export const POLICY_DEFAULTS: { [K in PolicyKey]: PolicyValue<K> } = {
  shipping_fee: { collectFromRecipient: false, appliesTo: 'UNPAID_ONLY' },
  payment_rules: { depositRequired: false, blockWithoutRequiredDeposit: true, blockOnPaymentFailed: false },
  reconciliation: { autoMatchExactReference: false, autoVerifyExactMatch: false },
  approval: { sodWaiver: false },
  ai: { thresholds: { extractOrderIntent: { autoAccept: 0.9, review: 0.6 } } },
  messaging: { autoSendTemplates: [] },
  risk: { windowDays: 180, minOrders: 3, minNegativeEvents: 2, thresholds: { medium: 3, high: 6 }, weights: { DELIVERY_FAILED: 3, RETURNED: 4, UNREACHABLE_CONFIRMATION: 2, PAID_ON_TIME: -1 } },
  followup: { enabled: true, triggerStatuses: ['AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY'], idleHours: 12, levelWaitsHours: [4, 6] },
  retention: { liveCommentMonths: 12, webhookPayloadMonths: 12, messageMonths: 24 },
};

export function isPolicyKey(k: string): k is PolicyKey {
  return k in POLICY_SCHEMAS;
}
