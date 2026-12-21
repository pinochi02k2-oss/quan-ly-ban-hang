-- ADR-016 amendment of 2026-12-21, K-1 … K-8 (founder decision: option B of docs/phase-11/LATE_WAYBILL_OPTIONS.md, Q1–Q12
-- as recommended; text approved as "Duyệt K-1…K-8"; Phase 11 accepted the same day): keeping a late waybill.
-- - late_waybill_adoptions: the append-only adoption record, the primary-shipment reference of BL.1. One per order (K-4.7).
--   It names the source carrier row (FAILED_FINAL, no waybill) and its attempt identity (PR-6: attempts, last_sent_at), the
--   carrier and waybill W1, the cod_sent snapshot and the cod_accepted, the evidence and its grade, the hold case, the
--   RESOLVED event, the resolver.
-- - No carrier row is created or changed by a keep (K-1). The source row stays FAILED_FINAL (T-7, R-12 unchanged).
-- - shipments: result_id becomes optional; a shipment has exactly one origin, a carrier result or an adoption (K-1).
-- - K-2: an order with an adoption is carrier-locked: the hold guard of 0052 is widened to refuse a new carrier row or a
--   restart into REQUESTING for it, and an adopted waybill can never be put on a carrier row.
-- - K-3: the adoption insert re-checks the separation of duties (A-5, H-3) for every carrier row of the order.
-- - K-1 "one transaction": a deferred check ties the RESOLVED event (decision KEEP_LATE_WAYBILL) and the adoption together,
--   and the hold must be RESOLVED by the same person in the same case when the adoption commits.
-- - K-7: the CHECK values NOT_PRIMARY (remittance line of a secondary waybill) and SECONDARY_SHIPMENT_MOVED (exception).
-- Unchanged (K-8): DB-4/DB-6 (carrier_batch_results_guard, SHD-08), the 0041 index, T-7, R-12, MR2. The insert check for
-- ordinary (carrier-result) shipments stays out (Q10): the new insert trigger below checks adoption-origin shipments only.

