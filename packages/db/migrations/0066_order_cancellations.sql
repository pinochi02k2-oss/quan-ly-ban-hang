-- Phase 12, step E2 of 11.E (docs/phase-12/STEP_11E_PLAN.md §5; ADR-016 §3.3 and §3.10, 11.E-B3 to B6, B12, B13 and B15): an order that a
-- carrier has is cancelled by request. The request is the one of 0065; here is what the parcel and the outcome need on top.
--
-- 1. shipments.end_unconfirmed_since: a person recorded the end of the parcel, and the carrier has not confirmed it yet. Only such a
--    parcel leaves CANCELLED again, for a state from the pickup on (B-4). A person records a return only for a parcel without tracking
--    (B-6), and in one step from CREATED, because LSC never learned the states between.
-- 2. order_change_request_events.parcel_end: how the parcel ended, for a cancellation that was carried out. What a person says about the
--    end or about a pickup stands on a file; what the carrier reported names its own event of this parcel (B-13).
-- 3. A cancellation ends as APPLIED only when its order is CANCELLED. It holds no personal data, so it can also be asked for after the
--    buyer was erased: the parcel came back long ago, and only now the deposit is paid back (B-12).
-- 4. One kind of exception and one kind of notification.
--
-- No existing row changes. Disposable databases only (Phase 12 Q3).

ALTER TABLE shipments ADD COLUMN end_unconfirmed_since timestamptz;
ALTER TABLE shipments ADD CONSTRAINT shipments_end_unconfirmed
  CHECK (end_unconfirmed_since IS NULL OR status = 'CANCELLED' OR (status = 'RETURNED' AND shipping_account_id IS NULL));
GRANT UPDATE (end_unconfirmed_since) ON shipments TO lsc_app;

-- As in 0055, with the two steps of the mark.
CREATE OR REPLACE FUNCTION shipments_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW.tenant_id, NEW.result_id, NEW.origin, NEW.adoption_id, NEW.version_id, NEW.export_item_id, NEW.order_id, NEW.shipping_account_id, NEW.carrier_code, NEW.waybill, NEW.cod_amount, NEW.is_simulated, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.result_id, OLD.origin, OLD.adoption_id, OLD.version_id, OLD.export_item_id, OLD.order_id, OLD.shipping_account_id, OLD.carrier_code, OLD.waybill, OLD.cod_amount, OLD.is_simulated, OLD.created_at) THEN
    RAISE EXCEPTION 'shipments: facts are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> OLD.status
     AND NOT public.shipment_transition_allowed(OLD.status, NEW.status)
     AND NOT (OLD.status = 'CANCELLED' AND OLD.end_unconfirmed_since IS NOT NULL
              AND NEW.status IN ('PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED'))
     AND NOT (OLD.status = 'CREATED' AND NEW.status = 'RETURNED' AND NEW.end_unconfirmed_since IS NOT NULL) THEN
    RAISE EXCEPTION 'shipments: transition % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- The mark comes with the end that a person records, stays as it is, and goes for good.
  IF NEW.end_unconfirmed_since IS NOT NULL
     AND (CASE WHEN NEW.status = OLD.status THEN NEW.end_unconfirmed_since IS DISTINCT FROM OLD.end_unconfirmed_since ELSE OLD.end_unconfirmed_since IS NOT NULL END) THEN
    RAISE EXCEPTION 'shipments: an unconfirmed end is marked together with the end, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE order_change_request_events ADD COLUMN parcel_end text CHECK (parcel_end IN ('CANCELLED', 'RETURNED'));
ALTER TABLE order_change_request_events ADD CONSTRAINT order_change_request_events_parcel_end
  CHECK ((parcel_end IS NOT NULL) = (outcome = 'SUCCEEDED' AND part IS NULL));
ALTER TABLE order_change_request_events ADD CONSTRAINT order_change_request_events_evidence
  CHECK (part IS NOT NULL OR recorded_by IS NULL OR evidence_storage_key IS NOT NULL
         OR (outcome <> 'SUCCEEDED' AND reason_code IS DISTINCT FROM 'AFTER_PICKUP'));

