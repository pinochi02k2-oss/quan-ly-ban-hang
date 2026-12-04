import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';

export type UsageMetric = 'ORDER_CREATED' | 'MESSAGE_SENT' | 'AI_REQUEST';

export interface PlanView {
  code: string;
  name: string;
  /** NULL = no limit. */
  ordersPerMonth: number | null;
  staffSeats: number | null;
  channels: number | null;
  /** Whole đồng as a decimal string; NULL until the founder sets prices. Nothing is charged by the platform yet. */
  priceVnd: string | null;
}

export abstract class BillingRepository {
  abstract activePlan(tx: Tx): Promise<{ subscriptionId: string; startedAt: Date; plan: PlanView } | undefined>;
  /** The start of the current calendar month in Vietnam time (Asia/Ho_Chi_Minh). */
  abstract monthStart(tx: Tx): Promise<Date>;
  abstract usageSince(tx: Tx, from: Date): Promise<Partial<Record<UsageMetric, number>>>;
  abstract seatsInUse(tx: Tx): Promise<number>;
  abstract channelsInUse(tx: Tx): Promise<number>;
}

export type LimitName = 'ordersPerMonth' | 'staffSeats' | 'channels';

export interface UsageSummary {
  plan: PlanView | null;
  period: { from: Date };
  usage: { orders: number; messagesSent: number; aiRequests: number };
  seats: { inUse: number; limit: number | null };
  channels: { inUse: number; limit: number | null };
  /** Limits at or over their value. Orders per month is soft: orders are never refused, it is only reported. */
  atLimit: LimitName[];
  overLimit: LimitName[];
}

/** Reads the shop's plan and this month's metered usage (FR-BIL-1). Runs in the caller's tenant transaction. */
@Injectable()
export class UsageReader {
  constructor(private readonly repo: BillingRepository) {}

  async summary(t: Tx): Promise<UsageSummary> {
    const active = await this.repo.activePlan(t);
    const from = await this.repo.monthStart(t);
    const u = await this.repo.usageSince(t, from);
    const plan = active?.plan ?? null;
    const usage = { orders: u.ORDER_CREATED ?? 0, messagesSent: u.MESSAGE_SENT ?? 0, aiRequests: u.AI_REQUEST ?? 0 };
    const seats = { inUse: await this.repo.seatsInUse(t), limit: plan?.staffSeats ?? null };
    const channels = { inUse: await this.repo.channelsInUse(t), limit: plan?.channels ?? null };
    const checks: [LimitName, number, number | null][] = [
      ['ordersPerMonth', usage.orders, plan?.ordersPerMonth ?? null],
      ['staffSeats', seats.inUse, seats.limit],
      ['channels', channels.inUse, channels.limit],
    ];
    return {
      plan,
      period: { from },
      usage,
      seats,
      channels,
      atLimit: checks.filter(([, used, limit]) => limit !== null && used >= limit).map(([n]) => n),
      overLimit: checks.filter(([, used, limit]) => limit !== null && used > limit).map(([n]) => n),
    };
  }
}

/** Hard limits checked before adding (the database refuses it too). */
@Injectable()
export class PlanLimits {
  constructor(private readonly repo: BillingRepository) {}

  async assertCanAddChannel(t: Tx): Promise<void> {
    const limit = (await this.repo.activePlan(t))?.plan.channels ?? null;
    if (limit === null) return;
    const inUse = await this.repo.channelsInUse(t);
    if (inUse >= limit) throw conflict('PLAN_LIMIT_REACHED', { limit: 'channels', value: limit, inUse });
  }
}

@Injectable()
export class GetSubscription {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly usage: UsageReader,
  ) {}

  execute(auth: AuthContext): Promise<UsageSummary> {
    return this.tx.inTenant(auth, (t) => this.usage.summary(t));
  }
}
