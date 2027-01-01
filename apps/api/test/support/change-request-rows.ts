import { randomUUID } from 'node:crypto';
import type pg from 'pg';

/** An undecided request about the notes of an order that a carrier has, written directly. Its sealed texts cannot be opened. */
export async function insertChangeRequest(admin: pg.Pool, p: { resultId: string; requestedBy: string; reason: string }): Promise<string> {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.user_id', $1, true)", [p.requestedBy]);
    const r = await c.query<{ id: string }>(
      `INSERT INTO order_change_requests (tenant_id, order_id, kind, order_version, export_item_id, item_hash, carrier_result_id, carrier_code, waybill, cod_sent, parcel_state, parcel_tracked,
                                          parts, before, before_enc, proposed, proposed_enc, reason, requested_by)
       SELECT r.tenant_id, r.order_id, 'CHANGE', o.version, r.export_item_id, i.item_hash, r.id, r.carrier_code, r.waybill, r.cod_sent, 'CREATED', true, '{NOTES}', '{}', 'v1.x', '{}', 'v1.x', $2, $3
         FROM carrier_batch_results r JOIN orders o ON o.id = r.order_id JOIN order_export_items i ON i.id = r.export_item_id WHERE r.id = $1 RETURNING id`,
      [p.resultId, p.reason, p.requestedBy],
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

/**
 * The same for an approved order that no carrier has, about a row that does not exist. No flow leads there: the row that a request is
 * about keeps its order locked, and so does its kept waybill. It shows what the barrier of the database behind that lock answers (B-8).
 */
export async function insertRequestWithoutParcel(admin: pg.Pool, p: { exportItemId: string; requestedBy: string }): Promise<void> {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query(
      `INSERT INTO order_change_requests (tenant_id, order_id, kind, order_version, export_item_id, item_hash, carrier_result_id, carrier_code, waybill, cod_sent, parcel_state, parcel_tracked,
                                          parts, before, before_enc, proposed, proposed_enc, reason, requested_by)
       SELECT i.tenant_id, i.order_id, 'CHANGE', o.version, i.id, i.item_hash, $2, 'GHN', 'GHN-NONE', i.final_cod, 'CREATED', true, '{NOTES}', '{}', 'v1.x', '{}', 'v1.x', 'test', $3
         FROM order_export_items i JOIN orders o ON o.id = i.order_id WHERE i.id = $1`,
      [p.exportItemId, randomUUID(), p.requestedBy],
    );
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
