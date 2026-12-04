-- Phase 10.5: data-subject requests and retention (SECURITY_AND_PRIVACY §5).
-- - Retention jobs redact what has outlived its purpose (raw comment text, raw webhook payloads, message bodies)
--   and log every run in data_retention_records. Orders, payments, approvals and the audit log are never touched:
--   their retention (proposed 10 years) is longer than the system's age; counsel confirms.
-- - A DSR erase pseudonymises one customer: personal data is replaced by markers, financial and audit records stay
--   with their ids. Every redaction is once and final: the database lets a personal-data column change only
--   together with setting redacted_at (or erased_at) for the first time, and never back.

ALTER TABLE automation_policies DROP CONSTRAINT automation_policies_key_check;
ALTER TABLE automation_policies ADD CONSTRAINT automation_policies_key_check CHECK (key IN ('shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai', 'messaging', 'risk', 'followup', 'retention'));

ALTER TABLE customers ADD COLUMN erased_at timestamptz;
ALTER TABLE customer_identities ADD COLUMN redacted_at timestamptz;
ALTER TABLE live_comments ADD COLUMN redacted_at timestamptz;
ALTER TABLE webhook_events ADD COLUMN redacted_at timestamptz;
ALTER TABLE messages ADD COLUMN redacted_at timestamptz;
ALTER TABLE customer_risk_events ADD COLUMN redacted_at timestamptz;

-- One-time redaction: the listed columns may change only when redacted_at goes from NULL to a value.
CREATE FUNCTION redaction_once() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE col text; changed boolean := false;
BEGIN
  IF OLD.redacted_at IS NOT NULL AND NEW.redacted_at IS DISTINCT FROM OLD.redacted_at THEN
    RAISE EXCEPTION '%: a redaction is final', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- TG_ARGV is NULL when the trigger has no arguments (live_comments: finality only).
  FOREACH col IN ARRAY coalesce(TG_ARGV, ARRAY[]::text[]) LOOP
    EXECUTE format('SELECT ($1).%1$I IS DISTINCT FROM ($2).%1$I', col) INTO changed USING NEW, OLD;
    IF changed AND NOT (OLD.redacted_at IS NULL AND NEW.redacted_at IS NOT NULL) THEN
      RAISE EXCEPTION '%: % changes only by redaction', TG_TABLE_NAME, col USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

CREATE TRIGGER customer_identities_redaction BEFORE UPDATE ON customer_identities FOR EACH ROW EXECUTE FUNCTION redaction_once('platform_user_id', 'display_name');
CREATE TRIGGER webhook_events_redaction BEFORE UPDATE ON webhook_events FOR EACH ROW EXECUTE FUNCTION redaction_once('payload');
CREATE TRIGGER customer_risk_events_redaction BEFORE UPDATE ON customer_risk_events FOR EACH ROW EXECUTE FUNCTION redaction_once('reason');
CREATE TRIGGER live_comments_redaction BEFORE UPDATE OF redacted_at ON live_comments FOR EACH ROW EXECUTE FUNCTION redaction_once();

-- Messages are immutable except their decision (0033) — and now one redaction of the body.
CREATE OR REPLACE FUNCTION messages_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.redacted_at IS NOT NULL AND NEW.redacted_at IS DISTINCT FROM OLD.redacted_at THEN
    RAISE EXCEPTION 'messages: a redaction is final' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.body_enc IS DISTINCT FROM OLD.body_enc AND NOT (OLD.redacted_at IS NULL AND NEW.redacted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'messages: the body changes only by redaction' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.tenant_id, NEW.customer_id, NEW.order_id, NEW.template_id, NEW.purpose, NEW.contact_channel, NEW.delivery, NEW.ai_drafted, NEW.ai_request_id, NEW.drafted_by, NEW.is_simulated, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.customer_id, OLD.order_id, OLD.template_id, OLD.purpose, OLD.contact_channel, OLD.delivery, OLD.ai_drafted, OLD.ai_request_id, OLD.drafted_by, OLD.is_simulated, OLD.created_at) THEN
    RAISE EXCEPTION 'messages: a message is immutable; draft a new one' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'DRAFT' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'messages: a decided message is final' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

-- An erased customer stays erased.
CREATE FUNCTION customers_erasure_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.erased_at IS NOT NULL AND (NEW.erased_at IS DISTINCT FROM OLD.erased_at OR NEW.display_name IS DISTINCT FROM OLD.display_name OR NEW.phone_enc IS NOT NULL OR NEW.note IS NOT NULL) THEN
    RAISE EXCEPTION 'customers: an erased customer cannot be changed back' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customers_erasure_final BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION customers_erasure_final();

GRANT UPDATE (platform_user_id, display_name, redacted_at) ON customer_identities TO lsc_app;
GRANT UPDATE (payload, redacted_at) ON webhook_events TO lsc_app;
GRANT UPDATE (body_enc, redacted_at) ON messages TO lsc_app;
GRANT UPDATE (reason, redacted_at) ON customer_risk_events TO lsc_app;

CREATE TABLE data_retention_records (
  tenant_id       uuid NOT NULL REFERENCES tenants (id),
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category        text NOT NULL CHECK (category IN ('LIVE_COMMENT_TEXT', 'WEBHOOK_PAYLOAD', 'MESSAGE_BODY')),
  cutoff          timestamptz NOT NULL,
  affected        int NOT NULL CHECK (affected >= 0),
  policy_version  int,
  run_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX data_retention_records_idx ON data_retention_records (tenant_id, run_at DESC);

CREATE TABLE dsr_requests (
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id    uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('EXPORT', 'ERASE')),
  status         text NOT NULL CHECK (status IN ('COMPLETED', 'REFUSED')),
  refusal_reason text CHECK (refusal_reason IS NULL OR refusal_reason IN ('OPEN_ORDERS', 'ALREADY_ERASED')),
  -- Counts only (what was exported or pseudonymised), never the data itself.
  summary        jsonb NOT NULL DEFAULT '{}',
  requested_by   uuid NOT NULL REFERENCES users (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  CHECK ((status = 'REFUSED') = (refusal_reason IS NOT NULL))
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['data_retention_records', 'dsr_requests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- Append-only logs.
GRANT SELECT, INSERT ON data_retention_records, dsr_requests TO lsc_app;
