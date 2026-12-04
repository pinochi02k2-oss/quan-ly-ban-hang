-- Phase 9.4: explainable customer risk (directive §7, AUTOMATION_WORKFLOWS §6). Risk is a list of facts about a
-- customer — a failed delivery and its reason, a return, an unreachable confirmation call, an order paid on
-- delivery — weighted by the shop's approved policy when it is read. Nothing here labels anyone: there is no
-- "fraud" column, and no event changes a customer, an order or a payment. A person decides.

ALTER TABLE automation_policies DROP CONSTRAINT automation_policies_key_check;
ALTER TABLE automation_policies ADD CONSTRAINT automation_policies_key_check CHECK (key IN ('shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai', 'messaging', 'risk'));

CREATE TABLE customer_risk_events (
  tenant_id    uuid NOT NULL,
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL,
  order_id     uuid,
  kind         text NOT NULL CHECK (kind IN ('DELIVERY_FAILED', 'RETURNED', 'UNREACHABLE_CONFIRMATION', 'PAID_ON_TIME')),
  -- What produced it: a shipment (one event per kind and shipment) or a person (manual entries).
  source_type  text NOT NULL CHECK (source_type IN ('SHIPMENT', 'MANUAL')),
  source_ref   text NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 200),
  -- The explanation shown with the score: the carrier's status or the staff note. Never personal data.
  reason       text CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 300),
  occurred_at  timestamptz NOT NULL,
  recorded_by  uuid REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, kind, source_ref),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  -- A manual entry is always someone's, and people record only what a carrier cannot: an unreachable call.
  CHECK (source_type <> 'MANUAL' OR (recorded_by IS NOT NULL AND kind = 'UNREACHABLE_CONFIRMATION'))
);
CREATE INDEX customer_risk_events_customer_idx ON customer_risk_events (tenant_id, customer_id, occurred_at DESC);

ALTER TABLE customer_risk_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customer_risk_events TO lsc_app
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());

-- Append-only: no UPDATE or DELETE grant.
GRANT SELECT, INSERT ON customer_risk_events TO lsc_app;
