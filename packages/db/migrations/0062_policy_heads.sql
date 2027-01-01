-- Phase 12, step 1 of 11.D (docs/phase-12/STEP_11D_PLAN.md §3; ADR-016 §3.2 "Head row", N-1, 11.D-A5 to A7): one row per shop
-- and policy key, for locks only.
--
-- The approval of a version, the submission of an order and the start of a File B lock the heads of the policies they compute with
-- FOR SHARE and read the active versions after that. The approval of a policy locks the same head before it changes a version, so each
-- side waits for the other. A lock on the versions cannot do this: an approval moves ACTIVE to another row, and a policy that was
-- never approved has no row to lock.
--
-- The application may lock these rows; it can neither add, remove nor change one. A new shop gets its rows from the trigger. A new
-- policy key needs a migration that adds it to the three lists below and gives every shop its row; a test compares them with the code.
--
-- No existing table, column, policy or row changes. Disposable databases only (Phase 12 Q3).

CREATE TABLE policy_heads (
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  key       text NOT NULL CHECK (key IN ('shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai', 'messaging', 'risk', 'followup', 'retention')),
  -- Always empty. PostgreSQL gives a row lock only to a role that may update some column of the table: this is that column.
  lock_only text CHECK (lock_only IS NULL),
  PRIMARY KEY (tenant_id, key)
);
ALTER TABLE policy_heads ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_heads TO lsc_app
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());
GRANT SELECT, UPDATE (lock_only) ON policy_heads TO lsc_app;

INSERT INTO policy_heads (tenant_id, key)
  SELECT t.id, k FROM tenants t CROSS JOIN unnest(ARRAY['shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai', 'messaging', 'risk', 'followup', 'retention']) k;

CREATE FUNCTION tenants_policy_heads() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.policy_heads (tenant_id, key)
    SELECT NEW.id, k FROM unnest(ARRAY['shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai', 'messaging', 'risk', 'followup', 'retention']) k;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION public.tenants_policy_heads() FROM PUBLIC;
CREATE TRIGGER tenants_policy_heads AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_policy_heads();
