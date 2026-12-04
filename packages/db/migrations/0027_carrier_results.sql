-- Phase 8.2: one carrier submission per approved export item (INTEGRATION_SPECIFICATION §3,
-- ORDER_APPROVAL_WORKFLOW §7 layer 3). The row is written BEFORE the carrier call and is the
-- idempotency record: retries reuse it, a lost answer is looked up, never blindly resent.

CREATE TABLE carrier_batch_results (
  tenant_id             uuid NOT NULL REFERENCES tenants (id),
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  approval_item_id      uuid NOT NULL,
  decision_id           uuid NOT NULL,
  version_id            uuid NOT NULL,
  export_item_id        uuid NOT NULL,
  order_id              uuid NOT NULL,
  shipping_account_id   uuid NOT NULL,
  carrier_code          text NOT NULL CHECK (carrier_code IN ('GHN', 'GHTK')),
  client_order_code     text NOT NULL,
  status                text NOT NULL CHECK (status IN ('REQUESTING', 'SUCCEEDED', 'FAILED_RETRYABLE', 'FAILED_FINAL', 'UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION')),
  cod_sent              numeric(19,0) NOT NULL CHECK (cod_sent >= 0),
  cod_accepted          numeric(19,0),
  waybill               text,
  last_error_code       text,
  exception_code        text CHECK (exception_code IS NULL OR exception_code IN ('CARRIER_COD_MISMATCH')),
  attempts              int NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  lease_until           timestamptz,
  is_simulated          boolean NOT NULL,
  created_by            uuid REFERENCES users (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- The idempotency key is the export item: one submission record per item, ever.
  UNIQUE (tenant_id, export_item_id),
  UNIQUE (tenant_id, client_order_code),
  FOREIGN KEY (tenant_id, approval_item_id) REFERENCES approval_items (tenant_id, id),
  FOREIGN KEY (tenant_id, decision_id) REFERENCES approval_decisions (tenant_id, id),
  FOREIGN KEY (tenant_id, version_id) REFERENCES order_export_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, export_item_id) REFERENCES order_export_items (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, shipping_account_id) REFERENCES shipping_accounts (tenant_id, id),
  CHECK ((status = 'SUCCEEDED') = (waybill IS NOT NULL)),
  CHECK (status <> 'SUCCEEDED' OR cod_accepted IS NOT NULL)
);
-- DB-5: at most one successful waybill per export item, and a waybill is never reused.
CREATE UNIQUE INDEX carrier_batch_results_one_success ON carrier_batch_results (tenant_id, export_item_id) WHERE status = 'SUCCEEDED';
CREATE UNIQUE INDEX carrier_batch_results_waybill ON carrier_batch_results (tenant_id, carrier_code, waybill) WHERE waybill IS NOT NULL;
SELECT attach_simulation_guard('carrier_batch_results');

-- DB-4 and DB-6, checked whenever a submission is (re)started: the approval item is APPROVED, its decision
-- is not invalidated, the version is the batch's current one and not stale, everything belongs together,
-- and the COD sent is exactly the frozen final_cod. Hard-coded; no setting can relax it.
CREATE FUNCTION carrier_batch_results_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE f record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.tenant_id, NEW.approval_item_id, NEW.decision_id, NEW.version_id, NEW.export_item_id, NEW.order_id, NEW.shipping_account_id, NEW.carrier_code, NEW.client_order_code, NEW.cod_sent, NEW.is_simulated, NEW.created_at)
       IS DISTINCT FROM (OLD.tenant_id, OLD.approval_item_id, OLD.decision_id, OLD.version_id, OLD.export_item_id, OLD.order_id, OLD.shipping_account_id, OLD.carrier_code, OLD.client_order_code, OLD.cod_sent, OLD.is_simulated, OLD.created_at) THEN
      RAISE EXCEPTION 'carrier_batch_results: submission facts are immutable' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.status = 'SUCCEEDED' AND NEW.status IS DISTINCT FROM 'SUCCEEDED' THEN
      RAISE EXCEPTION 'carrier_batch_results: a successful submission is final' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.status = 'FAILED_FINAL' AND NEW.status IS DISTINCT FROM 'FAILED_FINAL' THEN
      RAISE EXCEPTION 'carrier_batch_results: a final failure is final' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status <> 'REQUESTING' OR OLD.status = 'REQUESTING' THEN
      RETURN NEW; -- recording an outcome: the approval was checked when the request started
    END IF;
  END IF;
  SELECT ai.outcome, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id,
         d.resulting_status, (inv.id IS NOT NULL) AS invalidated,
         v.status AS version_status, b.current_version_id, e.final_cod
    INTO f
    FROM approval_items ai
    JOIN approval_decisions d ON d.tenant_id = ai.tenant_id AND d.id = ai.decision_id
    LEFT JOIN approval_invalidations inv ON inv.tenant_id = d.tenant_id AND inv.decision_id = d.id
    JOIN order_export_versions v ON v.tenant_id = ai.tenant_id AND v.id = ai.version_id
    JOIN order_export_batches b ON b.tenant_id = v.tenant_id AND b.id = v.batch_id
    JOIN order_export_items e ON e.tenant_id = ai.tenant_id AND e.id = ai.export_item_id
   WHERE ai.tenant_id = NEW.tenant_id AND ai.id = NEW.approval_item_id;
  IF NOT FOUND OR f.outcome <> 'APPROVED' OR f.resulting_status NOT IN ('APPROVED', 'PARTIALLY_APPROVED') OR f.invalidated
     OR f.version_status NOT IN ('APPROVED', 'PARTIALLY_APPROVED', 'SUBMITTING', 'PARTIALLY_SUBMITTED')
     OR f.current_version_id IS DISTINCT FROM f.version_id
     OR (f.decision_id, f.version_id, f.export_item_id, f.order_id) IS DISTINCT FROM (NEW.decision_id, NEW.version_id, NEW.export_item_id, NEW.order_id) THEN
    RAISE EXCEPTION 'DB-4: no carrier submission without an APPROVED, non-invalidated item of the current version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.cod_sent <> f.final_cod THEN
    RAISE EXCEPTION 'DB-6: cod_sent must equal the frozen final_cod' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_batch_results_guard BEFORE INSERT OR UPDATE ON carrier_batch_results FOR EACH ROW EXECUTE FUNCTION carrier_batch_results_guard();

ALTER TABLE carrier_batch_results ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON carrier_batch_results TO lsc_app
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT ON carrier_batch_results TO lsc_app;
GRANT UPDATE (status, cod_accepted, waybill, last_error_code, exception_code, attempts, lease_until, updated_at) ON carrier_batch_results TO lsc_app;
