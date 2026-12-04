-- Phase 9.1: the AI port's records (ADR-009). Every call is logged (no raw input: only its hash, so no
-- customer text is stored here); a proposal below the shop's auto-accept threshold, or one whose output
-- does not match the task schema, waits in the review queue for a person. The AI never applies anything.

-- Per-shop AI thresholds are an owner-approved, versioned policy.
ALTER TABLE automation_policies DROP CONSTRAINT automation_policies_key_check;
ALTER TABLE automation_policies ADD CONSTRAINT automation_policies_key_check CHECK (key IN ('shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai'));

CREATE TABLE ai_requests (
  tenant_id       uuid NOT NULL REFERENCES tenants (id),
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task            text NOT NULL CHECK (task ~ '^[a-zA-Z]{3,60}$'),
  provider        text NOT NULL CHECK (provider ~ '^[a-z0-9_-]{2,40}$'),
  model           text,
  prompt_version  text NOT NULL,
  input_sha256    text NOT NULL CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
  output_sha256   text CHECK (output_sha256 IS NULL OR output_sha256 ~ '^[0-9a-f]{64}$'),
  pii_masked      int NOT NULL DEFAULT 0 CHECK (pii_masked >= 0),
  confidence      numeric(4,3) CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  outcome         text NOT NULL CHECK (outcome IN ('AUTO_ACCEPTED', 'REVIEW', 'REJECTED', 'INVALID_OUTPUT', 'NO_PROVIDER', 'ERROR')),
  latency_ms      int CHECK (latency_ms IS NULL OR latency_ms >= 0),
  input_tokens    int CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens   int CHECK (output_tokens IS NULL OR output_tokens >= 0),
  subject_type    text NOT NULL,
  subject_id      uuid NOT NULL,
  is_simulated    boolean NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX ai_requests_subject_idx ON ai_requests (tenant_id, subject_type, subject_id);
SELECT attach_simulation_guard('ai_requests');

CREATE TABLE ai_review_items (
  tenant_id     uuid NOT NULL,
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id    uuid NOT NULL,
  task          text NOT NULL,
  subject_type  text NOT NULL,
  subject_id    uuid NOT NULL,
  proposal      jsonb,
  confidence    numeric(4,3),
  reason        text NOT NULL CHECK (reason IN ('LOW_CONFIDENCE', 'INVALID_OUTPUT')),
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACCEPTED', 'REJECTED')),
  decided_by    uuid REFERENCES users (id),
  decided_at    timestamptz,
  note          text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  -- One open review per request.
  UNIQUE (tenant_id, request_id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES ai_requests (tenant_id, id),
  CHECK ((status = 'OPEN') = (decided_by IS NULL AND decided_at IS NULL)),
  CHECK (reason <> 'INVALID_OUTPUT' OR status <> 'ACCEPTED') -- an output that failed its schema can never be accepted as is
);
CREATE INDEX ai_review_items_open_idx ON ai_review_items (tenant_id, status, created_at);

CREATE FUNCTION ai_review_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.request_id, NEW.task, NEW.subject_type, NEW.subject_id, NEW.proposal, NEW.confidence, NEW.reason, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.request_id, OLD.task, OLD.subject_type, OLD.subject_id, OLD.proposal, OLD.confidence, OLD.reason, OLD.created_at) THEN
    RAISE EXCEPTION 'ai_review_items: a proposal is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'OPEN' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'ai_review_items: a decided review is final' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_review_items_guard BEFORE UPDATE ON ai_review_items FOR EACH ROW EXECUTE FUNCTION ai_review_items_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_requests', 'ai_review_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON ai_requests, ai_review_items TO lsc_app;
GRANT UPDATE (status, decided_by, decided_at, note) ON ai_review_items TO lsc_app;
