-- Phase 8.4: shipments, their tracking events and exceptions (PRD FR-TRK-1/2, AUTOMATION_WORKFLOWS §4).
-- A shipment exists for every SUCCEEDED carrier submission. Events are append-only; the status moves only
-- along the state machine; anything that does not fit goes to an exception for a person, never silently.

-- Raw carrier statuses → normalized, per status profile. Only the simulator's profile is seeded: no real
-- carrier status list is claimed before that carrier is verified (8.7).
CREATE TABLE carrier_status_mappings (
  profile     text NOT NULL CHECK (profile ~ '^[A-Z0-9_]{2,20}$'),
  raw_status  text NOT NULL CHECK (length(raw_status) BETWEEN 1 AND 100),
  normalized  text NOT NULL CHECK (normalized IN ('CREATED', 'PICKUP_PENDING', 'PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED', 'CANCELLED')),
  PRIMARY KEY (profile, raw_status)
);
GRANT SELECT ON carrier_status_mappings TO lsc_app;
INSERT INTO carrier_status_mappings (profile, raw_status, normalized) VALUES
  ('SIM', 'sim.created', 'CREATED'),
  ('SIM', 'sim.pickup_pending', 'PICKUP_PENDING'),
  ('SIM', 'sim.picked_up', 'PICKED_UP'),
  ('SIM', 'sim.in_transit', 'IN_TRANSIT'),
  ('SIM', 'sim.at_hub', 'AT_DELIVERY_HUB'),
  ('SIM', 'sim.out_for_delivery', 'OUT_FOR_DELIVERY'),
  ('SIM', 'sim.delivered', 'DELIVERED'),
  ('SIM', 'sim.delivery_failed', 'DELIVERY_FAILED'),
  ('SIM', 'sim.returning', 'RETURNING'),
  ('SIM', 'sim.returned', 'RETURNED'),
  ('SIM', 'sim.cancelled', 'CANCELLED');

CREATE TABLE shipments (
  tenant_id            uuid NOT NULL REFERENCES tenants (id),
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id            uuid NOT NULL,
  version_id           uuid NOT NULL,
  export_item_id       uuid NOT NULL,
  order_id             uuid NOT NULL,
  shipping_account_id  uuid NOT NULL,
  carrier_code         text NOT NULL CHECK (carrier_code IN ('GHN', 'GHTK')),
  waybill              text NOT NULL,
  status               text NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED', 'PICKUP_PENDING', 'PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED', 'CANCELLED')),
  -- The COD the carrier accepted (normally = the frozen final_cod; a difference is a CARRIER_COD_MISMATCH exception).
  cod_amount           numeric(19,0) NOT NULL CHECK (cod_amount >= 0),
  last_event_at        timestamptz,
  is_simulated         boolean NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, result_id),
  UNIQUE (tenant_id, carrier_code, waybill),
  FOREIGN KEY (tenant_id, result_id) REFERENCES carrier_batch_results (tenant_id, id),
  FOREIGN KEY (tenant_id, version_id) REFERENCES order_export_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, export_item_id) REFERENCES order_export_items (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, shipping_account_id) REFERENCES shipping_accounts (tenant_id, id)
);
CREATE INDEX shipments_status_idx ON shipments (tenant_id, status);
SELECT attach_simulation_guard('shipments');

