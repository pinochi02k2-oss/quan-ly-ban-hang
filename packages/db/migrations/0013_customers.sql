-- Phase 6.2: customers, platform identities and delivery addresses (DATABASE_DESIGN §2.3).
-- PII (SECURITY_AND_PRIVACY §2): phone numbers and address detail lines are stored only as
-- AES-256-GCM ciphertext (*_enc, sealed by the API, bound to the tenant). Phone lookups use a
-- tenant-bound HMAC-SHA256 (*_hmac). Province and ward codes stay in clear text (needed for routing).
-- Address model: the 2025 two-level administrative structure (province → ward); district_code is
-- kept nullable only for legacy data and carriers that still ask for it.

CREATE TABLE customers (
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name  text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 200),
  phone_enc     text CHECK (phone_enc IS NULL OR phone_enc LIKE 'v1.%'),
  phone_hmac    text CHECK (phone_hmac IS NULL OR phone_hmac ~ '^[0-9a-f]{64}$'),
  note          text CHECK (note IS NULL OR length(note) <= 2000),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version       int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by    uuid REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((phone_enc IS NULL) = (phone_hmac IS NULL))
);
-- Not unique: a household may share one phone number.
CREATE INDEX customers_phone_hmac_idx ON customers (tenant_id, phone_hmac) WHERE phone_hmac IS NOT NULL;
CREATE INDEX customers_name_idx ON customers (tenant_id, lower(display_name));

CREATE TABLE customer_identities (
  tenant_id         uuid NOT NULL,
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id       uuid NOT NULL,
  platform          text NOT NULL CHECK (platform IN ('FACEBOOK_PAGE', 'TIKTOK', 'MANUAL')),
  platform_user_id  text NOT NULL CHECK (length(platform_user_id) BETWEEN 1 AND 200),
  display_name      text CHECK (display_name IS NULL OR length(display_name) <= 200),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- One platform account belongs to exactly one customer per shop (comment → customer resolution).
  UNIQUE (tenant_id, platform, platform_user_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);
CREATE INDEX customer_identities_customer_idx ON customer_identities (tenant_id, customer_id);

CREATE TABLE customer_addresses (
  tenant_id          uuid NOT NULL,
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id        uuid NOT NULL,
  recipient_name     text NOT NULL CHECK (length(btrim(recipient_name)) BETWEEN 1 AND 200),
  phone_enc          text NOT NULL CHECK (phone_enc LIKE 'v1.%'),
  phone_hmac         text NOT NULL CHECK (phone_hmac ~ '^[0-9a-f]{64}$'),
  province_code      text NOT NULL CHECK (province_code ~ '^[0-9]{2}$'),
  district_code      text CHECK (district_code IS NULL OR district_code ~ '^[0-9]{3}$'),
  ward_code          text NOT NULL CHECK (ward_code ~ '^[0-9]{5}$'),
  line_enc           text NOT NULL CHECK (line_enc LIKE 'v1.%'),
  -- Checked against the administrative dataset in Phase 7 (address_validation_logs).
  validation_status  text NOT NULL DEFAULT 'unverified' CHECK (validation_status IN ('unverified', 'valid', 'invalid', 'needs_review')),
  is_default         boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version            int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  CHECK (NOT (is_default AND status = 'archived'))
);
CREATE INDEX customer_addresses_customer_idx ON customer_addresses (tenant_id, customer_id);
-- At most one default address per customer.
CREATE UNIQUE INDEX customer_addresses_one_default ON customer_addresses (tenant_id, customer_id) WHERE is_default;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers', 'customer_identities', 'customer_addresses'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- No DELETE: customers and addresses are archived; orders keep their own address snapshots.
-- Erasure requests (PDPL) are handled by a dedicated, audited platform procedure in a later phase.
GRANT SELECT, INSERT, UPDATE ON customers, customer_addresses TO lsc_app;
GRANT SELECT, INSERT ON customer_identities TO lsc_app;
