import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { containsContactData } from '../../../shared/domain/contact-data';
import { Clock } from '../../../shared/application/clock';
import { conflict, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { CatalogRepository } from '../../catalog/application/ports';
import { SocialAccountRepository, type SocialPlatform } from '../../integrations/application/ports';
import { Outbox } from '../../outbox/application/outbox.port';
import { fold } from '../domain/comment-parser';
import { allowedVariants } from '../domain/review-variants';
import { CommentProcessor, type Actor, type IntakeOutcome } from './comment-processor';
import { LiveRepository, type CommentRow, type LineupRow, type LivestreamRow, type LivestreamStatus, type ParseStatus, type ReviewItemRow } from './ports';

export type LivestreamView = LivestreamRow & { lineup: LineupRow[] };

@Injectable()
export class CreateLivestream {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
    private readonly accounts: SocialAccountRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, p: { socialAccountId: string; title: string; platformLiveId: string | null; scheduledAt: Date | null }): Promise<LivestreamView> {
    return this.tx.inTenant(auth, async (t) => {
      const account = await this.accounts.get(t, p.socialAccountId);
      if (!account || account.status !== 'active') throw invalid('SOCIAL_ACCOUNT_NOT_ACTIVE', { socialAccountId: p.socialAccountId });
      const id = await this.live.createLivestream(t, { ...p, tenantId: auth.tenantId, createdBy: auth.userId });
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'live.created', entityType: 'livestream', entityId: id, data: { socialAccountId: p.socialAccountId } });
      const row = await this.live.getLivestream(t, id);
      if (!row) throw notFound();
      return { ...row, lineup: [] };
    });
  }
}

/** An account in which a livestream can be made, for somebody who may not see the accounts themselves. */
export interface LivestreamChannel {
  id: string;
  name: string;
  platform: SocialPlatform;
  isSimulated: boolean;
}

@Injectable()
export class ListLivestreamChannels {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: SocialAccountRepository,
  ) {}

  async execute(auth: AuthContext): Promise<LivestreamChannel[]> {
    const accounts = await this.tx.inTenant(auth, (t) => this.accounts.list(t));
    return accounts
      .filter((a) => a.status === 'active')
      .map((a) => ({ id: a.id, name: a.displayName, platform: a.platform, isSimulated: a.isSimulated }))
      .sort((a, b) => a.name.localeCompare(b.name, 'vi') || a.id.localeCompare(b.id));
  }
}

@Injectable()
export class ListLivestreams {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
  ) {}

  execute(auth: AuthContext, p: { status?: LivestreamStatus; limit: number }): Promise<LivestreamRow[]> {
    return this.tx.inTenant(auth, (t) => this.live.listLivestreams(t, p));
  }
}

@Injectable()
export class GetLivestream {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
  ) {}

  execute(auth: AuthContext, id: string): Promise<LivestreamView> {
    return this.tx.inTenant(auth, async (t) => {
      const row = await this.live.getLivestream(t, id);
      if (!row) throw notFound();
      return { ...row, lineup: await this.live.lineup(t, id) };
    });
  }
}

/** SCHEDULED → LIVE → ENDED. Ending emits `livestream.ended` for consolidation (FR-LIVE-3, Phase 7). */
@Injectable()
export class ChangeLivestreamStatus {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, id: string, to: 'LIVE' | 'ENDED'): Promise<LivestreamView> {
    return this.tx.inTenant(auth, async (t) => {
      const row = await this.live.getLivestream(t, id, true);
      if (!row) throw notFound();
      const from = to === 'LIVE' ? 'SCHEDULED' : 'LIVE';
      if (row.status !== from) throw conflict('INVALID_LIVESTREAM_TRANSITION', { from: row.status, to });
      await this.live.setStatus(t, id, to);
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: to === 'LIVE' ? 'live.started' : 'live.ended', entityType: 'livestream', entityId: id, data: {} });
      if (to === 'ENDED') await this.outbox.enqueue(t, auth.tenantId, 'livestream.ended', { livestreamId: id });
      const after = await this.live.getLivestream(t, id);
      if (!after) throw notFound();
      return { ...after, lineup: await this.live.lineup(t, id) };
    });
  }
}

