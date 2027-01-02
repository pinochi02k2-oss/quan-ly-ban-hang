import { Injectable } from '@nestjs/common';
import { Money } from '../../../shared/domain/money';
import type { Tx } from '../../../shared/application/transaction';
import { ProposeWithAi } from '../../ai/application/ai';
import { AuditLog } from '../../audit/application/audit-log.port';
import { CatalogRepository, type VariantView } from '../../catalog/application/ports';
import { holdCustomer } from '../../customers/application/hold-customer';
import { CustomerRepository, type IdentityPlatform } from '../../customers/application/ports';
import type { SocialPlatform } from '../../integrations/application/ports';
import { OrderService } from '../../orders/application/order-service';
import type { OrderRow } from '../../orders/application/ports';
import { Outbox } from '../../outbox/application/outbox.port';
import { PARSER_VERSION, parseComment, type LineupEntry, type LineupVariant, type ParseResult } from '../domain/comment-parser';
import { LiveRepository, type CommentRow, type LivestreamRow, type NewComment } from './ports';

/** Where a line went, or why there is none. `isNew`: the order was made for it. */
export type LineResult = { ok: true; item: { id: string; status: string }; order: { id: string; isNew: boolean } } | { ok: false; reason: string };

/** The goods under a live code that can be sold: what the parser needs, and what a page shows. */
export type SellableEntry = LineupEntry & { productName: string; variants: readonly (LineupVariant & Pick<VariantView, 'sku' | 'price' | 'sellableQty'>)[] };

/** Who is acting: a staff member (import, review) or the system (webhook processing, userId null). */
export interface Actor {
  tenantId: string;
  userId: string | null;
}

const IDENTITY_PLATFORM: Record<SocialPlatform, IdentityPlatform> = { FACEBOOK_PAGE: 'FACEBOOK_PAGE', TIKTOK_SHOP: 'TIKTOK', MANUAL: 'MANUAL' };
const accountOf = (c: Pick<CommentRow, 'platform' | 'authorPlatformId'>) => `${IDENTITY_PLATFORM[c.platform]} ${c.authorPlatformId}`;

