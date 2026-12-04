-- Phase 8.6: carrier COD remittance reconciliation (DISCOVERY_AND_ARCHITECTURE §7 step 5: MATCHED / SHORT / OVER / MISSING;
-- Q-F3). A carrier pays out the COD it collected, usually net of its fees. Each remittance line is matched
-- to a shipment by waybill and the collected COD is compared with the shipment's COD; fees are kept apart
-- and never change the comparison. The order ledger is not touched (COD settlement entries come later).

ALTER TABLE shipment_exceptions DROP CONSTRAINT shipment_exceptions_kind_check;
ALTER TABLE shipment_exceptions ADD CONSTRAINT shipment_exceptions_kind_check CHECK (kind IN ('INVALID_TRANSITION', 'UNKNOWN_CARRIER_STATUS', 'CARRIER_COD_MISMATCH', 'POST_SUBMISSION_FINANCIAL_CHANGE', 'COD_REMITTANCE_DIFFERENCE'));

CREATE TABLE cod_remittance_runs (
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  carrier_code     text NOT NULL CHECK (carrier_code ~ '^[A-Z0-9_]{2,20}$'),
  format           text NOT NULL CHECK (format IN ('GENERIC_CSV')),
  filename         text NOT NULL CHECK (length(btrim(filename)) BETWEEN 1 AND 200),
  file_sha256      text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  storage_key      text NOT NULL,
  line_count       int NOT NULL CHECK (line_count >= 0),
  matched_count    int NOT NULL CHECK (matched_count >= 0),
  difference_count int NOT NULL CHECK (difference_count >= 0),
  review_count     int NOT NULL CHECK (review_count >= 0),
  total_collected  numeric(19,0) NOT NULL CHECK (total_collected >= 0),
  total_fees       numeric(19,0) NOT NULL CHECK (total_fees >= 0),
  total_net        numeric(19,0) NOT NULL,
  uploaded_by      uuid NOT NULL REFERENCES users (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- A remittance statement is imported once.
  UNIQUE (tenant_id, file_sha256),
  FOREIGN KEY (tenant_id, storage_key) REFERENCES stored_files (tenant_id, storage_key),
  CHECK (matched_count + difference_count + review_count = line_count),
  CHECK (total_net = total_collected - total_fees)
);

CREATE TABLE cod_remittance_lines (
  tenant_id      uuid NOT NULL,
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id         uuid NOT NULL,
  line_no        int NOT NULL CHECK (line_no >= 2),
  waybill        text NOT NULL,
  shipment_id    uuid,
  expected_cod   numeric(19,0) CHECK (expected_cod IS NULL OR expected_cod >= 0),
  collected      numeric(19,0) CHECK (collected IS NULL OR collected >= 0),
  fee            numeric(19,0) CHECK (fee IS NULL OR fee >= 0),
  difference     numeric(19,0),
  outcome        text NOT NULL CHECK (outcome IN ('MATCHED', 'SHORT', 'OVER', 'UNKNOWN_WAYBILL', 'NOT_DELIVERED', 'ALREADY_REMITTED', 'DUPLICATE_IN_FILE', 'INVALID_ROW')),
  detail         text CHECK (detail IS NULL OR length(detail) <= 300),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, run_id, line_no),
  FOREIGN KEY (tenant_id, run_id) REFERENCES cod_remittance_runs (tenant_id, id),
  FOREIGN KEY (tenant_id, shipment_id) REFERENCES shipments (tenant_id, id),
  CHECK ((outcome IN ('MATCHED', 'SHORT', 'OVER')) = (shipment_id IS NOT NULL AND expected_cod IS NOT NULL AND collected IS NOT NULL AND difference IS NOT NULL)),
  CHECK (difference IS NULL OR difference = collected - expected_cod),
  CHECK (outcome <> 'MATCHED' OR difference = 0),
  CHECK (outcome <> 'SHORT' OR difference < 0),
  CHECK (outcome <> 'OVER' OR difference > 0)
);
-- A shipment is remitted once: a second statement listing it is ALREADY_REMITTED, not a second settlement.
CREATE UNIQUE INDEX cod_remittance_lines_one_per_shipment ON cod_remittance_lines (tenant_id, shipment_id) WHERE outcome IN ('MATCHED', 'SHORT', 'OVER');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cod_remittance_runs', 'cod_remittance_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- Append-only.
GRANT SELECT, INSERT ON cod_remittance_runs, cod_remittance_lines TO lsc_app;
