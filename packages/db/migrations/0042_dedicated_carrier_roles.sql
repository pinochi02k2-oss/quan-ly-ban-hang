-- Phase 11 step 11.B.2 (ADR-016 §3.6: O-15, O-20, O-24, O-27, O-29, O-31, O-32, O-34; amendment of 2026-12-07 A-1 to A-4):
-- three dedicated carrier roles, assigned only one at a time by a shop owner, never automatically.
--
-- - Four new permissions, all privileged (founder decision 11.B.2 Q1): holding any of them forces TOTP 2FA.
-- - Three system roles in every tenant (existing and new) with exactly their own permissions and no member.
--   No route uses these permissions yet (R-13 and the carrier resolution come later), so nobody gains a business
--   right from this migration.
-- - Each of the four permissions exists only in its own dedicated role (A-2): a trigger on role_permissions.
-- - A member holds at most one of the three roles (A-3, O-34): tenant_member_roles.exclusive_group, set only by a
--   trigger, and a partial unique index. A unique index, not a check-then-insert, so two concurrent grants cannot
--   both succeed under any isolation level.
-- - Grant backstop (O-20): a trigger on tenant_member_roles refuses a dedicated role unless the acting user
--   (app_current_user()) is the grantor recorded in granted_by, holds shop_owner in the tenant, is not the
--   recipient, and the recipient holds an eligible role (O-17, O-32). The application checks the same first.
-- - The dedicated system roles keep their code and system flag and cannot be deleted (their display name may change).
-- - Eligibility is checked when a role is granted. A member who later loses the eligible role keeps the dedicated
--   role; the action that uses it re-checks eligibility (O-21, W-4), and SetMemberRoles records it in its audit.
--
-- Revocation is not guarded here: removing a right is allowed to the owner and to the member themselves (O-33),
-- and the rows also go away by ON DELETE CASCADE.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.roles WHERE code IN ('carrier_file_submitter', 'carrier_reconciliation_resolver', 'carrier_outcome_resolver')) THEN
    RAISE EXCEPTION '0042: a role with a dedicated carrier role code already exists' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END $$;

INSERT INTO permissions (code, description, is_privileged) VALUES
  ('batches.submit_file_b',                  'Record the start of a manual File B submission (carrier portal)', true),
  ('carrier.reconciliation.resolve',         'Resolve a carrier submission in manual reconciliation',          true),
  ('shipments.reconciliation.resolve',       'Resolve a shipment hold',                                          true),
  ('shipments.reconciliation.read_evidence', 'Read the evidence of a shipment hold',                             true);

INSERT INTO system_role_templates (code, name) VALUES
  ('carrier_file_submitter',          'Gửi File B lên hãng / Carrier File B submitter'),
  ('carrier_reconciliation_resolver', 'Xử lý giữ vận đơn / Shipment hold resolver'),
  ('carrier_outcome_resolver',        'Xử lý kết quả gửi hãng / Carrier outcome resolver');
INSERT INTO system_role_template_permissions (role_code, permission_code) VALUES
  ('carrier_file_submitter',          'batches.submit_file_b'),
  ('carrier_reconciliation_resolver', 'shipments.reconciliation.read_evidence'),
  ('carrier_reconciliation_resolver', 'shipments.reconciliation.resolve'),
  ('carrier_outcome_resolver',        'carrier.reconciliation.resolve');

-- The rules of the dedicated roles, read by the triggers below and by the application (it keeps a copy that a test
-- compares with this table). Global and read-only.
CREATE TABLE dedicated_roles (
  role_code        text PRIMARY KEY REFERENCES system_role_templates (code),
  exclusive_group  text NOT NULL CHECK (exclusive_group ~ '^[a-z_]+$'),
  -- The recipient must hold at least one of these roles in the tenant when the role is granted.
  eligible_roles   text[] NOT NULL CHECK (cardinality(eligible_roles) > 0),
  -- Who may grant or revoke it for another member.
  grantor_role     text NOT NULL
);
INSERT INTO dedicated_roles (role_code, exclusive_group, eligible_roles, grantor_role) VALUES
  ('carrier_file_submitter',          'carrier_duty', ARRAY['order_staff', 'shop_manager'], 'shop_owner'),
  ('carrier_reconciliation_resolver', 'carrier_duty', ARRAY['shop_owner', 'shop_manager'],  'shop_owner'),
  ('carrier_outcome_resolver',        'carrier_duty', ARRAY['shop_owner', 'shop_manager'],  'shop_owner');

-- Each dedicated permission and the only role that may hold it.
CREATE TABLE dedicated_role_permissions (
  permission_code  text PRIMARY KEY REFERENCES permissions (code),
  role_code        text NOT NULL REFERENCES dedicated_roles (role_code)
);
INSERT INTO dedicated_role_permissions (permission_code, role_code) VALUES
  ('batches.submit_file_b',                  'carrier_file_submitter'),
  ('shipments.reconciliation.read_evidence', 'carrier_reconciliation_resolver'),
  ('shipments.reconciliation.resolve',       'carrier_reconciliation_resolver'),
  ('carrier.reconciliation.resolve',         'carrier_outcome_resolver');

GRANT SELECT ON dedicated_roles, dedicated_role_permissions TO lsc_app;

-- A-2: a dedicated permission only on its own system role, and a dedicated role holds nothing else.
CREATE FUNCTION role_permissions_dedicated_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_owner text;
  v_code text;
  v_system boolean;
