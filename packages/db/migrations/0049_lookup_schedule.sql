-- Phase 11 step 11.B.8b (ADR-016 §3.3 "Lookup schedule" N-3, NR-1, NR-2, NR-4, OD-1, OD-2, OD-5; founder decisions
-- 11.B.8b Q1–Q6): an UNKNOWN carrier row is looked up on its own schedule by a periodic job, never resent.
-- - last_sent_at: the time of the latest send of the row (E-4 visibility delay; OD-2 first lookup 30 s after it).
-- - lookups_since_send: lookups made since that send (NR-2, OD-1: the 24-hour threshold needs one lookup of the latest
--   send first, and one more scheduled lookup after a failed first one).
-- - next_lookup_at, lookup_lease_until: the schedule and the job's claim. The times are written by the application
--   (its clock), like uncertain_at and absence_verified_at.
-- - OD-5: a PARTIALLY_SUBMITTED version becomes SUBMITTED when every approved item has SUCCEEDED (a lookup of the
--   last unknown row found it); the version guard of 0028 did not allow that step.

ALTER TABLE carrier_batch_results
  ADD COLUMN last_sent_at timestamptz,
  ADD COLUMN lookups_since_send int NOT NULL DEFAULT 0 CHECK (lookups_since_send >= 0),
  ADD COLUMN next_lookup_at timestamptz,
  ADD COLUMN lookup_lease_until timestamptz;

CREATE INDEX carrier_batch_results_lookup_due_idx ON carrier_batch_results (tenant_id, next_lookup_at)
  WHERE status = 'UNKNOWN_NEEDS_RECONCILIATION';

GRANT UPDATE (last_sent_at, lookups_since_send, next_lookup_at, lookup_lease_until) ON carrier_batch_results TO lsc_app;

-- The guard of 0028 with one more transition: PARTIALLY_SUBMITTED → SUBMITTED (OD-5). Everything else is unchanged.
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
       (OLD.status = 'PARTIALLY_SUBMITTED' AND NEW.status IN ('SUBMITTING', 'SUBMITTED')) OR
       (OLD.status = 'STALE'               AND NEW.status = 'SUPERSEDED')) THEN
    RAISE EXCEPTION 'order_export_versions: transition % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
-- Rule of 0039: CREATE OR REPLACE keeps the function's privileges (EXECUTE stays revoked from PUBLIC).
