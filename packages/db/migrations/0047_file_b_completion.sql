-- Phase 11 step 11.B.7 (ADR-016 §3.3 O-11, V-1, W-2; OD-7 option A; founder decision 11.B.7 Q3): the File B result
-- import completes the existing MANUAL_SUBMITTING placeholder of an item and records which import did it.
-- - carrier_batch_results.completed_import_id: the import that moved the placeholder to SUCCEEDED (same tenant, same
--   version, and holding a MATCHED line for this row with the same waybill). Set once, in that move, and never
--   changed; only on a MANUAL_IMPORT row that is SUCCEEDED.
-- - A placeholder leaves MANUAL_SUBMITTING only with completed_import_id (the import). The resolution of
--   ResolveCarrierOutcome (11.B.9) will add its own path; until then the import is the only way out (ONE-15, part).
-- - lsc_app may update the column (the import sets it); nothing else changes.

ALTER TABLE carrier_batch_results
  ADD COLUMN completed_import_id uuid,
  ADD CONSTRAINT carrier_batch_results_completed_import_fk FOREIGN KEY (tenant_id, completed_import_id) REFERENCES carrier_result_imports (tenant_id, id),
  ADD CONSTRAINT carrier_batch_results_completed_import_shape CHECK (completed_import_id IS NULL OR (source = 'MANUAL_IMPORT' AND status = 'SUCCEEDED'));

CREATE FUNCTION carrier_batch_results_completion_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_import_version uuid;
BEGIN
  IF OLD.completed_import_id IS NOT NULL AND NEW.completed_import_id IS DISTINCT FROM OLD.completed_import_id THEN
    RAISE EXCEPTION 'OD-7: completed_import_id is never changed once set' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.completed_import_id IS NULL AND NEW.completed_import_id IS NOT NULL AND NOT (OLD.status = 'MANUAL_SUBMITTING' AND NEW.status = 'SUCCEEDED') THEN
    RAISE EXCEPTION 'OD-7: completed_import_id is set only when a placeholder moves to SUCCEEDED' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'MANUAL_SUBMITTING' AND NEW.status <> 'MANUAL_SUBMITTING' THEN
    IF NEW.completed_import_id IS NULL THEN
      RAISE EXCEPTION 'O-11: a File B placeholder leaves MANUAL_SUBMITTING only through the result import (or, from 11.B.9, a resolution)' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT i.version_id INTO v_import_version FROM carrier_result_imports i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.completed_import_id;
    IF v_import_version IS DISTINCT FROM NEW.version_id THEN
      RAISE EXCEPTION 'OD-7: a placeholder is completed only by an import of its own version' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    -- The evidence: that import holds a MATCHED line for this row with this waybill (the import is written first).
    IF NOT EXISTS (SELECT 1 FROM carrier_result_import_rows r
                    WHERE r.tenant_id = NEW.tenant_id AND r.import_id = NEW.completed_import_id AND r.result_id = NEW.id
                      AND r.outcome = 'MATCHED' AND r.waybill = NEW.waybill) THEN
      RAISE EXCEPTION 'OD-7: the completing import has no MATCHED line for this placeholder and waybill' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_batch_results_completion_guard BEFORE UPDATE ON carrier_batch_results
  FOR EACH ROW EXECUTE FUNCTION carrier_batch_results_completion_guard();

-- Rule of 0039: no EXECUTE for PUBLIC; a trigger function needs no grant.
REVOKE EXECUTE ON FUNCTION public.carrier_batch_results_completion_guard() FROM PUBLIC;

GRANT UPDATE (completed_import_id) ON carrier_batch_results TO lsc_app;
