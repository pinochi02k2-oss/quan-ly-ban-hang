import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AuthContext } from '../../../shared/domain/auth-context';
import type { Money } from '../../../shared/domain/money';
import { notFound } from '../../../shared/application/errors';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { OrderService, type OrderWarning } from '../../orders/application/order-service';
import { OrderRepository, type ItemRow, type OrderRow } from '../../orders/application/ports';
import { readCarefully, soundsCancelled, type CarefulReading } from '../domain/careful-reading';
import { suggest, type Suggestion } from '../domain/review-suggestion';
import { allowedVariants } from '../domain/review-variants';
import { orderIntent } from './apply-ai-review';
import { CommentProcessor, type SellableEntry } from './comment-processor';
import { LiveRepository, type CommentEdit, type CommentRow, type ReviewItemRow, type ReviewRow, type ReviewStatus } from './ports';

/** What became of an item: a person put goods into an order, accepted a proposal of the AI, or closed it; or its text was changed or erased first. */
export interface ReviewOutcome {
  how: 'GOODS' | 'AI_PROPOSAL' | 'CLOSED' | 'EDITED' | 'ERASED';
  /** The order that took the goods, and whether it was one more order of the buyer. */
  orderId: string | null;
  newOrder: boolean;
  note: string | null;
}

const resolution = z.object({ action: z.string(), reason: z.string(), orderId: z.string(), newOrder: z.boolean(), note: z.string().nullable() }).partial();
const ENDED_BY: Readonly<Record<string, ReviewOutcome['how']>> = { ai_review_accepted: 'AI_PROPOSAL', superseded_by_edit: 'EDITED', comment_redacted: 'ERASED' };

function outcomeOf(item: ReviewItemRow): ReviewOutcome | null {
  if (item.status === 'OPEN') return null;
  const r = resolution.parse(item.resolution);
  return { how: r.action === 'CREATE_ITEM' ? 'GOODS' : (ENDED_BY[r.reason ?? ''] ?? 'CLOSED'), orderId: r.orderId ?? null, newOrder: r.newOrder ?? false, note: r.note ?? null };
}

/** `cancels`, of an open item only: the buyer seems to want fewer goods, others or none, so somebody should look at the order before closing it. */
export type ReviewView = ReviewRow & { outcome: ReviewOutcome | null; cancels: boolean };