BEGIN
  SELECT r.code, r.is_system INTO v_code, v_system FROM public.roles r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.role_id;
  SELECT d.role_code INTO v_owner FROM public.dedicated_role_permissions d WHERE d.permission_code = NEW.permission_code;
  IF v_owner IS NOT NULL AND (v_code IS DISTINCT FROM v_owner OR NOT coalesce(v_system, false)) THEN
    RAISE EXCEPTION 'A-2: permission % belongs only to the dedicated role %', NEW.permission_code, v_owner USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF coalesce(v_system, false) AND EXISTS (SELECT 1 FROM public.dedicated_roles d WHERE d.role_code = v_code)
     AND v_owner IS DISTINCT FROM v_code THEN
    RAISE EXCEPTION 'A-1: the dedicated role % holds only its own permissions', v_code USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER role_permissions_dedicated_guard BEFORE INSERT OR UPDATE ON role_permissions FOR EACH ROW EXECUTE FUNCTION role_permissions_dedicated_guard();

-- The dedicated system roles keep their code and system flag and are not deleted (A-1, A-2).
CREATE FUNCTION roles_dedicated_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (OLD.is_system AND EXISTS (SELECT 1 FROM public.dedicated_roles d WHERE d.role_code = OLD.code))
     OR (TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM public.dedicated_roles d WHERE d.role_code = NEW.code)) THEN
    IF TG_OP = 'DELETE' OR (NEW.code, NEW.is_system, NEW.tenant_id) IS DISTINCT FROM (OLD.code, OLD.is_system, OLD.tenant_id) THEN
      RAISE EXCEPTION 'A-1: a dedicated carrier role keeps its code and system flag and cannot be deleted' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER roles_dedicated_guard BEFORE UPDATE OR DELETE ON roles FOR EACH ROW EXECUTE FUNCTION roles_dedicated_guard();

-- Existing tenants: the three roles with their permissions and no member (ROL-01). New tenants get them from the
-- templates through platform_provision_tenant (ROL-07); the shop_owner and shop_manager templates are unchanged.
INSERT INTO roles (tenant_id, code, name, is_system)
SELECT t.id, tpl.code, tpl.name, true
  FROM tenants t CROSS JOIN system_role_templates tpl
 WHERE tpl.code IN (SELECT role_code FROM dedicated_roles);
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT ro.tenant_id, ro.id, tp.permission_code
  FROM roles ro JOIN system_role_template_permissions tp ON tp.role_code = ro.code
 WHERE ro.is_system AND ro.code IN (SELECT role_code FROM dedicated_roles);

-- O-34: at most one role of an exclusive group per member. The column is set only by the trigger.
ALTER TABLE tenant_member_roles ADD COLUMN exclusive_group text;

CREATE FUNCTION tenant_member_roles_dedicated_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_rule public.dedicated_roles%ROWTYPE;
  v_actor uuid := public.app_current_user();
  v_recipient uuid;
BEGIN
  SELECT d.* INTO v_rule
    FROM public.roles r JOIN public.dedicated_roles d ON d.role_code = r.code
   WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.role_id AND r.is_system;
  NEW.exclusive_group := v_rule.exclusive_group; -- NULL for every other role; a supplied value is overwritten
  IF v_rule.role_code IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.membership_id, NEW.role_id, NEW.granted_by) IS NOT DISTINCT FROM (OLD.tenant_id, OLD.membership_id, OLD.role_id, OLD.granted_by) THEN
    RETURN NEW;
  END IF;
  -- O-20: the grantor is the acting user, recorded in granted_by.
  IF v_actor IS NULL OR NEW.granted_by IS DISTINCT FROM v_actor THEN
    RAISE EXCEPTION 'O-20: a dedicated role is granted only by the acting user, recorded as granted_by' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- The recipient is an active member (a disabled one is not found, and is refused below as not eligible).
  SELECT m.user_id INTO v_recipient FROM public.tenant_members m WHERE m.tenant_id = NEW.tenant_id AND m.id = NEW.membership_id AND m.status = 'active';
  IF v_recipient IS NULL THEN
    RAISE EXCEPTION 'O-20: the recipient of % is not an active member', v_rule.role_code USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- O-27, O-31: never to oneself.
  IF v_recipient = v_actor THEN
    RAISE EXCEPTION 'O-27: a dedicated role cannot be granted to oneself' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- O-29, O-31: the grantor holds the grantor role in this tenant, as an active member.
  IF NOT EXISTS (SELECT 1 FROM public.tenant_members m
                   JOIN public.tenant_member_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
                   JOIN public.roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                  WHERE m.tenant_id = NEW.tenant_id AND m.user_id = v_actor AND m.status = 'active' AND r.code = v_rule.grantor_role AND r.is_system) THEN
    RAISE EXCEPTION 'O-29: only a % grants the dedicated role %', v_rule.grantor_role, v_rule.role_code USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- O-17, O-32: the recipient holds an eligible role.
  IF NOT EXISTS (SELECT 1 FROM public.tenant_member_roles mr
                   JOIN public.roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                  WHERE mr.tenant_id = NEW.tenant_id AND mr.membership_id = NEW.membership_id AND r.is_system AND r.code = ANY (v_rule.eligible_roles)) THEN
    RAISE EXCEPTION 'O-17/O-32: the recipient is not eligible for %', v_rule.role_code USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_member_roles_dedicated_guard BEFORE INSERT OR UPDATE ON tenant_member_roles FOR EACH ROW EXECUTE FUNCTION tenant_member_roles_dedicated_guard();

CREATE UNIQUE INDEX tenant_member_roles_one_per_exclusive_group ON tenant_member_roles (tenant_id, membership_id, exclusive_group) WHERE exclusive_group IS NOT NULL;

REVOKE EXECUTE ON FUNCTION
  public.role_permissions_dedicated_guard(),
  public.roles_dedicated_guard(),
  public.tenant_member_roles_dedicated_guard()
FROM PUBLIC;
