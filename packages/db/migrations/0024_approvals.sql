-- Phase 7.6: the human approval gate (ORDER_APPROVAL_WORKFLOW §3–§6).
-- A request opens when a version has its files; a manager decides on that exact version; the decision
-- and its items are append-only; a later change underneath adds an invalidation instead of editing it.

-- SoD-2 waiver for single-person shops is an owner-approved, versioned policy (audited like any policy).
ALTER TABLE automation_policies DROP CONSTRAINT automation_policies_key_check;
ALTER TABLE automation_policies ADD CONSTRAINT automation_policies_key_check CHECK (key IN ('shipping_fee', 'payment_rules', 'reconciliation', 'approval'));

CREATE TABLE order_approval_requests (
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id      uuid NOT NULL,
  version_id    uuid NOT NULL,
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DECIDED', 'CLOSED')),
  close_reason  text CHECK (close_reason IS NULL OR length(close_reason) BETWEEN 1 AND 500),
  created_at    timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz,
  UNIQUE (tenant_id, id),
  -- One request per version.
  UNIQUE (tenant_id, version_id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES order_export_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, version_id) REFERENCES order_export_versions (tenant_id, id),
  CHECK ((status = 'OPEN') = (closed_at IS NULL))
);

CREATE FUNCTION order_approval_requests_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.batch_id, NEW.version_id, NEW.created_at) IS DISTINCT FROM (OLD.tenant_id, OLD.batch_id, OLD.version_id, OLD.created_at) THEN
    RAISE EXCEPTION 'order_approval_requests: facts are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (OLD.status = 'OPEN' AND NEW.status IN ('DECIDED', 'CLOSED')) THEN
    RAISE EXCEPTION 'order_approval_requests: transition % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_approval_requests_guard BEFORE UPDATE ON order_approval_requests FOR EACH ROW EXECUTE FUNCTION order_approval_requests_guard();

-- Directive §10 "every approval must record" (ORDER_APPROVAL §5). Append-only.
CREATE TABLE approval_decisions (
  tenant_id               uuid NOT NULL,
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id              uuid NOT NULL,
  export_batch_id         uuid NOT NULL,
  export_version_id       uuid NOT NULL,
  version_no              int NOT NULL,
  decision                text NOT NULL CHECK (decision IN ('APPROVE_ALL', 'APPROVE_SELECTED', 'REJECT_VERSION')),
  resulting_status        text NOT NULL CHECK (resulting_status IN ('APPROVED', 'PARTIALLY_APPROVED', 'REJECTED')),
  reason                  text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  approved_by             uuid NOT NULL REFERENCES users (id),
  actor_kind              text NOT NULL CHECK (actor_kind IN ('shop_user', 'operator')),
  operator_assignment_id  uuid,
  sod_waived              boolean NOT NULL,
  approved_at             timestamptz NOT NULL DEFAULT now(),
  content_hash_seen       text NOT NULL CHECK (content_hash_seen ~ '^[0-9a-f]{64}$'),
  financial_snapshot      jsonb NOT NULL CHECK (jsonb_typeof(financial_snapshot) = 'object'),
  ip                      text,
  user_agent              text CHECK (user_agent IS NULL OR length(user_agent) <= 500),
  session_id              text,
  idempotency_key         text NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, export_version_id),
  -- One decision per version: a new decision needs a new version.
  UNIQUE (tenant_id, export_version_id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES order_approval_requests (tenant_id, id),
  FOREIGN KEY (tenant_id, export_batch_id) REFERENCES order_export_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, export_version_id) REFERENCES order_export_versions (tenant_id, id),
  CHECK ((actor_kind = 'operator') = (operator_assignment_id IS NOT NULL)),
  CHECK ((decision = 'REJECT_VERSION') = (resulting_status = 'REJECTED')),
  CHECK (decision <> 'REJECT_VERSION' OR reason IS NOT NULL)
);

-- Defence in depth (§1): a decision is only possible on the batch's current version while it waits for
-- approval, and the hash the approver saw must be that version's hash.
CREATE FUNCTION approval_decisions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v record;
BEGIN
  SELECT ver.status, ver.version_no, ver.content_hash, ver.batch_id, b.current_version_id INTO v
    FROM order_export_versions ver JOIN order_export_batches b ON b.tenant_id = ver.tenant_id AND b.id = ver.batch_id
   WHERE ver.tenant_id = NEW.tenant_id AND ver.id = NEW.export_version_id;
  IF NOT FOUND OR v.status <> 'PENDING_APPROVAL' OR v.current_version_id IS DISTINCT FROM NEW.export_version_id
     OR v.batch_id <> NEW.export_batch_id OR v.version_no <> NEW.version_no OR v.content_hash <> NEW.content_hash_seen THEN
    RAISE EXCEPTION 'approval_decisions: the version is not the current version awaiting approval with this hash' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approval_decisions_guard BEFORE INSERT ON approval_decisions FOR EACH ROW EXECUTE FUNCTION approval_decisions_guard();

CREATE TABLE approval_items (
  tenant_id       uuid NOT NULL,
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  decision_id     uuid NOT NULL,
  version_id      uuid NOT NULL,
  export_item_id  uuid NOT NULL,
  order_id        uuid NOT NULL,
  outcome         text NOT NULL CHECK (outcome IN ('APPROVED', 'REJECTED')),
  reason          text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, decision_id, export_item_id),
  -- V-7 in the schema: the item belongs to the decision's own version.
  FOREIGN KEY (tenant_id, decision_id, version_id) REFERENCES approval_decisions (tenant_id, id, export_version_id),
  FOREIGN KEY (tenant_id, version_id, order_id) REFERENCES order_export_items (tenant_id, version_id, order_id),
  FOREIGN KEY (tenant_id, export_item_id) REFERENCES order_export_items (tenant_id, id),
  CHECK (outcome = 'APPROVED' OR reason IS NOT NULL)
);

-- §6: a change after approval never edits the decision; it adds an invalidation (effective state INVALIDATED).
CREATE TABLE approval_invalidations (
  tenant_id     uuid NOT NULL,
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  decision_id   uuid NOT NULL,
  cause         text NOT NULL CHECK (length(cause) BETWEEN 1 AND 500),
  created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, decision_id),
  FOREIGN KEY (tenant_id, decision_id) REFERENCES approval_decisions (tenant_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['order_approval_requests', 'approval_decisions', 'approval_items', 'approval_invalidations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON order_approval_requests, approval_decisions, approval_items, approval_invalidations TO lsc_app;
GRANT UPDATE (status, close_reason, closed_at) ON order_approval_requests TO lsc_app;
