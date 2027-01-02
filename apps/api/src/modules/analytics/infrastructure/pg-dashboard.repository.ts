import { notSecondaryShipment } from '../../../shared/infrastructure/db/secondary-shipment';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { DashboardRepository, type Counts, type DashboardFigures } from '../application/dashboard';

const countRow = z.object({ k: z.string(), n: z.number() });
const money = z.object({ v: z.string() });

/** Read-only aggregates over the shop's own tables (RLS scopes every query to the current tenant). */
@Injectable()
export class PgDashboardRepository extends DashboardRepository {
  async figures(tx: Tx, p: { from: Date; to: Date }): Promise<DashboardFigures> {
    const range = [p.from, p.to];
    const counts = async (sql: string, params: unknown[] = range): Promise<Counts> => Object.fromEntries((await queryMany(tx, countRow, sql, params)).map((r) => [r.k, r.n]));
    const one = async (sql: string, params: unknown[] = range): Promise<number> => (await queryOne(tx, z.object({ n: z.number() }), sql, params))?.n ?? 0;
    const sum = async (sql: string, params: unknown[] = range): Promise<string> => (await queryOne(tx, money, sql, params))?.v ?? '0';
    const inRange = (col: string) => `${col} >= $1 AND ${col} <= $2`;

    const remit = await queryOne(
      tx,
      z.object({ files: z.number(), collected: z.string(), fees: z.string(), net: z.string() }),
      `SELECT count(*)::int AS files, coalesce(sum(total_collected), 0)::text AS collected, coalesce(sum(total_fees), 0)::text AS fees, coalesce(sum(total_net), 0)::text AS net
         FROM cod_remittance_runs WHERE ${inRange('created_at')}`,
      range,
    );
    return {
      live: {
        sessionsByStatus: await counts(`SELECT status AS k, count(*)::int AS n FROM livestreams WHERE ${inRange('created_at')} GROUP BY status`),
        comments: await one(`SELECT count(*)::int AS n FROM live_comments WHERE ${inRange('received_at')}`),
        commentsByParseStatus: await counts(`SELECT parse_status AS k, count(*)::int AS n FROM live_comments WHERE ${inRange('received_at')} GROUP BY parse_status`),
      },
      orders: {
        byStatus: await counts(`SELECT status AS k, count(*)::int AS n FROM orders WHERE ${inRange('created_at')} GROUP BY status`),
        byPaymentStatus: await counts(
          `SELECT s.payment_status AS k, count(*)::int AS n FROM orders o JOIN order_payment_summaries s ON s.order_id = o.id
            WHERE o.status <> 'CANCELLED' AND ${inRange('o.created_at')} GROUP BY s.payment_status`,
        ),
        fullyPaid: await one(
          `SELECT count(*)::int AS n FROM orders o JOIN order_payment_summaries s ON s.order_id = o.id WHERE o.status <> 'CANCELLED' AND s.payment_status = 'FULLY_PAID' AND ${inRange('o.created_at')}`,
        ),
        codTotal: await sum(
          `SELECT coalesce(sum(s.final_cod), 0)::text AS v FROM orders o JOIN order_payment_summaries s ON s.order_id = o.id WHERE o.status <> 'CANCELLED' AND ${inRange('o.created_at')}`,
        ),
        outstandingTotal: await sum(
          `SELECT coalesce(sum(s.outstanding_merchandise), 0)::text AS v FROM orders o JOIN order_payment_summaries s ON s.order_id = o.id WHERE o.status <> 'CANCELLED' AND ${inRange('o.created_at')}`,
        ),
        addressMissing: await one(`SELECT count(*)::int AS n FROM orders WHERE status <> 'CANCELLED' AND ship_address_enc IS NULL AND ${inRange('created_at')}`),
      },
      exports: {
        versionsByStatus: await counts(`SELECT status AS k, count(*)::int AS n FROM order_export_versions WHERE ${inRange('generated_at')} GROUP BY status`),
        awaitingApproval: await one("SELECT count(*)::int AS n FROM order_export_versions WHERE status = 'PENDING_APPROVAL'", []),
      },
      shipping: {
        carrierResultsByStatus: await counts(`SELECT status AS k, count(*)::int AS n FROM carrier_batch_results WHERE ${inRange('created_at')} GROUP BY status`),
        shipmentsByStatus: await counts(`SELECT status AS k, count(*)::int AS n FROM shipments WHERE ${inRange('created_at')} GROUP BY status`),
        // ADR-016 K-7: the delivered COD counts no secondary shipment.
        deliveredCod: await sum(`SELECT coalesce(sum(s.cod_amount), 0)::text AS v FROM shipments s WHERE s.status = 'DELIVERED' AND ${inRange('s.created_at')} AND ${notSecondaryShipment('s')}`),
        openExceptionsByKind: await counts("SELECT kind AS k, count(*)::int AS n FROM (SELECT kind FROM shipment_exceptions WHERE status = 'OPEN' UNION ALL SELECT kind FROM carrier_result_exceptions WHERE status = 'OPEN') x GROUP BY kind", []),
        remittances: remit ?? { files: 0, collected: '0', fees: '0', net: '0' },
      },
      followUps: await counts("SELECT status AS k, count(*)::int AS n FROM shipment_followups WHERE status <> 'STOPPED' GROUP BY status", []),
      ai: { openReviews: await one("SELECT count(*)::int AS n FROM ai_review_items WHERE status = 'OPEN'", []) },
      messages: await counts(`SELECT status AS k, count(*)::int AS n FROM messages WHERE ${inRange('created_at')} GROUP BY status`),
      riskCandidates: await queryMany(
        tx,
        z.object({ id: z.string(), displayName: z.string() }),
        `SELECT c.id, c.display_name AS "displayName" FROM customers c
           JOIN customer_risk_events e ON e.customer_id = c.id AND e.kind <> 'PAID_ON_TIME' AND ${inRange('e.occurred_at')}
          GROUP BY c.id, c.display_name HAVING count(*) >= 2 ORDER BY count(*) DESC, c.id LIMIT 20`,
        range,
      ),
    };
  }
}
