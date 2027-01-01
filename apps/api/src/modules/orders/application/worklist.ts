import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { invalid } from '../../../shared/application/errors';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { CustomerPii } from '../../customers/application/use-cases';
import { OrderService, type OrderSummaryView } from './order-service';
import { OrderRepository, type ItemStatus } from './ports';

export interface WorklistLine {
  productName: string;
  sku: string;
  /** The codes under which the livestream showed the product. */
  liveCodes: string[];
  quantity: number;
  status: ItemStatus;
}

/** An order as staff look for it: with the name of the buyer and the goods, but without phone and address. */
export interface WorklistItem extends OrderSummaryView {
  buyer: { name: string; platforms: string[] };
  livestream: { id: string; title: string } | null;
  lines: WorklistLine[];
}

export interface WorklistInput {
  missing?: 'ADDRESS';
  /** A phone number in any spelling, or words of a name. */
  buyer?: string;
  customerId?: string;
  /** What comes after this order in the list, or after this position. */
  after?: { orderId: string } | KeysetPosition;
  limit: number;
}

/** The orders with the names of their buyers, the newest first: to find an order for a caller, and to work through those without an address. */
@Injectable()
export class ReadOrderWorklist {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly pii: CustomerPii,
  ) {}

  execute(auth: AuthContext, p: WorklistInput): Promise<KeysetPage<WorklistItem>> {
    return this.tx.inTenant(auth, async (t) => {
      const { items: rows, next } = await this.orders.worklist(t, {
        withoutAddress: p.missing === 'ADDRESS',
        buyer: p.buyer === undefined ? null : this.pii.buyerSearch(auth.tenantId, p.buyer),
        customerId: p.customerId ?? null,
        after: await this.position(t, p.after),
        limit: p.limit,
      });
      const ids = rows.map((r) => r.order.id);
      const summaries = await this.service.summaries(t, rows.map((r) => r.order));
      const codes = await this.orders.liveCodesOf(t, ids);
      const lines = Map.groupBy((await this.orders.itemsFor(t, ids)).filter((i) => i.status !== 'REMOVED'), (i) => i.orderId);
      return {
        next,
        items: rows.map(({ order, buyer, livestreamTitle }, n) => ({
          ...summaries[n]!,
          buyer,
          livestream: order.livestreamId && livestreamTitle ? { id: order.livestreamId, title: livestreamTitle } : null,
          lines: (lines.get(order.id) ?? []).map(({ id, productName, sku, quantity, status }) => ({ productName, sku, liveCodes: codes.get(id) ?? [], quantity, status })),
        })),
      };
    });
  }

  private async position(t: Tx, after: WorklistInput['after']): Promise<KeysetPosition | null> {
    if (!after || 'at' in after) return after ?? null;
    const at = await this.orders.positionOf(t, after.orderId);
    if (!at) throw invalid('UNKNOWN_ORDER', { orderId: after.orderId });
    return at;
  }
}
