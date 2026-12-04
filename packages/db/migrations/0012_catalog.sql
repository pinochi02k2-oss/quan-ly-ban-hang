-- Phase 6.1: products and variants (DATABASE_DESIGN §2.3). Money is numeric(19,0) whole VND (ADR-003).
-- Not a warehouse system: only a sellable quantity per variant (assumption A-7).

CREATE TABLE products (
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  description  text CHECK (description IS NULL OR length(description) <= 5000),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version      int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by   uuid REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX products_tenant_status_idx ON products (tenant_id, status);

CREATE TABLE product_variants (
  tenant_id     uuid NOT NULL,
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    uuid NOT NULL,
  sku           text NOT NULL CHECK (sku ~ '^[A-Za-z0-9._-]{1,64}$'),
  attributes    jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(attributes) = 'object'),
  price         numeric(19,0) NOT NULL CHECK (price >= 0),
  currency      char(3) NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
  weight_g      int CHECK (weight_g IS NULL OR weight_g BETWEEN 1 AND 100000),
  sellable_qty  int NOT NULL DEFAULT 0 CHECK (sellable_qty >= 0),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version       int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sku),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);
CREATE INDEX product_variants_product_idx ON product_variants (tenant_id, product_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['products', 'product_variants'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- No DELETE: products and variants are archived, never deleted (orders keep referencing them).
GRANT SELECT, INSERT, UPDATE ON products, product_variants TO lsc_app;