@Injectable()
export class ListReviewQueue {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
  ) {}

  execute(auth: AuthContext, p: { status: ReviewStatus; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<ReviewView>> {
    return this.tx.inTenant(auth, async (t) => {
      const { items, next } = await this.live.reviewPage(t, p.status, p.after, p.limit);
      return { items: items.map((i) => ({ ...i, outcome: outcomeOf(i), cancels: i.status === 'OPEN' && soundsCancelled(i.comment.rawText) })), next };
    });
  }
}

/**
 * Where goods of this comment would go now. INTO: the order that takes them. FIRST: the first order of the buyer, made for them. NEW_ORDER:
 * one more order, with a reason. BY_HAND: the comment became a line before the buyer changed it, so a person changes the order of that line,
 * or, when a carrier has that one, puts what is still missing into the order that takes goods.
 */
export interface WayNow {
  way: 'INTO' | 'FIRST' | 'NEW_ORDER' | 'BY_HAND';
  orderId: string | null;
  /** With a short stock the line waits in the order; otherwise it is refused. */
  waitsForStock: boolean;
}

export interface BuyerOrder {
  id: string;
  /** 1 is the first order of the buyer in this livestream. */
  no: number;
  status: OrderRow['status'];
  version: number;
  createdAt: Date;
  /** Why it takes no more goods, or null. */
  refusal: string | null;
  warnings: OrderWarning[];
  blocksSubmission: boolean;
  lines: (Pick<ItemRow, 'id' | 'variantId' | 'sku' | 'productName' | 'quantity' | 'status'> & { ofThisComment: boolean })[];
}

export interface GoodsChoice {
  variantId: string;
  liveCodes: string[];
  productName: string;
  sku: string;
  attributes: Readonly<Record<string, string>>;
  price: Money;
  stock: number;
  /** Whether a decision about this comment may take it. Staff can add any of them to an order by hand. */
  allowed: boolean;
}

export interface ReviewPage extends Omit<ReviewItemRow, 'commentId' | 'resolution'> {
  outcome: ReviewOutcome | null;
  comment: Pick<CommentRow, 'id' | 'platform' | 'authorName' | 'rawText' | 'orderKey' | 'editSeq' | 'isSimulated'> & { edits: CommentEdit[]; erased: boolean };
  livestream: ReviewRow['livestream'];
  /** How LSC reads the text of today. */
  reading: Pick<CarefulReading, 'liveCodes' | 'cancels' | 'asks'>;
  /** What the form is filled in with. Null for nothing. */
  suggestion: Suggestion | null;
  /** Null when no goods can come from this item any more. */
  now: WayNow | null;
  /** The newest first. */
  orders: BuyerOrder[];
  /** The goods of the livestream that can be sold. */
  goods: GoodsChoice[];
}

const storedProposal = z.object({ ai: z.object({ proposal: orderIntent }) });

/**
 * One item with everything that a person needs to decide about it (STEP_REVIEW_SCREEN_PLAN §3.1). It asks the questions that `resolve` asks,
 * but holds and locks nothing: the decision looks again.
 */
@Injectable()
export class ReadReviewItem {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
    private readonly processor: CommentProcessor,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
  ) {}

  execute(auth: AuthContext, id: string): Promise<ReviewPage> {
    return this.tx.inTenant(auth, async (t) => {
      const item = await this.live.getReview(t, id);
      const comment = item && (await this.live.getComment(t, item.commentId));
      const live = comment && (await this.live.getLivestream(t, comment.livestreamId));
      if (!item || !comment || !live) throw notFound();
      const erased = await this.live.isRedacted(t, comment.id);
      const theirs = erased ? [] : await this.processor.ordersOfAuthor(t, comment);
      const lineup = erased ? [] : await this.processor.lineup(t, live.id);
      const { liveCodes, cancels, asks } = readCarefully(erased ? '' : comment.rawText, lineup);
      const orders = await this.shown(t, theirs, comment);
      const candidates = allowedVariants(comment.parseResult);
      const allowed = (variantId: string) => candidates.by === 'LINEUP' || candidates.variantIds.includes(variantId);
      const { commentId: _commentId, resolution: _resolution, ...rest } = item;
      return {
        ...rest,
        outcome: outcomeOf(item),
        comment: {
          id: comment.id,
          platform: comment.platform,
          authorName: comment.authorName,
          rawText: comment.rawText,
          orderKey: comment.orderKey,
          editSeq: comment.editSeq,
          isSimulated: comment.isSimulated,
          edits: await this.live.editsOf(t, comment.id),
          erased,
        },
        livestream: { id: live.id, title: live.title, status: live.status },
        reading: { liveCodes, cancels, asks },
        suggestion: item.status === 'OPEN' && item.kind === 'COMMENT_PARSE' ? suggest(comment.rawText, lineup, storedProposal.safeParse(comment.parseResult).data?.ai.proposal ?? null, allowed) : null,
        now: item.status === 'OPEN' ? wayNow(item, orders) : null,
        orders,
        goods: goodsOf(lineup, allowed),
      };
    });
  }

  private async shown(t: Tx, theirs: readonly { order: OrderRow; refusal: string | null }[], comment: CommentRow): Promise<BuyerOrder[]> {
    const first = theirs.at(-1);
    if (!first) return [];
    const rows = theirs.map((o) => o.order);
    const summaries = await this.service.summaries(t, rows);
    const lines = Map.groupBy(await this.orders.itemsFor(t, rows.map((o) => o.id)), (i) => i.orderId);
    const numbers = new Map((await this.orders.laterOrders(t, first.order.id)).map((l) => [l.orderId, l.no]));
    return theirs.map(({ order, refusal }, n) => {
      const { warnings, financial } = summaries[n]!;
      return {
        id: order.id,
        no: numbers.get(order.id) ?? 1,
        status: order.status,
        version: order.version,
        createdAt: order.createdAt,
        refusal,
        warnings,
        blocksSubmission: financial.blocksSubmission,
        lines: (lines.get(order.id) ?? []).map(({ id, variantId, sku, productName, quantity, status }) => ({ id, variantId, sku, productName, quantity, status, ofThisComment: id === comment.orderItemId })),
      };
    });
  }
}

/** What `resolve` would do with goods for this open item, and where a person changes the goods of an edited comment. `orders`: the newest first. */
function wayNow({ kind }: ReviewItemRow, orders: readonly BuyerOrder[]): WayNow {
  const takers = orders.filter((o) => o.refusal === null);
  const [newest] = takers;
  if (!newest) return orders.length === 0 ? { way: 'FIRST', orderId: null, waitsForStock: true } : { way: 'NEW_ORDER', orderId: null, waitsForStock: false };
  if (kind === 'COMMENT_PARSE') return { way: 'INTO', orderId: newest.id, waitsForStock: newest.status === 'DRAFT' };
  const its = takers.find((o) => o.lines.some((l) => l.ofThisComment));
  return { way: 'BY_HAND', orderId: (its ?? newest).id, waitsForStock: true };
}

/** Each of the goods once, also when it has several live codes. */
function goodsOf(lineup: readonly SellableEntry[], allowed: (variantId: string) => boolean): GoodsChoice[] {
  const goods = new Map<string, GoodsChoice>();
  for (const { liveCode, productName, variants } of lineup) {
    for (const { variantId, sku, attributes, price, sellableQty } of variants) {
      const known = goods.get(variantId);
      if (known) known.liveCodes.push(liveCode);
      else goods.set(variantId, { variantId, liveCodes: [liveCode], productName, sku, attributes, price, stock: sellableQty, allowed: allowed(variantId) });
    }
  }
  return [...goods.values()];
}
