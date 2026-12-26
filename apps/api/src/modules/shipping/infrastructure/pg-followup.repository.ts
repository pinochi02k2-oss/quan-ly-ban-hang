import { notSecondaryShipment } from '../../../shared/infrastructure/db/secondary-shipment';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { FollowUpRepository, type FollowUpAttemptRow, type FollowUpRow, type FollowUpStatus } from '../application/followup';
import type { StopReason } from '../domain/followup';
import { SHIPMENT_STATUSES, type ShipmentStatus } from '../domain/tracking';

const followUpRow: z.ZodType<FollowUpRow> = z.object({
  id: z.string(),
  shipmentId: z.string(),
  status: z.enum(['ACTIVE', 'HANDED_TO_STAFF', 'STOPPED']),
  level: z.number(),
  nextDueAt: z.date().nullable(),
  stopReason: z.enum(['DELIVERED', 'CANCELLED', 'RETURNED', 'RESOLVED_BY_STAFF', 'AUTHORIZATION_WITHDRAWN']).nullable(),
  resolvedBy: z.string().nullable(),
  startedAt: z.date(),
  closedAt: z.date().nullable(),
});
const FOLLOWUP = `SELECT id, shipment_id AS "shipmentId", status, level, next_due_at AS "nextDueAt", stop_reason AS "stopReason", resolved_by AS "resolvedBy",
  started_at AS "startedAt", closed_at AS "closedAt" FROM shipment_followups`;

const attemptRow: z.ZodType<FollowUpAttemptRow> = z.object({
  id: z.string(),
  followupId: z.string(),
  level: z.number(),
  kind: z.enum(['MESSAGE', 'STAFF_TASK', 'HANDED_TO_STAFF']),
  channel: z.string().nullable(),
  message: z.string().nullable(),
  isSimulated: z.boolean(),
  createdAt: z.date(),
});

/** Of a shipment `s`. A follow-up asks the carrier to deliver, which nobody wants for a cancelled order (ADR-016 11.E-B4). */
const ORDER_NOT_CANCELLED = "NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = s.order_id AND o.status = 'CANCELLED')";

@Injectable()
export class PgFollowUpRepository extends FollowUpRepository {
  candidates(
    tx: Tx,
    p: { statuses: ShipmentStatus[]; idleSince: Date; limit: number },
  ): Promise<{ id: string; status: ShipmentStatus; lastEventAt: Date | null; createdAt: Date }[]> {
    return queryMany(
      tx,
      z.object({ id: z.string(), status: z.enum(SHIPMENT_STATUSES), lastEventAt: z.date().nullable(), createdAt: z.date() }),
      `SELECT s.id, s.status, s.last_event_at AS "lastEventAt", s.created_at AS "createdAt" FROM shipments s
        WHERE s.status = ANY($1) AND coalesce(s.last_event_at, s.created_at) <= $2
          -- ADR-016 K-7: a secondary shipment of an order whose late waybill was kept is not followed up.
          AND ${notSecondaryShipment('s')} AND ${ORDER_NOT_CANCELLED}
          -- Open follow-up: skip. Closed one: a new follow-up only after new carrier activity (a resolved or
          -- withdrawn shipment is not contacted again on the next tick).
          AND NOT EXISTS (SELECT 1 FROM shipment_followups f WHERE f.shipment_id = s.id AND (f.status <> 'STOPPED' OR f.started_at >= coalesce(s.last_event_at, s.created_at)))
        ORDER BY coalesce(s.last_event_at, s.created_at), s.id LIMIT $3`,
      [p.statuses, p.idleSince, p.limit],
    );
  }

  async start(tx: Tx, tenantId: string, shipmentId: string, dueAt: Date): Promise<string | undefined> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      "INSERT INTO shipment_followups (tenant_id, shipment_id, next_due_at) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, shipment_id) WHERE status <> 'STOPPED' DO NOTHING RETURNING id",
      [tenantId, shipmentId, dueAt],
    );
    return r?.id;
  }

  async due(tx: Tx, now: Date, limit: number): Promise<string[]> {
    const rows = await queryMany(
      tx,
      z.object({ id: z.string() }),
      `SELECT f.id FROM shipment_followups f JOIN shipments s ON s.id = f.shipment_id
        WHERE f.status = 'ACTIVE' AND (f.next_due_at IS NULL OR f.next_due_at <= $1) AND ${ORDER_NOT_CANCELLED} ORDER BY f.next_due_at, f.id LIMIT $2`,
      [now, limit],
    );
    return rows.map((r) => r.id);
  }

  get(tx: Tx, id: string, lock = false): Promise<FollowUpRow | undefined> {
    return queryOne(tx, followUpRow, `${FOLLOWUP} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  async openFor(tx: Tx, shipmentId: string): Promise<string[]> {
    return (
      await queryMany(tx, z.object({ id: z.string() }), "SELECT id FROM shipment_followups WHERE shipment_id = $1 AND status <> 'STOPPED' ORDER BY started_at", [shipmentId])
    ).map((r) => r.id);
  }

  async insertAttempt(tx: Tx, a: Omit<FollowUpAttemptRow, 'id' | 'createdAt'> & { tenantId: string }): Promise<void> {
    await execute(tx, 'INSERT INTO followup_attempts (tenant_id, followup_id, level, kind, channel, message, is_simulated) VALUES ($1, $2, $3, $4, $5, $6, $7)', [
      a.tenantId,
      a.followupId,
      a.level,
      a.kind,
      a.channel,
      a.message,
      a.isSimulated,
    ]);
  }

  async advance(tx: Tx, id: string, level: number, nextDueAt: Date): Promise<void> {
    await execute(tx, "UPDATE shipment_followups SET level = $2, next_due_at = $3 WHERE id = $1 AND status = 'ACTIVE'", [id, level, nextDueAt]);
  }

  async close(tx: Tx, id: string, p: { status: 'HANDED_TO_STAFF' | 'STOPPED'; stopReason: StopReason | null; resolvedBy: string | null }): Promise<void> {
    await execute(
      tx,
      "UPDATE shipment_followups SET status = $2, stop_reason = $3, resolved_by = $4, next_due_at = NULL, closed_at = coalesce(closed_at, now()) WHERE id = $1 AND status <> 'STOPPED'",
      [id, p.status, p.stopReason, p.resolvedBy],
    );
  }

  list(tx: Tx, p: { status: FollowUpStatus | null; shipmentId: string | null; limit: number }): Promise<FollowUpRow[]> {
    return queryMany(tx, followUpRow, `${FOLLOWUP} WHERE ($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR shipment_id = $2) ORDER BY started_at DESC, id LIMIT $3`, [
      p.status,
      p.shipmentId,
      p.limit,
    ]);
  }

  attempts(tx: Tx, followupIds: string[]): Promise<FollowUpAttemptRow[]> {
    if (followupIds.length === 0) return Promise.resolve([]);
    return queryMany(
      tx,
      attemptRow,
      'SELECT id, followup_id AS "followupId", level, kind, channel, message, is_simulated AS "isSimulated", created_at AS "createdAt" FROM followup_attempts WHERE followup_id = ANY($1) ORDER BY created_at, level',
      [followupIds],
    );
  }

  async shopName(tx: Tx, tenantId: string): Promise<string> {
    const r = await queryOne(tx, z.object({ name: z.string() }), 'SELECT name FROM tenants WHERE id = $1', [tenantId]);
    if (!r) throw new Error('tenant not found');
    return r.name;
  }
}
