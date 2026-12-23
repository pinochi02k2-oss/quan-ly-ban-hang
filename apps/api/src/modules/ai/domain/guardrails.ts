/**
 * Pure guardrails (ADR-009): the threshold decision. PII masking is in shared/domain/mask-pii.ts.
 */

export type Thresholds = { autoAccept: number; review: number };
export type ThresholdDecision = 'AUTO_ACCEPTED' | 'REVIEW' | 'REJECTED';

export function decide(confidence: number, t: Thresholds): ThresholdDecision {
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return 'REVIEW';
  if (confidence >= t.autoAccept) return 'AUTO_ACCEPTED';
  if (confidence >= t.review) return 'REVIEW';
  return 'REJECTED';
}
