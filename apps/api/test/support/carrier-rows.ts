import { randomUUID } from 'node:crypto';
import type pg from 'pg';

interface Held {
  codAccepted?: string;
  waybill?: string;
  channel?: 'FILE_B';
  uncertain?: boolean;
  exceptionCode?: 'CARRIER_COD_MISMATCH';
}

/** Every status in which a row still stands for a parcel (all but FAILED_FINAL), with what such a row holds beside a COD of 300,000. */
export const LIVE_ROWS: { status: string; held?: Held }[] = [
  { status: 'REQUESTING' },
  { status: 'SUCCEEDED', held: { codAccepted: '300000', waybill: `GHN${randomUUID().slice(0, 8)}` } },
  { status: 'FAILED_RETRYABLE' },
  { status: 'UNKNOWN_NEEDS_RECONCILIATION', held: { uncertain: true } },
  { status: 'MANUAL_RECONCILIATION', held: { uncertain: true } },
  { status: 'MANUAL_SUBMITTING', held: { channel: 'FILE_B', uncertain: true } },
];

/** A hold that was put on an order and taken back again, with the proof that there is no second waybill. */
export async function insertResolvedHold(admin: pg.Pool, p: { tenantId: string; orderId: string; userId: string }): Promise<void> {
  const hold = (await admin.query<{ id: string }>('INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2) RETURNING id', [p.tenantId, p.orderId])).rows[0]!.id;
  const key = `t/${p.tenantId}/order-holds/${hold}.pdf`;
  await admin.query("INSERT INTO stored_files (tenant_id, storage_key, content, sha256, byte_size) VALUES ($1, $2, '%PDF', repeat('a', 64), 4)", [p.tenantId, key]);
  await admin.query("INSERT INTO order_hold_events (tenant_id, hold_id, case_no, kind, actor_user_id, reason, detail, evidence_storage_key) VALUES ($1, $2, 1, 'RESOLVED', $3, 'không có vận đơn nào', '{}', $4)", [p.tenantId, hold, p.userId, key]);
  await admin.query("UPDATE order_holds SET state = 'RESOLVED', resolved_at = now(), resolved_by = $2 WHERE id = $1", [hold, p.userId]);
}

/** One carrier row of an approved item, written directly: the submission paths that lead to each status are tested elsewhere. */
export async function insertCarrierRow(admin: pg.Pool, p: { versionId: string; approvalItemId: string; staffId: string; accountId: string }, status: string, held: Held = {}): Promise<string> {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.user_id', $1, true)", [p.staffId]);
    if (held.channel) await c.query("UPDATE order_export_versions SET submission_channel = 'FILE_B' WHERE id = $1", [p.versionId]);
    const r = await c.query<{ id: string }>(
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, carrier_code, client_order_code, status, cod_sent, cod_accepted, waybill, source, is_simulated, created_by, uncertain_at, shipping_account_id, exception_code)
       SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, 'GHN', $2, $3, e.final_cod, $4::numeric, $5, $6, true, $7, $8, $9::uuid, $10
         FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1 RETURNING id`,
      [p.approvalItemId, `LSC-PS-${randomUUID().slice(0, 8)}`, status, held.codAccepted ?? null, held.waybill ?? null, held.channel ? 'MANUAL_IMPORT' : 'API', p.staffId, held.uncertain ? new Date() : null, held.channel ? null : p.accountId, held.exceptionCode ?? null],
    );
    await c.query('COMMIT');
    return r.rows[0]!.id;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