@Injectable()
export class AddLiveCode {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
    private readonly catalog: CatalogRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, livestreamId: string, p: { liveCode: string; productId: string }): Promise<LivestreamView> {
    return this.tx.inTenant(auth, async (t) => {
      const row = await this.live.getLivestream(t, livestreamId);
      if (!row) throw notFound();
      if (row.status === 'ENDED') throw conflict('LIVESTREAM_ENDED');
      const product = await this.catalog.getProduct(t, p.productId);
      if (!product || product.status !== 'active') throw invalid('PRODUCT_NOT_SELLABLE', { productId: p.productId });
      const id = await this.live.addLineup(t, { tenantId: auth.tenantId, livestreamId, productId: p.productId, liveCode: p.liveCode });
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'live.code_added', entityType: 'livestream', entityId: livestreamId, data: { lineupId: id, liveCode: p.liveCode, productId: p.productId } });
      return { ...row, lineup: await this.live.lineup(t, livestreamId) };
    });
  }
}

export interface ImportedComment {
  /** The platform's comment id when known (CSV export); otherwise a manual id is assigned. */
  platformCommentId: string | null;
  authorPlatformId: string | null;
  authorName: string;
  text: string;
  /** The platform timestamp when known; otherwise ordering falls back to arrival (flagged ARRIVAL). */
  platformCreatedAt: Date | null;
}

