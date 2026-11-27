-- Permission catalog (architecture doc §2.1). Later-phase permissions are declared now so system
-- roles are stable from day one. is_privileged => TOTP 2FA mandatory.
INSERT INTO permissions (code, description, is_privileged) VALUES
  ('tenant.settings_manage', 'Manage tenant settings',                         true),
  ('members.read',           'View staff members and roles',                   false),
  ('members.manage',         'Invite, disable and assign roles to staff',      true),
  ('roles.manage',           'Create and edit custom roles',                   true),
  ('audit.read',             'Read the audit log',                             false),
  ('integrations.manage',    'Connect Facebook / TikTok / bank integrations',  true),
  ('catalog.read',           'View products',                                  false),
  ('catalog.manage',         'Manage products, variants, live codes, stock',   false),
  ('live.manage',            'Run live sessions and capture claims',           false),
  ('orders.read',            'View orders and customers',                      false),
  ('orders.manage',          'Edit orders, customers, consolidation',          false),
  ('payments.read',          'View payments and ledger',                       false),
  ('payments.record',        'Record a payment (pending verification)',        false),
  ('payments.verify',        'Verify or reject payments',                      true),
  ('payments.reverse',       'Reverse a verified payment',                     true),
  ('batches.read',           'View export batches',                            false),
  ('batches.generate',       'Generate export batch versions and Excel',       false),
  ('batches.approve',        'Approve or reject export batch versions',        true),
  ('carriers.manage',        'Manage carrier accounts and credentials',        true),
  ('shipments.dispatch',     'Dispatch an approved batch version to a carrier', true),
  ('shipments.read',         'View shipments and tracking',                    false),
  ('reconciliation.manage',  'Import and reconcile carrier COD remittance',    true);

INSERT INTO system_role_templates (code, name) VALUES
  ('tenant_owner',   'Chủ shop / Tenant owner'),
  ('tenant_admin',   'Quản trị / Tenant admin'),
  ('ops_manager',    'Quản lý vận hành / Operations manager'),
  ('live_operator',  'Vận hành live / Live operator'),
  ('order_staff',    'Nhân viên đơn hàng / Order staff'),
  ('accountant',     'Kế toán / Accountant'),
  ('warehouse',      'Kho / Warehouse'),
  ('auditor',        'Kiểm toán (chỉ xem) / Auditor');

INSERT INTO system_role_template_permissions (role_code, permission_code)
SELECT 'tenant_owner', code FROM permissions;

INSERT INTO system_role_template_permissions (role_code, permission_code)
SELECT 'tenant_admin', code FROM permissions
 WHERE code NOT IN ('batches.approve', 'shipments.dispatch', 'payments.verify', 'payments.reverse');

INSERT INTO system_role_template_permissions (role_code, permission_code)
SELECT r.role_code, r.permission_code FROM (VALUES
  ('ops_manager', 'members.read'), ('ops_manager', 'audit.read'), ('ops_manager', 'catalog.read'),
  ('ops_manager', 'orders.read'), ('ops_manager', 'orders.manage'), ('ops_manager', 'payments.read'),
  ('ops_manager', 'batches.read'), ('ops_manager', 'batches.generate'), ('ops_manager', 'batches.approve'),
  ('ops_manager', 'shipments.dispatch'), ('ops_manager', 'shipments.read'),

  ('live_operator', 'catalog.read'), ('live_operator', 'live.manage'), ('live_operator', 'orders.read'),

  ('order_staff', 'catalog.read'), ('order_staff', 'orders.read'), ('order_staff', 'orders.manage'),
  ('order_staff', 'payments.read'), ('order_staff', 'payments.record'), ('order_staff', 'batches.read'),
  ('order_staff', 'batches.generate'), ('order_staff', 'shipments.read'),

  ('accountant', 'orders.read'), ('accountant', 'payments.read'), ('accountant', 'payments.record'),
  ('accountant', 'payments.verify'), ('accountant', 'payments.reverse'), ('accountant', 'batches.read'),
  ('accountant', 'shipments.read'), ('accountant', 'reconciliation.manage'), ('accountant', 'audit.read'),

  ('warehouse', 'catalog.read'), ('warehouse', 'orders.read'), ('warehouse', 'batches.read'),
  ('warehouse', 'shipments.read'),

  ('auditor', 'members.read'), ('auditor', 'audit.read'), ('auditor', 'catalog.read'),
  ('auditor', 'orders.read'), ('auditor', 'payments.read'), ('auditor', 'batches.read'),
  ('auditor', 'shipments.read')
) AS r (role_code, permission_code);

-- Platform operation (admin connection only, never granted to the app role).
CREATE FUNCTION platform_provision_tenant(p_slug text, p_name text, p_owner_user_id uuid)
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
  INSERT INTO memberships (tenant_id, user_id) VALUES (v_tenant, p_owner_user_id) RETURNING id INTO v_mid;
  INSERT INTO membership_roles (tenant_id, membership_id, role_id)
       SELECT v_tenant, v_mid, r.id FROM roles r WHERE r.tenant_id = v_tenant AND r.code = 'tenant_owner';
  INSERT INTO audit_events (tenant_id, actor_user_id, action, entity_type, entity_id, data)
       VALUES (v_tenant, NULL, 'tenant.provisioned', 'tenant', v_tenant::text,
               jsonb_build_object('slug', p_slug, 'owner_user_id', p_owner_user_id));
  RETURN v_tenant;
END $$;
