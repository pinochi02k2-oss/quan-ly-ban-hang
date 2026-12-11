-- Phase 11 step 11.B.9a (ADR-016 §3.5 R-13 MR2, O-13, O-17, O-21, O-25, X-6; §3.6 amendment of 2026-12-07 A-5;
-- founder decisions 11.B.9 Q1–Q7): the database of ResolveCarrierOutcome. The use case and its routes are 11.B.9b.
-- - carrier_reconciliation_requests: a request to resolve one carrier row in MANUAL_RECONCILIATION or
--   MANUAL_SUBMITTING, opened by a person (requested_by) or by the system when a row enters MANUAL_RECONCILIATION
--   (requested_by NULL, Q6). At most one open request per row. It is resolved once, by a different person.
-- - carrier_result_resolutions: the resolution of a row, append-only: FOUND (waybill, COD accepted) or
--   CONFIRMED_ABSENT (only for an API row; a File B placeholder is never ABSENT, W-2), the reason, the evidence file,
--   the resolver and the step-up time step. One per row.
-- - carrier_batch_results.resolution_id: the resolution that moved the row out of MANUAL_RECONCILIATION or
--   MANUAL_SUBMITTING. A row leaves MANUAL_RECONCILIATION only with it; a placeholder leaves MANUAL_SUBMITTING with the
--   import (0047) or with it.
-- - Separation of duties (O-13, A-5), checked on the resolution insert: the resolver is the acting user and differs
--   from the row's created_by (the File B starter of a placeholder), every requester of a dispatch containing its
--   approval item, and the request's requester.

CREATE TABLE carrier_reconciliation_requests (
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id      uuid NOT NULL,
  requested_by   uuid REFERENCES users (id),
  reason         text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  status         text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED')),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at    timestamptz,
  resolved_by    uuid REFERENCES users (id),
  resolution_id  uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, result_id) REFERENCES carrier_batch_results (tenant_id, id),
  CHECK ((status = 'RESOLVED') = (resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND resolution_id IS NOT NULL)),
  -- O-13: the resolver never resolves their own request.
  CHECK (resolved_by IS NULL OR requested_by IS NULL OR resolved_by <> requested_by)
);
CREATE UNIQUE INDEX carrier_reconciliation_requests_one_open ON carrier_reconciliation_requests (tenant_id, result_id) WHERE status = 'OPEN';

CREATE TABLE carrier_result_resolutions (
  tenant_id             uuid NOT NULL REFERENCES tenants (id),
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id             uuid NOT NULL,
  request_id            uuid NOT NULL,
  outcome               text NOT NULL CHECK (outcome IN ('FOUND', 'CONFIRMED_ABSENT')),
  waybill               text CHECK (waybill IS NULL OR length(waybill) BETWEEN 1 AND 60),
  cod_accepted          numeric(19,0) CHECK (cod_accepted IS NULL OR cod_accepted >= 0),
  reason                text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  evidence_storage_key  text NOT NULL,
  evidence_sha256       text NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  resolved_by           uuid NOT NULL REFERENCES users (id),
  step_up_step          bigint NOT NULL CHECK (step_up_step > 0),
  created_at            timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, result_id),
  FOREIGN KEY (tenant_id, result_id) REFERENCES carrier_batch_results (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES carrier_reconciliation_requests (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_storage_key) REFERENCES stored_files (tenant_id, storage_key),
  CHECK ((outcome = 'FOUND') = (waybill IS NOT NULL AND cod_accepted IS NOT NULL)),
  CHECK (outcome = 'FOUND' OR (waybill IS NULL AND cod_accepted IS NULL))
);

ALTER TABLE carrier_reconciliation_requests
  ADD CONSTRAINT carrier_reconciliation_requests_resolution_fk FOREIGN KEY (tenant_id, resolution_id) REFERENCES carrier_result_resolutions (tenant_id, id);

ALTER TABLE carrier_batch_results
  ADD COLUMN resolution_id uuid,
  ADD CONSTRAINT carrier_batch_results_resolution_fk FOREIGN KEY (tenant_id, resolution_id) REFERENCES carrier_result_resolutions (tenant_id, id),
  ADD CONSTRAINT carrier_batch_results_resolution_shape CHECK (resolution_id IS NULL OR status IN ('SUCCEEDED', 'FAILED_FINAL')),
  -- One way out of MANUAL_SUBMITTING: the import or a resolution, never both.
  ADD CONSTRAINT carrier_batch_results_one_completion CHECK (completed_import_id IS NULL OR resolution_id IS NULL);

-- Opening a request (O-13, X-6): a person opens it as themselves (requested_by = the acting user) for a row in
-- MANUAL_RECONCILIATION or MANUAL_SUBMITTING. A system request (requested_by NULL, Q6) is accepted only in the very
-- transaction that wrote the row's MANUAL_RECONCILIATION (the row's xmin is this transaction): nobody can open an
-- anonymous request later to slip past "the resolver differs from the requester".
CREATE FUNCTION carrier_reconciliation_requests_open_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_status text;
  v_written_here boolean;
