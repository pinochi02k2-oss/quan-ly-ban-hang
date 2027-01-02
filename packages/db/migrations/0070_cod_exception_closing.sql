-- Phase 13, step 13.F (ADR-016 §3.2 N-2, OD-4; docs/phase-13/STEP_13F_PLAN.md §2.2 and §8): an exception about the COD of a sent order is
-- closed by a person with a reason and a file, and the values at the closing are kept, so that it comes back only when they change.
--
-- Money exceptions: POST_SUBMISSION_FINANCIAL_CHANGE, CARRIER_COD_MISMATCH and COD_REMITTANCE_DIFFERENCE, on a parcel (shipment_exceptions)
-- or on a carrier row that has no parcel yet (carrier_result_exceptions).
-- - closed_live_cod, closed_cod_sent, closed_cod_accepted: the amounts at the closing. The first and the last can be unknown.
-- - evidence_storage_key: the file of the closing. Exceptions that were closed before this migration have none and stay closed.
-- - One open exception of a kind for a parcel, and for a carrier row. Before, every new amount opened one more.
-- - shipping.cod_sweep: one more topic that the command job-schedules may insert. NOTHING IS SWITCHED ON HERE: no timer runs it.
--
-- This migration stops, and changes nothing, when a parcel has several open exceptions of one kind: a person closes the old ones first
-- (docs/DEPLOYMENT_AND_OPERATIONS.md §3 has the SELECT). On a carrier row nobody could close one before, so there the newest stays open
-- and the older ones become MERGED. Only this migration writes that status.
-- Both old UNIQUE (…, dedupe_key) constraints stay: a worker of the release before this one still names them.

DO $$
DECLARE
  v_parcels bigint;
BEGIN
  SELECT count(DISTINCT shipment_id) INTO v_parcels FROM (
    SELECT shipment_id FROM shipment_exceptions
     WHERE status = 'OPEN' AND kind IN ('POST_SUBMISSION_FINANCIAL_CHANGE', 'CARRIER_COD_MISMATCH')
     GROUP BY shipment_id, kind HAVING count(*) > 1) d;
  IF v_parcels > 0 THEN
    RAISE EXCEPTION '0070: % parcel(s) have several open exceptions of one kind about the COD; close all but the newest first (DEPLOYMENT_AND_OPERATIONS §3)', v_parcels
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END $$;

ALTER TABLE shipment_exceptions
  ADD COLUMN closed_live_cod      numeric(19,0) CHECK (closed_live_cod >= 0),
  ADD COLUMN closed_cod_sent      numeric(19,0) CHECK (closed_cod_sent >= 0),
  ADD COLUMN closed_cod_accepted  numeric(19,0) CHECK (closed_cod_accepted >= 0),
  ADD COLUMN evidence_storage_key text,
  ADD FOREIGN KEY (tenant_id, evidence_storage_key) REFERENCES stored_files (tenant_id, storage_key);

ALTER TABLE carrier_result_exceptions
  ADD COLUMN closed_live_cod      numeric(19,0) CHECK (closed_live_cod >= 0),
  ADD COLUMN closed_cod_sent      numeric(19,0) CHECK (closed_cod_sent >= 0),
  ADD COLUMN closed_cod_accepted  numeric(19,0) CHECK (closed_cod_accepted >= 0),
  ADD COLUMN evidence_storage_key text,
  ADD FOREIGN KEY (tenant_id, evidence_storage_key) REFERENCES stored_files (tenant_id, storage_key),
  DROP CONSTRAINT carrier_result_exceptions_status_check,
  ADD CONSTRAINT carrier_result_exceptions_status_check CHECK (status IN ('OPEN', 'RESOLVED', 'MERGED'));

-- What was closed before: the amounts it was closed for, as far as they are known, so that the same amounts do not open it again.
UPDATE shipment_exceptions x
   SET closed_live_cod = CASE WHEN coalesce(x.detail->>'liveFinalCod', x.detail->>'codSent') ~ '^[0-9]{1,19}$' THEN coalesce(x.detail->>'liveFinalCod', x.detail->>'codSent')::numeric END,
       closed_cod_sent = r.cod_sent,
       closed_cod_accepted = s.cod_amount
  FROM shipments s
  LEFT JOIN late_waybill_adoptions a ON a.tenant_id = s.tenant_id AND a.id = s.adoption_id
  JOIN carrier_batch_results r ON r.tenant_id = s.tenant_id AND r.id = coalesce(s.result_id, a.source_result_id)
 WHERE s.tenant_id = x.tenant_id AND s.id = x.shipment_id
   AND x.status = 'RESOLVED' AND x.kind IN ('POST_SUBMISSION_FINANCIAL_CHANGE', 'CARRIER_COD_MISMATCH');

