import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import type { Tx } from '../../../shared/application/transaction';
import { keysetAtSql, toKeysetPage } from '../../../shared/infrastructure/db/keyset';
import { queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { OrderHoldRepository, type HoldEventRow, type HoldListRow, type HoldLiveRow, type OrderHoldRow } from '../application/order-hold-ports';
import { HOLD_RESOLVER_BASE_ROLES, HOLD_RESOLVER_CONFLICTING_ROLES, HOLD_RESOLVER_ROLE, type HoldSodRule } from '../domain/hold-resolution';
import { holds } from './pg-resolution.repository';

const holdRow: z.ZodType<OrderHoldRow> = z.object({ id: z.string(), orderId: z.string(), state: z.enum(['OPEN', 'RESOLVED']), caseNo: z.number() });
const COLS = 'id, order_id AS "orderId", state, case_no AS "caseNo"';

@Injectable()
export class PgOrderHoldRepository extends OrderHoldRepository {
  get(tx: Tx, orderId: string, lock: 'SHARE' | 'UPDATE' = 'SHARE'): Promise<OrderHoldRow | undefined> {
    return queryOne(tx, holdRow, `SELECT ${COLS} FROM order_holds WHERE order_id = $1 FOR ${lock === 'UPDATE' ? 'UPDATE' : 'SHARE'}`, [orderId]);
  }

  async insert(tx: Tx, e: { tenantId: string; orderId: string }): Promise<OrderHoldRow> {
    const r = await queryOne(tx, holdRow, `INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2) RETURNING ${COLS}`, [e.tenantId, e.orderId]);
    if (!r) throw new Error('order hold insert returned no row');
    return r;
  }

  async reopen(tx: Tx, hold: OrderHoldRow): Promise<OrderHoldRow> {
    const r = await queryOne(
      tx,
      holdRow,
      `UPDATE order_holds SET state = 'OPEN', case_no = case_no + 1, opened_at = clock_timestamp(), resolved_at = NULL, resolved_by = NULL WHERE id = $1 AND state = 'RESOLVED' RETURNING ${COLS}`,
      [hold.id],
    );
    if (!r) throw new Error('order hold reopen matched no resolved hold');
    return r;
  }

  async addEvent(
    tx: Tx,
    e: { tenantId: string; holdId: string; caseNo: number; kind: 'OPENED' | 'REOPENED' | 'EVIDENCE_ADDED' | 'RESOLVED'; actorUserId: string | null; reason: string | null; detail: Record<string, unknown>; evidenceStorageKey: string | null },
  ): Promise<string> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO order_hold_events (tenant_id, hold_id, case_no, kind, actor_user_id, reason, detail, evidence_storage_key) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8) RETURNING id`,
      [e.tenantId, e.holdId, e.caseNo, e.kind, e.actorUserId, e.reason, JSON.stringify(e.detail), e.evidenceStorageKey],
    );
    if (!r) throw new Error('order hold event insert returned no id');
    return r.id;
  }

  liveRows(tx: Tx, orderId: string): Promise<HoldLiveRow[]> {
    return queryMany(
      tx,
      z.object({ id: z.string(), status: z.string(), waybill: z.string().nullable(), carrierCode: z.string(), clientOrderCode: z.string() }),
      `SELECT id, status, waybill, carrier_code AS "carrierCode", client_order_code AS "clientOrderCode" FROM carrier_batch_results WHERE order_id = $1 AND status <> 'FAILED_FINAL' ORDER BY id`,
      [orderId],
    );
  }

  async orderExists(tx: Tx, orderId: string): Promise<boolean> {
    return (await queryOne(tx, z.object({ one: z.number() }), 'SELECT 1 AS one FROM orders WHERE id = $1', [orderId])) !== undefined;
  }

  async resolve(tx: Tx, hold: OrderHoldRow, resolvedBy: string): Promise<OrderHoldRow> {
    const r = await queryOne(
      tx,
      holdRow,
      `UPDATE order_holds SET state = 'RESOLVED', resolved_at = clock_timestamp(), resolved_by = $2 WHERE id = $1 AND state = 'OPEN' RETURNING ${COLS}`,
      [hold.id, resolvedBy],
    );
    if (!r) throw new Error('order hold resolve matched no open hold');
    return r;
  }

  async sodRefusal(tx: Tx, hold: OrderHoldRow, userId: string): Promise<HoldSodRule | null> {
    const r = await queryOne(
      tx,
      z.object({ creator: z.boolean(), requester: z.boolean(), dispatcher: z.boolean(), reporter: z.boolean() }),
      `SELECT EXISTS (SELECT 1 FROM carrier_batch_results r WHERE r.order_id = $1 AND r.created_by = $4) AS creator,
              EXISTS (SELECT 1 FROM carrier_reconciliation_requests q JOIN carrier_batch_results r ON r.tenant_id = q.tenant_id AND r.id = q.result_id
                       WHERE r.order_id = $1 AND q.requested_by = $4) AS requester,
              EXISTS (SELECT 1 FROM carrier_dispatch_items i JOIN carrier_dispatches d ON d.tenant_id = i.tenant_id AND d.id = i.dispatch_id
                        JOIN carrier_batch_results r ON r.tenant_id = i.tenant_id AND r.approval_item_id = i.approval_item_id
                       WHERE r.order_id = $1 AND d.requested_by = $4) AS dispatcher,
              EXISTS (SELECT 1 FROM order_hold_events e WHERE e.hold_id = $2 AND e.case_no = $3 AND e.actor_user_id = $4) AS reporter`,
      [hold.orderId, hold.id, hold.caseNo, userId],
    );
    return r?.creator ? 'CREATOR' : r?.requester ? 'REQUESTER' : r?.dispatcher ? 'DISPATCH_REQUESTER' : r?.reporter ? 'HOLD_REPORTER' : null;
  }

  async anotherEligibleResolver(tx: Tx, hold: OrderHoldRow, exceptUserId: string): Promise<boolean> {
    const r = await queryOne(
      tx,
      z.object({ ok: z.boolean() }),
      `SELECT EXISTS (
         SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id
          WHERE m.tenant_id = app_current_tenant() AND m.status = 'active' AND u.status = 'active' AND u.totp_enabled AND m.user_id <> $3
            AND ${holds('$4::text[]')} AND ${holds('$5::text[]')} AND NOT ${holds('$6::text[]')}
            AND NOT EXISTS (SELECT 1 FROM operator_assignments a WHERE a.operator_user_id = m.user_id AND a.status = 'active' AND (a.valid_until IS NULL OR a.valid_until > clock_timestamp()))
            AND m.user_id NOT IN (
              SELECT r.created_by FROM carrier_batch_results r WHERE r.order_id = $1 AND r.created_by IS NOT NULL
              UNION SELECT q.requested_by FROM carrier_reconciliation_requests q JOIN carrier_batch_results r ON r.tenant_id = q.tenant_id AND r.id = q.result_id
                     WHERE r.order_id = $1 AND q.requested_by IS NOT NULL
              UNION SELECT d.requested_by FROM carrier_dispatch_items i JOIN carrier_dispatches d ON d.tenant_id = i.tenant_id AND d.id = i.dispatch_id
                     JOIN carrier_batch_results r ON r.tenant_id = i.tenant_id AND r.approval_item_id = i.approval_item_id WHERE r.order_id = $1 AND d.requested_by IS NOT NULL
              UNION SELECT e.actor_user_id FROM order_hold_events e WHERE e.hold_id = $2 AND e.actor_user_id IS NOT NULL AND e.case_no = $7)) AS ok`,
      [hold.orderId, hold.id, exceptUserId, [HOLD_RESOLVER_ROLE], [...HOLD_RESOLVER_BASE_ROLES], [...HOLD_RESOLVER_CONFLICTING_ROLES], hold.caseNo],
    );
    return r?.ok ?? false;
  }

  events(tx: Tx, holdId: string): Promise<HoldEventRow[]> {
    return queryMany(
      tx,
      z.object({
        id: z.string(),
        caseNo: z.number(),
        kind: z.enum(['OPENED', 'REOPENED', 'EVIDENCE_ADDED', 'RESOLVED']),
        actorUserId: z.string().nullable(),
        reason: z.string().nullable(),
        detail: z.record(z.string(), z.unknown()),
        evidenceStorageKey: z.string().nullable(),
        createdAt: z.date(),
      }),
      `SELECT id, case_no AS "caseNo", kind, actor_user_id AS "actorUserId", reason, detail, evidence_storage_key AS "evidenceStorageKey", created_at AS "createdAt"
         FROM order_hold_events WHERE hold_id = $1 ORDER BY created_at, id`,
      [holdId],
    );
  }

  eventOfOrder(tx: Tx, orderId: string, eventId: string) {
    return queryOne(
      tx,
      z.object({
        id: z.string(),
        caseNo: z.number(),
        kind: z.enum(['OPENED', 'REOPENED', 'EVIDENCE_ADDED', 'RESOLVED']),
        actorUserId: z.string().nullable(),
        reason: z.string().nullable(),
        detail: z.record(z.string(), z.unknown()),
        evidenceStorageKey: z.string().nullable(),
        createdAt: z.date(),
      }),
      `SELECT e.id, e.case_no AS "caseNo", e.kind, e.actor_user_id AS "actorUserId", e.reason, e.detail, e.evidence_storage_key AS "evidenceStorageKey", e.created_at AS "createdAt"
         FROM order_hold_events e JOIN order_holds h ON h.id = e.hold_id WHERE h.order_id = $1 AND e.id = $2`,
      [orderId, eventId],
    );
  }

  rowOf(tx: Tx, orderId: string) {
    return queryOne(
      tx,
      holdRow.and(z.object({ openedAt: z.date(), resolvedAt: z.date().nullable(), resolvedBy: z.string().nullable() })),
      `SELECT ${COLS}, opened_at AS "openedAt", resolved_at AS "resolvedAt", resolved_by AS "resolvedBy" FROM order_holds WHERE order_id = $1`,
      [orderId],
    );
  }

  async listPage(tx: Tx, q: { state: 'OPEN' | 'RESOLVED'; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<HoldListRow>> {
    const rows = await queryMany(
      tx,
      holdRow.and(
        z.object({ openedAt: z.date(), resolvedAt: z.date().nullable(), resolvedBy: z.string().nullable(), eventsInCase: z.number().int(), lastEventAt: z.date().nullable(), keysetAt: z.string() }),
      ),
      `SELECT h.id, h.order_id AS "orderId", h.state, h.case_no AS "caseNo", h.opened_at AS "openedAt", h.resolved_at AS "resolvedAt", h.resolved_by AS "resolvedBy",
              (SELECT count(*)::int FROM order_hold_events e WHERE e.tenant_id = h.tenant_id AND e.hold_id = h.id AND e.case_no = h.case_no) AS "eventsInCase",
              (SELECT max(e.created_at) FROM order_hold_events e WHERE e.tenant_id = h.tenant_id AND e.hold_id = h.id) AS "lastEventAt",
              ${keysetAtSql('h.opened_at')} AS "keysetAt"
         FROM order_holds h
        WHERE h.state = $1 AND ($2::timestamptz IS NULL OR (h.opened_at, h.id) > ($2::timestamptz, $3::uuid))
        ORDER BY h.opened_at, h.id
        LIMIT $4`,
      [q.state, q.after?.at ?? null, q.after?.id ?? null, q.limit + 1],
    );
    return toKeysetPage(rows, q.limit, ({ keysetAt: _k, ...r }) => r);
  }
}
