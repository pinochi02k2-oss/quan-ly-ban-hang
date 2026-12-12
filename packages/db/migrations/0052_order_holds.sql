-- Phase 11 step 12b (docs/phase-11/HOLD_DESIGN_12A.md; ADR-016_T6_TF1_OPTIONS §AX, HD-1 … HD-8; founder decisions of
-- 2026-12-12 on the design and on the 12b plan Q1–Q4): the durable reconciliation hold of an order.
-- - order_holds: one row per order with the current state, OPEN or RESOLVED. CLEAR is the absence of a row. Independent
--   of the order version and of the carrier (HD-1).
-- - order_hold_events: the append-only history of each case (OPENED, REOPENED, EVIDENCE_ADDED, RESOLVED) with the
--   evidence. The use case that resolves a hold is 12d; the database already refuses RESOLVED without its event.
-- - carrier_batch_results: no new row (insert) and no restart into REQUESTING (update) while the order's hold is OPEN
--   (HD-3, decision Q3 of the design). A lookup, a resolution and the completion of an existing placeholder are not
--   blocked: they are how the evidence is found.
-- The lock that serialises a submission and the opening of a hold is the ORDER row (FOR SHARE in the submission,
-- FOR UPDATE in the opener), not the hold row: with no row there is nothing to lock. The hold row is read after it.

CREATE TABLE order_holds (
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id     uuid NOT NULL,
  state        text NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN', 'RESOLVED')),
  case_no      int NOT NULL DEFAULT 1 CHECK (case_no >= 1),
  opened_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at  timestamptz,
  resolved_by  uuid REFERENCES users (id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  CHECK ((state = 'RESOLVED') = (resolved_at IS NOT NULL AND resolved_by IS NOT NULL))
);

CREATE TABLE order_hold_events (
  tenant_id             uuid NOT NULL REFERENCES tenants (id),
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hold_id               uuid NOT NULL,
  case_no               int NOT NULL CHECK (case_no >= 1),
  kind                  text NOT NULL CHECK (kind IN ('OPENED', 'REOPENED', 'EVIDENCE_ADDED', 'RESOLVED')),
  actor_user_id         uuid REFERENCES users (id),
  reason                text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  detail                jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object'),
  evidence_storage_key  text,
  created_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, hold_id) REFERENCES order_holds (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_storage_key) REFERENCES stored_files (tenant_id, storage_key),
  -- HD-5: a resolution is recorded with a person, a reason and stored evidence.
  CHECK (kind <> 'RESOLVED' OR (actor_user_id IS NOT NULL AND reason IS NOT NULL AND evidence_storage_key IS NOT NULL))
);
CREATE INDEX order_hold_events_hold_idx ON order_hold_events (tenant_id, hold_id, created_at);

-- The hold row: created OPEN as case 1; OPEN -> RESOLVED only with a RESOLVED event of the same case by the same
-- person; RESOLVED -> OPEN is the next case; nothing else changes; never deleted.
CREATE FUNCTION order_holds_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'HD-5: an order hold is never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'OPEN' OR NEW.case_no <> 1 OR NEW.resolved_at IS NOT NULL OR NEW.resolved_by IS NOT NULL THEN
      RAISE EXCEPTION 'HD-5: an order hold is created OPEN as case 1' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.order_id) IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.order_id) THEN
    RAISE EXCEPTION 'HD-1: the key of an order hold never changes' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.state = 'OPEN' AND NEW.state = 'RESOLVED' THEN
    IF NEW.case_no <> OLD.case_no OR NOT EXISTS (
         SELECT 1 FROM public.order_hold_events e
          WHERE e.tenant_id = NEW.tenant_id AND e.hold_id = NEW.id AND e.case_no = OLD.case_no AND e.kind = 'RESOLVED' AND e.actor_user_id = NEW.resolved_by) THEN
      RAISE EXCEPTION 'HD-5: a hold is resolved only with a RESOLVED event of this case by the resolver' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.state = 'RESOLVED' AND NEW.state = 'OPEN' THEN
    IF NEW.case_no <> OLD.case_no + 1 OR NEW.resolved_at IS NOT NULL OR NEW.resolved_by IS NOT NULL THEN
      RAISE EXCEPTION 'HD-5: a reopened hold is the next case and clears the resolution' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'HD-5: an order hold moves only OPEN to RESOLVED, or RESOLVED to OPEN as the next case' USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER order_holds_guard BEFORE INSERT OR UPDATE OR DELETE ON order_holds
  FOR EACH ROW EXECUTE FUNCTION order_holds_guard();
CREATE TRIGGER order_holds_no_truncate BEFORE TRUNCATE ON order_holds
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER order_hold_events_append_only BEFORE UPDATE OR DELETE ON order_hold_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER order_hold_events_no_truncate BEFORE TRUNCATE ON order_hold_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- HD-3, in the database: a new carrier row, or a restart into REQUESTING, is refused while the order's hold is OPEN.
CREATE FUNCTION carrier_batch_results_hold_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.status <> 'REQUESTING' OR OLD.status = 'REQUESTING') THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.order_holds h WHERE h.tenant_id = NEW.tenant_id AND h.order_id = NEW.order_id AND h.state = 'OPEN') THEN
    RAISE EXCEPTION 'HD-3: no carrier row is created or restarted while the order hold is OPEN' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_batch_results_hold_insert_guard BEFORE INSERT ON carrier_batch_results
  FOR EACH ROW EXECUTE FUNCTION carrier_batch_results_hold_guard();
CREATE TRIGGER carrier_batch_results_hold_restart_guard BEFORE UPDATE OF status ON carrier_batch_results
  FOR EACH ROW EXECUTE FUNCTION carrier_batch_results_hold_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['order_holds', 'order_hold_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON order_holds, order_hold_events TO lsc_app;
GRANT UPDATE (state, case_no, opened_at, resolved_at, resolved_by) ON order_holds TO lsc_app;

-- Rule of 0039: no EXECUTE for PUBLIC; trigger functions need no grant.
REVOKE EXECUTE ON FUNCTION public.order_holds_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.carrier_batch_results_hold_guard() FROM PUBLIC;
