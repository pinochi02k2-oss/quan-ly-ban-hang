/**
 * ADR-016 K-7 (amendment of 2026-12-21; migration 0055): a shipment of an order whose late waybill was kept is **secondary**
 * unless it is the kept shipment itself (origin LATE_WAYBILL_ADOPTION, `adoption_id` = the order's adoption). A secondary shipment
 * is still tracked as evidence, but follow-up, remittance settlement, the COD outstanding list, customer risk, privacy's open-order
 * check, the dashboard's delivered COD and the post-submission COD check ignore it.
 *
 * The SQL condition "`alias` is NOT a secondary shipment", for every reader to share. `alias` is a trusted table alias written in
 * code, never input.
 */
export function notSecondaryShipment(alias: string): string {
  return `NOT EXISTS (SELECT 1 FROM late_waybill_adoptions lwa WHERE lwa.tenant_id = ${alias}.tenant_id AND lwa.order_id = ${alias}.order_id AND ${alias}.adoption_id IS DISTINCT FROM lwa.id)`;
}

/**
 * The SQL condition "the carrier itself has reported that the parcel of this order that counts was cancelled or came back, and no other
 * parcel of it is moving" (ADR-016 11.E-B5, K-4.5). An end that only a person recorded has the mark `end_unconfirmed_since`. `orderId` as below.
 */
export function endedByCarrier(orderId: string): string {
  return `(EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = ${orderId} AND ${notSecondaryShipment('s')} AND s.status IN ('CANCELLED', 'RETURNED') AND s.end_unconfirmed_since IS NULL)
       AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = ${orderId} AND s.status NOT IN ('CREATED', 'PICKUP_PENDING', 'CANCELLED', 'RETURNED')))`;
}

/** The SQL condition "the parcel of this order that counts has neither come back nor been cancelled". `orderId` is an expression written in code, never input. */
export function parcelAtCarrier(orderId: string): string {
  return `EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = ${orderId} AND ${notSecondaryShipment('s')} AND s.status NOT IN ('CANCELLED', 'RETURNED'))`;
}
