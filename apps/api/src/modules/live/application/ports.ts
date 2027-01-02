import type { Money } from '../../../shared/domain/money';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import type { SocialPlatform } from '../../integrations/application/ports';

export type LivestreamStatus = 'SCHEDULED' | 'LIVE' | 'ENDED';
export type ParseStatus = 'PENDING' | 'NO_INTENT' | 'NEEDS_REVIEW' | 'ORDERED' | 'DISMISSED';
export type ReviewKind = 'COMMENT_PARSE' | 'COMMENT_EDITED';
export type ReviewStatus = 'OPEN' | 'RESOLVED' | 'DISMISSED';

export interface LivestreamRow {
  id: string;
  socialAccountId: string;
  platformLiveId: string | null;
  title: string;
  status: LivestreamStatus;
  scheduledAt: Date | null;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
}

export interface LineupRow {
  id: string;
  liveCode: string;
  productId: string;
}

/** A variant that can be sold now, with the codes under which a livestream shows its product. */
export interface SellableGoods {
  variantId: string;
  liveCodes: string[];
  productName: string;
  sku: string;
  attributes: Readonly<Record<string, string>>;
  price: Money;
  stock: number;
}

export interface CommentRow {
  id: string;
  livestreamId: string;
  platform: SocialPlatform;
  platformCommentId: string;
  authorPlatformId: string;
  authorName: string;
  rawText: string;
  platformCreatedAt: Date | null;
  receivedAt: Date;
  orderingSource: 'PLATFORM' | 'ARRIVAL';
  orderKey: Date;
  editSeq: number;
  parseStatus: ParseStatus;
  parseResult: unknown;
  customerId: string | null;
  orderItemId: string | null;
  isSimulated: boolean;
}

export interface NewComment {
  tenantId: string;
  livestreamId: string;
  platform: SocialPlatform;
  platformCommentId: string;
  authorPlatformId: string;
  authorName: string;
  rawText: string;
  platformCreatedAt: Date | null;
  webhookEventId: string | null;
  isSimulated: boolean;
}

export interface ReviewItemRow {
  id: string;
  kind: ReviewKind;
  commentId: string;
  reasons: string[];
  status: ReviewStatus;
  resolution: unknown;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
}

/** An item with its comment and livestream, for the list. */
export type ReviewRow = ReviewItemRow & { comment: CommentRow; livestream: Pick<LivestreamRow, 'id' | 'title' | 'status'> };

/** How an item ends. `resolvedBy` is null when nobody decided about it. */
export interface ReviewEnd {
  status: 'RESOLVED' | 'DISMISSED';
  resolution: unknown;
  resolvedBy: string | null;
}

/** What a comment said before the buyer changed it. */
export interface CommentEdit {
  previousText: string;
  editedAt: Date;
}

export interface WebhookEventRow {
  id: string;
  socialAccountId: string;
  eventType: string;
  payload: unknown;
  status: 'received' | 'processed' | 'failed';
  isSimulated: boolean;
}

export interface ConsolidationRunRow {
  id: string;
  livestreamId: string;
  runNo: number;
  trigger: 'LIVESTREAM_ENDED' | 'MANUAL';
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  stats: unknown;
  startedBy: string | null;
  startedAt: Date;
  completedAt: Date | null;
}

/** An order item of the livestream with its first-come key (comment platform time, else item creation). */
export interface LiveOrderItem {
  itemId: string;
  orderId: string;
  orderStatus: string;
  variantId: string;
  quantity: number;
  status: 'ACTIVE' | 'WAITLISTED';
  orderKey: Date;
}

export abstract class LiveRepository {
  abstract createLivestream(tx: Tx, p: { tenantId: string; socialAccountId: string; platformLiveId: string | null; title: string; scheduledAt: Date | null; createdBy: string }): Promise<string>;
  abstract getLivestream(tx: Tx, id: string, lock?: boolean): Promise<LivestreamRow | undefined>;
  abstract findByPlatformLive(tx: Tx, socialAccountId: string, platformLiveId: string): Promise<LivestreamRow | undefined>;
  abstract listLivestreams(tx: Tx, p: { status?: LivestreamStatus; limit: number }): Promise<LivestreamRow[]>;
  abstract setStatus(tx: Tx, id: string, status: 'LIVE' | 'ENDED'): Promise<void>;

