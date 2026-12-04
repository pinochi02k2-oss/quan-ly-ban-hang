-- Phase 7.5: export files (File A shop summary, File B carrier import), their bytes, and carrier templates
-- (EXCEL_EXPORT_SPECIFICATION §1, §3–§5). Files are generated only from the frozen version items.

-- Platform-published carrier import templates, versioned and immutable once published.
-- Honesty rule: no carrier template is verified against a real carrier portal yet (readiness NOT_VERIFIED).
CREATE TABLE carrier_templates (
  template_id     text NOT NULL CHECK (template_id ~ '^[A-Z0-9_]{2,40}$'),
  version         int NOT NULL CHECK (version >= 1),
  carrier_code    text NOT NULL CHECK (carrier_code ~ '^[A-Z0-9_]{2,20}$'),
  definition      jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  readiness       text NOT NULL DEFAULT 'NOT_VERIFIED' CHECK (readiness IN ('NOT_VERIFIED', 'VERIFIED')),
  source          text NOT NULL,
  published_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, version)
);
GRANT SELECT ON carrier_templates TO lsc_app;

-- Our own documented layout, for carriers without a template yet (manual upload or copy into a portal).
INSERT INTO carrier_templates (template_id, version, carrier_code, definition, source) VALUES (
  'GENERIC_CARRIER', 1, 'GENERIC',
  '{
    "sheetName": "Don hang",
    "codMax": "100000000",
    "columns": [
      {"header": "Ma don hang",        "field": "orderRef",      "required": true,  "maxLength": 50},
      {"header": "Ten nguoi nhan",     "field": "customerName",  "required": true,  "maxLength": 100},
      {"header": "So dien thoai",      "field": "phone",         "required": true,  "maxLength": 15},
      {"header": "Dia chi",            "field": "addressLine",   "required": true,  "maxLength": 200},
      {"header": "Phuong/Xa",          "field": "wardName",      "required": true,  "maxLength": 100},
      {"header": "Tinh/Thanh pho",     "field": "provinceName",  "required": true,  "maxLength": 100},
      {"header": "Ten hang hoa",       "field": "productsText",  "required": true,  "maxLength": 500},
      {"header": "So luong",           "field": "totalQuantity", "required": true},
      {"header": "Tien thu ho (COD)",  "field": "finalCod",      "required": true},
      {"header": "Gia tri hang hoa",   "field": "merchandiseTotal", "required": true},
      {"header": "Ghi chu",            "field": "deliveryNotes", "required": false, "maxLength": 500}
    ]
  }'::jsonb,
  'LSC generic layout v1 (EXCEL_EXPORT_SPECIFICATION §4); not a real carrier''s format'
);

-- Bytes of generated files. A storage adapter (S3-compatible) can replace this table later; the key layout
-- is already the target one: t/{tenant}/exports/{batch}/{version}/{kind}-{carrier}.xlsx.
CREATE TABLE stored_files (
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  storage_key   text NOT NULL CHECK (storage_key ~ '^t/[0-9a-f-]{36}/'),
  content       bytea NOT NULL,
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size     int NOT NULL CHECK (byte_size > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, storage_key),
  CHECK (octet_length(content) = byte_size)
);

CREATE TABLE export_files (
  tenant_id         uuid NOT NULL,
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id        uuid NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('SHOP_SUMMARY', 'CARRIER_IMPORT')),
  carrier_code      text,
  template_id       text,
  template_version  int,
  storage_key       text NOT NULL,
  sha256            text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size         int NOT NULL CHECK (byte_size > 0),
  row_count         int NOT NULL CHECK (row_count >= 0),
  excluded_count    int NOT NULL DEFAULT 0 CHECK (excluded_count >= 0),
  generated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, version_id) REFERENCES order_export_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, storage_key) REFERENCES stored_files (tenant_id, storage_key),
  FOREIGN KEY (template_id, template_version) REFERENCES carrier_templates (template_id, version),
  CHECK ((kind = 'CARRIER_IMPORT') = (carrier_code IS NOT NULL AND template_id IS NOT NULL AND template_version IS NOT NULL))
);
-- One shop summary and one file per carrier for a version.
CREATE UNIQUE INDEX export_files_one_per_kind ON export_files (tenant_id, version_id, kind, coalesce(carrier_code, ''));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stored_files', 'export_files'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- Write-once.
GRANT SELECT, INSERT ON stored_files, export_files TO lsc_app;
