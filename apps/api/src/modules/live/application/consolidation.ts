import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { CatalogRepository } from '../../catalog/application/ports';
import { OrderService } from '../../orders/application/order-service';
import { AddressValidator } from '../../orders/application/address-validation';
import { OrderRepository } from '../../orders/application/ports';
import { Outbox } from '../../outbox/application/outbox.port';
import { CommentProcessor, type Actor } from './comment-processor';
import { LiveRepository, type ConsolidationRunRow, type LiveOrderItem } from './ports';

export interface ReallocationStats {
  promoted: number;
  demoted: number;
  /** Promotions that could not take stock any more (sold elsewhere meanwhile). */
  shortfalls: number;
  ordersChanged: number;
}

/**
 * Post-livestream consolidation (EXCEL_EXPORT_SPECIFICATION §2, AUTOMATION_WORKFLOWS §3).
 * Runs under the livestream row lock, so comment processing still in flight finishes first. Steps:
 *  1. process PENDING comments received while LIVE;
 *  2. reallocate stock first come, first served by platform time among DRAFT orders (CONFIRMED
 *     orders keep what they hold): a comment that arrived late but was written earlier wins back
 *     the stock it is owed;
 *  3. recompute every order's payment summary (OrderFinancialCalculator);
 *  4. validate every delivery address against the active administrative dataset (7.2).
 * The automatic run (livestream.ended) happens once; staff can start further MANUAL runs.
 * Emits `consolidation.completed` for export-version generation (7.4).
 */
@Injectable()
export class ConsolidateLivestream {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
    private readonly processor: CommentProcessor,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly catalog: CatalogRepository,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
    private readonly addresses: AddressValidator,
  ) {}

  execute(actor: Actor, livestreamId: string, trigger: 'LIVESTREAM_ENDED' | 'MANUAL'): Promise<ConsolidationRunRow> {
    return this.tx.inTenant({ tenantId: actor.tenantId, userId: actor.userId }, async (t) => {
      const live = await this.live.getLivestream(t, livestreamId, true);
      if (!live) throw notFound();
      if (live.status !== 'ENDED') throw conflict('LIVESTREAM_NOT_ENDED', { status: live.status });
      const runId = await this.live.createRun(t, { tenantId: actor.tenantId, livestreamId, trigger, startedBy: actor.userId });
      if (!runId) {
        const existing = await this.live.autoRun(t, livestreamId);
        if (!existing) throw new Error('automatic consolidation run vanished');
        return existing;
      }
      const comments = await this.processor.processPending(t, actor, livestreamId);
      const realloc = await this.reallocate(t, actor, livestreamId);
      const orderIds = await this.live.liveOrderIds(t, livestreamId);
      const addresses = { VALID: 0, NEEDS_REVIEW: 0, INVALID: 0 };
      for (const id of orderIds) {
        await this.service.refresh(t, actor, id);
        addresses[(await this.addresses.validateOrder(t, actor, id, { runId })).result]++;
      }
      const stats = { comments, reallocation: realloc, orders: orderIds.length, addresses };
      await this.live.finishRun(t, runId, { status: 'COMPLETED', stats });
      await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'live.consolidated', entityType: 'livestream', entityId: livestreamId, data: { runId, trigger, ...stats } });
      await this.outbox.enqueue(t, actor.tenantId, 'consolidation.completed', { runId, livestreamId });
      const run = await this.live.getRun(t, runId);
      if (!run) throw notFound();
      return run;
    });
  }

  private async reallocate(t: Tx, actor: Actor, livestreamId: string): Promise<ReallocationStats> {
    const stats: ReallocationStats = { promoted: 0, demoted: 0, shortfalls: 0, ordersChanged: 0 };
    const all = await this.live.liveOrderItems(t, livestreamId); // already in first-come order
    const byVariant = new Map<string, LiveOrderItem[]>();
    for (const i of all) byVariant.set(i.variantId, [...(byVariant.get(i.variantId) ?? []), i]);

    // Decide first, then lock the orders involved (always order → variant, like every order edit).
    const changes: { item: LiveOrderItem; want: 'ACTIVE' | 'WAITLISTED' }[] = [];
    for (const [variantId, items] of byVariant) {
      const variant = await this.catalog.getVariant(t, variantId);
      if (!variant) continue;
      const draft = items.filter((i) => i.orderStatus === 'DRAFT');
      let pool = variant.sellableQty + draft.filter((i) => i.status === 'ACTIVE').reduce((n, i) => n + i.quantity, 0);
      for (const i of draft) {
        const want = pool >= i.quantity ? 'ACTIVE' : 'WAITLISTED';
        if (want === 'ACTIVE') pool -= i.quantity;
        if (want !== i.status) changes.push({ item: i, want });
      }
    }
    if (changes.length === 0) return stats;

    const orderIds = [...new Set(changes.map((c) => c.item.orderId))].sort();
    const locked = new Map<string, Awaited<ReturnType<OrderRepository['getOrder']>>>();
    for (const id of orderIds) locked.set(id, await this.orders.getOrder(t, id, true));
    // Demotions first, so the stock they free is there for the promotions.
    const ordered = [...changes.filter((c) => c.want === 'WAITLISTED'), ...changes.filter((c) => c.want === 'ACTIVE')];
    const perOrder = new Map<string, { promoted: string[]; demoted: string[] }>();
    for (const c of ordered) {
      const row = await this.orders.getItem(t, c.item.itemId);
      if (!row) continue;
      const ok = await this.service.setAllocation(t, actor, row, c.want);
      const entry = perOrder.get(c.item.orderId) ?? { promoted: [], demoted: [] };
      if (!ok) stats.shortfalls++;
      else if (c.want === 'ACTIVE') {
        stats.promoted++;
        entry.promoted.push(row.id);
      } else {
        stats.demoted++;
        entry.demoted.push(row.id);
      }
      perOrder.set(c.item.orderId, entry);
    }
    for (const [orderId, moved] of perOrder) {
      if (moved.promoted.length + moved.demoted.length === 0) continue;
      const order = locked.get(orderId);
      if (!order) continue;
      await this.service.bumpVersion(t, order);
      stats.ordersChanged++;
      await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'order.stock_reallocated', entityType: 'order', entityId: orderId, data: { livestreamId, ...moved } });
      await this.outbox.enqueue(t, actor.tenantId, 'order.changed', { orderId, version: order.version + 1 });
    }
    return stats;
  }
}

@Injectable()
export class ListConsolidationRuns {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly live: LiveRepository,
  ) {}

  execute(auth: AuthContext, livestreamId: string): Promise<ConsolidationRunRow[]> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.live.getLivestream(t, livestreamId))) throw notFound();
      return this.live.listRuns(t, livestreamId);
    });
  }
}