CREATE TABLE late_waybill_adoptions (
  tenant_id                   uuid NOT NULL REFERENCES tenants (id),
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id                    uuid NOT NULL,
  hold_id                     uuid NOT NULL,
  case_no                     int NOT NULL CHECK (case_no >= 1),
  resolved_event_id           uuid NOT NULL,
  -- The source carrier row and the latest send known at the decision (PR-6; not a proven attempt).
  source_result_id            uuid NOT NULL,
  source_attempts             int NOT NULL CHECK (source_attempts >= 0),
  source_last_sent_at         timestamptz,
  source_uncertain_at         timestamptz,
  source_absence_verified_at  timestamptz,
  version_id                  uuid NOT NULL,
  export_item_id              uuid NOT NULL,
  shipping_account_id         uuid NOT NULL,
  carrier_code                text NOT NULL CHECK (carrier_code IN ('GHN', 'GHTK')),
  waybill                     text NOT NULL CHECK (length(btrim(waybill)) BETWEEN 1 AND 60),
  -- K-6: the frozen snapshot of the source row, and what the carrier accepted (entered, never computed).
  cod_sent                    numeric(19,0) NOT NULL CHECK (cod_sent >= 0),
  cod_accepted                numeric(19,0) NOT NULL CHECK (cod_accepted >= 0),
  cod_accepted_source         text NOT NULL CHECK (cod_accepted_source IN ('CARRIER_LOOKUP', 'OPERATOR_EVIDENCE', 'COD_SENT_DEFAULT')),
  -- K-6: the live COD at the keep (NULL: it could not be computed), the payment state, and the resolver's acknowledgement.
  live_final_cod              numeric(19,0) CHECK (live_final_cod IS NULL OR live_final_cod >= 0),
  payment_review_required     boolean NOT NULL,
  cod_change_acknowledged     boolean NOT NULL,
  -- K-5: CARRIER_LOOKUP only when a lookup by the source row's client code found W1; otherwise a person's statement.
  evidence_grade              text NOT NULL CHECK (evidence_grade IN ('CARRIER_LOOKUP', 'OPERATOR_STATEMENT')),
  evidence_storage_key        text NOT NULL,
  evidence_sha256             text NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  -- K-4.4: every other waybill of the order, attested cancelled at the carrier by the resolver ([{carrierCode, waybill}]).
  attested_cancelled          jsonb NOT NULL CHECK (jsonb_typeof(attested_cancelled) = 'array'),
  reason                      text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  resolved_by                 uuid NOT NULL REFERENCES users (id),
  is_simulated                boolean NOT NULL,
  created_at                  timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  -- K-4.7: one adoption per order in this version.
  UNIQUE (tenant_id, order_id),
  UNIQUE (tenant_id, source_result_id),
  UNIQUE (tenant_id, resolved_event_id),
  -- K-2: an adopted waybill is used once.
  UNIQUE (tenant_id, carrier_code, waybill),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, hold_id) REFERENCES order_holds (tenant_id, id),
  FOREIGN KEY (tenant_id, resolved_event_id) REFERENCES order_hold_events (tenant_id, id),
  FOREIGN KEY (tenant_id, source_result_id) REFERENCES carrier_batch_results (tenant_id, id),
  FOREIGN KEY (tenant_id, version_id) REFERENCES order_export_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, export_item_id) REFERENCES order_export_items (tenant_id, id),
  FOREIGN KEY (tenant_id, shipping_account_id) REFERENCES shipping_accounts (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_storage_key) REFERENCES stored_files (tenant_id, storage_key),
  -- K-6: a live COD that differs from the snapshot, cannot be computed, or meets PAYMENT_REVIEW_REQUIRED needs the acknowledgement.
  CHECK (cod_change_acknowledged OR (live_final_cod IS NOT NULL AND live_final_cod = cod_sent AND NOT payment_review_required)),
  -- K-6: the default is the snapshot itself.
  CHECK (cod_accepted_source <> 'COD_SENT_DEFAULT' OR cod_accepted = cod_sent),
  -- K-5: a carrier COD only comes with a carrier lookup.
  CHECK ((cod_accepted_source = 'CARRIER_LOOKUP') = (evidence_grade = 'CARRIER_LOOKUP'))
);
SELECT attach_simulation_guard('late_waybill_adoptions');

-- The adoption insert (K-1 … K-4): written by the acting user as resolved_by, for the OPEN hold of the order and its current
-- case, after the RESOLVED event (decision KEEP_LATE_WAYBILL) of that case by the same person; its facts copied from the
-- source row, which is FAILED_FINAL without a waybill and may have reached the carrier; W1 reported in the case and used
-- nowhere; no other row unsettled; every other waybill attested cancelled and no other parcel picked up; the separation
-- of duties of A-5 and H-3 for every carrier row of the order. Append-only below.
CREATE FUNCTION late_waybill_adoptions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_src record;
  v_hold record;
  v_event record;
