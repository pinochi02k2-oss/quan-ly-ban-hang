-- Phase 7.8: in-app notifications (AUTOMATION_WORKFLOWS §8, PRD FR-NTF-1).
-- One row per recipient and source event: an outbox event delivered twice notifies once.
-- No personal data of buyers: titles and bodies carry batch/version references and counts only.

CREATE TABLE notifications (
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id  uuid NOT NULL REFERENCES users (id),
  kind               text NOT NULL CHECK (kind IN ('APPROVAL_REQUIRED', 'APPROVAL_DECIDED', 'APPROVAL_INVALIDATED')),
  title              text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body               text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  link               text CHECK (link IS NULL OR link ~ '^/app/[A-Za-z0-9/_-]*$'),
  entity_type        text NOT NULL,
  entity_id          uuid NOT NULL,
  source_event_id    uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  read_at            timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_event_id, recipient_user_id)
);
CREATE INDEX notifications_inbox_idx ON notifications (tenant_id, recipient_user_id, created_at DESC);

-- Facts are immutable; only read_at may be set, once.
CREATE FUNCTION notifications_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.recipient_user_id, NEW.kind, NEW.title, NEW.body, NEW.link, NEW.entity_type, NEW.entity_id, NEW.source_event_id, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.recipient_user_id, OLD.kind, OLD.title, OLD.body, OLD.link, OLD.entity_type, OLD.entity_id, OLD.source_event_id, OLD.created_at)
     OR (OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at) THEN
    RAISE EXCEPTION 'notifications: only read_at can be set, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notifications_guard BEFORE UPDATE ON notifications FOR EACH ROW EXECUTE FUNCTION notifications_guard();

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notifications TO lsc_app
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT ON notifications TO lsc_app;
GRANT UPDATE (read_at) ON notifications TO lsc_app;
