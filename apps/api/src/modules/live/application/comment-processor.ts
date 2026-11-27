import { Injectable } from '@nestjs/common';
import { Money } from '../../../shared/domain/money';
import type { Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { CatalogRepository } from '../../catalog/application/ports';
import { CustomerRepository, type IdentityPlatform } from '../../customers/application/ports';
import type { SocialPlatform } from '../../integrations/application/ports';
import { OrderService } from '../../orders/application/order-service';
import { Outbox } from '../../outbox/application/outbox.port';
import { PARSER_VERSION, parseComment, type LineupEntry } from '../domain/comment-parser';
import { LiveRepository, type CommentRow, type LivestreamRow, type NewComment } from './ports';

/** Who is acting: a staff member (import, review) or the system (webhook processing, userId null). */
export interface Actor {
  tenantId: string;
  userId: string | null;
}

const IDENTITY_PLATFORM: Record<SocialPlatform, IdentityPlatform> = { FACEBOOK_PAGE: 'FACEBOOK_PAGE', TIKTOK_SHOP: 'TIKTOK', MANUAL: 'MANUAL' };

export type IntakeOutcome = 'new' | 'duplicate' | 'edited' | 'edited_after_order';

/**
 * Comment → order pipeline (AUTOMATION_WORKFLOWS §1). Deterministic and auditable:
 *  - one row per platform comment (duplicates ignored); edits recorded, and an edit of an
 *    already-ordered comment goes to review instead of changing the order;
 *  - PENDING comments are processed in platform-time order (arrival time only as a flagged
 *    fallback), so stock is reserved first come, first served (FR-PRD-2, CMT-05);
 *  - the rule parser proposes at most one line; uncertain cases go to the review queue.
 */
@Injectable()
export class CommentProcessor {
  constructor(
    private readonly live: LiveRepository,
    private readonly catalog: CatalogRepository,
    private readonly customers: CustomerRepository,
    private readonly orders: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  async intake(tx: Tx, actor: Actor, c: Omit<NewComment, 'tenantId'>, editedAt: Date): Promise<{ outcome: IntakeOutcome; commentId: string }> {
    const id = await this.live.insertComment(tx, { ...c, tenantId: actor.tenantId });
    if (id) return { outcome: 'new', commentId: id };
    const existing = await this.live.findComment(tx, c.platform, c.platformCommentId, true);
    if (!existing) throw new Error('comment conflict without an existing row');
    if (existing.rawText === c.rawText) return { outcome: 'duplicate', commentId: existing.id };
    const ordered = existing.parseStatus === 'ORDERED';
    await this.live.applyEdit(tx, { tenantId: actor.tenantId, comment: existing, newText: c.rawText, editedAt, reparse: !ordered });
    if (ordered) {
      // 🔒 Never auto-modify an order because a comment changed: a person decides.
      await this.live.openReview(tx, { tenantId: actor.tenantId, kind: 'COMMENT_EDITED', commentId: existing.id, reasons: ['EDITED_AFTER_ORDER'] });
      return { outcome: 'edited_after_order', commentId: existing.id };
    }
    await this.live.closeOpenReviewsFor(tx, existing.id, 'COMMENT_PARSE', { reason: 'superseded_by_edit' });
    return { outcome: 'edited', commentId: existing.id };
  }

  async lineup(tx: Tx, livestreamId: string): Promise<LineupEntry[]> {
    const rows = await this.live.lineup(tx, livestreamId);
    const out: LineupEntry[] = [];
    for (const r of rows) {
      const p = await this.catalog.getProduct(tx, r.productId);
      if (!p || p.status !== 'active') continue;
      out.push({ liveCode: r.liveCode, productId: r.productId, variants: p.variants.filter((v) => v.status === 'active').map((v) => ({ variantId: v.id, attributes: v.attributes })) });
    }
    return out;
  }

  async resolveCustomer(tx: Tx, actor: Actor, c: CommentRow): Promise<string> {
    if (c.customerId) return c.customerId;
    const platform = IDENTITY_PLATFORM[c.platform];
    const found = await this.customers.findByIdentity(tx, platform, c.authorPlatformId);
    if (found) return found;
    const id = await this.customers.createCustomer(tx, { tenantId: actor.tenantId, displayName: c.authorName, phone: null, note: null, createdBy: actor.userId });
    await this.customers.linkIdentity(tx, { tenantId: actor.tenantId, customerId: id, platform, platformUserId: c.authorPlatformId, displayName: c.authorName });
    await this.audit.record(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'customer.created', entityType: 'customer', entityId: id, data: { source: 'live_comment', commentId: c.id, identities: [platform] } });
    return id;
  }

  /** Puts one order line for a comment into the customer's live draft order. */
  async orderLine(tx: Tx, actor: Actor, live: LivestreamRow, c: CommentRow, line: { variantId: string; quantity: number }, via: 'parser' | 'review'): Promise<{ ok: true; itemStatus: string } | { ok: false; reason: string }> {
    // Checked before anything is written, so a refusal never leaves an empty draft or an aborted transaction.
    const variant = await this.catalog.getVariant(tx, line.variantId);
    const product = variant ? await this.catalog.getProduct(tx, variant.productId) : undefined;
    if (!variant || variant.status !== 'active' || product?.status !== 'active') return { ok: false, reason: 'VARIANT_NOT_SELLABLE' };
    const customerId = await this.resolveCustomer(tx, actor, c);
    const order = await this.orders.ensureLiveDraft(tx, actor, customerId, live.id);
    if (order.status !== 'DRAFT') return { ok: false, reason: 'ORDER_NOT_DRAFT' };
    const item = await this.orders.addItem(tx, actor, order.id, { variantId: line.variantId, quantity: line.quantity, lineDiscount: Money.zero(), sourceCommentId: c.id });
    await this.orders.bumpVersion(tx, order);
    await this.orders.refresh(tx, actor, order.id);
    await this.live.setParse(tx, c.id, { status: 'ORDERED', result: { parser: PARSER_VERSION, via, ...line }, customerId, orderItemId: item.id });
    await this.audit.record(tx, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: 'order.item_added',
      entityType: 'order',
      entityId: order.id,
      data: { itemId: item.id, variantId: line.variantId, quantity: line.quantity, status: item.status, commentId: c.id, via, parser: PARSER_VERSION },
    });
    await this.outbox.enqueue(tx, actor.tenantId, 'order.changed', { orderId: order.id, version: order.version + 1 });
    return { ok: true, itemStatus: item.status };
  }

  /** Processes every PENDING comment of a livestream, oldest platform time first. Serialized per livestream. */
  async processPending(tx: Tx, actor: Actor, livestreamId: string): Promise<{ ordered: number; review: number; noIntent: number }> {
    const live = await this.live.getLivestream(tx, livestreamId, true);
    if (!live) throw new Error(`livestream ${livestreamId} not found`);
    const stats = { ordered: 0, review: 0, noIntent: 0 };
    const pending = await this.live.pendingComments(tx, livestreamId);
    if (pending.length === 0) return stats;
    const lineup = await this.lineup(tx, livestreamId);
    for (const c of pending) {
      // Received while LIVE (even if processed after the end, e.g. at consolidation) → valid.
      const inTime = live.status === 'LIVE' || (live.status === 'ENDED' && live.endedAt !== null && c.receivedAt.getTime() <= live.endedAt.getTime());
      if (!inTime) {
        await this.toReview(tx, actor, c, ['LIVESTREAM_NOT_LIVE'], null);
        stats.review++;
        continue;
      }
      const r = parseComment(c.rawText, lineup);
      if (r.kind === 'NO_INTENT') {
        await this.live.setParse(tx, c.id, { status: 'NO_INTENT', result: { parser: PARSER_VERSION, ...r } });
        stats.noIntent++;
      } else if (r.kind === 'REVIEW') {
        await this.toReview(tx, actor, c, r.reasons, { parser: PARSER_VERSION, ...r });
        stats.review++;
      } else {
        const done = await this.orderLine(tx, actor, live, c, { variantId: r.variantId, quantity: r.quantity }, 'parser');
        if (done.ok) stats.ordered++;
        else {
          await this.toReview(tx, actor, c, [done.reason], { parser: PARSER_VERSION, ...r });
          stats.review++;
        }
      }
    }
    return stats;
  }

  private async toReview(tx: Tx, actor: Actor, c: CommentRow, reasons: string[], result: unknown): Promise<void> {
    await this.live.setParse(tx, c.id, { status: 'NEEDS_REVIEW', result });
    await this.live.openReview(tx, { tenantId: actor.tenantId, kind: 'COMMENT_PARSE', commentId: c.id, reasons });
  }
}
