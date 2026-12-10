-- Phase 11 step 11.B.6a (ADR-016 §3.3 "One live submission across API and File B" O-11, V-1, W-2; R-12 marker; §3.4
-- O-41, O-43, O-45): the database foundation of the File B start. No code writes these rows yet (the start is 11.B.6b
-- and runs only with the R-13 switch on).
--
-- - A carrier_batch_results row may be MANUAL_SUBMITTING: a File B placeholder (source MANUAL_IMPORT, no waybill,
--   created_by = the user who started the File B submission). It is live, so the per-order index of 0041 counts it.
--   It leaves MANUAL_SUBMITTING only for SUCCEEDED (the result import or the resolution, 11.B.7, 11.B.9): never by
--   time, never FAILED_FINAL (W-2: a File B row can never meet E-1 … E-5), never back.
-- - R-12 marker: uncertain_at (set the first time an outcome is uncertain; never cleared) and absence_verified_at. A
--   marked row reaches FAILED_FINAL only with absence_verified_at (backstop). A placeholder is born marked: LSC does not
--   know whether the portal received it. The lookup rules themselves are 11.B.8, which also grants lsc_app UPDATE on
--   these two columns (no update path needs them before then). Neither is ever cleared or moved once set.
-- - O-41, O-43, O-45 backstop: a placeholder is written only by the acting user recorded as created_by, who is neither
--   the version's generator (when set) nor anyone who ever approved or rejected any version of its batch; only into a
--   FILE_B version. The same applies to setting a version's channel to FILE_B.

ALTER TABLE carrier_batch_results DROP CONSTRAINT carrier_batch_results_status_check;
ALTER TABLE carrier_batch_results ADD CONSTRAINT carrier_batch_results_status_check
  CHECK (status IN ('REQUESTING', 'SUCCEEDED', 'FAILED_RETRYABLE', 'FAILED_FINAL', 'UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING'));
ALTER TABLE carrier_batch_results DROP CONSTRAINT carrier_batch_results_import_succeeded;
ALTER TABLE carrier_batch_results ADD CONSTRAINT carrier_batch_results_import_status
  CHECK (source = 'API' OR status IN ('SUCCEEDED', 'MANUAL_SUBMITTING', 'FAILED_FINAL'));
ALTER TABLE carrier_batch_results ADD CONSTRAINT carrier_batch_results_placeholder_source
  CHECK (status <> 'MANUAL_SUBMITTING' OR source = 'MANUAL_IMPORT');

ALTER TABLE carrier_batch_results
  ADD COLUMN uncertain_at timestamptz,
  ADD COLUMN absence_verified_at timestamptz,
  ADD CONSTRAINT carrier_batch_results_r12_backstop CHECK (status <> 'FAILED_FINAL' OR uncertain_at IS NULL OR absence_verified_at IS NOT NULL),
  ADD CONSTRAINT carrier_batch_results_placeholder_marked CHECK (status <> 'MANUAL_SUBMITTING' OR uncertain_at IS NOT NULL);

-- The marker is never cleared or moved; a placeholder leaves MANUAL_SUBMITTING only for SUCCEEDED.
CREATE FUNCTION carrier_batch_results_file_b_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.uncertain_at IS NOT NULL AND NEW.uncertain_at IS DISTINCT FROM OLD.uncertain_at THEN
    RAISE EXCEPTION 'R-12: uncertain_at is never cleared or moved' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.absence_verified_at IS NOT NULL AND NEW.absence_verified_at IS DISTINCT FROM OLD.absence_verified_at THEN
    RAISE EXCEPTION 'R-12: absence_verified_at is never cleared or moved' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'MANUAL_SUBMITTING' AND NEW.status NOT IN ('MANUAL_SUBMITTING', 'SUCCEEDED') THEN
    RAISE EXCEPTION 'O-11: a File B placeholder leaves MANUAL_SUBMITTING only for SUCCEEDED' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = 'MANUAL_SUBMITTING' AND OLD.status <> 'MANUAL_SUBMITTING' THEN
    RAISE EXCEPTION 'O-11: a row never becomes MANUAL_SUBMITTING after it was written' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_batch_results_file_b_guard BEFORE UPDATE ON carrier_batch_results
  FOR EACH ROW EXECUTE FUNCTION carrier_batch_results_file_b_guard();

-- O-41 / O-43 / O-45: who may start a File B submission, checked on the placeholder rows and on the FILE_B channel.
-- p_batch is the version's batch; p_generator its generated_by (NULL: no creator, nothing substituted, O-43).
CREATE FUNCTION file_b_starter_refusal(p_tenant uuid, p_version uuid, p_actor uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE v record;
BEGIN
  IF p_actor IS NULL THEN
    RETURN 'O-41: the File B starter is the acting user (app_current_user) and is not known';
  END IF;
  SELECT x.batch_id, x.generated_by INTO v FROM public.order_export_versions x WHERE x.tenant_id = p_tenant AND x.id = p_version;
  IF v.generated_by IS NOT NULL AND v.generated_by = p_actor THEN
    RETURN 'O-41: the File B starter created this version';
  END IF;
  IF EXISTS (SELECT 1 FROM public.approval_decisions d WHERE d.tenant_id = p_tenant AND d.export_batch_id = v.batch_id AND d.approved_by = p_actor) THEN
    RETURN 'O-45: the File B starter decided on a version of this batch';
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION carrier_batch_results_placeholder_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_refusal text;
  v_channel text;
BEGIN
  IF NEW.status <> 'MANUAL_SUBMITTING' THEN
    RETURN NEW;
  END IF;
  IF NEW.created_by IS DISTINCT FROM public.app_current_user() THEN
    RAISE EXCEPTION 'O-41: a File B placeholder records the acting user as created_by' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT v.submission_channel INTO v_channel FROM public.order_export_versions v WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.version_id;
  IF v_channel IS DISTINCT FROM 'FILE_B' THEN
    RAISE EXCEPTION 'R-13: a File B placeholder belongs only to a FILE_B version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  v_refusal := public.file_b_starter_refusal(NEW.tenant_id, NEW.version_id, NEW.created_by);
  IF v_refusal IS NOT NULL THEN
    RAISE EXCEPTION '%', v_refusal USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_batch_results_placeholder_guard BEFORE INSERT ON carrier_batch_results
  FOR EACH ROW EXECUTE FUNCTION carrier_batch_results_placeholder_guard();

CREATE FUNCTION order_export_versions_file_b_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_refusal text;
BEGIN
  IF NEW.submission_channel = 'FILE_B' AND OLD.submission_channel IS DISTINCT FROM 'FILE_B' THEN
    v_refusal := public.file_b_starter_refusal(NEW.tenant_id, NEW.id, public.app_current_user());
    IF v_refusal IS NOT NULL THEN
      RAISE EXCEPTION '%', v_refusal USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_export_versions_file_b_guard BEFORE UPDATE OF submission_channel ON order_export_versions
  FOR EACH ROW EXECUTE FUNCTION order_export_versions_file_b_guard();

REVOKE EXECUTE ON FUNCTION
  public.carrier_batch_results_file_b_guard(),
  public.file_b_starter_refusal(uuid, uuid, uuid),
  public.carrier_batch_results_placeholder_guard(),
  public.order_export_versions_file_b_guard()
FROM PUBLIC;
-- Called by the two SECURITY INVOKER triggers above, so the application role executes it (0039 rule).
GRANT EXECUTE ON FUNCTION public.file_b_starter_refusal(uuid, uuid, uuid) TO lsc_app;
