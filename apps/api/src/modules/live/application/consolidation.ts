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
  /** Promotions that could not take stock any more. 0 since LO-3: nobody else gets at the goods of the livestream while it runs. */
  shortfalls: number;
  ordersChanged: number;
}

/**
 * Post-livestream consolidation (EXCEL_EXPORT_SPECIFICATION §2, AUTOMATION_WORKFLOWS §3).
 * Runs under the livestream row lock, so comment processing still in flight finishes first, and locks every order of the
 * livestream before it reads one (X-2, ADR-016 §3.1), and then the stock of their goods (LO-3, ADR-023 §2). So a change by staff either
 * counts or waits. Steps:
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

  /** `assertWanted` may refuse the run. It is asked while the livestream is locked, so of two calls at the same moment the second one sees the run of the first. */
  execute(actor: Actor, livestreamId: string, trigger: 'LIVESTREAM_ENDED' | 'MANUAL', assertWanted?: (t: Tx) => Promise<void>): Promise<ConsolidationRunRow> {
    return this.tx.inTenant({ tenantId: actor.tenantId, userId: actor.userId }, async (t) => {
      const live = await this.processor.lockLive(t, livestreamId);
      if (!live) throw notFound();
      if (live.status !== 'ENDED') throw conflict('LIVESTREAM_NOT_ENDED', { status: live.status });
      await assertWanted?.(t);
      const runId = await this.live.createRun(t, { tenantId: actor.tenantId, livestreamId, trigger, startedBy: actor.userId });
      if (!runId) {
        const existing = await this.live.autoRun(t, livestreamId);
        if (!existing) throw new Error('automatic consolidation run vanished');
        return existing;
      }
      // Locks every order of the livestream and the stock of its goods first: what the next steps read stays true until the commit.
      const comments = await this.processor.processPending(t, actor, livestreamId, true);
      const realloc = await this.reallocate(t, actor, livestreamId);
      const orders = await this.orders.livestreamOrders(t, livestreamId);
      await this.service.refreshAll(t, actor, orders.map((o) => o.id));
      const addresses = { VALID: 0, NEEDS_REVIEW: 0, INVALID: 0 };
      for (const log of await this.addresses.validateForRun(t, actor, runId, orders)) addresses[log.result]++;
      const stats = { comments, reallocation: realloc, orders: orders.length, addresses };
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
    const drafts = all.filter((i) => i.orderStatus === 'DRAFT');
    // An order that a carrier has keeps what it holds and gets nothing more (LCK-07).
    const locked = await this.orders.lockedOrders(t, [...new Set(drafts.map((i) => i.orderId))]);
    const byVariant = new Map<string, LiveOrderItem[]>();
    for (const i of drafts.filter((d) => !locked.has(d.orderId))) byVariant.set(i.variantId, [...(byVariant.get(i.variantId) ?? []), i]);

    const changes: { item: LiveOrderItem; want: 'ACTIVE' | 'WAITLISTED' }[] = [];
    for (const [variantId, draft] of byVariant) {
      const variant = await this.catalog.getVariant(t, variantId);
      if (!variant) continue;
      let pool = variant.sellableQty + draft.filter((i) => i.status === 'ACTIVE').reduce((n, i) => n + i.quantity, 0);
      for (const i of draft) {
        const want = pool >= i.quantity ? 'ACTIVE' : 'WAITLISTED';
        if (want === 'ACTIVE') pool -= i.quantity;
        if (want !== i.status) changes.push({ item: i, want });
      }
    }
    if (changes.length === 0) return stats;

    const orders = new Map((await this.orders.getOrders(t, [...new Set(changes.map((c) => c.item.orderId))])).map((o) => [o.id, o]));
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
      const order = orders.get(orderId);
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
