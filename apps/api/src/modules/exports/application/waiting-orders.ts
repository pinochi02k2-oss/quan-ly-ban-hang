import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import { ConsolidateLivestream } from '../../live/application/consolidation';
import { ExportRepository, type Missing, type WaitingOrder } from './ports';

/** A livestream that has had a version and has none open, with orders that no version holds or that were left out. */
export interface WaitingLivestream {
  livestream: { id: string; title: string; endedAt: Date };
  /** The next version was asked for and will be there in a moment. */
  inTheMaking: boolean;
  /** Orders that could be sent. */
  ready: { count: number; orderIds: string[] };
  /** New orders that cannot, and what they lack. */
  unfinished: { count: number; orders: { id: string; missing: Missing[] }[] };
}

/** How many orders of a livestream are named. The counts are of all. */
const NAMED = 20;

function ofLivestream(rows: readonly WaitingOrder[]): WaitingLivestream {
  const { livestreamId: id, livestreamTitle: title, endedAt, inTheMaking } = rows[0]!;
  const ready = rows.filter((r) => r.missing.length === 0);
  const unfinished = rows.filter((r) => r.missing.length > 0);
  return {
    livestream: { id, title, endedAt },
    inTheMaking,
    ready: { count: ready.length, orderIds: ready.slice(0, NAMED).map((r) => r.orderId) },
    unfinished: { count: unfinished.length, orders: unfinished.slice(0, NAMED).map((r) => ({ id: r.orderId, missing: r.missing })) },
  };
}

/** The orders that came after the sending and wait for a next version, by livestream (STEP_REVIEW_SCREEN_PLAN §3.1). */
@Injectable()
export class ListWaitingOrders {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
  ) {}

  execute(auth: AuthContext): Promise<WaitingLivestream[]> {
    return this.tx.inTenant(auth, async (t) => [...Map.groupBy(await this.repo.waitingOrders(t), (r) => r.livestreamId).values()].map(ofLivestream));
  }
}

/**
 * The next version of a livestream that has none open: a consolidation, but only when an order waits for it. The version follows
 * from its event in the worker. Until then a second call is refused, so two people who press at the same moment get one version.
 */
@Injectable()
export class MakeNextVersion {
  constructor(
    private readonly consolidate: ConsolidateLivestream,
    private readonly repo: ExportRepository,
  ) {}

  async execute(auth: AuthContext, livestreamId: string): Promise<{ runId: string }> {
    const run = await this.consolidate.execute({ tenantId: auth.tenantId, userId: auth.userId }, livestreamId, 'MANUAL', async (t) => {
      const waiting = await this.repo.waitingOrders(t, livestreamId);
      if (waiting[0]?.inTheMaking) throw conflict('VERSION_IN_THE_MAKING');
      if (!waiting.some((w) => w.missing.length === 0)) throw conflict('NO_ORDERS_WAITING');
    });
    return { runId: run.id };
  }
}
