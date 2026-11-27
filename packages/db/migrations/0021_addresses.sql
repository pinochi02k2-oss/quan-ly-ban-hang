-- Phase 7.2: administrative-unit dataset (post-2025 two-level structure), carrier area mappings and
-- per-order address validation logs (EXCEL_EXPORT_SPECIFICATION §2.4, TEST ADDR-01..04).
-- Reference data is global and versioned; it is loaded by the platform with `npm run db:load-admin-units`
-- (admin connection) and only read by the runtime role.

CREATE TABLE admin_unit_datasets (
  version         text PRIMARY KEY CHECK (version ~ '^[A-Za-z0-9._-]{1,40}$'),
  source          text NOT NULL,
  license         text NOT NULL,
  sha256          text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  province_count  int NOT NULL CHECK (province_count > 0),
  ward_count      int NOT NULL CHECK (ward_count > 0),
  -- NOT_VERIFIED until the founder checks it against the official publication.
  readiness       text NOT NULL DEFAULT 'NOT_VERIFIED' CHECK (readiness IN ('NOT_VERIFIED', 'VERIFIED')),
  is_active       boolean NOT NULL DEFAULT false,
  loaded_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX admin_unit_datasets_one_active ON admin_unit_datasets ((true)) WHERE is_active;

CREATE TABLE admin_provinces (
  dataset_version  text NOT NULL REFERENCES admin_unit_datasets (version),
  code             text NOT NULL CHECK (code ~ '^[0-9]{2}$'),
  full_name        text NOT NULL,
  PRIMARY KEY (dataset_version, code)
);

CREATE TABLE admin_wards (
  dataset_version  text NOT NULL,
  code             text NOT NULL CHECK (code ~ '^[0-9]{5}$'),
  province_code    text NOT NULL,
  full_name        text NOT NULL,
  PRIMARY KEY (dataset_version, code),
  FOREIGN KEY (dataset_version, province_code) REFERENCES admin_provinces (dataset_version, code)
);
CREATE INDEX admin_wards_province_idx ON admin_wards (dataset_version, province_code);

-- Carrier-specific area ids (GHN district/ward ids, …). Published by the platform per carrier once its
-- mapping is obtained (Phase 8); a missing row means the carrier cannot be addressed automatically.
CREATE TABLE carrier_area_mappings (
  carrier_code        text NOT NULL CHECK (carrier_code ~ '^[A-Z0-9_]{2,20}$'),
  dataset_version     text NOT NULL,
  ward_code           text NOT NULL,
  carrier_province_id text,
  carrier_district_id text,
  carrier_ward_id     text NOT NULL,
  verified            boolean NOT NULL DEFAULT false,
  PRIMARY KEY (carrier_code, dataset_version, ward_code),
  FOREIGN KEY (dataset_version, ward_code) REFERENCES admin_wards (dataset_version, code)
);

GRANT SELECT ON admin_unit_datasets, admin_provinces, admin_wards, carrier_area_mappings TO lsc_app;

CREATE TABLE address_validation_logs (
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         uuid NOT NULL,
  order_version    int NOT NULL,
  run_id           uuid,
  dataset_version  text,
  carrier_code     text,
  result           text NOT NULL CHECK (result IN ('VALID', 'NEEDS_REVIEW', 'INVALID')),
  reasons          text[] NOT NULL DEFAULT '{}',
  validated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES consolidation_runs (tenant_id, id),
  CHECK ((result = 'VALID') = (cardinality(reasons) = 0))
);
CREATE INDEX address_validation_logs_order_idx ON address_validation_logs (tenant_id, order_id, validated_at DESC);

ALTER TABLE address_validation_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON address_validation_logs TO lsc_app
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
-- Append-only.
GRANT SELECT, INSERT ON address_validation_logs TO lsc_app;
