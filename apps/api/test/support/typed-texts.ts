import type pg from 'pg';
import { expect } from 'vitest';

/**
 * SR-07: the columns that keep a typed text which is not copied into the audit log, so the text is not checked for contact data.
 * What becomes of these columns when a buyer is erased is part of 11.I.
 */
const COLUMN = {
  'customers.note': 'SELECT note AS text FROM customers WHERE tenant_id = $1',
  'orders.notes': 'SELECT notes AS text FROM orders WHERE tenant_id = $1',
  'payment_transactions.note': 'SELECT note AS text FROM payment_transactions WHERE tenant_id = $1',
  'payment_transaction_events.reason': 'SELECT reason AS text FROM payment_transaction_events WHERE tenant_id = $1',
  'review_queue_items.resolution': "SELECT resolution->>'note' AS text FROM review_queue_items WHERE tenant_id = $1",
  'carrier_result_resolutions.reason': 'SELECT reason AS text FROM carrier_result_resolutions WHERE tenant_id = $1',
  'order_hold_events.reason': 'SELECT reason AS text FROM order_hold_events WHERE tenant_id = $1 AND actor_user_id IS NOT NULL',
  'order_change_requests.reason': 'SELECT reason AS text FROM order_change_requests WHERE tenant_id = $1',
  'order_change_requests.decision_note': 'SELECT decision_note AS text FROM order_change_requests WHERE tenant_id = $1',
  'order_change_requests.withdraw_reason': 'SELECT withdraw_reason AS text FROM order_change_requests WHERE tenant_id = $1',
  'order_change_request_events.note': 'SELECT note AS text FROM order_change_request_events WHERE tenant_id = $1',
} as const;
export type TypedColumn = keyof typeof COLUMN;

/** Looks for every text of the column in every audit entry of the shop. The test must have typed at least `atLeast` different ones. */
export async function expectNotInAuditLog(admin: pg.Pool, tenantId: string, column: TypedColumn, atLeast = 1): Promise<void> {
  const { rows } = await admin.query<{ text: string; entries: number }>(
    `SELECT t.text, count(a.seq)::int AS entries
       FROM (SELECT DISTINCT text FROM (${COLUMN[column]}) c WHERE length(text) >= 8) t
       LEFT JOIN audit_logs a ON a.tenant_id = $1 AND position(t.text IN a.data::text) > 0
      GROUP BY t.text`,
    [tenantId],
  );
  expect(rows.length, `typed texts in ${column}`).toBeGreaterThanOrEqual(atLeast);
  expect(rows.filter((r) => r.entries > 0), `texts of ${column} in the audit log`).toEqual([]);
}
