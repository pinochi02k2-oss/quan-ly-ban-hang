import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import type { SocialPlatform } from '../../integrations/application/ports';
import {
  LiveRepository,
  type CommentRow,
  type ConsolidationRunRow,
  type LiveOrderItem,
  type LineupRow,
  type LivestreamRow,
  type LivestreamStatus,
  type NewComment,
  type ParseStatus,
  type ReviewItemRow,
  type ReviewKind,
  type ReviewStatus,
  type WebhookEventRow,
} from '../application/ports';

const platform = z.enum(['FACEBOOK_PAGE', 'TIKTOK_SHOP', 'MANUAL']);
const livestreamRow: z.ZodType<LivestreamRow> = z.object({
  id: z.string(),
  socialAccountId: z.string(),
  platformLiveId: z.string().nullable(),
  title: z.string(),
  status: z.enum(['SCHEDULED', 'LIVE', 'ENDED']),
  scheduledAt: z.date().nullable(),
  startedAt: z.date().nullable(),
  endedAt: z.date().nullable(),
  createdAt: z.date(),
});
const commentRow: z.ZodType<CommentRow> = z.object({
  id: z.string(),
  livestreamId: z.string(),
  platform,
  platformCommentId: z.string(),
  authorPlatformId: z.string(),
  authorName: z.string(),
  rawText: z.string(),
  platformCreatedAt: z.date().nullable(),
  receivedAt: z.date(),
  orderingSource: z.enum(['PLATFORM', 'ARRIVAL']),
  orderKey: z.date(),
  editSeq: z.number().int(),
  parseStatus: z.enum(['PENDING', 'NO_INTENT', 'NEEDS_REVIEW', 'ORDERED', 'DISMISSED']),
  parseResult: z.unknown(),
  customerId: z.string().nullable(),
  orderItemId: z.string().nullable(),
  isSimulated: z.boolean(),
});
const reviewRow: z.ZodType<ReviewItemRow> = z.object({
  id: z.string(),
  kind: z.enum(['COMMENT_PARSE', 'COMMENT_EDITED']),
  commentId: z.string(),
  reasons: z.array(z.string()),
  status: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']),
  resolution: z.unknown(),
  resolvedBy: z.string().nullable(),
  resolvedAt: z.date().nullable(),
  createdAt: z.date(),
});

const webhookRow: z.ZodType<WebhookEventRow> = z.object({
  id: z.string(),
  socialAccountId: z.string(),
  eventType: z.string(),
  payload: z.unknown(),
  status: z.enum(['received', 'processed', 'failed']),
  isSimulated: z.boolean(),
});

const runRow: z.ZodType<ConsolidationRunRow> = z.object({
  id: z.string(),
  livestreamId: z.string(),
  runNo: z.number().int(),
  trigger: z.enum(['LIVESTREAM_ENDED', 'MANUAL']),
  status: z.enum(['RUNNING', 'COMPLETED', 'FAILED']),
  stats: z.unknown(),
  startedBy: z.string().nullable(),
  startedAt: z.date(),
  completedAt: z.date().nullable(),
});
const RUN_SELECT = `SELECT id, livestream_id AS "livestreamId", run_no AS "runNo", trigger, status, stats, started_by AS "startedBy",
  started_at AS "startedAt", completed_at AS "completedAt" FROM consolidation_runs`;
const liveItemRow: z.ZodType<LiveOrderItem> = z.object({
  itemId: z.string(),
  orderId: z.string(),
  orderStatus: z.string(),
  variantId: z.string(),
  quantity: z.number().int(),
  status: z.enum(['ACTIVE', 'WAITLISTED']),
  orderKey: z.date(),
});

const LIVE_SELECT = `SELECT id, social_account_id AS "socialAccountId", platform_live_id AS "platformLiveId", title, status,
  scheduled_at AS "scheduledAt", started_at AS "startedAt", ended_at AS "endedAt", created_at AS "createdAt" FROM livestreams`;
const COMMENT_SELECT = `SELECT id, livestream_id AS "livestreamId", platform, platform_comment_id AS "platformCommentId",
  author_platform_id AS "authorPlatformId", author_name AS "authorName", raw_text AS "rawText", platform_created_at AS "platformCreatedAt",
  received_at AS "receivedAt", ordering_source AS "orderingSource", order_key AS "orderKey", edit_seq AS "editSeq",
  parse_status AS "parseStatus", parse_result AS "parseResult", customer_id AS "customerId", order_item_id AS "orderItemId",
  is_simulated AS "isSimulated" FROM live_comments`;