BEGIN
  IF NEW.status <> 'OPEN' THEN
    RAISE EXCEPTION 'O-13: a reconciliation request is opened OPEN' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT r.status, r.xmin::text = (pg_current_xact_id()::text::bigint % 4294967296)::text INTO v_status, v_written_here
    FROM public.carrier_batch_results r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.result_id;
  IF NEW.requested_by IS NULL THEN
    IF v_status IS DISTINCT FROM 'MANUAL_RECONCILIATION' OR NOT coalesce(v_written_here, false) THEN
      RAISE EXCEPTION 'O-13: a request without a requester is opened only by the system, with the row''s move to MANUAL_RECONCILIATION' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSE
    IF NEW.requested_by IS DISTINCT FROM app_current_user() THEN
      RAISE EXCEPTION 'O-13: a request is opened by the acting user, recorded as requested_by' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF v_status IS NULL OR v_status NOT IN ('MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING') THEN
      RAISE EXCEPTION 'X-6: a request is opened only for a row in MANUAL_RECONCILIATION or MANUAL_SUBMITTING' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_reconciliation_requests_open_guard BEFORE INSERT ON carrier_reconciliation_requests
  FOR EACH ROW EXECUTE FUNCTION carrier_reconciliation_requests_open_guard();

-- A request: only OPEN → RESOLVED, once, by the acting user who wrote the resolution of this very request and row;
-- its facts never change; never deleted.
CREATE FUNCTION carrier_reconciliation_requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'O-13: a reconciliation request is never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.tenant_id, NEW.id, NEW.result_id, NEW.requested_by, NEW.reason, NEW.created_at) IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.result_id, OLD.requested_by, OLD.reason, OLD.created_at) THEN
    RAISE EXCEPTION 'O-13: the facts of a reconciliation request never change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'RESOLVED' AND (NEW.status, NEW.resolved_at, NEW.resolved_by, NEW.resolution_id) IS DISTINCT FROM (OLD.status, OLD.resolved_at, OLD.resolved_by, OLD.resolution_id) THEN
    RAISE EXCEPTION 'O-13: a resolved request is final' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'OPEN' AND NEW.status = 'RESOLVED' THEN
    IF NEW.resolved_by IS DISTINCT FROM app_current_user() OR NOT EXISTS (
         SELECT 1 FROM public.carrier_result_resolutions s
          WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.resolution_id AND s.request_id = NEW.id
            AND s.result_id = NEW.result_id AND s.resolved_by = NEW.resolved_by) THEN
      RAISE EXCEPTION 'O-13: a request is resolved only by the acting user who wrote its resolution' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_reconciliation_requests_guard BEFORE UPDATE OR DELETE ON carrier_reconciliation_requests
  FOR EACH ROW EXECUTE FUNCTION carrier_reconciliation_requests_guard();

-- A resolution: the acting user resolves an open request of the same row, which is in MANUAL_RECONCILIATION or
-- MANUAL_SUBMITTING, and is none of the people the decision excludes (O-13, A-5). Append-only below.
CREATE FUNCTION carrier_result_resolutions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_result record;
  v_request record;
BEGIN
  IF NEW.resolved_by IS DISTINCT FROM app_current_user() THEN
    RAISE EXCEPTION 'O-13: a resolution is written only by the acting user, recorded as resolved_by' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT r.status, r.source, r.created_by, r.approval_item_id INTO v_result
    FROM carrier_batch_results r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.result_id;
  IF v_result.status IS NULL OR v_result.status NOT IN ('MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING') THEN
    RAISE EXCEPTION 'X-6: only a row in MANUAL_RECONCILIATION or MANUAL_SUBMITTING is resolved' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.outcome = 'CONFIRMED_ABSENT' AND v_result.source <> 'API' THEN
    RAISE EXCEPTION 'W-2: a File B row is never recorded ABSENT' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT q.result_id, q.status, q.requested_by INTO v_request
    FROM carrier_reconciliation_requests q WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.request_id;
  IF v_request.status IS DISTINCT FROM 'OPEN' OR v_request.result_id IS DISTINCT FROM NEW.result_id THEN
    RAISE EXCEPTION 'O-13: a resolution answers an open request of the same row' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.resolved_by = v_result.created_by THEN
    RAISE EXCEPTION 'O-13: the resolver differs from the row''s creator (the File B starter of a placeholder)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.resolved_by = v_request.requested_by THEN
    RAISE EXCEPTION 'O-13: the resolver differs from the requester' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM carrier_dispatch_items i JOIN carrier_dispatches d ON d.tenant_id = i.tenant_id AND d.id = i.dispatch_id
              WHERE i.tenant_id = NEW.tenant_id AND i.approval_item_id = v_result.approval_item_id AND d.requested_by = NEW.resolved_by) THEN
    RAISE EXCEPTION 'O-13: the resolver differs from every requester of a dispatch of this item' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_result_resolutions_guard BEFORE INSERT ON carrier_result_resolutions
  FOR EACH ROW EXECUTE FUNCTION carrier_result_resolutions_guard();