  /** Throws a conflict when the code is already used in this livestream. */
  abstract addLineup(tx: Tx, p: { tenantId: string; livestreamId: string; productId: string; liveCode: string }): Promise<string>;
  abstract lineup(tx: Tx, livestreamId: string): Promise<LineupRow[]>;
  /**
   * Goods that can be sold. Without words: those that the livestream shows, by live code. With words: those of the shop that have all of them
   * somewhere in live code, name, SKU or attributes, accents ignored. First come those that have them as whole words, then those of the
   * livestream, then by name.
   */
  abstract sellableGoods(tx: Tx, p: { livestreamId: string | null; words: string[] | null; limit: number }): Promise<SellableGoods[]>;

  /** Undefined when the platform comment is already stored. */
  abstract insertComment(tx: Tx, c: NewComment): Promise<string | undefined>;
  abstract getComment(tx: Tx, id: string, lock?: boolean): Promise<CommentRow | undefined>;
  abstract findComment(tx: Tx, platform: SocialPlatform, platformCommentId: string, lock?: boolean): Promise<CommentRow | undefined>;
  /** The text was removed by an erasure or by retention; it must not come back. */
  abstract isRedacted(tx: Tx, commentId: string): Promise<boolean>;
  /** Appends to live_comment_edits and updates the text; `reparse` puts the comment back to PENDING. */
  abstract applyEdit(tx: Tx, p: { tenantId: string; comment: CommentRow; newText: string; editedAt: Date; reparse: boolean }): Promise<void>;
  /** Oldest first. */
  abstract editsOf(tx: Tx, commentId: string): Promise<CommentEdit[]>;
  /** PENDING comments in replay order: platform time (or flagged arrival time), then platform id. */
  abstract pendingComments(tx: Tx, livestreamId: string): Promise<CommentRow[]>;
  abstract setParse(tx: Tx, id: string, p: { status: ParseStatus; result: unknown; customerId?: string | null; orderItemId?: string | null }): Promise<void>;
  /** In the order in which they were written. */
  abstract listComments(tx: Tx, p: { livestreamId: string; status?: ParseStatus; limit: number }): Promise<CommentRow[]>;
  /** The newest first. `after`: the comment of this livestream after which the page begins. */
  abstract newestComments(tx: Tx, p: { livestreamId: string; status?: ParseStatus; after: string | null; limit: number }): Promise<{ items: CommentRow[]; next: string | null }>;

  /** No-op when an OPEN item of that kind already exists for the comment. */
  abstract openReview(tx: Tx, p: { tenantId: string; kind: ReviewKind; commentId: string; reasons: string[] }): Promise<void>;
  /** Waiting items with the oldest first; closed ones with the last decision first. */
  abstract reviewPage(tx: Tx, status: ReviewStatus, after: KeysetPosition | null, limit: number): Promise<KeysetPage<ReviewRow>>;
  abstract getReview(tx: Tx, id: string, lock?: boolean): Promise<ReviewItemRow | undefined>;
  abstract closeReview(tx: Tx, id: string, end: ReviewEnd): Promise<void>;
  abstract closeOpenReviewsFor(tx: Tx, commentId: string, kind: ReviewKind, end: ReviewEnd): Promise<void>;

  /** For LIVESTREAM_ENDED, returns undefined when that automatic run already exists (idempotent). */
  abstract createRun(tx: Tx, p: { tenantId: string; livestreamId: string; trigger: 'LIVESTREAM_ENDED' | 'MANUAL'; startedBy: string | null }): Promise<string | undefined>;
  abstract autoRun(tx: Tx, livestreamId: string): Promise<ConsolidationRunRow | undefined>;
  abstract finishRun(tx: Tx, id: string, p: { status: 'COMPLETED' | 'FAILED'; stats: unknown }): Promise<void>;
  abstract getRun(tx: Tx, id: string): Promise<ConsolidationRunRow | undefined>;
  abstract listRuns(tx: Tx, livestreamId: string): Promise<ConsolidationRunRow[]>;
  /** ACTIVE and WAITLISTED items of non-cancelled orders of the livestream, in first-come order. */
  abstract liveOrderItems(tx: Tx, livestreamId: string): Promise<LiveOrderItem[]>;

  abstract getWebhookEvent(tx: Tx, id: string): Promise<WebhookEventRow | undefined>;
  /** Replaces the payload by a marker, once. */
  abstract redactWebhookEvent(tx: Tx, id: string): Promise<void>;
  abstract markWebhookEvent(tx: Tx, id: string, status: 'processed' | 'failed'): Promise<void>;
}