const REVIEW_SELECT = `SELECT id, kind, comment_id AS "commentId", reasons, status, resolution, resolved_by AS "resolvedBy",
  resolved_at AS "resolvedAt", created_at AS "createdAt" FROM review_queue_items`;
const idRow = z.object({ id: z.string() });

function pgCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

/**
 * True only for the refusal of forbid_simulated_in_production() (0011, 0040). It shares SQLSTATE 42501 with row-level
 * security and missing grants, which must stay internal errors (G-5, ADR-016 §3.9), so the message is checked too.
 */
function isSimulationGuardRefusal(err: unknown): boolean {
  return pgCode(err) === '42501' && err instanceof Error && err.message.startsWith('simulated data is not allowed in production');
}

@Injectable()
export class PgLiveRepository extends LiveRepository {
  async createLivestream(tx: Tx, p: { tenantId: string; socialAccountId: string; platformLiveId: string | null; title: string; scheduledAt: Date | null; createdBy: string }): Promise<string> {
    try {
      const r = await queryOne(
        tx,
        idRow,
        'INSERT INTO livestreams (tenant_id, social_account_id, platform_live_id, title, scheduled_at, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [p.tenantId, p.socialAccountId, p.platformLiveId, p.title, p.scheduledAt, p.createdBy],
      );
      if (!r) throw new Error('livestream insert returned no id');
      return r.id;
    } catch (err) {
      if (pgCode(err) === '23505') throw conflict('LIVESTREAM_ALREADY_EXISTS');
      throw err;
    }
  }

