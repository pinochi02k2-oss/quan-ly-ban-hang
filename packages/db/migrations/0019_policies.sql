-- Phase 6.9: versioned automation policies (AUTOMATION_WORKFLOWS §9, FINANCIAL_AND_COD_RULES §5).
-- A change is a new version: PROPOSED by someone with tenant.settings_manage, ACTIVE only after the
-- shop owner approves it. History is kept; only the status of a version changes. Hard rules (🔒) are
-- not policies: there is no key that can make COD non-zero on a fully paid order, approve an order,
-- or let AI confirm money.

CREATE TABLE automation_policies (
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text NOT NULL CHECK (key IN ('shipping_fee', 'payment_rules', 'reconciliation')),
  version       int NOT NULL CHECK (version >= 1),
  value         jsonb NOT NULL CHECK (jsonb_typeof(value) = 'object'),
  status        text NOT NULL DEFAULT 'PROPOSED' CHECK (status IN ('PROPOSED', 'ACTIVE', 'SUPERSEDED', 'REJECTED')),
  reason        text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  proposed_by   uuid NOT NULL REFERENCES users (id),
  proposed_at   timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid REFERENCES users (id),
  decided_at    timestamptz,
  active_from   timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key, version),
  CHECK ((status = 'PROPOSED') = (decided_at IS NULL)),
  CHECK ((status IN ('ACTIVE', 'SUPERSEDED')) = (active_from IS NOT NULL))
);
-- At most one active and one open proposal per key.
CREATE UNIQUE INDEX automation_policies_active_uq ON automation_policies (tenant_id, key) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX automation_policies_proposed_uq ON automation_policies (tenant_id, key) WHERE status = 'PROPOSED';

-- The value is frozen once proposed.
CREATE FUNCTION automation_policies_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.key, NEW.version, NEW.value, NEW.reason, NEW.proposed_by, NEW.proposed_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.key, OLD.version, OLD.value, OLD.reason, OLD.proposed_by, OLD.proposed_at) THEN
    RAISE EXCEPTION 'automation_policies: a version is immutable; propose a new one' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'PROPOSED' AND NEW.status IN ('ACTIVE', 'REJECTED')) OR
       (OLD.status = 'ACTIVE' AND NEW.status = 'SUPERSEDED')) THEN
    RAISE EXCEPTION 'automation_policies: transition % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER automation_policies_guard BEFORE UPDATE ON automation_policies FOR EACH ROW EXECUTE FUNCTION automation_policies_guard();

ALTER TABLE automation_policies ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON automation_policies TO lsc_app
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT ON automation_policies TO lsc_app;
GRANT UPDATE (status, decided_by, decided_at, active_from) ON automation_policies TO lsc_app;
