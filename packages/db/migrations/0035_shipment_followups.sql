-- Phase 9.5: shipper follow-up (directive §12, AUTOMATION_WORKFLOWS §5, FR-FUP-1..3). A shipment that sits at a
-- trigger status without progress gets up to 3 follow-up requests through the carrier's own channel, then is
-- handed to staff. Without a channel, it goes to staff at once (a manual call). It stops on DELIVERED,
-- CANCELLED or RETURNED, when staff resolve it, or when the shipping account is withdrawn.
-- 🔒 No contact after a stop: the attempt insert itself is refused here once the follow-up or the shipment stopped.

ALTER TABLE automation_policies DROP CONSTRAINT automation_policies_key_check;
ALTER TABLE automation_policies ADD CONSTRAINT automation_policies_key_check CHECK (key IN ('shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai', 'messaging', 'risk', 'followup'));

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('APPROVAL_REQUIRED', 'APPROVAL_DECIDED', 'APPROVAL_INVALIDATED', 'FOLLOWUP_HANDED_TO_STAFF'));

CREATE TABLE shipment_followups (
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id  uuid NOT NULL,
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'HANDED_TO_STAFF', 'STOPPED')),
  -- How many follow-up requests were sent (0 before the first, at most 3).
  level        int NOT NULL DEFAULT 0 CHECK (level BETWEEN 0 AND 3),
  next_due_at  timestamptz,
  stop_reason  text CHECK (stop_reason IS NULL OR stop_reason IN ('DELIVERED', 'CANCELLED', 'RETURNED', 'RESOLVED_BY_STAFF', 'AUTHORIZATION_WITHDRAWN')),
  resolved_by  uuid REFERENCES users (id),
  started_at   timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, shipment_id) REFERENCES shipments (tenant_id, id),
  CHECK ((status = 'STOPPED') = (stop_reason IS NOT NULL)),
  CHECK ((status = 'ACTIVE') = (closed_at IS NULL)),
  CHECK (status = 'ACTIVE' OR next_due_at IS NULL),
  CHECK (stop_reason IS DISTINCT FROM 'RESOLVED_BY_STAFF' OR resolved_by IS NOT NULL)
);
-- One open follow-up per shipment (a resolved one may be followed by a new one if it stalls again).
CREATE UNIQUE INDEX shipment_followups_one_open ON shipment_followups (tenant_id, shipment_id) WHERE status <> 'STOPPED';
CREATE INDEX shipment_followups_due_idx ON shipment_followups (tenant_id, next_due_at) WHERE status = 'ACTIVE';

CREATE FUNCTION shipment_followups_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.shipment_id, NEW.started_at) IS DISTINCT FROM (OLD.tenant_id, OLD.shipment_id, OLD.started_at) THEN
    RAISE EXCEPTION 'shipment_followups: identity is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'STOPPED' AND (NEW.status, NEW.level, NEW.stop_reason) IS DISTINCT FROM (OLD.status, OLD.level, OLD.stop_reason) THEN
    RAISE EXCEPTION 'shipment_followups: a stopped follow-up is final' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'HANDED_TO_STAFF' AND NEW.status = 'ACTIVE' THEN
    RAISE EXCEPTION 'shipment_followups: a follow-up handed to staff does not restart' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.level < OLD.level THEN
    RAISE EXCEPTION 'shipment_followups: the level never goes back' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_followups_guard BEFORE UPDATE ON shipment_followups FOR EACH ROW EXECUTE FUNCTION shipment_followups_guard();

CREATE TABLE followup_attempts (
  tenant_id    uuid NOT NULL,
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  followup_id  uuid NOT NULL,
  level        int NOT NULL CHECK (level BETWEEN 1 AND 4),
  -- MESSAGE: a request sent through the carrier's channel. STAFF_TASK: no channel, a person calls.
  -- HANDED_TO_STAFF: the levels ran out unresolved.
  kind         text NOT NULL CHECK (kind IN ('MESSAGE', 'STAFF_TASK', 'HANDED_TO_STAFF')),
  channel      text,
  -- The text as sent; it names the shop (never a carrier employee) and the waybill, no buyer data.
  message      text CHECK (message IS NULL OR length(message) BETWEEN 1 AND 1000),
  is_simulated boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, followup_id, level, kind),
  FOREIGN KEY (tenant_id, followup_id) REFERENCES shipment_followups (tenant_id, id),
  CHECK ((kind = 'MESSAGE') = (channel IS NOT NULL AND message IS NOT NULL))
);
SELECT attach_simulation_guard('followup_attempts');

-- FUP-03 at the database: nothing is recorded (so nothing is sent) once the follow-up is no longer active or the
-- shipment reached a final status.
CREATE FUNCTION followup_attempts_only_while_active() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE f_status text; s_status text;
BEGIN
  SELECT f.status, s.status INTO f_status, s_status
    FROM shipment_followups f JOIN shipments s ON s.id = f.shipment_id
   WHERE f.id = NEW.followup_id;
  IF f_status IS DISTINCT FROM 'ACTIVE' OR s_status IN ('DELIVERED', 'CANCELLED', 'RETURNED') THEN
    RAISE EXCEPTION 'followup_attempts: the follow-up has stopped' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER followup_attempts_only_while_active BEFORE INSERT ON followup_attempts FOR EACH ROW EXECUTE FUNCTION followup_attempts_only_while_active();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['shipment_followups', 'followup_attempts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON shipment_followups, followup_attempts TO lsc_app;
GRANT UPDATE (status, level, next_due_at, stop_reason, resolved_by, closed_at) ON shipment_followups TO lsc_app;
