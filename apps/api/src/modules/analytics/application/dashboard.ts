import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { invalid } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { GetCustomerRisk } from '../../risk/application/risk';

/** Counts by a status-like key. Keys with no rows are absent. */
export type Counts = Record<string, number>;

export interface DashboardFigures {
  live: { sessionsByStatus: Counts; comments: number; commentsByParseStatus: Counts };
  orders: {
    byStatus: Counts;
    /** Orders not cancelled (draft live orders are exported and shipped too), by the calculator's stored payment status. */
    byPaymentStatus: Counts;
    fullyPaid: number;
    /** Sums of the calculator's stored outputs for orders not cancelled, as decimal strings (whole đồng). */
    codTotal: string;
    outstandingTotal: string;
    addressMissing: number;
  };
  exports: { versionsByStatus: Counts; awaitingApproval: number };
  shipping: {
    carrierResultsByStatus: Counts;
    shipmentsByStatus: Counts;
    /** COD the carriers accepted for shipments delivered in the period. */
    deliveredCod: string;
    openExceptionsByKind: Counts;
    remittances: { files: number; collected: string; fees: string; net: string };
  };
  followUps: Counts;
  ai: { openReviews: number };
  messages: Counts;
  /** Customers with at least two negative risk events in the period, worst first (scored by GetCustomerRisk). */
  riskCandidates: { id: string; displayName: string }[];
}

export abstract class DashboardRepository {
  abstract figures(tx: Tx, p: { from: Date; to: Date }): Promise<DashboardFigures>;
}

export type DashboardView = Omit<DashboardFigures, 'riskCandidates'> & {
  period: { from: Date; to: Date };
  riskWatch: { customerId: string; displayName: string; level: string; score: number; suggestions: string[] }[];
};

const DAY = 86_400_000;

/**
 * The shop dashboard (FR-ANA-1). Counts and sums come straight from the source tables of the current shop
 * (RLS) — money from the calculator's stored outputs, never recomputed — and a test reconciles each figure
 * with those tables. Reading it is audited (FR-AUD-1).
 */
@Injectable()
export class GetDashboard {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: DashboardRepository,
    private readonly risk: GetCustomerRisk,
    private readonly audit: AuditLog,
  ) {}

  async execute(auth: AuthContext, p: { from: Date | null; to: Date | null }, now = new Date()): Promise<DashboardView> {
    const to = p.to ?? now;
    const from = p.from ?? new Date(to.getTime() - 30 * DAY);
    if (from > to) throw invalid('PERIOD_INVALID');
    if (to.getTime() - from.getTime() > 366 * DAY) throw invalid('PERIOD_TOO_LONG');
    const { riskCandidates, ...figures } = await this.tx.inTenant(auth, async (t) => {
      const f = await this.repo.figures(t, { from, to });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'analytics.dashboard_read',
        entityType: 'tenant',
        entityId: auth.tenantId,
        data: { from: from.toISOString(), to: to.toISOString() },
      });
      return f;
    });
    const riskWatch: DashboardView['riskWatch'] = [];
    for (const c of riskCandidates) {
      const r = await this.risk.execute(auth, c.id, now);
      if (r.level !== 'LOW') riskWatch.push({ customerId: c.id, displayName: c.displayName, level: r.level, score: r.score, suggestions: r.suggestions });
    }
    riskWatch.sort((a, b) => b.score - a.score);
    return { period: { from, to }, ...figures, riskWatch };
  }
}
