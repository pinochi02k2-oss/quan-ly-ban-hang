import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AiReviewLookup } from '../../ai/application/ai';
import { AuditLog } from '../../audit/application/audit-log.port';
import { CommentProcessor } from './comment-processor';
import { LiveRepository } from './ports';

/** The part of a comment's result that names the proposal which was made for its text. */
const madeFor = z.object({ ai: z.object({ reviewId: z.string() }) });

/** The proposal shape as stored by the AI module (validated there against its strict schema before insert). */
export const orderIntent = z.object({ isOrder: z.boolean(), liveCode: z.string().nullable(), quantity: z.number().int().min(1).max(99), variantHint: z.string().nullable() });

export interface ReviewDecided {
  reviewId: string;
  task: string;
  subjectType: string;
  subjectId: string;
  decision: 'ACCEPTED' | 'REJECTED';
  decidedBy: string;
}

/**
 * `ai.review_decided` consumer for comment extraction (9.2): a person accepted an AI proposal for a comment
 * that is still waiting for review → the proposal is resolved by the rule parser against the lineup and the
 * line is added through `orderLine`, as the person who accepted it. A rejection changes nothing (the comment
 * stays in the live review queue). Idempotent: a comment that is no longer waiting is left alone, and so is one
 * that the buyer has changed since, because the proposal was made for the old text.
 */
@Injectable()
export class ApplyAiReview {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
    private readonly processor: CommentProcessor,
    private readonly lookup: AiReviewLookup,
    private readonly audit: AuditLog,
  ) {}

  execute(tenantId: string, e: ReviewDecided): Promise<{ applied: boolean; reason: string | null }> {
    if (e.task !== 'extractOrderIntent' || e.subjectType !== 'live_comment' || e.decision !== 'ACCEPTED') return Promise.resolve({ applied: false, reason: 'NOT_APPLICABLE' });
    return this.tx.inTenant({ tenantId }, async (t) => {
      const review = await this.lookup.get(t, e.reviewId);
      const parsed = orderIntent.safeParse(review?.proposal);
      if (!review || review.status !== 'ACCEPTED' || !parsed.success) return { applied: false, reason: 'NO_ACCEPTED_PROPOSAL' };
      const where = await this.live.getComment(t, e.subjectId);
      if (!where) return { applied: false, reason: 'COMMENT_NOT_WAITING' };
      // The livestream before the comment, as comment processing locks them (LO-3, ADR-023 §2).
      const live = await this.processor.lockLive(t, where.livestreamId);
      if (!live) return { applied: false, reason: 'LIVESTREAM_NOT_FOUND' };
      const comment = await this.live.getComment(t, where.id, true);
      if (comment?.parseStatus !== 'NEEDS_REVIEW' || madeFor.safeParse(comment.parseResult).data?.ai.reviewId !== review.id) return { applied: false, reason: 'COMMENT_NOT_WAITING' };
      if (!parsed.data.isOrder) return { applied: false, reason: 'NOT_AN_ORDER' };
      const resolved = this.processor.resolveIntent(parsed.data, await this.processor.lineup(t, live.id));
      if (resolved.kind !== 'ORDER') return { applied: false, reason: 'PROPOSAL_UNRESOLVED' };
      const actor = { tenantId, userId: e.decidedBy };
      const line = { variantId: resolved.variantId, quantity: resolved.quantity };
      const done = await this.processor.orderLine(t, actor, live, comment, line, 'ai-review', { aiReviewId: review.id });
      if (!done.ok) return { applied: false, reason: done.reason };
      const resolution = { reason: 'ai_review_accepted', aiReviewId: review.id, ...line, orderId: done.order.id, itemId: done.item.id };
      await this.live.closeOpenReviewsFor(t, comment.id, 'COMMENT_PARSE', { status: 'RESOLVED', resolution, resolvedBy: e.decidedBy });
      await this.audit.record(t, { tenantId, actorUserId: e.decidedBy, action: 'review.resolved_by_ai_proposal', entityType: 'live_comment', entityId: comment.id, data: { aiReviewId: review.id, proposal: parsed.data } });
      return { applied: true, reason: null };
    });
  }
}
