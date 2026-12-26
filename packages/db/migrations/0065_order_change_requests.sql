-- Phase 12, step E1 of 11.E (docs/phase-12/STEP_11E_PLAN.md §5; ADR-016 §3.3 point 6, §3.6 and §3.10, 11.E-B1 to B12): requests to
-- change an order that a carrier has. One person asks, another one decides, and what the order says then differs from what was sent, on record.
--
-- 1. order_change_requests holds both kinds: a change, and a cancellation (step E2). What was asked for, the version of the order and the
--    parcel at that moment never change. At most one request of an order is open (REQUESTED or APPROVED).
-- 2. order_change_request_events is append-only: one row for each outcome on the portal of the carrier (B-10). Three columns of the
--    request repeat the latest one.
-- 3. Name, phone, address line and notes are sealed (B-11). They change only by a key rotation, or go when the buyer is erased.
-- 4. The guard of 0052 and 0055 on carrier_batch_results also refuses a new carrier row, or a restart, while a request is open (B-8).
--    The code asks first and answers CHANGE_REQUEST_OPEN; this is the barrier behind it.
-- 5. A permission and a role of its own for the decision, along the lines of 0042 and 0064. The permission is privileged, so it takes TOTP.
--    Every shop gets the role without a member: until an owner gives it to somebody, requests can be made and withdrawn, not decided.
-- 6. Two kinds of notification.
--
-- No existing row changes. Disposable databases only (Phase 12 Q3).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.roles WHERE code = 'order_change_approver') THEN
    RAISE EXCEPTION '0065: a role with the code order_change_approver already exists' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END $$;

-- The key that a request needs to name the kept waybill of its own order (as 0041 and 0051 for the export item and the carrier row).
ALTER TABLE late_waybill_adoptions ADD CONSTRAINT late_waybill_adoptions_order_key UNIQUE (tenant_id, id, order_id);

