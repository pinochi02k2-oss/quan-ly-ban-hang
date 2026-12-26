import { notSecondaryShipment } from '../../../shared/infrastructure/db/secondary-shipment';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { RiskRepository } from '../application/risk';
import { RISK_KINDS, type RiskEvent, type RiskKind } from '../domain/assessment';

const eventRow: z.ZodType<RiskEvent> = z.object({
  id: z.string(),
  kind: z.enum(RISK_KINDS),
  orderId: z.string().nullable(),
  reason: z.string().nullable(),
  sourceType: z.enum(['SHIPMENT', 'MANUAL']),
  occurredAt: z.date(),
});

@Injectable()
export class PgRiskRepository extends RiskRepository {
  async insert(
    tx: Tx,
    e: {
      tenantId: string;
      customerId: string;
      orderId: string | null;
      kind: RiskKind;
      sourceType: 'SHIPMENT' | 'MANUAL';
      sourceRef: string;
      reason: string | null;
      occurredAt: Date;
      recordedBy: string | null;
    },
  ): Promise<string | undefined> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO customer_risk_events (tenant_id, customer_id, order_id, kind, source_type, source_ref, reason, occurred_at, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (tenant_id, kind, source_ref) DO NOTHING RETURNING id`,
      [e.tenantId, e.customerId, e.orderId, e.kind, e.sourceType, e.sourceRef, e.reason, e.occurredAt, e.recordedBy],
    );
    return r?.id;
  }

  eventsSince(tx: Tx, customerId: string, from: Date): Promise<RiskEvent[]> {
    return queryMany(
      tx,
      eventRow,
      'SELECT id, kind, order_id AS "orderId", reason, source_type AS "sourceType", occurred_at AS "occurredAt" FROM customer_risk_events WHERE customer_id = $1 AND occurred_at >= $2 ORDER BY occurred_at DESC, id',
      [customerId, from],
    );
  }

  async ordersObserved(tx: Tx, customerId: string, from: Date): Promise<number> {
    const r = await queryOne(tx, z.object({ n: z.number() }), "SELECT count(*)::int AS n FROM orders WHERE customer_id = $1 AND status = 'CONFIRMED' AND created_at >= $2", [
      customerId,
      from,
    ]);
    return r?.n ?? 0;
  }

  shipmentOutcome(tx: Tx, shipmentId: string, status: string): Promise<{ orderId: string; customerId: string; carrierStatus: string | null; occurredAt: Date | null } | undefined> {
    return queryOne(
      tx,
      z.object({ orderId: z.string(), customerId: z.string(), carrierStatus: z.string().nullable(), occurredAt: z.date().nullable() }),
      `SELECT s.order_id AS "orderId", o.customer_id AS "customerId", e.carrier_status_raw AS "carrierStatus", e.occurred_at AS "occurredAt"
         FROM shipments s JOIN orders o ON o.id = s.order_id
         LEFT JOIN LATERAL (SELECT carrier_status_raw, occurred_at FROM shipment_events
                             WHERE shipment_id = s.id AND normalized_status = $2 AND outcome = 'APPLIED' ORDER BY occurred_at DESC LIMIT 1) e ON true
        WHERE s.id = $1
          -- No customer risk event: a secondary parcel (ADR-016 K-7), and one that moved although its cancellation was recorded (11.E-B4).
          AND ${notSecondaryShipment('s')} AND NOT EXISTS (SELECT 1 FROM shipment_exceptions x WHERE x.shipment_id = s.id AND x.kind = 'MOVED_AFTER_CANCELLATION')`,
      [shipmentId, status],
    );
  }

  async orderCustomer(tx: Tx, orderId: string): Promise<string | undefined> {
    return (await queryOne(tx, z.object({ c: z.string() }), 'SELECT customer_id AS c FROM orders WHERE id = $1', [orderId]))?.c;
  }
}
