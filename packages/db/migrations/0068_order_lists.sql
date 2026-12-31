-- Phase 12, the screen for editing an order that no carrier has (docs/phase-12/STEP_ORDER_EDIT_PLAN.md §3.2): two indexes for the lists of
-- orders on the web, which are read page by page, the newest first.
--
-- Until now such a page read and sorted all orders of the shop: 159 ms with 100,000 orders, 1.7 ms with the index. The second index holds
-- the few orders that lack an address. Without it, a page of them reads the whole first index when there are hardly any.
--
-- No table, column, grant or policy changes. One transaction: both are built without CONCURRENTLY and block writes to orders meanwhile.
-- Disposable databases only (Phase 12 Q3).

CREATE INDEX orders_newest_idx ON orders (tenant_id, created_at DESC, id DESC);
CREATE INDEX orders_without_address_idx ON orders (tenant_id, created_at DESC, id DESC)
  WHERE ship_address_enc IS NULL AND status <> 'CANCELLED' AND livestream_id IS NOT NULL;