  getLivestream(tx: Tx, id: string, lock = false): Promise<LivestreamRow | undefined> {
    return queryOne(tx, livestreamRow, `${LIVE_SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  findByPlatformLive(tx: Tx, socialAccountId: string, platformLiveId: string): Promise<LivestreamRow | undefined> {
    return queryOne(tx, livestreamRow, `${LIVE_SELECT} WHERE social_account_id = $1 AND platform_live_id = $2`, [socialAccountId, platformLiveId]);
  }

  listLivestreams(tx: Tx, p: { status?: LivestreamStatus; limit: number }): Promise<LivestreamRow[]> {
    return queryMany(tx, livestreamRow, `${LIVE_SELECT} WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC, id LIMIT $2`, [p.status ?? null, p.limit]);
  }

  async setStatus(tx: Tx, id: string, status: 'LIVE' | 'ENDED'): Promise<void> {
    await execute(
      tx,
      `UPDATE livestreams SET status = $2,
              started_at = CASE WHEN $2 = 'LIVE' THEN now() ELSE started_at END,
              ended_at = CASE WHEN $2 = 'ENDED' THEN now() ELSE ended_at END
        WHERE id = $1`,
      [id, status],
    );
  }

  async addLineup(tx: Tx, p: { tenantId: string; livestreamId: string; productId: string; liveCode: string }): Promise<string> {
    try {
      const r = await queryOne(tx, idRow, 'INSERT INTO livestream_items (tenant_id, livestream_id, product_id, live_code) VALUES ($1, $2, $3, $4) RETURNING id', [
        p.tenantId,
        p.livestreamId,
        p.productId,
        p.liveCode,
      ]);
      if (!r) throw new Error('lineup insert returned no id');
      return r.id;
    } catch (err) {
      if (pgCode(err) === '23505') throw conflict('LIVE_CODE_TAKEN', { liveCode: p.liveCode });
      throw err;
    }
  }

  lineup(tx: Tx, livestreamId: string): Promise<LineupRow[]> {
    return queryMany(tx, z.object({ id: z.string(), liveCode: z.string(), productId: z.string() }), 'SELECT id, live_code AS "liveCode", product_id AS "productId" FROM livestream_items WHERE livestream_id = $1 ORDER BY live_code', [
      livestreamId,
    ]);
  }

  async insertComment(tx: Tx, c: NewComment): Promise<string | undefined> {
    try {
      const r = await queryOne(
        tx,
        idRow,
        `INSERT INTO live_comments (tenant_id, livestream_id, platform, platform_comment_id, author_platform_id, author_name, raw_text,
                                    platform_created_at, ordering_source, webhook_event_id, is_simulated)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $8::timestamptz IS NULL THEN 'ARRIVAL' ELSE 'PLATFORM' END, $9, $10)
         ON CONFLICT (tenant_id, platform, platform_comment_id) DO NOTHING RETURNING id`,
        [c.tenantId, c.livestreamId, c.platform, c.platformCommentId, c.authorPlatformId, c.authorName, c.rawText, c.platformCreatedAt, c.webhookEventId, c.isSimulated],
      );
      return r?.id;
    } catch (err) {
      if (isSimulationGuardRefusal(err)) throw conflict('SIMULATION_NOT_ALLOWED');
      throw err;
    }
  }

  getComment(tx: Tx, id: string, lock = false): Promise<CommentRow | undefined> {
    return queryOne(tx, commentRow, `${COMMENT_SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  findComment(tx: Tx, p: SocialPlatform, platformCommentId: string, lock = false): Promise<CommentRow | undefined> {
    return queryOne(tx, commentRow, `${COMMENT_SELECT} WHERE platform = $1 AND platform_comment_id = $2${lock ? ' FOR UPDATE' : ''}`, [p, platformCommentId]);
  }

  async isRedacted(tx: Tx, commentId: string): Promise<boolean> {
    return (await queryOne(tx, z.object({ redacted: z.boolean() }), 'SELECT redacted_at IS NOT NULL AS redacted FROM live_comments WHERE id = $1', [commentId]))?.redacted ?? false;
  }

  async applyEdit(tx: Tx, p: { tenantId: string; comment: CommentRow; newText: string; editedAt: Date; reparse: boolean }): Promise<void> {
    const seq = p.comment.editSeq + 1;
    await execute(tx, 'INSERT INTO live_comment_edits (tenant_id, comment_id, edit_seq, previous_text, new_text, edited_at) VALUES ($1, $2, $3, $4, $5, $6)', [
      p.tenantId,
      p.comment.id,
      seq,
      p.comment.rawText,
      p.newText,
      p.editedAt,
    ]);
    await execute(
      tx,
      `UPDATE live_comments SET raw_text = $2, edit_seq = $3,
              parse_status = CASE WHEN $4::boolean THEN 'PENDING' ELSE parse_status END,
              parse_result = CASE WHEN $4::boolean THEN NULL ELSE parse_result END
        WHERE id = $1`,
      [p.comment.id, p.newText, seq, p.reparse],
    );
  }

  pendingComments(tx: Tx, livestreamId: string): Promise<CommentRow[]> {
    return queryMany(tx, commentRow, `${COMMENT_SELECT} WHERE livestream_id = $1 AND parse_status = 'PENDING' ORDER BY order_key, platform_comment_id FOR UPDATE`, [livestreamId]);
  }

  async setParse(tx: Tx, id: string, p: { status: ParseStatus; result: unknown; customerId?: string | null; orderItemId?: string | null }): Promise<void> {
    await execute(
      tx,
      `UPDATE live_comments SET parse_status = $2, parse_result = $3::jsonb,
              customer_id = CASE WHEN $4::boolean THEN $5 ELSE customer_id END,
              order_item_id = CASE WHEN $6::boolean THEN $7 ELSE order_item_id END,
              processed_at = now()
        WHERE id = $1`,
      [id, p.status, p.result === null || p.result === undefined ? null : JSON.stringify(p.result), p.customerId !== undefined, p.customerId ?? null, p.orderItemId !== undefined, p.orderItemId ?? null],
    );
  }

  listComments(tx: Tx, p: { livestreamId: string; status?: ParseStatus; limit: number }): Promise<CommentRow[]> {
    return queryMany(tx, commentRow, `${COMMENT_SELECT} WHERE livestream_id = $1 AND ($2::text IS NULL OR parse_status = $2) ORDER BY order_key, platform_comment_id LIMIT $3`, [
      p.livestreamId,
      p.status ?? null,
      p.limit,
    ]);
  }

  async openReview(tx: Tx, p: { tenantId: string; kind: ReviewKind; commentId: string; reasons: string[] }): Promise<void> {
    await execute(
      tx,
      `INSERT INTO review_queue_items (tenant_id, kind, comment_id, reasons) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, comment_id, kind) WHERE status = 'OPEN' DO NOTHING`,
      [p.tenantId, p.kind, p.commentId, p.reasons],
    );
  }

  listReview(tx: Tx, p: { status: ReviewStatus; limit: number }): Promise<ReviewItemRow[]> {
    return queryMany(tx, reviewRow, `${REVIEW_SELECT} WHERE status = $1 ORDER BY created_at, id LIMIT $2`, [p.status, p.limit]);
  }

  getReview(tx: Tx, id: string, lock = false): Promise<ReviewItemRow | undefined> {
    return queryOne(tx, reviewRow, `${REVIEW_SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  async closeReview(tx: Tx, id: string, p: { status: 'RESOLVED' | 'DISMISSED'; resolution: unknown; resolvedBy: string | null }): Promise<void> {
    await execute(tx, "UPDATE review_queue_items SET status = $2, resolution = $3::jsonb, resolved_by = $4, resolved_at = now() WHERE id = $1 AND status = 'OPEN'", [
      id,
      p.status,
      JSON.stringify(p.resolution),
      p.resolvedBy,
    ]);
  }

  async closeOpenReviewsFor(tx: Tx, commentId: string, kind: ReviewKind, resolution: unknown): Promise<void> {
    await execute(
      tx,
      "UPDATE review_queue_items SET status = 'DISMISSED', resolution = $3::jsonb, resolved_at = now() WHERE comment_id = $1 AND kind = $2 AND status = 'OPEN'",
      [commentId, kind, JSON.stringify(resolution)],
    );
  }

  async createRun(tx: Tx, p: { tenantId: string; livestreamId: string; trigger: 'LIVESTREAM_ENDED' | 'MANUAL'; startedBy: string | null }): Promise<string | undefined> {
    const r = await queryOne(
      tx,
      idRow,
      `INSERT INTO consolidation_runs (tenant_id, livestream_id, run_no, trigger, started_by)
       VALUES ($1, $2, (SELECT coalesce(max(run_no), 0) + 1 FROM consolidation_runs WHERE livestream_id = $2), $3, $4)
       ON CONFLICT (tenant_id, livestream_id) WHERE trigger = 'LIVESTREAM_ENDED' DO NOTHING RETURNING id`,
      [p.tenantId, p.livestreamId, p.trigger, p.startedBy],
    );
    return r?.id;
  }

  autoRun(tx: Tx, livestreamId: string): Promise<ConsolidationRunRow | undefined> {
    return queryOne(tx, runRow, `${RUN_SELECT} WHERE livestream_id = $1 AND trigger = 'LIVESTREAM_ENDED'`, [livestreamId]);
  }

  async finishRun(tx: Tx, id: string, p: { status: 'COMPLETED' | 'FAILED'; stats: unknown }): Promise<void> {
    await execute(tx, 'UPDATE consolidation_runs SET status = $2, stats = $3::jsonb, completed_at = now() WHERE id = $1', [id, p.status, JSON.stringify(p.stats)]);
  }

  getRun(tx: Tx, id: string): Promise<ConsolidationRunRow | undefined> {
    return queryOne(tx, runRow, `${RUN_SELECT} WHERE id = $1`, [id]);
  }

  listRuns(tx: Tx, livestreamId: string): Promise<ConsolidationRunRow[]> {
    return queryMany(tx, runRow, `${RUN_SELECT} WHERE livestream_id = $1 ORDER BY run_no DESC`, [livestreamId]);
  }

  liveOrderItems(tx: Tx, livestreamId: string): Promise<LiveOrderItem[]> {
    return queryMany(
      tx,
      liveItemRow,
      `SELECT oi.id AS "itemId", o.id AS "orderId", o.status AS "orderStatus", oi.variant_id AS "variantId", oi.quantity, oi.status,
              coalesce(lc.order_key, oi.created_at) AS "orderKey"
         FROM order_items oi
         JOIN orders o ON o.tenant_id = oi.tenant_id AND o.id = oi.order_id
         LEFT JOIN live_comments lc ON lc.tenant_id = oi.tenant_id AND lc.order_item_id = oi.id
        WHERE o.livestream_id = $1 AND o.status <> 'CANCELLED' AND oi.status IN ('ACTIVE', 'WAITLISTED')
        ORDER BY coalesce(lc.order_key, oi.created_at), lc.platform_comment_id, oi.id`,
      [livestreamId],
    );
  }

  async liveOrderIds(tx: Tx, livestreamId: string): Promise<string[]> {
    return (await queryMany(tx, idRow, "SELECT id FROM orders WHERE livestream_id = $1 AND status <> 'CANCELLED' ORDER BY created_at, id", [livestreamId])).map((x) => x.id);
  }

  getWebhookEvent(tx: Tx, id: string): Promise<WebhookEventRow | undefined> {
    return queryOne(
      tx,
      webhookRow,
      'SELECT id, social_account_id AS "socialAccountId", event_type AS "eventType", payload, status, is_simulated AS "isSimulated" FROM webhook_events WHERE id = $1 FOR UPDATE',
      [id],
    );
  }

  async redactWebhookEvent(tx: Tx, id: string): Promise<void> {
    await execute(tx, `UPDATE webhook_events SET payload = '{"redacted": true}'::jsonb, redacted_at = now() WHERE id = $1 AND redacted_at IS NULL`, [id]);
  }

  async markWebhookEvent(tx: Tx, id: string, status: 'processed' | 'failed'): Promise<void> {
    await execute(tx, 'UPDATE webhook_events SET status = $2, processed_at = now() WHERE id = $1', [id, status]);
  }
}
