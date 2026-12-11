-- Phase 11 step 11.B.8a (ADR-016 §3.3 R-12, Y-1, Z-1, W-1; founder decisions 11.B.8 Q1–Q6): SubmitApprovedItem now
-- marks every uncertain outcome (uncertain_at) and records a verified ABSENT (absence_verified_at). 0046 added both
-- columns with the R-12 backstop and froze them once set; until now no application path wrote them. This grants
-- lsc_app the UPDATE of the two columns; the 0046 trigger still refuses clearing or moving either one.
-- - duplicate_code_seen_at: the carrier answered DUPLICATE_CLIENT_ORDER_CODE to a send of this row, i.e. it said it
--   holds our code. A later ABSENT contradicts that and is never evidence (E-3); set once, never cleared or moved.

ALTER TABLE carrier_batch_results ADD COLUMN duplicate_code_seen_at timestamptz;

CREATE FUNCTION carrier_batch_results_duplicate_seen_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.duplicate_code_seen_at IS NOT NULL AND NEW.duplicate_code_seen_at IS DISTINCT FROM OLD.duplicate_code_seen_at THEN
    RAISE EXCEPTION 'R-12: duplicate_code_seen_at is never cleared or moved' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_batch_results_duplicate_seen_guard BEFORE UPDATE ON carrier_batch_results
  FOR EACH ROW EXECUTE FUNCTION carrier_batch_results_duplicate_seen_guard();

-- Rule of 0039: no EXECUTE for PUBLIC; a trigger function needs no grant.
REVOKE EXECUTE ON FUNCTION public.carrier_batch_results_duplicate_seen_guard() FROM PUBLIC;

GRANT UPDATE (uncertain_at, absence_verified_at, duplicate_code_seen_at) ON carrier_batch_results TO lsc_app;