BEGIN
  IF NEW.resolved_by IS DISTINCT FROM public.app_current_user() THEN
    RAISE EXCEPTION 'K-3: an adoption is written only by the acting user, recorded as resolved_by' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT h.order_id, h.state, h.case_no INTO v_hold FROM public.order_holds h WHERE h.tenant_id = NEW.tenant_id AND h.id = NEW.hold_id;
  IF v_hold.order_id IS DISTINCT FROM NEW.order_id OR v_hold.state IS DISTINCT FROM 'OPEN' OR v_hold.case_no IS DISTINCT FROM NEW.case_no THEN
    RAISE EXCEPTION 'K-1: an adoption resolves the OPEN hold of its order, in its current case' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT e.hold_id, e.case_no, e.kind, e.actor_user_id, e.detail ->> 'decision' AS decision INTO v_event
    FROM public.order_hold_events e WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.resolved_event_id;
  IF v_event.hold_id IS DISTINCT FROM NEW.hold_id OR v_event.case_no IS DISTINCT FROM NEW.case_no OR v_event.kind IS DISTINCT FROM 'RESOLVED'
     OR v_event.decision IS DISTINCT FROM 'KEEP_LATE_WAYBILL' OR v_event.actor_user_id IS DISTINCT FROM NEW.resolved_by THEN
    RAISE EXCEPTION 'K-1: an adoption needs the RESOLVED event KEEP_LATE_WAYBILL of its case by the resolver' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT r.order_id, r.status, r.waybill, r.attempts, r.last_sent_at, r.uncertain_at, r.absence_verified_at, r.version_id, r.export_item_id,
         r.shipping_account_id, r.carrier_code, r.cod_sent, r.is_simulated INTO v_src
    FROM public.carrier_batch_results r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.source_result_id;
  IF v_src.order_id IS DISTINCT FROM NEW.order_id OR v_src.status IS DISTINCT FROM 'FAILED_FINAL' OR v_src.waybill IS NOT NULL THEN
    RAISE EXCEPTION 'K-1: the source row is a FAILED_FINAL row of the order, without a waybill' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.source_attempts, NEW.version_id, NEW.export_item_id, NEW.shipping_account_id, NEW.carrier_code, NEW.cod_sent, NEW.is_simulated)
     IS DISTINCT FROM (v_src.attempts, v_src.version_id, v_src.export_item_id, v_src.shipping_account_id, v_src.carrier_code, v_src.cod_sent, v_src.is_simulated) THEN
    RAISE EXCEPTION 'K-1: the facts of an adoption are those of its source row' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- The attempt's timestamps are taken from the source row itself (PR-6), never from the caller: a client reads them with less
  -- precision than the database stores.
  NEW.source_last_sent_at := v_src.last_sent_at;
  NEW.source_uncertain_at := v_src.uncertain_at;
  NEW.source_absence_verified_at := v_src.absence_verified_at;
  -- K-4.2: a source row that never reached the carrier (no uncertain send) is kept only on a carrier lookup that found W1.
  IF v_src.uncertain_at IS NULL AND NEW.evidence_grade <> 'CARRIER_LOOKUP' THEN
    RAISE EXCEPTION 'K-4.2: the source row may have reached the carrier only if its send was uncertain or a lookup found the waybill' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- K-4.3: W1 was reported in the current case (the structured field of the report).
  IF NOT EXISTS (SELECT 1 FROM public.order_hold_events e
                  WHERE e.tenant_id = NEW.tenant_id AND e.hold_id = NEW.hold_id AND e.case_no = NEW.case_no AND e.kind <> 'RESOLVED'
                    AND e.detail -> 'reported' ->> 'carrierCode' = NEW.carrier_code AND e.detail -> 'reported' ->> 'waybill' = NEW.waybill) THEN
    RAISE EXCEPTION 'K-4.3: the waybill was not reported in the current case' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- K-4.6: W1 is on no carrier row and no shipment.
  IF EXISTS (SELECT 1 FROM public.carrier_batch_results r WHERE r.tenant_id = NEW.tenant_id AND r.carrier_code = NEW.carrier_code AND r.waybill = NEW.waybill)
     OR EXISTS (SELECT 1 FROM public.shipments s WHERE s.tenant_id = NEW.tenant_id AND s.carrier_code = NEW.carrier_code AND s.waybill = NEW.waybill) THEN
    RAISE EXCEPTION 'K-4.6: the waybill is already in use' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- K-4.1: no other row of the order unsettled. A FAILED_RETRYABLE row passes only when nothing can exist at the carrier
  -- for it (C-2): never uncertain, or absence verified with no later send. The pre-send exception of C-2 depends on the
  -- adapter's declaration, which the database does not know: here the backstop is stricter (no adapter declares one today).
  IF EXISTS (SELECT 1 FROM public.carrier_batch_results r
              WHERE r.tenant_id = NEW.tenant_id AND r.order_id = NEW.order_id AND r.id <> NEW.source_result_id
                AND (r.status IN ('REQUESTING', 'UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING')
                     OR (r.status = 'FAILED_RETRYABLE' AND r.uncertain_at IS NOT NULL
                         AND NOT (r.absence_verified_at IS NOT NULL AND (r.last_sent_at IS NULL OR r.last_sent_at <= r.absence_verified_at))))) THEN
    RAISE EXCEPTION 'K-4.1: another carrier row of the order is not settled' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- K-4.4: every other waybill of the order (carrier rows and shipments) is attested cancelled; a SUCCEEDED row has its shipment.
  IF EXISTS (SELECT 1 FROM public.carrier_batch_results r
              WHERE r.tenant_id = NEW.tenant_id AND r.order_id = NEW.order_id AND r.waybill IS NOT NULL
                AND NOT NEW.attested_cancelled @> jsonb_build_array(jsonb_build_object('carrierCode', r.carrier_code, 'waybill', r.waybill)))
     OR EXISTS (SELECT 1 FROM public.shipments s
              WHERE s.tenant_id = NEW.tenant_id AND s.order_id = NEW.order_id
                AND NOT NEW.attested_cancelled @> jsonb_build_array(jsonb_build_object('carrierCode', s.carrier_code, 'waybill', s.waybill))) THEN
    RAISE EXCEPTION 'K-4.4: every other waybill of the order is attested cancelled at the carrier' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.carrier_batch_results r
              WHERE r.tenant_id = NEW.tenant_id AND r.order_id = NEW.order_id AND r.status = 'SUCCEEDED'
                AND NOT EXISTS (SELECT 1 FROM public.shipments s WHERE s.tenant_id = r.tenant_id AND s.result_id = r.id)) THEN
    RAISE EXCEPTION 'K-4.4: a SUCCEEDED row of the order has no shipment yet' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- K-4.5: no other parcel of the order was picked up.
  IF EXISTS (SELECT 1 FROM public.shipments s
              WHERE s.tenant_id = NEW.tenant_id AND s.order_id = NEW.order_id AND s.status NOT IN ('CREATED', 'PICKUP_PENDING', 'CANCELLED')) THEN
    RAISE EXCEPTION 'K-4.5: another parcel of the order is moving' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- K-3 (A-5, H-3): the resolver created, requested or dispatched no carrier row of the order and has no other event in the case.
  IF EXISTS (SELECT 1 FROM public.carrier_batch_results r WHERE r.tenant_id = NEW.tenant_id AND r.order_id = NEW.order_id AND r.created_by = NEW.resolved_by) THEN
    RAISE EXCEPTION 'K-3: the resolver differs from the creator of every carrier row of the order' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.carrier_reconciliation_requests q JOIN public.carrier_batch_results r ON r.tenant_id = q.tenant_id AND r.id = q.result_id
              WHERE q.tenant_id = NEW.tenant_id AND r.order_id = NEW.order_id AND q.requested_by = NEW.resolved_by) THEN
    RAISE EXCEPTION 'K-3: the resolver differs from every reconciliation requester of the order' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.carrier_dispatch_items i JOIN public.carrier_dispatches d ON d.tenant_id = i.tenant_id AND d.id = i.dispatch_id
              JOIN public.carrier_batch_results r ON r.tenant_id = i.tenant_id AND r.approval_item_id = i.approval_item_id
              WHERE i.tenant_id = NEW.tenant_id AND r.order_id = NEW.order_id AND d.requested_by = NEW.resolved_by) THEN
    RAISE EXCEPTION 'K-3: the resolver differs from every dispatch requester of the order' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.order_hold_events e
              WHERE e.tenant_id = NEW.tenant_id AND e.hold_id = NEW.hold_id AND e.case_no = NEW.case_no AND e.kind <> 'RESOLVED' AND e.actor_user_id = NEW.resolved_by) THEN
    RAISE EXCEPTION 'K-3: the resolver has no other event in the case (H-3)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER late_waybill_adoptions_guard BEFORE INSERT ON late_waybill_adoptions
  FOR EACH ROW EXECUTE FUNCTION late_waybill_adoptions_guard();
