import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { DispatchRepository, type DispatchItemRow, type DispatchRow } from '../application/dispatch-ports';

const dispatchRow: z.ZodType<DispatchRow> = z.object({
  id: z.string(),
  versionId: z.string(),
  decisionId: z.string(),
  shippingAccountId: z.string(),
  kind: z.enum(['INITIAL', 'RETRY_FAILED']),
  itemCount: z.number().int(),
  succeededCount: z.number().int().nullable(),
  notSubmittedCount: z.number().int().nullable(),
  requestedBy: z.string(),
  createdAt: z.date(),
  completedAt: z.date().nullable(),
});
const itemRow: z.ZodType<DispatchItemRow> = z.object({
  id: z.string(),
  dispatchId: z.string(),
  approvalItemId: z.string(),
  status: z.enum(['PENDING', 'DONE']),
  outcome: z.string().nullable(),
  tries: z.number().int(),
});
const D_SELECT = `SELECT id, version_id AS "versionId", decision_id AS "decisionId", shipping_account_id AS "shippingAccountId", kind, item_count AS "itemCount",
  succeeded_count AS "succeededCount", not_submitted_count AS "notSubmittedCount", requested_by AS "requestedBy", created_at AS "createdAt", completed_at AS "completedAt" FROM carrier_dispatches`;
const I_SELECT = `SELECT id, dispatch_id AS "dispatchId", approval_item_id AS "approvalItemId", status, outcome, tries FROM carrier_dispatch_items`;

@Injectable()
export class PgDispatchRepository extends DispatchRepository {
  async insert(
    tx: Tx,
    d: { tenantId: string; versionId: string; decisionId: string; shippingAccountId: string; kind: DispatchRow['kind']; approvalItemIds: string[]; requestedBy: string },
  ): Promise<{ id: string; items: { id: string; approvalItemId: string }[] }> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO carrier_dispatches (tenant_id, version_id, decision_id, shipping_account_id, kind, item_count, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [d.tenantId, d.versionId, d.decisionId, d.shippingAccountId, d.kind, d.approvalItemIds.length, d.requestedBy],
    );
    if (!r) throw new Error('dispatch insert returned no id');
    const items: { id: string; approvalItemId: string }[] = [];
    for (const a of d.approvalItemIds) {
      const i = await queryOne(tx, z.object({ id: z.string() }), 'INSERT INTO carrier_dispatch_items (tenant_id, dispatch_id, approval_item_id) VALUES ($1, $2, $3) RETURNING id', [d.tenantId, r.id, a]);
      if (!i) throw new Error('dispatch item insert returned no id');
      items.push({ id: i.id, approvalItemId: a });
    }
    return { id: r.id, items };
  }

  get(tx: Tx, id: string, lock = false): Promise<DispatchRow | undefined> {
    return queryOne(tx, dispatchRow, `${D_SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  ofVersion(tx: Tx, versionId: string): Promise<DispatchRow[]> {
    return queryMany(tx, dispatchRow, `${D_SELECT} WHERE version_id = $1 ORDER BY created_at, id`, [versionId]);
  }

  items(tx: Tx, dispatchId: string): Promise<DispatchItemRow[]> {
    return queryMany(tx, itemRow, `${I_SELECT} WHERE dispatch_id = $1 ORDER BY id`, [dispatchId]);
  }

  item(tx: Tx, id: string, lock = false): Promise<DispatchItemRow | undefined> {
    return queryOne(tx, itemRow, `${I_SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  async countTry(tx: Tx, id: string): Promise<number> {
    return (await queryOne(tx, z.object({ tries: z.number().int() }), 'UPDATE carrier_dispatch_items SET tries = tries + 1, updated_at = now() WHERE id = $1 RETURNING tries', [id]))?.tries ?? 0;
  }

  /** IN_PROGRESS only says that another delivery was still at the carrier, so that one's answer replaces it (SHP-05). */
  async markDone(tx: Tx, id: string, outcome: string): Promise<void> {
    await execute(tx, "UPDATE carrier_dispatch_items SET status = 'DONE', outcome = $2, updated_at = now() WHERE id = $1 AND (status = 'PENDING' OR outcome = 'IN_PROGRESS')", [id, outcome.slice(0, 200)]);
  }

  async complete(tx: Tx, id: string, counts: { succeeded: number; notSubmitted: number }): Promise<void> {
    await execute(tx, 'UPDATE carrier_dispatches SET succeeded_count = $2, not_submitted_count = $3, completed_at = clock_timestamp() WHERE id = $1 AND completed_at IS NULL', [id, counts.succeeded, counts.notSubmitted]);
  }
}