/** CSV columns: comment_id, author_id, author_name, text, created_at (header row required). */
export function parseCommentsCsv(csv: string): ImportedComment[] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i]!;
    if (quoted) {
      if (ch === '"' && csv[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csv[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  const [header, ...data] = rows;
  const cols = (header ?? []).map((h) => h.trim().toLowerCase());
  const at = (name: string) => cols.indexOf(name);
  if (at('author_name') < 0 || at('text') < 0) throw invalid('CSV_HEADER_INVALID', { required: ['author_name', 'text'], optional: ['comment_id', 'author_id', 'created_at'] });
  const created = z.iso.datetime({ offset: true });
  return data.map((r, n) => {
    const get = (name: string) => (at(name) >= 0 ? (r[at(name)] ?? '').trim() : '');
    const createdAt = get('created_at');
    if (createdAt && !created.safeParse(createdAt).success) throw invalid('CSV_ROW_INVALID', { row: n + 2, column: 'created_at' });
    if (!get('author_name') || !get('text')) throw invalid('CSV_ROW_INVALID', { row: n + 2 });
    return {
      platformCommentId: get('comment_id') || null,
      authorPlatformId: get('author_id') || null,
      authorName: get('author_name'),
      text: get('text'),
      platformCreatedAt: createdAt ? new Date(createdAt) : null,
    };
  });
}

/** Manual entry and CSV paste (FR-CMT-1). Stored, de-duplicated, then processed in platform-time order. */
@Injectable()
export class ImportComments {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: SocialAccountRepository,
    private readonly processor: CommentProcessor,
    private readonly clock: Clock,
  ) {}

  execute(auth: AuthContext, livestreamId: string, comments: ImportedComment[]): Promise<{ outcomes: IntakeOutcome[]; ordered: number; review: number; noIntent: number }> {
    return this.tx.inTenant(auth, async (t) => {
      const row = await this.processor.lockLive(t, livestreamId);
      if (!row) throw notFound();
      if (row.status !== 'LIVE') throw conflict(row.status === 'SCHEDULED' ? 'LIVESTREAM_NOT_STARTED' : 'LIVESTREAM_ENDED');
      const account = await this.accounts.get(t, row.socialAccountId);
      if (!account) throw notFound();
      const actor: Actor = { tenantId: auth.tenantId, userId: auth.userId };
      // Comments that arrive together have the same time, and then the id decides who was first: it follows the order in which they were typed.
      const typedIn = randomUUID();
      const incoming = comments.map((c, n) => ({
        livestreamId,
        // Without a platform id the comment is a manual one; the author is keyed by name within the shop.
        platform: c.platformCommentId ? account.platform : ('MANUAL' as const),
        platformCommentId: c.platformCommentId ?? `manual:${typedIn}:${String(n).padStart(6, '0')}`,
        authorPlatformId: c.authorPlatformId ?? `name:${fold(c.authorName).trim().replace(/\s+/g, ' ')}`,
        authorName: c.authorName,
        rawText: c.text,
        platformCreatedAt: c.platformCreatedAt,
        webhookEventId: null,
        // G-1 (ADR-016 §3.9): the account decides, never the caller.
        isSimulated: account.isSimulated,
      }));
      // Before the first comment is stored: an erasure cannot see them until the commit, so it has to wait for it.
      await this.processor.holdBuyers(t, incoming);
      const outcomes: IntakeOutcome[] = [];
      for (const c of incoming) outcomes.push((await this.processor.intake(t, actor, c, new Date(this.clock.now()))).outcome);
      const stats = await this.processor.processPending(t, actor, livestreamId);
      return { outcomes, ...stats };
    });
  }
}

const simComment = z.object({
  liveId: z.string().min(1).max(128),
  commentId: z.string().min(1).max(200),
  authorId: z.string().min(1).max(200),
  authorName: z.string().min(1).max(200),
  text: z.string().min(1).max(2000),
  createdAt: z.iso.datetime({ offset: true }),
});

/** Outbox consumer for `webhook.received` (simulated Facebook live comments). Idempotent. */
@Injectable()
export class ProcessWebhookEvent {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
    private readonly processor: CommentProcessor,
    private readonly clock: Clock,
  ) {}

  execute(tenantId: string, webhookEventId: string): Promise<'processed' | 'failed' | 'skipped'> {
    const actor: Actor = { tenantId, userId: null };
    return this.tx.inTenant({ tenantId, userId: null }, async (t) => {
      const e = await this.live.getWebhookEvent(t, webhookEventId);
      if (!e || e.status !== 'received') return 'skipped';
      const payload = z.object({ data: simComment }).safeParse(e.payload);
      if (e.eventType !== 'live_comment' || !payload.success) {
        await this.live.markWebhookEvent(t, e.id, 'failed');
        return 'failed';
      }
      const d = payload.data.data;
      const row = await this.live.findByPlatformLive(t, e.socialAccountId, d.liveId);
      if (!row) {
        await this.live.markWebhookEvent(t, e.id, 'failed');
        return 'failed';
      }
      // Lock the livestream before inserting the comment (as the import path does). Inserting first takes a
      // KEY SHARE lock on the livestream through the foreign key; two webhooks doing that and then asking
      // FOR UPDATE deadlock each other (found by LOAD-01 with 4 concurrent consumers).
      await this.processor.lockLive(t, row.id);
      const { redacted } = await this.processor.intake(
        t,
        actor,
        {
          livestreamId: row.id,
          platform: 'FACEBOOK_PAGE',
          platformCommentId: d.commentId,
          authorPlatformId: d.authorId,
          authorName: d.authorName,
          rawText: d.text,
          platformCreatedAt: new Date(d.createdAt),
          webhookEventId: e.id,
          isSimulated: e.isSimulated,
        },
        new Date(this.clock.now()),
      );
      if (redacted) await this.live.redactWebhookEvent(t, e.id);
      await this.processor.processPending(t, actor, row.id);
      await this.live.markWebhookEvent(t, e.id, 'processed');
      return 'processed';
    });
  }
}

@Injectable()
export class ListComments {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
  ) {}

  execute(auth: AuthContext, livestreamId: string, p: { status?: ParseStatus; limit: number }): Promise<CommentRow[]> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.live.getLivestream(t, livestreamId))) throw notFound();
      return this.live.listComments(t, { livestreamId, ...p });
    });
  }

  newest(auth: AuthContext, livestreamId: string, p: { status?: ParseStatus; after: string | null; limit: number }): Promise<{ items: CommentRow[]; next: string | null }> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.live.getLivestream(t, livestreamId))) throw notFound();
      return this.live.newestComments(t, { livestreamId, ...p });
    });
  }
}

/**
 * The answer of a resolution. It is kept with the Idempotency-Key, where an erasure does not reach, so it holds ids and
 * states only: never the buyer's name, the comment, the parse result or the note.
 */
export interface ReviewResolution {
  id: string;
  kind: ReviewItemRow['kind'];
  status: ReviewItemRow['status'];
  createdAt: Date;
  resolvedAt: Date | null;
  comment: Pick<CommentRow, 'id' | 'parseStatus' | 'customerId' | 'orderItemId'>;
  /** The order that took the goods; null after a dismissal. */
  order: { id: string; isNew: boolean } | null;
}

/**
 * `newOrder`: the goods go into one more order of the buyer, because none of those that they have takes them. The note says why, and only then.
 * `editSeq`: which text of the comment the person has read. They decide again when the buyer has changed it since.
 */
