-- Phase 12, step 5 of 11.D (ADR-016 §3.1, D1.6 point 8, and §3.6: X-1, Y-4, T-1, W-3, Z-3, Z-5): confirming an order by hand needs a
-- dedicated role, order_confirmer.
--
-- - One new permission, orders.confirm. It is not privileged (T-1): holding it forces no TOTP, and it gives no right to send anything.
-- - The system role in every tenant, existing and new, with exactly this permission and no member. So nobody gains a right from this
--   migration. With the build that asks for the permission, the five roles that hold orders.manage can no longer confirm by hand, until a
--   shop owner gives somebody the role. The approval of an export version confirms its orders as before.
-- - An exclusive group of its own: the role can be held next to one of the carrier roles of 0042.
-- - Eligible are the system roles that hold orders.manage (Z-3); order-confirmer.test.ts compares the two lists.
--
-- The triggers and the index of 0042 read these tables, so they guard the new role as they are: given only by a shop owner, never to
-- oneself, only to an eligible and active member; the permission in no other role, and nothing else in this one.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.roles WHERE code = 'order_confirmer') THEN
    RAISE EXCEPTION '0064: a role with the code order_confirmer already exists' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
END $$;

INSERT INTO permissions (code, description, is_privileged) VALUES
  ('orders.confirm', 'Confirm an order by hand', false);

INSERT INTO system_role_templates (code, name) VALUES
  ('order_confirmer', 'Xác nhận đơn bằng tay / Manual order confirmer');

-- Before the permission goes to any role: the guard on role_permissions looks here for the only role that may hold it.
INSERT INTO dedicated_roles (role_code, exclusive_group, eligible_roles, grantor_role) VALUES
  ('order_confirmer', 'order_confirmation', ARRAY['shop_owner', 'shop_admin', 'shop_manager', 'order_staff', 'customer_service'], 'shop_owner');
INSERT INTO dedicated_role_permissions (permission_code, role_code) VALUES
  ('orders.confirm', 'order_confirmer');

-- New tenants get the role from the templates (platform_provision_tenant), existing ones here.
INSERT INTO system_role_template_permissions (role_code, permission_code) VALUES
  ('order_confirmer', 'orders.confirm');
INSERT INTO roles (tenant_id, code, name, is_system)
SELECT t.id, tpl.code, tpl.name, true
  FROM tenants t CROSS JOIN system_role_templates tpl
 WHERE tpl.code = 'order_confirmer';
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT ro.tenant_id, ro.id, 'orders.confirm'
  FROM roles ro
 WHERE ro.is_system AND ro.code = 'order_confirmer';