CREATE TABLE order_change_requests (
  tenant_id                   uuid NOT NULL REFERENCES tenants (id),
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id                    uuid NOT NULL,
  kind                        text NOT NULL CHECK (kind IN ('CHANGE', 'CANCEL_AFTER_SUBMISSION')),
  status                      text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'APPLIED', 'FAILED')),

  -- The order when somebody asked, and the parcel that counts: the kept late waybill, or else the one carrier row.
  order_version               int NOT NULL CHECK (order_version >= 1),
  export_item_id              uuid NOT NULL,
  item_hash                   text NOT NULL CHECK (item_hash ~ '^[0-9a-f]{64}$'),
  carrier_result_id           uuid,
  adoption_id                 uuid,
  carrier_code                text NOT NULL,
  waybill                     text,
  cod_sent                    numeric(19,0) NOT NULL CHECK (cod_sent >= 0),
  parcel_state                text NOT NULL CHECK (parcel_state IN ('SENDING_FAILED', 'NO_SHIPMENT', 'CREATED', 'PICKUP_PENDING', 'PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED', 'CANCELLED')),
  -- Without tracking, LSC learns nothing about a pickup. Whoever asks for less of a product then states that the portal shows none.
  parcel_tracked              boolean NOT NULL,
  no_pickup_stated            boolean NOT NULL DEFAULT false,

  -- What a change asks for: parts that change, and parts that go back to what the parcel holds. `before` is what the parcel holds,
  -- `proposed` what the approval stores. The two sealed texts hold the address and the notes of each.
  parts                       text[] NOT NULL DEFAULT '{}',
  undo_parts                  text[] NOT NULL DEFAULT '{}',
  before                      jsonb CHECK (jsonb_typeof(before) = 'object'),
  before_enc                  text CHECK (before_enc ~ '^v[12]\.'),
  proposed                    jsonb CHECK (jsonb_typeof(proposed) = 'object'),
  proposed_enc                text CHECK (proposed_enc ~ '^v[12]\.'),
  redacted_at                 timestamptz,

  reason                      text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  requested_by                uuid NOT NULL REFERENCES users (id),
  requested_at                timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by                  uuid REFERENCES users (id),
  decided_at                  timestamptz,
  decision_note               text CHECK (length(btrim(decision_note)) BETWEEN 1 AND 500),
  withdrawn_by                uuid REFERENCES users (id),
  withdrawn_at                timestamptz,
  withdraw_reason             text CHECK (length(btrim(withdraw_reason)) BETWEEN 1 AND 500),
  applied_at                  timestamptz,
  -- The content of the order with the change in it, and the COD that it led to.
  applied_content_version     int CHECK (applied_content_version >= 1),
  cod_after                   numeric(19,0) CHECK (cod_after >= 0),

  carrier_portal_outcome      text CHECK (carrier_portal_outcome IN ('SUCCEEDED', 'FAILED', 'UNKNOWN')),
  carrier_portal_recorded_by  uuid REFERENCES users (id),
  carrier_portal_recorded_at  timestamptz,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, order_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, export_item_id, order_id) REFERENCES order_export_items (tenant_id, id, order_id),
  FOREIGN KEY (tenant_id, carrier_result_id, order_id) REFERENCES carrier_batch_results (tenant_id, id, order_id),
  FOREIGN KEY (tenant_id, adoption_id, order_id) REFERENCES late_waybill_adoptions (tenant_id, id, order_id),

  CONSTRAINT order_change_requests_two_people CHECK (decided_by <> requested_by),
  CONSTRAINT order_change_requests_one_parcel CHECK (num_nonnulls(carrier_result_id, adoption_id) = 1),
  CONSTRAINT order_change_requests_waybill CHECK ((waybill IS NULL) = (parcel_state = 'SENDING_FAILED')),
  CONSTRAINT order_change_requests_parts CHECK (
    parts || undo_parts <@ ARRAY['ADDRESS', 'NOTES', 'GOODS', 'MONEY'] AND NOT parts && undo_parts
    AND (kind = 'CHANGE') = (cardinality(parts || undo_parts) > 0)),
  CONSTRAINT order_change_requests_content CHECK (
    num_nonnulls(before, proposed) = CASE WHEN kind = 'CHANGE' THEN 2 ELSE 0 END
    AND num_nonnulls(before_enc, proposed_enc) = CASE WHEN kind = 'CHANGE' AND redacted_at IS NULL THEN 2 ELSE 0 END),
  CONSTRAINT order_change_requests_redacted CHECK (redacted_at IS NULL OR status NOT IN ('REQUESTED', 'APPROVED')),
  CONSTRAINT order_change_requests_decided CHECK (
    num_nonnulls(decided_by, decided_at) = CASE WHEN status IN ('APPROVED', 'REJECTED', 'APPLIED', 'FAILED') THEN 2 ELSE 0 END
    AND (decision_note IS NULL OR decided_by IS NOT NULL) AND (status <> 'REJECTED' OR decision_note IS NOT NULL)),
  CONSTRAINT order_change_requests_withdrawn CHECK (
    num_nonnulls(withdrawn_by, withdrawn_at, withdraw_reason) = CASE WHEN status = 'WITHDRAWN' THEN 3 ELSE 0 END),
  CONSTRAINT order_change_requests_applied CHECK (
    (applied_at IS NOT NULL) = (status = 'APPLIED')
    AND num_nonnulls(applied_content_version, cod_after) = CASE WHEN status = 'APPLIED' AND kind = 'CHANGE' THEN 2 ELSE 0 END),
  CONSTRAINT order_change_requests_outcome CHECK (
    (carrier_portal_outcome IS NULL) = (carrier_portal_recorded_at IS NULL)
    AND (carrier_portal_recorded_by IS NULL OR carrier_portal_outcome IS NOT NULL))
);
CREATE UNIQUE INDEX order_change_requests_one_open ON order_change_requests (tenant_id, order_id) WHERE status IN ('REQUESTED', 'APPROVED');
CREATE INDEX order_change_requests_order_idx ON order_change_requests (tenant_id, order_id, requested_at);
CREATE INDEX order_change_requests_status_idx ON order_change_requests (tenant_id, status, requested_at, id);