CREATE TRIGGER late_waybill_adoptions_append_only BEFORE UPDATE OR DELETE ON late_waybill_adoptions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER late_waybill_adoptions_no_truncate BEFORE TRUNCATE ON late_waybill_adoptions
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- K-1 "one transaction", checked at commit: the adoption's hold is RESOLVED, in the adoption's case, by its resolver; and
-- the adoption has its adoption-origin shipment.
CREATE FUNCTION late_waybill_adoptions_commit_check() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.order_holds h
                  WHERE h.tenant_id = NEW.tenant_id AND h.id = NEW.hold_id AND h.case_no = NEW.case_no AND h.state = 'RESOLVED' AND h.resolved_by = NEW.resolved_by) THEN
    RAISE EXCEPTION 'K-2: an adoption commits only with its hold RESOLVED in the same case by the resolver' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.shipments s WHERE s.tenant_id = NEW.tenant_id AND s.adoption_id = NEW.id) THEN
    RAISE EXCEPTION 'K-1: an adoption commits only with its shipment' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER late_waybill_adoptions_commit_check AFTER INSERT ON late_waybill_adoptions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION late_waybill_adoptions_commit_check();

-- K-1: a RESOLVED event with the decision KEEP_LATE_WAYBILL commits only with its adoption.
CREATE FUNCTION order_hold_events_keep_check() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.late_waybill_adoptions a WHERE a.tenant_id = NEW.tenant_id AND a.resolved_event_id = NEW.id) THEN
    RAISE EXCEPTION 'K-1: a KEEP_LATE_WAYBILL resolution commits only with its adoption' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER order_hold_events_keep_check AFTER INSERT ON order_hold_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.kind = 'RESOLVED' AND NEW.detail ->> 'decision' = 'KEEP_LATE_WAYBILL')
  EXECUTE FUNCTION order_hold_events_keep_check();

