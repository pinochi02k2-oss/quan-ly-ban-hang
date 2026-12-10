-- Phase 11 step 11.B.1 (ADR-016 §3.3 D2.2, R-14, O-11 index part): at most one live carrier submission per order.
--
-- A carrier_batch_results row is live unless its status is FAILED_FINAL, whatever its source (API or MANUAL_IMPORT).
-- Today the only per-submission key is the export item, so the same order reached through two export items (two
-- batches after a MANUAL consolidation, or an API dispatch in one version and a portal import in another) could
-- be sent twice. The partial unique index below makes the database refuse that second live row.
--
-- The index is only as trustworthy as carrier_batch_results.order_id, which is stored directly: a composite foreign
-- key now ties it to the export item's own order_id.
--
-- Preflight (R-14): the checks below run first, across all tenants (this runs as the table owner; the tables do not
-- use FORCE ROW LEVEL SECURITY). A blocking check that finds rows raises an error naming the check and the count,
-- and the whole migration run rolls back. P5 and P6 are listed only (NOTICE), for a person to check. The same
-- queries ship read-only as `npm run db:preflight-0041` (packages/db/src/preflight-0041.ts); keep them in step.
--
-- One transaction: the index is built without CONCURRENTLY and blocks writes to carrier_batch_results while it is
-- built. No grant, RLS policy or function changes.

DO $$
DECLARE n bigint;
BEGIN
  -- P1 (blocking): two or more live rows for one order.
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM public.carrier_batch_results WHERE status <> 'FAILED_FINAL'
     GROUP BY tenant_id, order_id HAVING count(*) > 1
  ) d;
  IF n > 0 THEN
    RAISE EXCEPTION '0041 preflight P1 failed: % order(s) have more than one live carrier_batch_results row', n USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  -- P2 (blocking): a row whose order_id differs from its export item's order_id.
  SELECT count(*) INTO n FROM public.carrier_batch_results r
    JOIN public.order_export_items e ON e.tenant_id = r.tenant_id AND e.id = r.export_item_id
   WHERE e.order_id <> r.order_id;
  IF n > 0 THEN
    RAISE EXCEPTION '0041 preflight P2 failed: % carrier_batch_results row(s) have an order_id that differs from their export item', n USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  -- P3 (blocking): FAILED_FINAL with a waybill. Redundant with the CHECK of 0027, kept as a guard.
  SELECT count(*) INTO n FROM public.carrier_batch_results WHERE status = 'FAILED_FINAL' AND waybill IS NOT NULL;
  IF n > 0 THEN
    RAISE EXCEPTION '0041 preflight P3 failed: % FAILED_FINAL carrier_batch_results row(s) have a waybill', n USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  -- P5 (listed): FAILED_FINAL after more than one attempt, for a person to check under R-12.
  SELECT count(*) INTO n FROM public.carrier_batch_results WHERE status = 'FAILED_FINAL' AND attempts > 1;
  IF n > 0 THEN
    RAISE NOTICE '0041 preflight P5 (listed, not blocking): % FAILED_FINAL row(s) with attempts > 1', n;
  END IF;

  -- P6 (listed): more than one shipment for one order.
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM public.shipments GROUP BY tenant_id, order_id HAVING count(*) > 1
  ) d;
  IF n > 0 THEN
    RAISE NOTICE '0041 preflight P6 (listed, not blocking): % order(s) with more than one shipment', n;
  END IF;
END $$;

-- The target of the composite foreign key. id is the primary key, so this cannot find duplicates (P4).
ALTER TABLE order_export_items ADD CONSTRAINT order_export_items_tenant_id_order_key UNIQUE (tenant_id, id, order_id);

-- carrier_batch_results.order_id is the export item's order.
ALTER TABLE carrier_batch_results ADD CONSTRAINT carrier_batch_results_export_item_order_fkey
  FOREIGN KEY (tenant_id, export_item_id, order_id) REFERENCES order_export_items (tenant_id, id, order_id);

-- D2.2: one live submission per order, across export items, versions, batches and both sources.
CREATE UNIQUE INDEX carrier_batch_results_one_live_per_order ON carrier_batch_results (tenant_id, order_id) WHERE status <> 'FAILED_FINAL';