UPDATE carrier_result_exceptions x SET status = 'MERGED'
 WHERE x.status = 'OPEN'
   AND EXISTS (SELECT 1 FROM carrier_result_exceptions n
                WHERE n.tenant_id = x.tenant_id AND n.result_id = x.result_id AND n.kind = x.kind AND n.status = 'OPEN' AND (n.created_at, n.id) > (x.created_at, x.id));

CREATE UNIQUE INDEX shipment_exceptions_one_open ON shipment_exceptions (tenant_id, shipment_id, kind)
  WHERE status = 'OPEN' AND kind IN ('POST_SUBMISSION_FINANCIAL_CHANGE', 'CARRIER_COD_MISMATCH');
CREATE UNIQUE INDEX carrier_result_exceptions_one_open ON carrier_result_exceptions (tenant_id, result_id, kind) WHERE status = 'OPEN';

-- One function for both tables. The two differ only in columns that never change, so those are compared as a whole.
CREATE FUNCTION public.exception_closing_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_closing constant text[] := ARRAY['status', 'resolution', 'resolved_by', 'resolved_at', 'closed_live_cod', 'closed_cod_sent', 'closed_cod_accepted', 'evidence_storage_key'];
  v_money constant boolean := NEW.kind IN ('POST_SUBMISSION_FINANCIAL_CHANGE', 'CARRIER_COD_MISMATCH', 'COD_REMITTANCE_DIFFERENCE');
  v_values constant int := num_nonnulls(NEW.closed_live_cod, NEW.closed_cod_sent, NEW.closed_cod_accepted, NEW.evidence_storage_key);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'OPEN' THEN
      IF NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'OD-4: an exception that was closed never changes' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF (to_jsonb(NEW) - v_closing - 'detail') IS DISTINCT FROM (to_jsonb(OLD) - v_closing - 'detail') THEN
      RAISE EXCEPTION 'OD-4: what an exception is about never changes' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF NEW.status = 'OPEN' THEN
    IF v_values > 0 THEN
      RAISE EXCEPTION 'OD-4: an open exception has no values of a closing' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF TG_OP = 'INSERT' OR NEW.status <> 'RESOLVED' THEN
    RAISE EXCEPTION 'OD-4: an exception begins open, and only a person closes it' USING ERRCODE = 'integrity_constraint_violation';
  ELSIF v_money AND (NEW.evidence_storage_key IS NULL OR NEW.closed_cod_sent IS NULL) THEN
    RAISE EXCEPTION 'OD-4: an exception about money is closed with a file and the amounts at that moment' USING ERRCODE = 'integrity_constraint_violation';
  ELSIF NOT v_money AND v_values > 0 THEN
    RAISE EXCEPTION 'OD-4: only an exception about money has amounts and a file' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.exception_closing_guard() FROM PUBLIC;
CREATE TRIGGER exception_closing_guard BEFORE INSERT OR UPDATE ON shipment_exceptions FOR EACH ROW EXECUTE FUNCTION exception_closing_guard();
CREATE TRIGGER exception_closing_guard BEFORE INSERT OR UPDATE ON carrier_result_exceptions FOR EACH ROW EXECUTE FUNCTION exception_closing_guard();

-- `detail` only while the exception is open: the live COD in it is brought up to date.
GRANT UPDATE (detail, closed_live_cod, closed_cod_sent, closed_cod_accepted, evidence_storage_key) ON shipment_exceptions TO lsc_app;
GRANT UPDATE (detail, status, resolution, resolved_by, resolved_at, closed_live_cod, closed_cod_sent, closed_cod_accepted, evidence_storage_key) ON carrier_result_exceptions TO lsc_app;

ALTER TABLE job_schedules
  DROP CONSTRAINT job_schedules_topic_check,
  ADD CONSTRAINT job_schedules_topic_check CHECK (topic IN ('carrier.lookups_due', 'tracking.poll', 'followup.tick', 'audit.anchor', 'privacy.retention', 'shipping.cod_sweep'));
