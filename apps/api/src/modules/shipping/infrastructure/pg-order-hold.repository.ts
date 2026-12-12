import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { OrderHoldRepository, type HoldLiveRow, type OrderHoldRow } from '../application/order-hold-ports';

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
    e: { tenantId: string; holdId: string; caseNo: number; kind: 'OPENED' | 'REOPENED' | 'EVIDENCE_ADDED'; actorUserId: string | null; reason: string | null; detail: Record<string, unknown>; evidenceStorageKey: string | null },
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
}