-- shipments: one origin each (K-1). Existing rows are carrier-result shipments.
ALTER TABLE shipments ALTER COLUMN result_id DROP NOT NULL;
ALTER TABLE shipments ADD COLUMN origin text NOT NULL DEFAULT 'CARRIER_RESULT' CHECK (origin IN ('CARRIER_RESULT', 'LATE_WAYBILL_ADOPTION'));
ALTER TABLE shipments ADD COLUMN adoption_id uuid;
ALTER TABLE shipments ADD CONSTRAINT shipments_adoption_fk FOREIGN KEY (tenant_id, adoption_id) REFERENCES late_waybill_adoptions (tenant_id, id);
ALTER TABLE shipments ADD CONSTRAINT shipments_one_adoption UNIQUE (tenant_id, adoption_id);
ALTER TABLE shipments ADD CONSTRAINT shipments_one_origin CHECK (
  (origin = 'CARRIER_RESULT' AND result_id IS NOT NULL AND adoption_id IS NULL)
  OR (origin = 'LATE_WAYBILL_ADOPTION' AND adoption_id IS NOT NULL AND result_id IS NULL));

-- The facts of a shipment, its origin included, never change (0029, now with origin and adoption_id; search_path pinned).
CREATE OR REPLACE FUNCTION shipments_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW.tenant_id, NEW.result_id, NEW.origin, NEW.adoption_id, NEW.version_id, NEW.export_item_id, NEW.order_id, NEW.shipping_account_id, NEW.carrier_code, NEW.waybill, NEW.cod_amount, NEW.is_simulated, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.result_id, OLD.origin, OLD.adoption_id, OLD.version_id, OLD.export_item_id, OLD.order_id, OLD.shipping_account_id, OLD.carrier_code, OLD.waybill, OLD.cod_amount, OLD.is_simulated, OLD.created_at) THEN
    RAISE EXCEPTION 'shipments: facts are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT public.shipment_transition_allowed(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'shipments: transition % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

