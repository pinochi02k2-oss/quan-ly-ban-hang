/**
 * ADR-016 D2.1, K-2: an order is carrier-locked while a carrier has it or may have it. That is any carrier row that has not failed for good,
 * whatever sent it, and a late waybill that was kept.
 *
 * The SQL query for the ids of those of the orders `ids` that are locked, for every reader to share. `ids` is an SQL expression for a
 * uuid array written in code, never input, and `rows` is a further condition on the carrier rows (`carrier_batch_results`), written in code too.
 */
export function carrierLockedSql(ids: string, rows = 'true'): string {
  return `SELECT order_id AS id FROM carrier_batch_results WHERE order_id = ANY(${ids}) AND status <> 'FAILED_FINAL' AND ${rows}
          UNION SELECT order_id FROM late_waybill_adoptions WHERE order_id = ANY(${ids})`;
}
