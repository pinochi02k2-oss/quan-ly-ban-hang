import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { BillingRepository, type PlanView, type UsageMetric } from '../application/billing';

const planRow = z.object({
  subscriptionId: z.string(),
  startedAt: z.date(),
  code: z.string(),
  name: z.string(),
  ordersPerMonth: z.number().nullable(),
  staffSeats: z.number().nullable(),
  channels: z.number().nullable(),
  priceVnd: z.string().nullable(),
});

@Injectable()
export class PgBillingRepository extends BillingRepository {
  async activePlan(tx: Tx): Promise<{ subscriptionId: string; startedAt: Date; plan: PlanView } | undefined> {
    const r = await queryOne(
      tx,
      planRow,
      `SELECT s.id AS "subscriptionId", s.started_at AS "startedAt", p.code, p.name, p.orders_per_month AS "ordersPerMonth", p.staff_seats AS "staffSeats",
              p.channels, p.price_vnd::text AS "priceVnd"
         FROM tenant_subscriptions s JOIN subscription_plans p ON p.id = s.plan_id WHERE s.status = 'ACTIVE'`,
    );
    if (!r) return undefined;
    const { subscriptionId, startedAt, ...plan } = r;
    return { subscriptionId, startedAt, plan };
  }

  async monthStart(tx: Tx): Promise<Date> {
    const r = await queryOne(tx, z.object({ d: z.date() }), "SELECT (date_trunc('month', now() AT TIME ZONE 'Asia/Ho_Chi_Minh') AT TIME ZONE 'Asia/Ho_Chi_Minh') AS d");
    if (!r) throw new Error('month start query returned nothing');
    return r.d;
  }

  async usageSince(tx: Tx, from: Date): Promise<Partial<Record<UsageMetric, number>>> {
    const rows = await queryMany(
      tx,
      z.object({ metric: z.enum(['ORDER_CREATED', 'MESSAGE_SENT', 'AI_REQUEST']), n: z.number() }),
      'SELECT metric, sum(quantity)::int AS n FROM usage_records WHERE occurred_at >= $1 GROUP BY metric',
      [from],
    );
    return Object.fromEntries(rows.map((r) => [r.metric, r.n]));
  }

  async seatsInUse(tx: Tx): Promise<number> {
    return (await queryOne(tx, z.object({ n: z.number() }), "SELECT count(*)::int AS n FROM tenant_members WHERE status = 'active'"))?.n ?? 0;
  }

  async channelsInUse(tx: Tx): Promise<number> {
    return (await queryOne(tx, z.object({ n: z.number() }), "SELECT count(*)::int AS n FROM social_accounts WHERE status = 'active'"))?.n ?? 0;
  }
}
