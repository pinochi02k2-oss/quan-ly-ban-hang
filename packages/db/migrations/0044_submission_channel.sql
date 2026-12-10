-- Phase 11 step 11.B.4 (ADR-016 §3.4 "Channel", R-13 MP1/MP2, O-30, PC-5; O-44/O-45 history): the submission channel of an
-- export version, and the decision history made immutable. R-13 itself stays switched off (a code constant, TRN-06):
-- until it is switched on nothing writes a channel, so every version keeps NULL and the transition import is unchanged.
--
-- - order_export_versions.submission_channel: NULL, 'API' or 'FILE_B'. Born NULL; set once (NULL -> API or FILE_B);
--   never changed afterwards. Existing versions stay NULL (O-30: nothing is converted).
-- - A version's carrier rows match its channel: API rows only in an API version, MANUAL_IMPORT rows only in a FILE_B
--   version; a NULL channel accepts both (the transition). A channel is refused on a version that already holds rows of
--   the other source, so one version never mixes the two channels. The application sets a channel and inserts rows
--   only under the version row lock (dispatch and import through beginSubmission; the File B start must do the same).
-- - approval_decisions, approval_items and approval_invalidations: no UPDATE, DELETE or TRUNCATE, for the owner too
--   (the File B start reads the whole decision history of a batch, O-44, O-45). lsc_app already had no such grant.

ALTER TABLE order_export_versions ADD COLUMN submission_channel text CHECK (submission_channel IS NULL OR submission_channel IN ('API', 'FILE_B'));
GRANT UPDATE (submission_channel) ON order_export_versions TO lsc_app;

CREATE FUNCTION order_export_versions_channel_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_expected text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.submission_channel IS NOT NULL THEN
      RAISE EXCEPTION 'R-13: a version is born without a submission channel' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.submission_channel IS NOT DISTINCT FROM OLD.submission_channel THEN
    RETURN NEW;
  END IF;
  IF OLD.submission_channel IS NOT NULL THEN
    RAISE EXCEPTION 'R-13: the submission channel of a version never changes' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  v_expected := CASE NEW.submission_channel WHEN 'API' THEN 'API' ELSE 'MANUAL_IMPORT' END;
  IF EXISTS (SELECT 1 FROM public.carrier_batch_results r WHERE r.tenant_id = NEW.tenant_id AND r.version_id = NEW.id AND r.source <> v_expected) THEN
    RAISE EXCEPTION 'R-13: the version already holds carrier rows of the other channel' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_export_versions_channel_guard BEFORE INSERT OR UPDATE OF submission_channel ON order_export_versions
  FOR EACH ROW EXECUTE FUNCTION order_export_versions_channel_guard();

CREATE FUNCTION carrier_batch_results_channel_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_channel text;
  v_expected text;
BEGIN
  -- FOR SHARE: a concurrent channel change waits for this insert's transaction, and the reverse.
  SELECT v.submission_channel INTO v_channel FROM public.order_export_versions v WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.version_id FOR SHARE;
  v_expected := CASE v_channel WHEN 'API' THEN 'API' WHEN 'FILE_B' THEN 'MANUAL_IMPORT' END;
  IF v_expected IS NOT NULL AND NEW.source <> v_expected THEN
    RAISE EXCEPTION 'R-13: a % row does not belong to a % version', NEW.source, v_channel USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_batch_results_channel_guard BEFORE INSERT ON carrier_batch_results
  FOR EACH ROW EXECUTE FUNCTION carrier_batch_results_channel_guard();

-- O-44, O-45: the decision history is never rewritten or removed.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['approval_decisions', 'approval_items', 'approval_invalidations'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_mutation()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation()', t || '_no_truncate', t);
  END LOOP;
END $$;

REVOKE EXECUTE ON FUNCTION
  public.order_export_versions_channel_guard(),
  public.carrier_batch_results_channel_guard()
FROM PUBLIC;