-- As in 0065. New: which event of the carrier can stand behind an outcome.
CREATE OR REPLACE FUNCTION order_change_request_events_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  SELECT q.kind, q.status, q.parts INTO r FROM public.order_change_requests q WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.request_id;
  IF r.kind = 'CHANGE' THEN
    IF r.status <> 'APPLIED' OR NEW.part IS NULL OR NEW.part <> ALL (r.parts) OR NEW.reason_code IS NOT DISTINCT FROM 'MONEY_KEPT' OR NEW.shipment_event_id IS NOT NULL THEN
      RAISE EXCEPTION 'CHG: an outcome of a change is about one part that it changed, after it was applied, and a person records it' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF r.status IS DISTINCT FROM 'APPROVED' OR NEW.part IS NOT NULL THEN
    RAISE EXCEPTION 'CHG: an outcome of a cancellation is about the whole parcel, between its approval and its end' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.recorded_by IS NOT NULL AND NEW.recorded_by IS DISTINCT FROM public.app_current_user() THEN
    RAISE EXCEPTION 'CHG: an outcome is recorded by the acting user' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.shipment_event_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.shipment_events e JOIN public.shipments s ON s.tenant_id = e.tenant_id AND s.id = e.shipment_id
        WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.shipment_event_id AND e.source <> 'MANUAL' AND e.outcome IN ('APPLIED', 'NO_CHANGE')
          AND s.order_id = NEW.order_id AND (s.result_id = NEW.carrier_result_id OR s.adoption_id = NEW.adoption_id)
          AND CASE WHEN NEW.outcome = 'SUCCEEDED' THEN e.normalized_status = NEW.parcel_end
                   WHEN NEW.reason_code = 'AFTER_PICKUP' THEN e.normalized_status NOT IN ('CREATED', 'PICKUP_PENDING', 'CANCELLED')
                   ELSE false END) THEN
    RAISE EXCEPTION 'CHG: an outcome names an event in which the carrier reported it for this parcel' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