export type ReviewDecision = { editSeq?: number } & (
  | { action: 'CREATE_ITEM'; variantId: string; quantity: number; newOrder?: boolean; note?: string | null }
  | { action: 'DISMISS'; note: string | null }
);

/**
 * A person decides: create the order line the parser could not, or dismiss. AI never resolves (ADR-009). The variant
 * must be one of the parser's candidates, or in the livestream's lineup when there are none (ADR-016 §3.3 point 7).
 * An edited comment has its line already. What the edit adds can only go into a new order from here; as long as one of the buyer's orders
 * takes goods, staff change that one by hand.
 */
@Injectable()
export class ResolveReviewItem {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
    private readonly processor: CommentProcessor,
    private readonly audit: AuditLog,
    private readonly catalog: CatalogRepository,
  ) {}

  execute(auth: AuthContext, id: string, decision: ReviewDecision): Promise<ReviewResolution> {
    const newOrder = decision.action === 'CREATE_ITEM' && decision.newOrder;
    if (newOrder && decision.note && containsContactData(decision.note)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      const item = await this.live.getReview(t, id, true);
      if (!item) throw notFound();
      if (item.status !== 'OPEN') throw conflict('REVIEW_ALREADY_CLOSED', { status: item.status });
      const comment = await this.live.getComment(t, item.commentId, true);
      if (!comment) throw notFound();
      if (decision.editSeq !== undefined && decision.editSeq !== comment.editSeq) throw conflict('COMMENT_CHANGED');
      const actor = { tenantId: auth.tenantId, userId: auth.userId };
      let order: ReviewResolution['order'] = null;
      if (decision.action === 'CREATE_ITEM') {
        if (item.kind === 'COMMENT_PARSE' ? comment.parseStatus === 'ORDERED' : !newOrder) throw conflict('REVIEW_NOT_ORDERABLE');
        const live = await this.processor.lockLive(t, comment.livestreamId);
        if (!live) throw notFound();
        await this.assertAllowed(t, live.id, comment.parseResult, decision.variantId);
        const line = { variantId: decision.variantId, quantity: decision.quantity };
        const done = newOrder ? await this.processor.laterOrderLine(t, actor, live, comment, item.id, line) : await this.processor.orderLine(t, actor, live, comment, line, 'review');
        if (!done.ok) throw conflict(done.reason);
        order = done.order;
        await this.live.closeReview(t, id, { status: 'RESOLVED', resolution: { ...decision, orderId: order.id, itemId: done.item.id }, resolvedBy: auth.userId });
      } else {
        await this.live.closeReview(t, id, { status: 'DISMISSED', resolution: decision, resolvedBy: auth.userId });
        if (comment.parseStatus === 'NEEDS_REVIEW') await this.live.setParse(t, comment.id, { status: 'DISMISSED', result: comment.parseResult });
      }
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: decision.action === 'CREATE_ITEM' ? 'review.resolved' : 'review.dismissed',
        entityType: 'review_item',
        entityId: id,
        data: { kind: item.kind, commentId: comment.id, ...(decision.action === 'CREATE_ITEM' ? { variantId: decision.variantId, quantity: decision.quantity, orderId: order?.id, newOrder } : {}) },
      });
      const after = await this.live.getReview(t, id);
      const c = await this.live.getComment(t, item.commentId);
      if (!after || !c) throw notFound();
      return {
        id: after.id,
        kind: after.kind,
        status: after.status,
        createdAt: after.createdAt,
        resolvedAt: after.resolvedAt,
        comment: { id: c.id, parseStatus: c.parseStatus, customerId: c.customerId, orderItemId: c.orderItemId },
        order,
      };
    });
  }

  private async assertAllowed(t: Tx, livestreamId: string, parseResult: unknown, variantId: string): Promise<void> {
    const allowed = allowedVariants(parseResult);
    if (allowed.by === 'CANDIDATES') {
      if (allowed.variantIds.includes(variantId.toLowerCase())) return; // stored ids are lowercase
    } else {
      // Archived products and variants of the lineup pass here; orderLine refuses them as VARIANT_NOT_SELLABLE.
      const variant = await this.catalog.getVariant(t, variantId);
      if (variant && (await this.live.lineup(t, livestreamId)).some((l) => l.productId === variant.productId)) return;
    }
    throw conflict('REVIEW_VARIANT_NOT_ALLOWED', { allowed: allowed.by });
  }
}