CREATE TABLE order_change_request_events (
  tenant_id             uuid NOT NULL REFERENCES tenants (id),
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id            uuid NOT NULL,
  -- 1, 2, … for each request: the latest outcome of a part is the one with the highest number.
  seq                   int NOT NULL CHECK (seq >= 1),
  order_id              uuid NOT NULL,
  -- The parcel that the outcome is about; it can be another one than the request names (a late waybill that was kept since).
  carrier_result_id     uuid,
  adoption_id           uuid,
  part                  text CHECK (part IN ('ADDRESS', 'NOTES', 'GOODS', 'MONEY')),
  outcome               text NOT NULL CHECK (outcome IN ('SUCCEEDED', 'FAILED', 'UNKNOWN')),
  reason_code           text CHECK (reason_code IN ('REFUSED', 'NOT_SUPPORTED', 'NOT_CARRIED_OUT', 'AFTER_PICKUP', 'MONEY_KEPT')),
  -- The COD that the portal shows afterwards.
  cod_on_portal         numeric(19,0) CHECK (cod_on_portal >= 0),
  note                  text CHECK (length(btrim(note)) BETWEEN 1 AND 500),
  -- A person, or what the carrier itself reported.
  recorded_by           uuid REFERENCES users (id),
  shipment_event_id     uuid,
  evidence_storage_key  text,
  evidence_sha256       text CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  created_at            timestamptz NOT NULL DEFAULT clock_timestamp(),

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, request_id, seq),
  FOREIGN KEY (tenant_id, request_id, order_id) REFERENCES order_change_requests (tenant_id, id, order_id),
  FOREIGN KEY (tenant_id, carrier_result_id, order_id) REFERENCES carrier_batch_results (tenant_id, id, order_id),
  FOREIGN KEY (tenant_id, adoption_id, order_id) REFERENCES late_waybill_adoptions (tenant_id, id, order_id),
  FOREIGN KEY (tenant_id, shipment_event_id) REFERENCES shipment_events (tenant_id, id),
  FOREIGN KEY (tenant_id, evidence_storage_key) REFERENCES stored_files (tenant_id, storage_key),

  CHECK (num_nonnulls(carrier_result_id, adoption_id) = 1),
  CHECK (num_nonnulls(recorded_by, shipment_event_id) = 1),
  CHECK (num_nonnulls(evidence_storage_key, evidence_sha256) <> 1),
  CHECK ((reason_code IS NOT NULL) = (outcome = 'FAILED')),
  -- "Goods" and "money" count as carried out only when the new COD is on the portal too.
  CHECK ((cod_on_portal IS NOT NULL) = (outcome = 'SUCCEEDED' AND part IS NOT NULL AND part IN ('GOODS', 'MONEY')))
);

CREATE FUNCTION order_change_requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
    -- As customer_not_erased() (0060): an erased buyer gets no new personal data.
    SELECT c.erased_at INTO erased
      FROM public.orders o JOIN public.customers c ON c.tenant_id = o.tenant_id AND c.id = o.customer_id
     WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.order_id FOR KEY SHARE OF c;
    IF erased IS NOT NULL THEN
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
CREATE TRIGGER order_change_requests_guard BEFORE INSERT OR UPDATE ON order_change_requests FOR EACH ROW EXECUTE FUNCTION order_change_requests_guard();
CREATE TRIGGER order_change_requests_no_delete BEFORE DELETE ON order_change_requests FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER order_change_requests_no_truncate BEFORE TRUNCATE ON order_change_requests FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE FUNCTION order_change_request_events_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  SELECT q.kind, q.status, q.parts INTO r FROM public.order_change_requests q WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.request_id;
  IF r.kind = 'CHANGE' THEN
    IF r.status <> 'APPLIED' OR NEW.part IS NULL OR NEW.part <> ALL (r.parts) OR NEW.reason_code IS NOT DISTINCT FROM 'MONEY_KEPT' THEN
      RAISE EXCEPTION 'CHG: an outcome of a change is about one part that it changed, after it was applied' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF r.status IS DISTINCT FROM 'APPROVED' OR NEW.part IS NOT NULL THEN
    RAISE EXCEPTION 'CHG: an outcome of a cancellation is about the whole parcel, between its approval and its end' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.recorded_by IS NOT NULL AND NEW.recorded_by IS DISTINCT FROM public.app_current_user() THEN
    RAISE EXCEPTION 'CHG: an outcome is recorded by the acting user' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_change_request_events_guard BEFORE INSERT ON order_change_request_events FOR EACH ROW EXECUTE FUNCTION order_change_request_events_guard();
