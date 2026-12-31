import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { notFound } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import { OrderRepository } from '../../orders/application/ports';
import { LiveRepository, type SellableGoods } from './ports';

/** How many goods one answer names. */
const NAMED = 50;

/** The goods that somebody can add to an order: those of its livestream, or what a search finds in the whole shop. */
@Injectable()
export class ListGoodsForOrder {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
    private readonly orders: OrderRepository,
  ) {}

  execute(auth: AuthContext, orderId: string, q: string | null): Promise<{ items: SellableGoods[]; more: boolean }> {
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.orders.getOrder(t, orderId);
      if (!o) throw notFound();
      const found = await this.live.sellableGoods(t, { livestreamId: o.livestreamId, words: q?.split(/\s+/) ?? null, limit: NAMED + 1 });
      return { items: found.slice(0, NAMED), more: found.length > NAMED };
    });
  }
}
