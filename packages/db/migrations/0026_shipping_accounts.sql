-- Phase 8.1: per-shop shipping accounts (PRD FR-SHP-1) and the carrier simulator's own state (ADR-010).
-- Honesty rule: a real carrier account is refused until that carrier is SANDBOX_VERIFIED; until then
-- only simulated accounts exist, and none of them can be written in production (simulation guard).

CREATE TABLE shipping_accounts (
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  carrier_code     text NOT NULL CHECK (carrier_code IN ('GHN', 'GHTK')),
  display_name     text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 100),
  is_simulated     boolean NOT NULL,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  -- Pickup contact (name, phone, address line), sealed: PII field 'shipping.pickup'. Codes stay clear.
  pickup_enc       text NOT NULL CHECK (pickup_enc LIKE 'v1.%'),
  pickup_province  text NOT NULL,
  pickup_ward      text NOT NULL,
  default_service  text NOT NULL DEFAULT 'STANDARD' CHECK (default_service ~ '^[A-Z_]{2,30}$'),
  created_by       uuid NOT NULL REFERENCES users (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  disabled_at      timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, carrier_code, display_name),
  CHECK ((status = 'disabled') = (disabled_at IS NOT NULL))
);
SELECT attach_simulation_guard('shipping_accounts');

-- The simulator's "remote" side: orders it has accepted, keyed by our client order code, so that a
-- lookup after a lost response finds the order (SHP-01) and a resend returns the same waybill.
CREATE TABLE carrier_sim_orders (
  tenant_id            uuid NOT NULL,
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipping_account_id  uuid NOT NULL,
  client_order_code    text NOT NULL,
  waybill              text NOT NULL,
  cod_amount           numeric(19,0) NOT NULL CHECK (cod_amount >= 0),
  draft_hash           text NOT NULL CHECK (draft_hash ~ '^[0-9a-f]{64}$'),
  is_simulated         boolean NOT NULL DEFAULT true CHECK (is_simulated),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, shipping_account_id, client_order_code),
  UNIQUE (tenant_id, waybill),
  FOREIGN KEY (tenant_id, shipping_account_id) REFERENCES shipping_accounts (tenant_id, id)
);
SELECT attach_simulation_guard('carrier_sim_orders');

-- Scripted faults for tests and demos, consumed in order by the next carrier calls of the account.
CREATE TABLE carrier_sim_faults (
  tenant_id            uuid NOT NULL,
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipping_account_id  uuid NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('TIMEOUT_AFTER_CREATE', 'TIMEOUT_BEFORE_CREATE', 'HTTP_5XX', 'REJECT', 'MALFORMED', 'COD_MISMATCH', 'LOOKUP_UNAVAILABLE')),
  is_simulated         boolean NOT NULL DEFAULT true CHECK (is_simulated),
  created_at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  consumed_at          timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, shipping_account_id) REFERENCES shipping_accounts (tenant_id, id)
);
CREATE INDEX carrier_sim_faults_next_idx ON carrier_sim_faults (tenant_id, shipping_account_id, created_at) WHERE consumed_at IS NULL;
SELECT attach_simulation_guard('carrier_sim_faults');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shipping_accounts', 'carrier_sim_orders', 'carrier_sim_faults'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON shipping_accounts, carrier_sim_orders, carrier_sim_faults TO lsc_app;
GRANT UPDATE (status, disabled_at) ON shipping_accounts TO lsc_app;
GRANT UPDATE (consumed_at) ON carrier_sim_faults TO lsc_app;