/** What the rules or the AI make of a comment. `result` is stored with the comment, unless an order takes its line. */
type Reading =
  | { kind: 'NO_INTENT'; result: object }
  | { kind: 'REVIEW'; reasons: string[]; result: object | null }
  | { kind: 'ORDER'; line: { variantId: string; quantity: number }; via: 'parser' | 'ai'; extra?: Record<string, unknown>; result: object };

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
    private readonly ai: ProposeWithAi,
  ) {}

  async intake(tx: Tx, actor: Actor, c: Omit<NewComment, 'tenantId'>, editedAt: Date): Promise<{ outcome: IntakeOutcome; commentId: string; redacted?: true }> {
    const id = await this.live.insertComment(tx, { ...c, tenantId: actor.tenantId });
    if (id) return { outcome: 'new', commentId: id };
    const existing = await this.live.findComment(tx, c.platform, c.platformCommentId, true);
    if (!existing) throw new Error('comment conflict without an existing row');
    // Erased or past its period: the platform sending it again must not bring the text or the buyer back.
    if (await this.live.isRedacted(tx, existing.id)) return { outcome: 'duplicate', commentId: existing.id, redacted: true };
    if (existing.rawText === c.rawText) return { outcome: 'duplicate', commentId: existing.id };
    const ordered = existing.parseStatus === 'ORDERED';
    await this.live.applyEdit(tx, { tenantId: actor.tenantId, comment: existing, newText: c.rawText, editedAt, reparse: !ordered });
    if (ordered) {
      // 🔒 Never auto-modify an order because a comment changed: a person decides.
      await this.live.openReview(tx, { tenantId: actor.tenantId, kind: 'COMMENT_EDITED', commentId: existing.id, reasons: ['EDITED_AFTER_ORDER'] });
      return { outcome: 'edited_after_order', commentId: existing.id };
    }
    await this.live.closeOpenReviewsFor(tx, existing.id, 'COMMENT_PARSE', { status: 'DISMISSED', resolution: { reason: 'superseded_by_edit' }, resolvedBy: null });
    return { outcome: 'edited', commentId: existing.id };
  }

  async lineup(tx: Tx, livestreamId: string): Promise<SellableEntry[]> {
    const rows = await this.live.lineup(tx, livestreamId);
    const out: SellableEntry[] = [];
    for (const { liveCode, productId } of rows) {
      const p = await this.catalog.getProduct(tx, productId);
      if (!p || p.status !== 'active') continue;
      const variants = p.variants.filter((v) => v.status === 'active').map(({ id, attributes, sku, price, sellableQty }) => ({ variantId: id, attributes, sku, price, sellableQty }));
      out.push({ liveCode, productId, productName: p.name, variants });
    }
    return out;
  }

  /**
   * How every flow begins that may add orders to a livestream: it locks the livestream, then the payment policies (ADR-023 §2, in the
   * order of ADR-016 §3.4), and only then touches a customer, an order or the stock.
   */
  async lockLive(tx: Tx, livestreamId: string): Promise<LivestreamRow | undefined> {
    const live = await this.live.getLivestream(tx, livestreamId, true);
    if (live) await this.orders.lockPaymentPolicies(tx);
    return live;
  }

  /**
   * Locks the comments that a flow is about to store again or to process, those that wait included, in the order in which they are processed
   * (LO-3, ADR-023 §2). Whoever has a comment locked has its review items too: nobody locks one of them without it.
   */
  lockComments(tx: Tx, livestreamId: string, incoming: readonly Pick<NewComment, 'platform' | 'platformCommentId'>[]): Promise<void> {
    return this.live.lockComments(tx, livestreamId, incoming);
  }

  async resolveCustomer(tx: Tx, actor: Actor, c: CommentRow): Promise<string> {
    if (c.customerId) return c.customerId;
    const platform = IDENTITY_PLATFORM[c.platform];
    const [known] = await this.holdBuyers(tx, [c]);
    if (known) return known;
    const id = await this.customers.createFromPlatform(tx, { tenantId: actor.tenantId, displayName: c.authorName, platform, platformUserId: c.authorPlatformId, createdBy: actor.userId });
    if (!id) {
      // Another flow has just stored this buyer, perhaps for another livestream: it is the same person.
      const [theirs] = await this.holdBuyers(tx, [c]);
      if (!theirs) throw new Error('the platform account of the buyer is taken, but no customer has it');
      return theirs;
    }
    await this.audit.record(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'customer.created', entityType: 'customer', entityId: id, data: { source: 'live_comment', commentId: c.id, identities: [platform] } });
    return id;
  }

  /**
   * The customers who wrote these comments, as far as they exist, held so that an erasure waits. A flow with several comments
   * holds them all at once, before it writes an order (STEP_ERASURE_RACE_PLAN §2.2).
   */
  holdBuyers(tx: Tx, comments: readonly Pick<CommentRow, 'platform' | 'authorPlatformId'>[]): Promise<string[]> {
    return this.customers.holdByIdentities(tx, comments.map((c) => ({ platform: IDENTITY_PLATFORM[c.platform], platformUserId: c.authorPlatformId })));
  }

  /**
   * Puts one order line for a comment into the newest order of the customer in this livestream that takes it; their first order is made when
   * there is none. A refusal has written nothing.
   */
  async orderLine(tx: Tx, actor: Actor, live: LivestreamRow, c: CommentRow, line: { variantId: string; quantity: number }, via: 'parser' | 'review' | 'ai' | 'ai-review', extra: Record<string, unknown> = {}): Promise<LineResult> {
    // Checked before anything is written, so a refusal never leaves an empty draft or an aborted transaction.
    if (!(await this.isSellable(tx, line.variantId))) return { ok: false, reason: 'VARIANT_NOT_SELLABLE' };
    const customerId = await this.resolveCustomer(tx, actor, c);
    const theirs = await this.orders.lockOrdersOfBuyer(tx, live.id, customerId);
    const isNew = theirs.length === 0;
    const order = await this.takerOf(tx, isNew ? [await this.orders.ensureLiveDraft(tx, actor, customerId, live.id)] : theirs, via === 'review' || via === 'ai-review');
    if (typeof order === 'string') return { ok: false, reason: order };
    // Only drafts get stock back by themselves: in a confirmed order a line that waits for stock would take the approval away and stay.
    const item = await this.putLine(tx, actor, order, { ...line, sourceCommentId: c.id }, order.status === 'DRAFT');
    if (!item) return { ok: false, reason: 'INSUFFICIENT_STOCK' };
    await this.live.setParse(tx, c.id, { status: 'ORDERED', result: { parser: PARSER_VERSION, via, ...line, ...extra }, customerId, orderItemId: item.id });
    await this.audit.record(tx, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: 'order.item_added',
      entityType: 'order',
      entityId: order.id,
      data: { itemId: item.id, variantId: line.variantId, quantity: line.quantity, status: item.status, commentId: c.id, via, parser: PARSER_VERSION, ...(via === 'ai' ? { actor: 'system:ai' } : {}), ...extra },
    });
    return { ok: true, item, order: { id: order.id, isNew } };
  }

  /**
   * A person puts the goods of a review item into one more order of the customer, because none of those that they have in this livestream takes
   * them (ADR-016 §3.3, T-11). Those stay as they are. After a refusal the caller ends the transaction. An edited comment has its line
   * already, so its goods on top name no comment; the record of the order leads to it.
   */
  async laterOrderLine(tx: Tx, actor: Actor & { userId: string }, live: LivestreamRow, c: CommentRow, reviewItemId: string, line: { variantId: string; quantity: number }): Promise<LineResult> {
    if (!(await this.isSellable(tx, line.variantId))) return { ok: false, reason: 'VARIANT_NOT_SELLABLE' };
    if (c.customerId) await holdCustomer(this.customers, tx, c.customerId);
    const customerId = c.customerId ?? (await this.holdBuyers(tx, [c]))[0];
    const theirs = customerId ? await this.orders.lockOrdersOfBuyer(tx, live.id, customerId) : [];
    const first = theirs.at(-1);
    if (!first || typeof (await this.takerOf(tx, theirs, true)) !== 'string') return { ok: false, reason: 'ORDER_TAKES_GOODS' };
    const { order, original, no } = await this.orders.openLater(tx, actor, { first, livestreamId: live.id, reviewItemId });
    const edited = c.parseStatus === 'ORDERED';
    const item = await this.putLine(tx, actor, order, { ...line, sourceCommentId: edited ? null : c.id }, false);
    if (!item) return { ok: false, reason: 'INSUFFICIENT_STOCK' };
    if (!edited) await this.live.setParse(tx, c.id, { status: 'ORDERED', result: { parser: PARSER_VERSION, via: 'review', ...line, newOrder: true }, customerId, orderItemId: item.id });
    await this.audit.record(tx, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: 'order.opened_later',
      entityType: 'order',
      entityId: order.id,
      data: { no, originalOrderId: original.id, originalContentVersion: original.contentVersion, originalWas: original.was, livestreamId: live.id, reviewItemId, commentId: c.id, itemId: item.id, ...line },
    });
    return { ok: true, item, order: { id: order.id, isNew: true } };
  }

  /**
   * The orders that the buyer of this comment has in its livestream, the newest first, and why each takes no goods from a person, or null.
   * The goods go into the first one without a refusal. For showing only: it holds nobody and locks nothing, and the decision looks again.
   */
  async ordersOfAuthor(tx: Tx, c: CommentRow): Promise<{ order: OrderRow; refusal: string | null }[]> {
    const customerId = c.customerId ?? (await this.customers.findByIdentity(tx, { platform: IDENTITY_PLATFORM[c.platform], platformUserId: c.authorPlatformId }));
    if (!customerId) return [];
    const theirs: { order: OrderRow; refusal: string | null }[] = [];
    for (const order of await this.orders.ordersOfBuyer(tx, c.livestreamId, customerId)) theirs.push({ order, refusal: await this.lineRefusal(tx, order, true) });
    return theirs;
  }

  private async isSellable(tx: Tx, variantId: string): Promise<boolean> {
    const variant = await this.catalog.getVariant(tx, variantId);
    const product = variant ? await this.catalog.getProduct(tx, variant.productId) : undefined;
    return variant?.status === 'active' && product?.status === 'active';
  }

  /** Adds the line to this locked order, and says that the order changed. Undefined when the stock is short and the line is not to wait for it. */
  private async putLine(tx: Tx, actor: Actor, order: OrderRow, line: { variantId: string; quantity: number; sourceCommentId: string | null }, waitlist: boolean): Promise<{ id: string; status: string } | undefined> {
    const item = await this.orders.addItem(tx, actor, order.id, { ...line, lineDiscount: Money.zero() }, waitlist);
    if (!item) return undefined;
    await this.orders.bumpVersion(tx, order);
    await this.orders.refresh(tx, actor, order.id);
    await this.outbox.enqueue(tx, actor.tenantId, 'order.changed', { orderId: order.id, version: order.version + 1 });
    return item;
  }

  /** The first of these orders, the newest first, that takes a line; or why none does: the answer of the newest one that is not cancelled. */
  private async takerOf(tx: Tx, orders: readonly OrderRow[], seenByPerson: boolean): Promise<OrderRow | string> {
    let why: string | null = null;
    for (const order of orders) {
      const refused = await this.lineRefusal(tx, order, seenByPerson);
      if (!refused) return order;
      if (order.status !== 'CANCELLED') why ??= refused;
    }
    return why ?? 'ORDER_NOT_DRAFT';
  }

  /**
   * Why a line from a comment cannot go into this locked order, or null. None goes in when there is or may be a parcel, or will be in a moment
   * (ADR-016 §3.3 points 4 and 7): the goods need a new order. A line that a person has looked at also goes into a confirmed order, as staff
   * can add one by hand (RVW-02). The export version then goes STALE and waits for a new approval.
   */
  private async lineRefusal(tx: Tx, order: OrderRow, seenByPerson: boolean): Promise<string | null> {
    if (order.status === 'CANCELLED') return 'ORDER_NOT_DRAFT';
    if (await this.orders.mayHaveParcel(tx, order.id)) return 'REVIEW_AFTER_SUBMISSION';
    return order.status === 'DRAFT' || seenByPerson ? null : 'ORDER_NOT_DRAFT';
  }

  /**
   * Processes every PENDING comment of a livestream, oldest platform time first. Serialized per livestream. It reads them all before it writes
   * anything. Then it is known what they need, and all of that is locked before the first line: new customers by their account, the orders that
   * the buyers have (X-2), and the stock (LO-3, ADR-023 §2). A consolidation goes on to every order of the livestream, so it gets them all
   * locked, and the stock of their goods too.
   */
  async processPending(tx: Tx, actor: Actor, livestreamId: string, lockAllOrders = false): Promise<{ ordered: number; review: number; noIntent: number }> {
    const live = await this.lockLive(tx, livestreamId);
    if (!live) throw new Error(`livestream ${livestreamId} not found`);
    const pending = await this.live.pendingComments(tx, livestreamId);
    const buyers = await this.holdBuyers(tx, pending);
    const lineup = pending.length > 0 ? await this.lineup(tx, livestreamId) : [];
    const readings: { c: CommentRow; r: Reading }[] = [];
    for (const c of pending) readings.push({ c, r: await this.read(tx, actor, live, c, lineup) });

    const lines = readings.flatMap(({ c, r }) => (r.kind === 'ORDER' ? [{ c, variantId: r.line.variantId }] : []));
    const customers = await this.customersOf(tx, actor, lines.map((l) => l.c));
    await this.orders.lockLiveOrders(tx, livestreamId, lockAllOrders ? undefined : [...buyers, ...customers.values()]);
    const inOrders = lockAllOrders ? await this.live.liveOrderItems(tx, livestreamId) : [];
    await this.orders.lockStock(tx, [...lines, ...inOrders].map((l) => l.variantId));

    const stats = { ordered: 0, review: 0, noIntent: 0 };
    for (const { c, r } of readings) {
      if (r.kind === 'NO_INTENT') {
        await this.live.setParse(tx, c.id, { status: 'NO_INTENT', result: r.result });
        stats.noIntent++;
      } else if (r.kind === 'REVIEW') {
        await this.toReview(tx, actor, c, r.reasons, r.result);
        stats.review++;
      } else {
        const done = await this.orderLine(tx, actor, live, { ...c, customerId: customers.get(accountOf(c)) ?? null }, r.line, r.via, r.extra);
        if (done.ok) stats.ordered++;
        else {
          await this.toReview(tx, actor, c, [done.reason], r.via === 'ai' ? { ...r.result, reasons: [done.reason] } : r.result);
          stats.review++;
        }
      }
    }
    return stats;
  }

  /**
   * The customers of these comments by account, made where there is none yet. Always in the order of the accounts, so that two livestreams
   * that get the same new buyers at the same moment do not wait for each other.
   */
  private async customersOf(tx: Tx, actor: Actor, comments: readonly CommentRow[]): Promise<Map<string, string>> {
    const byAccount = Map.groupBy(comments, accountOf);
    const customers = new Map<string, string>();
    for (const account of [...byAccount.keys()].sort()) customers.set(account, await this.resolveCustomer(tx, actor, byAccount.get(account)![0]!));
    return customers;
  }

  /** Reads a comment by the rules, and asks the AI for a proposal when they are unsure (9.2). */
  private async read(tx: Tx, actor: Actor, live: LivestreamRow, c: CommentRow, lineup: readonly LineupEntry[]): Promise<Reading> {
    // Received while LIVE (even if processed after the end, e.g. at consolidation) → valid.
    const inTime = live.status === 'LIVE' || (live.status === 'ENDED' && live.endedAt !== null && c.receivedAt.getTime() <= live.endedAt.getTime());
    if (!inTime) return { kind: 'REVIEW', reasons: ['LIVESTREAM_NOT_LIVE'], result: null };
    const r = parseComment(c.rawText, lineup);
    if (r.kind === 'REVIEW') return this.askAi(tx, actor, c, r, lineup);
    const result = { parser: PARSER_VERSION, ...r };
    return r.kind === 'ORDER' ? { kind: 'ORDER', line: { variantId: r.variantId, quantity: r.quantity }, via: 'parser', result } : { kind: 'NO_INTENT', result };
  }

  /**
   * AI assistance for a comment the rules could not settle (ADR-009, FR-AI-1). The AI proposes an intent
   * (code, quantity, variant words); the proposal is turned back into text and resolved by the same rule
   * parser against the lineup, so prices, variants and stock come from the catalogue, never from the AI.
   * Payments are out of reach: a comment saying "đã chuyển khoản" can at most become an order line (AI-01).
   */
  private async askAi(tx: Tx, actor: Actor, c: CommentRow, rules: Extract<ParseResult, { kind: 'REVIEW' }>, lineup: readonly LineupEntry[]): Promise<Reading> {
    const base = { parser: PARSER_VERSION, ...rules };
    const review = (ai: object, ...more: string[]): Reading => ({ kind: 'REVIEW', reasons: [...rules.reasons, ...more], result: { ...base, reasons: [...rules.reasons, ...more], ai } });
    const p = await this.ai.extractOrderIntent(tx, actor, { comment: c.rawText, knownNames: [c.authorName], subject: { type: 'live_comment', id: c.id } });
    if (p.outcome === 'INVALID_OUTPUT') return review({ outcome: p.outcome, requestId: p.requestId, reviewId: p.reviewId }, 'AI_INVALID_OUTPUT');
    if (p.outcome === 'REVIEW') return review({ outcome: p.outcome, requestId: p.requestId, reviewId: p.reviewId, proposal: p.output, confidence: p.confidence }, 'AI_LOW_CONFIDENCE');
    if (p.outcome !== 'AUTO_ACCEPTED') return review({ outcome: p.outcome, requestId: p.requestId });
    const ai = { outcome: p.outcome, requestId: p.requestId, confidence: p.confidence };
    if (!p.output.isOrder) return { kind: 'NO_INTENT', result: { ...base, ai } };
    const proposed = { ...ai, proposal: p.output };
    const resolved = this.resolveIntent(p.output, lineup);
    if (resolved.kind !== 'ORDER') return review(proposed, 'AI_PROPOSAL_UNRESOLVED');
    return {
      kind: 'ORDER',
      line: { variantId: resolved.variantId, quantity: resolved.quantity },
      via: 'ai',
      extra: { aiRequestId: p.requestId, aiConfidence: p.confidence },
      result: { ...base, ai: proposed },
    };
  }

  /** An AI intent → the same rule parser, on a canonical text built from the intent only. */
  resolveIntent(intent: { liveCode: string | null; quantity: number; variantHint: string | null }, lineup: readonly LineupEntry[]): ParseResult {
    if (!intent.liveCode) return { kind: 'NO_INTENT', phone: null };
    return parseComment(`${intent.liveCode} ${intent.variantHint ?? ''} x${intent.quantity}`.trim(), lineup);
  }

  private async toReview(tx: Tx, actor: Actor, c: CommentRow, reasons: string[], result: unknown): Promise<void> {
    await this.live.setParse(tx, c.id, { status: 'NEEDS_REVIEW', result });
    await this.live.openReview(tx, { tenantId: actor.tenantId, kind: 'COMMENT_PARSE', commentId: c.id, reasons });
  }
}