-- The state machine, in the database too: the status only moves along an allowed edge (FR-TRK-2).
CREATE FUNCTION shipment_transition_allowed(p_from text, p_to text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT (p_from, p_to) IN (
    ('CREATED', 'PICKUP_PENDING'), ('CREATED', 'PICKED_UP'), ('CREATED', 'CANCELLED'),
    ('PICKUP_PENDING', 'PICKED_UP'), ('PICKUP_PENDING', 'CANCELLED'),
    ('PICKED_UP', 'IN_TRANSIT'), ('PICKED_UP', 'AT_DELIVERY_HUB'), ('PICKED_UP', 'RETURNING'),
    ('IN_TRANSIT', 'AT_DELIVERY_HUB'), ('IN_TRANSIT', 'OUT_FOR_DELIVERY'), ('IN_TRANSIT', 'RETURNING'),
    ('AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY'), ('AT_DELIVERY_HUB', 'IN_TRANSIT'), ('AT_DELIVERY_HUB', 'RETURNING'),
    ('OUT_FOR_DELIVERY', 'DELIVERED'), ('OUT_FOR_DELIVERY', 'DELIVERY_FAILED'),
    ('DELIVERY_FAILED', 'OUT_FOR_DELIVERY'), ('DELIVERY_FAILED', 'AT_DELIVERY_HUB'), ('DELIVERY_FAILED', 'RETURNING'),
    ('RETURNING', 'RETURNED'))
$$;

CREATE FUNCTION shipments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.result_id, NEW.version_id, NEW.export_item_id, NEW.order_id, NEW.shipping_account_id, NEW.carrier_code, NEW.waybill, NEW.cod_amount, NEW.is_simulated, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.result_id, OLD.version_id, OLD.export_item_id, OLD.order_id, OLD.shipping_account_id, OLD.carrier_code, OLD.waybill, OLD.cod_amount, OLD.is_simulated, OLD.created_at) THEN
    RAISE EXCEPTION 'shipments: facts are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT shipment_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'shipments: transition % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipments_guard BEFORE UPDATE ON shipments FOR EACH ROW EXECUTE FUNCTION shipments_guard();

CREATE TABLE shipment_events (
  tenant_id          uuid NOT NULL,
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id        uuid NOT NULL,
  source             text NOT NULL CHECK (source IN ('WEBHOOK', 'POLL', 'MANUAL')),
  carrier_event_id   text NOT NULL CHECK (length(carrier_event_id) BETWEEN 1 AND 200),
  carrier_status_raw text NOT NULL CHECK (length(carrier_status_raw) BETWEEN 1 AND 100),
  normalized_status  text,
  occurred_at        timestamptz NOT NULL,
  outcome            text NOT NULL CHECK (outcome IN ('APPLIED', 'NO_CHANGE', 'OUT_OF_ORDER', 'INVALID_TRANSITION', 'UNKNOWN_STATUS')),
  received_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  -- Dedupe: a carrier event is stored once, however often it is delivered or polled.
  UNIQUE (tenant_id, shipment_id, carrier_event_id),
  FOREIGN KEY (tenant_id, shipment_id) REFERENCES shipments (tenant_id, id)
);
CREATE INDEX shipment_events_shipment_idx ON shipment_events (tenant_id, shipment_id, occurred_at);

CREATE TABLE shipment_exceptions (
  tenant_id     uuid NOT NULL,
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id   uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('INVALID_TRANSITION', 'UNKNOWN_CARRIER_STATUS', 'CARRIER_COD_MISMATCH', 'POST_SUBMISSION_FINANCIAL_CHANGE')),
  detail        jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
  -- One open exception per shipment, kind and cause (a repeated cause is not a new exception).
  dedupe_key    text NOT NULL,
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
  resolution    text CHECK (resolution IS NULL OR length(btrim(resolution)) BETWEEN 1 AND 500),
  resolved_by   uuid REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at   timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, shipment_id, dedupe_key),
  FOREIGN KEY (tenant_id, shipment_id) REFERENCES shipments (tenant_id, id),
  CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND resolution IS NOT NULL))
);
CREATE INDEX shipment_exceptions_open_idx ON shipment_exceptions (tenant_id, status, created_at);

-- The simulator's tracking feed (what a carrier would report for a waybill).
CREATE TABLE carrier_sim_events (
  tenant_id            uuid NOT NULL,
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipping_account_id  uuid NOT NULL,
  waybill              text NOT NULL,
  raw_status           text NOT NULL,
  occurred_at          timestamptz NOT NULL,
  is_simulated         boolean NOT NULL DEFAULT true CHECK (is_simulated),
  created_at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, shipping_account_id) REFERENCES shipping_accounts (tenant_id, id)
);
CREATE INDEX carrier_sim_events_waybill_idx ON carrier_sim_events (tenant_id, shipping_account_id, waybill, created_at);
SELECT attach_simulation_guard('carrier_sim_events');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shipments', 'shipment_events', 'shipment_exceptions', 'carrier_sim_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON shipments, shipment_events, shipment_exceptions, carrier_sim_events TO lsc_app;
GRANT UPDATE (status, last_event_at, updated_at) ON shipments TO lsc_app;
GRANT UPDATE (status, resolution, resolved_by, resolved_at) ON shipment_exceptions TO lsc_app;