-- K-1: an adoption-origin shipment carries the adoption's facts and starts CREATED (Q9). Ordinary shipments are not checked
-- here (Q10, a separate change).
CREATE FUNCTION shipments_adoption_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.late_waybill_adoptions a
                  WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.adoption_id AND a.order_id = NEW.order_id AND a.version_id = NEW.version_id
                    AND a.export_item_id = NEW.export_item_id AND a.shipping_account_id = NEW.shipping_account_id AND a.carrier_code = NEW.carrier_code
                    AND a.waybill = NEW.waybill AND a.cod_accepted = NEW.cod_amount AND a.is_simulated = NEW.is_simulated) THEN
    RAISE EXCEPTION 'K-1: an adoption-origin shipment carries the facts of its adoption' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> 'CREATED' THEN
    RAISE EXCEPTION 'K-7: the kept shipment starts CREATED' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipments_adoption_guard BEFORE INSERT ON shipments
  FOR EACH ROW WHEN (NEW.origin = 'LATE_WAYBILL_ADOPTION') EXECUTE FUNCTION shipments_adoption_guard();

-- K-2: the hold guard of 0052, widened. A new carrier row, or a restart into REQUESTING, is refused while the order's hold
-- is OPEN (HD-3) or when the order has an adoption.
CREATE OR REPLACE FUNCTION carrier_batch_results_hold_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.status <> 'REQUESTING' OR OLD.status = 'REQUESTING') THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.order_holds h WHERE h.tenant_id = NEW.tenant_id AND h.order_id = NEW.order_id AND h.state = 'OPEN') THEN
    RAISE EXCEPTION 'HD-3: no carrier row is created or restarted while the order hold is OPEN' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.late_waybill_adoptions a WHERE a.tenant_id = NEW.tenant_id AND a.order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'K-2: no carrier row is created or restarted for an order whose late waybill was kept' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

-- K-2: an adopted waybill is never put on a carrier row (insert, lookup, import or resolution).
CREATE FUNCTION carrier_batch_results_adopted_waybill_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.late_waybill_adoptions a WHERE a.tenant_id = NEW.tenant_id AND a.carrier_code = NEW.carrier_code AND a.waybill = NEW.waybill) THEN
    RAISE EXCEPTION 'K-2: an adopted waybill is never used by a carrier row' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_batch_results_adopted_waybill_guard BEFORE INSERT OR UPDATE OF waybill ON carrier_batch_results
  FOR EACH ROW WHEN (NEW.waybill IS NOT NULL) EXECUTE FUNCTION carrier_batch_results_adopted_waybill_guard();

-- K-7: a remittance line of a secondary waybill is marked for review, and a status move of a secondary shipment opens an exception.
ALTER TABLE cod_remittance_lines DROP CONSTRAINT cod_remittance_lines_outcome_check;
ALTER TABLE cod_remittance_lines ADD CONSTRAINT cod_remittance_lines_outcome_check CHECK (outcome IN ('MATCHED', 'SHORT', 'OVER', 'UNKNOWN_WAYBILL', 'NOT_DELIVERED', 'ALREADY_REMITTED', 'DUPLICATE_IN_FILE', 'INVALID_ROW', 'NOT_PRIMARY'));
ALTER TABLE shipment_exceptions DROP CONSTRAINT shipment_exceptions_kind_check;
ALTER TABLE shipment_exceptions ADD CONSTRAINT shipment_exceptions_kind_check CHECK (kind IN ('INVALID_TRANSITION', 'UNKNOWN_CARRIER_STATUS', 'CARRIER_COD_MISMATCH', 'POST_SUBMISSION_FINANCIAL_CHANGE', 'COD_REMITTANCE_DIFFERENCE', 'SECONDARY_SHIPMENT_MOVED'));

ALTER TABLE late_waybill_adoptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON late_waybill_adoptions TO lsc_app
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());
GRANT SELECT, INSERT ON late_waybill_adoptions TO lsc_app;

-- Rule of 0039: no EXECUTE for PUBLIC; trigger functions need no grant.
REVOKE EXECUTE ON FUNCTION public.late_waybill_adoptions_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.late_waybill_adoptions_commit_check() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.order_hold_events_keep_check() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.shipments_adoption_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.carrier_batch_results_adopted_waybill_guard() FROM PUBLIC;
