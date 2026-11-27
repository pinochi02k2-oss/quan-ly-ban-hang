-- Phase 6.5: orders, order items and stock reservations (DATABASE_DESIGN §2.4, PRD FR-ORD-1..4, FR-PRD-2).
-- Money is numeric(19,0) whole VND (ADR-003). Prices are copied from the variant when an item is added
-- (the client never sets a unit price). Only OrderFinancialCalculator derives totals and COD.
--
-- Stock: product_variants.sellable_qty is the quantity still available to sell. Reserving moves units
-- from sellable_qty into an active stock_reservations row in the same transaction, with a guarded
-- UPDATE (sellable_qty >= n), so concurrent orders can never oversell. Units that cannot be reserved
-- leave the item WAITLISTED (FR-PRD-2). Releasing (cancel, removal, quantity decrease) moves them back.

CREATE TABLE orders (
  tenant_id            uuid NOT NULL REFERENCES tenants (id),
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id          uuid NOT NULL,
  -- The livestream foreign key is added in step 6.4 (livestreams table).
  livestream_id        uuid,
  source               text NOT NULL CHECK (source IN ('MANUAL', 'COMMENT', 'REVIEW')),
  -- Idempotent creation: one order per (source, source_ref), e.g. the platform comment that started it.
  source_ref           text CHECK (source_ref IS NULL OR length(source_ref) BETWEEN 1 AND 200),
  status               text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'CONFIRMED', 'CANCELLED')),
  -- Delivery address frozen at the time it was set: encrypted JSON (recipient, phone, line, codes).
  ship_address_enc     text CHECK (ship_address_enc IS NULL OR ship_address_enc LIKE 'v1.%'),
  ship_address_id      uuid,
  ship_province_code   text CHECK (ship_province_code IS NULL OR ship_province_code ~ '^[0-9]{2}$'),
  ship_ward_code       text CHECK (ship_ward_code IS NULL OR ship_ward_code ~ '^[0-9]{5}$'),
  ship_phone_hmac      text CHECK (ship_phone_hmac IS NULL OR ship_phone_hmac ~ '^[0-9a-f]{64}$'),
  shipping_fee         numeric(19,0) NOT NULL DEFAULT 0 CHECK (shipping_fee >= 0),
  order_discount       numeric(19,0) NOT NULL DEFAULT 0 CHECK (order_discount >= 0),
  notes                text CHECK (notes IS NULL OR length(notes) <= 2000),
  exception_codes      text[] NOT NULL DEFAULT '{}',
  cancel_reason        text CHECK (cancel_reason IS NULL OR length(cancel_reason) BETWEEN 1 AND 500),
  cancelled_at         timestamptz,
  version              int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by           uuid REFERENCES users (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, ship_address_id) REFERENCES customer_addresses (tenant_id, id),
  CHECK ((ship_address_enc IS NULL) = (ship_province_code IS NULL) AND (ship_address_enc IS NULL) = (ship_ward_code IS NULL)),
  CHECK ((status = 'CANCELLED') = (cancelled_at IS NOT NULL)),
  CHECK ((source = 'MANUAL') OR source_ref IS NOT NULL)
);
CREATE UNIQUE INDEX orders_source_ref_uq ON orders (tenant_id, source, source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX orders_customer_idx ON orders (tenant_id, customer_id);
CREATE INDEX orders_status_idx ON orders (tenant_id, status, created_at DESC);

CREATE TABLE order_items (
  tenant_id          uuid NOT NULL,
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           uuid NOT NULL,
  variant_id         uuid NOT NULL,
  sku                text NOT NULL,
  product_name       text NOT NULL,
  quantity           int NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  unit_price         numeric(19,0) NOT NULL CHECK (unit_price >= 0),
  line_discount      numeric(19,0) NOT NULL DEFAULT 0 CHECK (line_discount >= 0),
  -- 🔒 One comment never creates more than one order item (AUTOMATION_WORKFLOWS §1).
  source_comment_id  text CHECK (source_comment_id IS NULL OR length(source_comment_id) BETWEEN 1 AND 200),
  status             text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'WAITLISTED', 'REMOVED')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants (tenant_id, id),
  CHECK (line_discount <= unit_price * quantity)
);
CREATE UNIQUE INDEX order_items_source_comment_uq ON order_items (tenant_id, source_comment_id) WHERE source_comment_id IS NOT NULL;
CREATE INDEX order_items_order_idx ON order_items (tenant_id, order_id);

CREATE TABLE stock_reservations (
  tenant_id      uuid NOT NULL,
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id     uuid NOT NULL,
  order_item_id  uuid NOT NULL,
  quantity       int NOT NULL CHECK (quantity >= 1),
  status         text NOT NULL DEFAULT 'RESERVED' CHECK (status IN ('RESERVED', 'RELEASED')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  released_at    timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, variant_id) REFERENCES product_variants (tenant_id, id),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES order_items (tenant_id, id),
  CHECK ((status = 'RELEASED') = (released_at IS NOT NULL))
);
-- At most one active reservation per item; its quantity always equals the item quantity.
CREATE UNIQUE INDEX stock_reservations_active_uq ON stock_reservations (tenant_id, order_item_id) WHERE status = 'RESERVED';
CREATE INDEX stock_reservations_variant_idx ON stock_reservations (tenant_id, variant_id) WHERE status = 'RESERVED';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['orders', 'order_items', 'stock_reservations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- No DELETE: items are REMOVED, reservations RELEASED, orders CANCELLED.
GRANT SELECT, INSERT, UPDATE ON orders, order_items, stock_reservations TO lsc_app;
