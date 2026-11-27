-- Directive §4B / SECURITY_AND_PRIVACY §11.2: shop-side system roles.
--   tenant_owner -> shop_owner, tenant_admin -> shop_admin, ops_manager -> shop_manager (approver),
--   accountant -> finance_reviewer, live_operator -> live_host_assistant; order_staff and auditor unchanged;
--   new customer_service; warehouse removed (not a warehouse business, directive §1).
-- Members who held only "warehouse" are left without that role rather than mapped to another one,
-- because every other role would grant permissions they never had. Pre-production data only.

CREATE TEMP TABLE role_renames (old_code text PRIMARY KEY, new_code text NOT NULL, new_name text NOT NULL) ON COMMIT DROP;
INSERT INTO role_renames VALUES
  ('tenant_owner',  'shop_owner',          'Chủ shop / Shop owner'),
  ('tenant_admin',  'shop_admin',          'Quản trị shop / Shop admin'),
  ('ops_manager',   'shop_manager',        'Quản lý shop (duyệt) / Shop manager (approver)'),
  ('accountant',    'finance_reviewer',    'Kiểm soát tài chính / Finance reviewer'),
  ('live_operator', 'live_host_assistant', 'Trợ lý livestream / Live host assistant'),
  ('order_staff',   'order_staff',         'Nhân viên xử lý đơn / Order processing staff'),
  ('auditor',       'auditor',             'Kiểm toán (chỉ xem) / Auditor');

-- Templates: insert new codes, move permissions, drop old codes.
INSERT INTO system_role_templates (code, name)
SELECT r.new_code, r.new_name FROM role_renames r WHERE r.new_code <> r.old_code;
UPDATE system_role_templates t SET name = r.new_name FROM role_renames r WHERE t.code = r.new_code AND r.new_code = r.old_code;
UPDATE system_role_template_permissions tp SET role_code = r.new_code FROM role_renames r WHERE tp.role_code = r.old_code AND r.new_code <> r.old_code;
DELETE FROM system_role_templates t USING role_renames r WHERE t.code = r.old_code AND r.new_code <> r.old_code;

-- New permission + customer_service template.
INSERT INTO permissions (code, description, is_privileged) VALUES
  ('customers.manage', 'Manage customer profiles, contacts and addresses', false),
  ('messaging.send',   'Send approved messages to customers',              false);

INSERT INTO system_role_templates (code, name) VALUES ('customer_service', 'Chăm sóc khách hàng / Customer service agent');
INSERT INTO system_role_template_permissions (role_code, permission_code) VALUES
  ('customer_service', 'catalog.read'), ('customer_service', 'orders.read'), ('customer_service', 'orders.manage'),
  ('customer_service', 'customers.manage'), ('customer_service', 'messaging.send'), ('customer_service', 'payments.read'),
  ('customer_service', 'shipments.read'),
  ('shop_owner', 'customers.manage'), ('shop_owner', 'messaging.send'),
  ('shop_admin', 'customers.manage'), ('shop_admin', 'messaging.send'),
  ('order_staff', 'customers.manage');

-- Existing tenants: rename their system roles in place (ids and memberships are kept).
UPDATE roles ro SET code = r.new_code, name = r.new_name
  FROM role_renames r WHERE ro.is_system AND ro.code = r.old_code;

-- Existing tenants: add new permissions to renamed roles and create customer_service.
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT ro.tenant_id, ro.id, tp.permission_code
  FROM roles ro JOIN system_role_template_permissions tp ON tp.role_code = ro.code
 WHERE ro.is_system AND tp.permission_code IN ('customers.manage', 'messaging.send')
ON CONFLICT DO NOTHING;

INSERT INTO roles (tenant_id, code, name, is_system)
SELECT t.id, 'customer_service', 'Chăm sóc khách hàng / Customer service agent', true FROM tenants t;
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT ro.tenant_id, ro.id, tp.permission_code
  FROM roles ro JOIN system_role_template_permissions tp ON tp.role_code = ro.code
 WHERE ro.code = 'customer_service';

-- Remove warehouse.
DELETE FROM tenant_member_roles mr USING roles ro WHERE mr.tenant_id = ro.tenant_id AND mr.role_id = ro.id AND ro.code = 'warehouse' AND ro.is_system;
DELETE FROM roles WHERE code = 'warehouse' AND is_system;
DELETE FROM system_role_templates WHERE code = 'warehouse';

-- Provisioning grants the owner role by code.
CREATE OR REPLACE FUNCTION platform_provision_tenant(p_slug text, p_name text, p_owner_user_id uuid)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_tenant uuid;
  v_mid    uuid;
BEGIN
  INSERT INTO tenants (slug, name) VALUES (p_slug, p_name) RETURNING id INTO v_tenant;
  INSERT INTO roles (tenant_id, code, name, is_system)
       SELECT v_tenant, code, name, true FROM system_role_templates;
  INSERT INTO role_permissions (tenant_id, role_id, permission_code)
       SELECT v_tenant, r.id, tp.permission_code
         FROM system_role_template_permissions tp
         JOIN roles r ON r.tenant_id = v_tenant AND r.code = tp.role_code;
  INSERT INTO tenant_members (tenant_id, user_id) VALUES (v_tenant, p_owner_user_id) RETURNING id INTO v_mid;
  INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id)
       SELECT v_tenant, v_mid, r.id FROM roles r WHERE r.tenant_id = v_tenant AND r.code = 'shop_owner';
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, data)
       VALUES (v_tenant, NULL, 'tenant.provisioned', 'tenant', v_tenant::text,
               jsonb_build_object('slug', p_slug, 'owner_user_id', p_owner_user_id));
  RETURN v_tenant;
END $$;
REVOKE EXECUTE ON FUNCTION platform_provision_tenant(text, text, uuid) FROM PUBLIC;
