-- Phase 11 step 11.B.11 (ADR-016 §3.2 O-07, founder criteria for O-07, gate row ONE-25; plan approved 2026-12-12 Q1–Q4):
-- an exception attached to a carrier result row, so a COD that changed after the order reached the carrier is seen for
-- every live row, with or without a shipment. shipment_exceptions hangs on shipment_id and stays as it is.
-- - kind: POST_SUBMISSION_FINANCIAL_CHANGE only (the only kind this table has a use for yet).
-- - dedupe_key: one open or closed exception per row and cause (the live COD, and the COD sent and accepted at the time).
-- - Closing an exception (ONE-62) has no route yet; the columns exist with the same shape as shipment_exceptions.
-- No trigger and no function: lsc_app may only read and insert (no update, no delete); the grant to close an exception comes
-- with its route (ONE-62).
-- Lock order (Round 27): the only foreign key that locks a row is the one to the carrier result, which carries the order
-- id too (so no FOR KEY SHARE on the order row is taken, which would invert 'orders by id, then carrier rows by id').

CREATE UNIQUE INDEX carrier_batch_results_id_order_key ON carrier_batch_results (tenant_id, id, order_id);

CREATE TABLE carrier_result_exceptions (
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id     uuid NOT NULL,
  order_id      uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('POST_SUBMISSION_FINANCIAL_CHANGE')),
  detail        jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
  dedupe_key    text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
  resolution    text CHECK (resolution IS NULL OR length(btrim(resolution)) BETWEEN 1 AND 500),
  resolved_by   uuid REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at   timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, result_id, dedupe_key),
  FOREIGN KEY (tenant_id, result_id, order_id) REFERENCES carrier_batch_results (tenant_id, id, order_id),
  CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND resolution IS NOT NULL))
);
CREATE INDEX carrier_result_exceptions_open_idx ON carrier_result_exceptions (tenant_id, status, created_at);
CREATE INDEX carrier_result_exceptions_order_idx ON carrier_result_exceptions (tenant_id, order_id);

ALTER TABLE carrier_result_exceptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON carrier_result_exceptions TO lsc_app
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT ON carrier_result_exceptions TO lsc_app;