CREATE TRIGGER carrier_result_resolutions_append_only BEFORE UPDATE OR DELETE ON carrier_result_resolutions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER carrier_result_resolutions_no_truncate BEFORE TRUNCATE ON carrier_result_resolutions
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER carrier_reconciliation_requests_no_truncate BEFORE TRUNCATE ON carrier_reconciliation_requests
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- The completion guard of 0047, with the resolution as the second way out of MANUAL_SUBMITTING, and the way out of
-- MANUAL_RECONCILIATION (R-13 MR2): only with a resolution of this row. resolution_id is set once, in that move.
CREATE OR REPLACE FUNCTION carrier_batch_results_completion_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_import_version uuid;
BEGIN
  IF OLD.completed_import_id IS NOT NULL AND NEW.completed_import_id IS DISTINCT FROM OLD.completed_import_id THEN
    RAISE EXCEPTION 'OD-7: completed_import_id is never changed once set' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.completed_import_id IS NULL AND NEW.completed_import_id IS NOT NULL AND NOT (OLD.status = 'MANUAL_SUBMITTING' AND NEW.status = 'SUCCEEDED') THEN
    RAISE EXCEPTION 'OD-7: completed_import_id is set only when a placeholder moves to SUCCEEDED' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.resolution_id IS NOT NULL AND NEW.resolution_id IS DISTINCT FROM OLD.resolution_id THEN
    RAISE EXCEPTION 'MR2: resolution_id is never changed once set' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.resolution_id IS NULL AND NEW.resolution_id IS NOT NULL THEN
    IF NOT (OLD.status IN ('MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING') AND NEW.status IN ('SUCCEEDED', 'FAILED_FINAL')) THEN
      RAISE EXCEPTION 'MR2: resolution_id is set only when a row leaves MANUAL_RECONCILIATION or MANUAL_SUBMITTING' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM carrier_result_resolutions s
                    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.resolution_id AND s.result_id = NEW.id
                      AND ((s.outcome = 'FOUND' AND NEW.status = 'SUCCEEDED' AND s.waybill = NEW.waybill AND s.cod_accepted = NEW.cod_accepted)
                        OR (s.outcome = 'CONFIRMED_ABSENT' AND NEW.status = 'FAILED_FINAL' AND NEW.absence_verified_at IS NOT NULL))) THEN
      RAISE EXCEPTION 'MR2: the resolution does not match this row and its outcome' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF OLD.status = 'MANUAL_RECONCILIATION' AND NEW.status <> 'MANUAL_RECONCILIATION' AND NEW.resolution_id IS NULL THEN
    RAISE EXCEPTION 'MR2: a row leaves MANUAL_RECONCILIATION only through ResolveCarrierOutcome' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'MANUAL_SUBMITTING' AND NEW.status <> 'MANUAL_SUBMITTING' AND NEW.resolution_id IS NULL THEN
    IF NEW.completed_import_id IS NULL THEN
      RAISE EXCEPTION 'O-11: a File B placeholder leaves MANUAL_SUBMITTING only through the result import or a resolution' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT i.version_id INTO v_import_version FROM carrier_result_imports i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.completed_import_id;
    IF v_import_version IS DISTINCT FROM NEW.version_id THEN
      RAISE EXCEPTION 'OD-7: a placeholder is completed only by an import of its own version' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM carrier_result_import_rows r
                    WHERE r.tenant_id = NEW.tenant_id AND r.import_id = NEW.completed_import_id AND r.result_id = NEW.id
                      AND r.outcome = 'MATCHED' AND r.waybill = NEW.waybill) THEN
      RAISE EXCEPTION 'OD-7: the completing import has no MATCHED line for this placeholder and waybill' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['carrier_reconciliation_requests', 'carrier_result_resolutions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON carrier_reconciliation_requests, carrier_result_resolutions TO lsc_app;
GRANT UPDATE (status, resolved_at, resolved_by, resolution_id) ON carrier_reconciliation_requests TO lsc_app;
GRANT UPDATE (resolution_id) ON carrier_batch_results TO lsc_app;

-- Rule of 0039: no EXECUTE for PUBLIC; trigger functions need no grant.
REVOKE EXECUTE ON FUNCTION public.carrier_reconciliation_requests_open_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.carrier_reconciliation_requests_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.carrier_result_resolutions_guard() FROM PUBLIC;