CREATE TRIGGER order_change_request_events_append_only BEFORE UPDATE OR DELETE ON order_change_request_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER order_change_request_events_no_truncate BEFORE TRUNCATE ON order_change_request_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['order_change_requests', 'order_change_request_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON order_change_requests, order_change_request_events TO lsc_app;
GRANT UPDATE (status, before_enc, proposed_enc, redacted_at, decided_by, decided_at, decision_note, withdrawn_by, withdrawn_at, withdraw_reason,
  applied_at, applied_content_version, cod_after, carrier_portal_outcome, carrier_portal_recorded_by, carrier_portal_recorded_at) ON order_change_requests TO lsc_app;

-- B-8, in the database: as for an open hold (0052) and for a late waybill that was kept (0055).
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
  IF EXISTS (SELECT 1 FROM public.order_change_requests q WHERE q.tenant_id = NEW.tenant_id AND q.order_id = NEW.order_id AND q.status IN ('REQUESTED', 'APPROVED')) THEN
    RAISE EXCEPTION 'B-8: no carrier row is created or restarted while a change request of the order is open' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

INSERT INTO permissions (code, description, is_privileged) VALUES
  ('orders.change_request.approve', 'Decide on a request to change or cancel an order that a carrier has', true);

INSERT INTO system_role_templates (code, name) VALUES
  ('order_change_approver', 'Duyệt thay đổi đơn đã gửi / Approver of changes to sent orders');

-- Before the permission goes to any role: the guard on role_permissions looks here for the only role that may hold it.
INSERT INTO dedicated_roles (role_code, exclusive_group, eligible_roles, grantor_role) VALUES
  ('order_change_approver', 'order_change_approval', ARRAY['shop_owner', 'shop_manager'], 'shop_owner');
INSERT INTO dedicated_role_permissions (permission_code, role_code) VALUES
  ('orders.change_request.approve', 'order_change_approver');

-- New tenants get the role from the templates (platform_provision_tenant), existing ones here.
INSERT INTO system_role_template_permissions (role_code, permission_code) VALUES
  ('order_change_approver', 'orders.change_request.approve');
INSERT INTO roles (tenant_id, code, name, is_system)
SELECT t.id, tpl.code, tpl.name, true
  FROM tenants t CROSS JOIN system_role_templates tpl
 WHERE tpl.code = 'order_change_approver';
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT ro.tenant_id, ro.id, 'orders.change_request.approve'
  FROM roles ro
 WHERE ro.is_system AND ro.code = 'order_change_approver';

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('APPROVAL_REQUIRED', 'APPROVAL_DECIDED', 'APPROVAL_INVALIDATED', 'FOLLOWUP_HANDED_TO_STAFF', 'CHANGE_REQUESTED', 'CHANGE_REQUEST_DECIDED'));

-- Rule of 0039: no EXECUTE for PUBLIC; trigger functions need no grant.
REVOKE EXECUTE ON FUNCTION public.order_change_requests_guard(), public.order_change_request_events_guard() FROM PUBLIC;