-- As in 0065, except for the two rules about a cancellation: when it is applied, and an erased buyer.
CREATE OR REPLACE FUNCTION order_change_requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  -- Every other column is a fact of the request, also one that is added later.
  later CONSTANT text[] := ARRAY['status', 'before_enc', 'proposed_enc', 'redacted_at', 'decided_by', 'decided_at', 'decision_note', 'withdrawn_by', 'withdrawn_at', 'withdraw_reason',
    'applied_at', 'applied_content_version', 'cod_after', 'carrier_portal_outcome', 'carrier_portal_recorded_by', 'carrier_portal_recorded_at'];
  erased timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'REQUESTED' OR NEW.redacted_at IS NOT NULL OR NEW.carrier_portal_outcome IS NOT NULL THEN
      RAISE EXCEPTION 'CHG: a request begins as REQUESTED, with nothing of what comes later' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.requested_by IS DISTINCT FROM public.app_current_user() THEN
      RAISE EXCEPTION 'CHG: a request is made by the acting user, recorded as requested_by' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    -- As customer_not_erased() (0060): an erased buyer gets no new personal data. The lock is taken for a cancellation too, so that an
    -- erasure sees the open request or runs before it.
    SELECT c.erased_at INTO erased
      FROM public.orders o JOIN public.customers c ON c.tenant_id = o.tenant_id AND c.id = o.customer_id
     WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.order_id FOR KEY SHARE OF c;
    IF erased IS NOT NULL AND NEW.kind = 'CHANGE' THEN
      RAISE EXCEPTION 'order_change_requests: the customer has been erased' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF to_jsonb(NEW) - later IS DISTINCT FROM to_jsonb(OLD) - later THEN
    RAISE EXCEPTION 'CHG: what a request asks for never changes' USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (
       ('REQUESTED', 'APPROVED'), ('REQUESTED', 'REJECTED'), ('REQUESTED', 'WITHDRAWN'), ('APPROVED', 'APPLIED'), ('APPROVED', 'FAILED')) THEN
    RAISE EXCEPTION 'CHG: a request does not go from % to %', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.kind = 'CANCEL_AFTER_SUBMISSION' AND NEW.status = 'APPLIED' AND OLD.status <> 'APPLIED'
     AND NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.order_id AND o.status = 'CANCELLED') THEN
    RAISE EXCEPTION 'CHG: a cancellation is applied when its order is cancelled' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- The checks of the table say which of these columns belong to which status. Here: they are written once, by the person who acts.
  IF OLD.status = 'REQUESTED' AND NEW.status <> 'REQUESTED' THEN
    IF coalesce(NEW.decided_by, NEW.withdrawn_by) IS DISTINCT FROM public.app_current_user() THEN
      RAISE EXCEPTION 'CHG: a request is decided or withdrawn by the acting user' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF (NEW.decided_by, NEW.decided_at, NEW.decision_note, NEW.withdrawn_by, NEW.withdrawn_at, NEW.withdraw_reason)
        IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decision_note, OLD.withdrawn_by, OLD.withdrawn_at, OLD.withdraw_reason) THEN
    RAISE EXCEPTION 'CHG: a decision never changes' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = OLD.status AND (NEW.applied_at, NEW.applied_content_version, NEW.cod_after) IS DISTINCT FROM (OLD.applied_at, OLD.applied_content_version, OLD.cod_after) THEN
    RAISE EXCEPTION 'CHG: what an approval led to never changes' USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  -- The sealed texts go when the buyer is erased, for good. Otherwise only the key changes.
  IF OLD.redacted_at IS NOT NULL AND NEW.redacted_at IS DISTINCT FROM OLD.redacted_at THEN
    RAISE EXCEPTION 'CHG: an erased request stays erased' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.redacted_at IS NULL AND EXISTS (
       SELECT 1 FROM (VALUES (OLD.before_enc, NEW.before_enc), (OLD.proposed_enc, NEW.proposed_enc)) AS s (was, now)
        WHERE s.now IS DISTINCT FROM s.was
          AND (s.was IS NULL OR s.now IS NULL OR s.now NOT LIKE 'v2.%' OR (s.was LIKE 'v2.%' AND split_part(s.now, '.', 2) = split_part(s.was, '.', 2)))) THEN
    RAISE EXCEPTION 'CHG: the sealed texts of a request change only by a key rotation or an erasure' USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF (NEW.carrier_portal_outcome, NEW.carrier_portal_recorded_by, NEW.carrier_portal_recorded_at)
     IS DISTINCT FROM (OLD.carrier_portal_outcome, OLD.carrier_portal_recorded_by, OLD.carrier_portal_recorded_at)
     AND (SELECT (e.outcome, e.recorded_by, e.created_at) IS NOT DISTINCT FROM (NEW.carrier_portal_outcome, NEW.carrier_portal_recorded_by, NEW.carrier_portal_recorded_at)
            FROM public.order_change_request_events e WHERE e.tenant_id = NEW.tenant_id AND e.request_id = NEW.id ORDER BY e.seq DESC LIMIT 1) IS NOT TRUE THEN
    RAISE EXCEPTION 'CHG: the outcome of a request is the one that was recorded last' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE shipment_exceptions DROP CONSTRAINT shipment_exceptions_kind_check;
ALTER TABLE shipment_exceptions ADD CONSTRAINT shipment_exceptions_kind_check
  CHECK (kind IN ('INVALID_TRANSITION', 'UNKNOWN_CARRIER_STATUS', 'CARRIER_COD_MISMATCH', 'POST_SUBMISSION_FINANCIAL_CHANGE', 'COD_REMITTANCE_DIFFERENCE', 'SECONDARY_SHIPMENT_MOVED', 'MOVED_AFTER_CANCELLATION'));

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('APPROVAL_REQUIRED', 'APPROVAL_DECIDED', 'APPROVAL_INVALIDATED', 'FOLLOWUP_HANDED_TO_STAFF', 'CHANGE_REQUESTED', 'CHANGE_REQUEST_DECIDED', 'CHANGE_REQUEST_ENDED'));
