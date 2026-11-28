-- Phase 8.5: the manual fallback (EXCEL_EXPORT_SPECIFICATION §7). A shop uploaded File B to a carrier
-- portal by hand; the portal's result file (our order reference → waybill) is imported here. Only items that
-- are APPROVED and not yet submitted are matched (EXP-12); everything else is listed for review.

-- A submission can now come from an import instead of an API call: no shipping account, any carrier code.
ALTER TABLE carrier_batch_results ADD COLUMN source text NOT NULL DEFAULT 'API' CHECK (source IN ('API', 'MANUAL_IMPORT'));
ALTER TABLE carrier_batch_results ALTER COLUMN shipping_account_id DROP NOT NULL;
ALTER TABLE carrier_batch_results ADD CONSTRAINT carrier_batch_results_account_by_source CHECK ((source = 'API') = (shipping_account_id IS NOT NULL));
ALTER TABLE carrier_batch_results DROP CONSTRAINT carrier_batch_results_carrier_code_check;
ALTER TABLE carrier_batch_results ADD CONSTRAINT carrier_batch_results_carrier_code_check CHECK (carrier_code ~ '^[A-Z0-9_]{2,20}$');
-- An imported row is born SUCCEEDED; the DB-4/DB-6 trigger still checks it on insert.
ALTER TABLE carrier_batch_results ADD CONSTRAINT carrier_batch_results_import_succeeded CHECK (source = 'API' OR status = 'SUCCEEDED');

ALTER TABLE shipments ALTER COLUMN shipping_account_id DROP NOT NULL;
ALTER TABLE shipments DROP CONSTRAINT shipments_carrier_code_check;
ALTER TABLE shipments ADD CONSTRAINT shipments_carrier_code_check CHECK (carrier_code ~ '^[A-Z0-9_]{2,20}$');

CREATE TABLE carrier_result_imports (
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id       uuid NOT NULL,
  carrier_code     text NOT NULL CHECK (carrier_code ~ '^[A-Z0-9_]{2,20}$'),
  format           text NOT NULL CHECK (format IN ('GENERIC_CSV')),
  filename         text NOT NULL CHECK (length(btrim(filename)) BETWEEN 1 AND 200),
  file_sha256      text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  storage_key      text NOT NULL,
  row_count        int NOT NULL CHECK (row_count >= 0),
  matched_count    int NOT NULL CHECK (matched_count >= 0),
  review_count     int NOT NULL CHECK (review_count >= 0),
  uploaded_by      uuid NOT NULL REFERENCES users (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- The same file is imported once per version.
  UNIQUE (tenant_id, version_id, file_sha256),
  FOREIGN KEY (tenant_id, version_id) REFERENCES order_export_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, storage_key) REFERENCES stored_files (tenant_id, storage_key),
  CHECK (matched_count + review_count = row_count)
);

CREATE TABLE carrier_result_import_rows (
  tenant_id         uuid NOT NULL,
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id         uuid NOT NULL,
  line_no           int NOT NULL CHECK (line_no >= 2),
  order_ref         text NOT NULL,
  waybill           text NOT NULL,
  cod_reported      numeric(19,0),
  outcome           text NOT NULL CHECK (outcome IN ('MATCHED', 'UNKNOWN_ORDER_REF', 'NOT_APPROVED', 'ALREADY_SUBMITTED', 'DUPLICATE_IN_FILE', 'WAYBILL_IN_USE', 'INVALID_ROW')),
  detail            text CHECK (detail IS NULL OR length(detail) <= 300),
  approval_item_id  uuid,
  result_id         uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, import_id, line_no),
  FOREIGN KEY (tenant_id, import_id) REFERENCES carrier_result_imports (tenant_id, id),
  FOREIGN KEY (tenant_id, approval_item_id) REFERENCES approval_items (tenant_id, id),
  FOREIGN KEY (tenant_id, result_id) REFERENCES carrier_batch_results (tenant_id, id),
  CHECK ((outcome = 'MATCHED') = (result_id IS NOT NULL))
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['carrier_result_imports', 'carrier_result_import_rows'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- Append-only.
GRANT SELECT, INSERT ON carrier_result_imports, carrier_result_import_rows TO lsc_app;
