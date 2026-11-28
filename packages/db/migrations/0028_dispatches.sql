-- Phase 8.3: dispatching an approved version to a carrier, item by item, and retrying failed items only
-- (PRD FR-SHP-2, APR-06). A dispatch lists exactly the approval items it will submit; each is processed
-- once by a queued job (SubmitApprovedItem); the version ends SUBMITTED or PARTIALLY_SUBMITTED.

-- A partially submitted version may go back to SUBMITTING for a retry of its failed items.
CREATE OR REPLACE FUNCTION order_export_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.batch_id, NEW.version_no, NEW.content_hash, NEW.calc_version, NEW.order_count, NEW.order_ids, NEW.is_simulated, NEW.generated_by, NEW.generated_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.batch_id, OLD.version_no, OLD.content_hash, OLD.calc_version, OLD.order_count, OLD.order_ids, OLD.is_simulated, OLD.generated_by, OLD.generated_at) THEN
    RAISE EXCEPTION 'order_export_versions: a version is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'GENERATED'           AND NEW.status IN ('PENDING_APPROVAL', 'STALE', 'SUPERSEDED')) OR
       (OLD.status = 'PENDING_APPROVAL'    AND NEW.status IN ('APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'STALE', 'SUPERSEDED')) OR
       (OLD.status IN ('APPROVED', 'PARTIALLY_APPROVED') AND NEW.status IN ('SUBMITTING', 'STALE', 'SUPERSEDED')) OR
       (OLD.status = 'REJECTED'            AND NEW.status IN ('STALE', 'SUPERSEDED')) OR
       (OLD.status = 'SUBMITTING'          AND NEW.status IN ('SUBMITTED', 'PARTIALLY_SUBMITTED')) OR
       (OLD.status = 'PARTIALLY_SUBMITTED' AND NEW.status = 'SUBMITTING') OR
       (OLD.status = 'STALE'               AND NEW.status = 'SUPERSEDED')) THEN
    RAISE EXCEPTION 'order_export_versions: transition % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE carrier_dispatches (
  tenant_id            uuid NOT NULL REFERENCES tenants (id),
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id           uuid NOT NULL,
  decision_id          uuid NOT NULL,
  shipping_account_id  uuid NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('INITIAL', 'RETRY_FAILED')),
  item_count           int NOT NULL CHECK (item_count >= 1),
  succeeded_count      int,
  not_submitted_count  int,
  requested_by         uuid NOT NULL REFERENCES users (id),
  created_at           timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at         timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, version_id) REFERENCES order_export_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, decision_id) REFERENCES approval_decisions (tenant_id, id),
  FOREIGN KEY (tenant_id, shipping_account_id) REFERENCES shipping_accounts (tenant_id, id),
  CHECK ((completed_at IS NULL) = (succeeded_count IS NULL))
);
-- At most one dispatch of a version in flight.
CREATE UNIQUE INDEX carrier_dispatches_one_open ON carrier_dispatches (tenant_id, version_id) WHERE completed_at IS NULL;
-- At most one initial dispatch per version; later ones are retries of failed items.
CREATE UNIQUE INDEX carrier_dispatches_one_initial ON carrier_dispatches (tenant_id, version_id) WHERE kind = 'INITIAL';

CREATE TABLE carrier_dispatch_items (
  tenant_id         uuid NOT NULL,
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_id       uuid NOT NULL,
  approval_item_id  uuid NOT NULL,
  status            text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DONE')),
  outcome           text CHECK (outcome IS NULL OR length(outcome) BETWEEN 1 AND 200),
  -- Our own try counter (outbox retry limits differ between the inline relay and BullMQ).
  tries             int NOT NULL DEFAULT 0 CHECK (tries >= 0),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, dispatch_id, approval_item_id),
  FOREIGN KEY (tenant_id, dispatch_id) REFERENCES carrier_dispatches (tenant_id, id),
  FOREIGN KEY (tenant_id, approval_item_id) REFERENCES approval_items (tenant_id, id),
  CHECK ((status = 'DONE') = (outcome IS NOT NULL))
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['carrier_dispatches', 'carrier_dispatch_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON carrier_dispatches, carrier_dispatch_items TO lsc_app;
GRANT UPDATE (succeeded_count, not_submitted_count, completed_at) ON carrier_dispatches TO lsc_app;
GRANT UPDATE (status, outcome, tries, updated_at) ON carrier_dispatch_items TO lsc_app;
