-- Central Managed Operations (Directive §4B, ADR-005).
-- Operators are members of the single PLATFORM tenant (our company). They get NO shop access by
-- default. A shop grants a time-boxed, scoped service authorization; an operations administrator
-- assigns an operator (with an operator role) under that authorization. Effective permissions for
-- an operator in a shop = operator role permissions ∩ authorization scopes, evaluated per request.

ALTER TABLE tenants ADD COLUMN kind text NOT NULL DEFAULT 'shop' CHECK (kind IN ('shop', 'platform'));
CREATE UNIQUE INDEX tenants_single_platform_uq ON tenants ((kind)) WHERE kind = 'platform';

INSERT INTO permissions (code, description, is_privileged) VALUES
  ('service_authorizations.manage', 'Grant or revoke managed-operations access to our company', true),
  ('analytics.read', 'View dashboards and reports', false);

INSERT INTO system_role_template_permissions (role_code, permission_code) VALUES
  ('shop_owner', 'service_authorizations.manage'), ('shop_owner', 'analytics.read'),
  ('shop_admin', 'analytics.read'), ('shop_manager', 'analytics.read'), ('auditor', 'analytics.read');
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT ro.tenant_id, ro.id, tp.permission_code
  FROM roles ro JOIN system_role_template_permissions tp ON tp.role_code = ro.code
 WHERE ro.is_system AND tp.permission_code IN ('service_authorizations.manage', 'analytics.read')
ON CONFLICT DO NOTHING;

-- Scopes a shop may delegate. Owner-level powers (staff, roles, settings, integrations, carrier
-- credentials, service authorizations themselves) are never delegable.
CREATE TABLE delegable_scopes (
  permission_code text PRIMARY KEY REFERENCES permissions (code)
);
INSERT INTO delegable_scopes (permission_code) VALUES
  ('members.read'), ('audit.read'), ('analytics.read'), ('catalog.read'), ('catalog.manage'), ('live.manage'),
  ('orders.read'), ('orders.manage'), ('customers.manage'), ('messaging.send'),
  ('payments.read'), ('payments.record'), ('payments.verify'), ('payments.reverse'),
  ('batches.read'), ('batches.generate'), ('batches.approve'),
  ('shipments.read'), ('shipments.dispatch'), ('reconciliation.manage');

-- ---------------------------------------------------------------- platform (global) tables

CREATE TABLE platform_operators (
  user_id              uuid PRIMARY KEY REFERENCES users (id),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  is_operations_admin  boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE operator_roles (
  code  text PRIMARY KEY CHECK (code ~ '^ops_[a-z_]+$'),
  name  text NOT NULL
);

CREATE TABLE operator_role_permissions (
  role_code        text NOT NULL REFERENCES operator_roles (code) ON DELETE CASCADE,
  permission_code  text NOT NULL REFERENCES delegable_scopes (permission_code),
  PRIMARY KEY (role_code, permission_code)
);

INSERT INTO operator_roles (code, name) VALUES
  ('ops_shop_manager',     'Quản lý shop (vận hành) / Operations shop manager'),
  ('ops_cs_agent',         'CSKH (vận hành) / Operations customer service agent'),
  ('ops_order_staff',      'Xử lý đơn (vận hành) / Operations order processing staff'),
  ('ops_finance_reviewer', 'Kiểm soát tài chính (vận hành) / Operations finance reviewer'),
  ('ops_auditor',          'Kiểm toán (vận hành) / Operations auditor');

INSERT INTO operator_role_permissions (role_code, permission_code) VALUES
  ('ops_shop_manager', 'members.read'), ('ops_shop_manager', 'audit.read'), ('ops_shop_manager', 'analytics.read'),
  ('ops_shop_manager', 'catalog.read'), ('ops_shop_manager', 'orders.read'), ('ops_shop_manager', 'orders.manage'),
  ('ops_shop_manager', 'customers.manage'), ('ops_shop_manager', 'payments.read'), ('ops_shop_manager', 'batches.read'),
  ('ops_shop_manager', 'batches.generate'), ('ops_shop_manager', 'batches.approve'), ('ops_shop_manager', 'shipments.read'),
  ('ops_shop_manager', 'shipments.dispatch'),
  ('ops_cs_agent', 'catalog.read'), ('ops_cs_agent', 'orders.read'), ('ops_cs_agent', 'orders.manage'),
  ('ops_cs_agent', 'customers.manage'), ('ops_cs_agent', 'messaging.send'), ('ops_cs_agent', 'payments.read'),
  ('ops_cs_agent', 'shipments.read'),
  ('ops_order_staff', 'catalog.read'), ('ops_order_staff', 'orders.read'), ('ops_order_staff', 'orders.manage'),
  ('ops_order_staff', 'customers.manage'), ('ops_order_staff', 'payments.read'), ('ops_order_staff', 'payments.record'),
  ('ops_order_staff', 'batches.read'), ('ops_order_staff', 'batches.generate'), ('ops_order_staff', 'shipments.read'),
  ('ops_finance_reviewer', 'orders.read'), ('ops_finance_reviewer', 'payments.read'), ('ops_finance_reviewer', 'payments.record'),
  ('ops_finance_reviewer', 'payments.verify'), ('ops_finance_reviewer', 'payments.reverse'), ('ops_finance_reviewer', 'reconciliation.manage'),
  ('ops_finance_reviewer', 'batches.read'), ('ops_finance_reviewer', 'audit.read'),
  ('ops_auditor', 'members.read'), ('ops_auditor', 'audit.read'), ('ops_auditor', 'analytics.read'), ('ops_auditor', 'catalog.read'),
  ('ops_auditor', 'orders.read'), ('ops_auditor', 'payments.read'), ('ops_auditor', 'batches.read'), ('ops_auditor', 'shipments.read');

-- ---------------------------------------------------------------- tenant-scoped tables

CREATE TABLE service_authorizations (
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scopes         text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 50),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  valid_from     timestamptz NOT NULL DEFAULT now(),
  valid_until    timestamptz NOT NULL,
  terms_version  text NOT NULL CHECK (length(terms_version) BETWEEN 1 AND 50),
  granted_by     uuid NOT NULL REFERENCES users (id),
  granted_at     timestamptz NOT NULL DEFAULT now(),
  revoked_by     uuid REFERENCES users (id),
  revoked_at     timestamptz,
  UNIQUE (tenant_id, id),
  CHECK (valid_until > valid_from),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);

CREATE FUNCTION service_authorizations_check_scopes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(NEW.scopes) s WHERE s NOT IN (SELECT permission_code FROM delegable_scopes)) THEN
    RAISE EXCEPTION 'scope is not delegable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_authorizations_scopes BEFORE INSERT OR UPDATE OF scopes ON service_authorizations
  FOR EACH ROW EXECUTE FUNCTION service_authorizations_check_scopes();

CREATE TABLE operator_assignments (
  tenant_id                 uuid NOT NULL REFERENCES tenants (id),
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_user_id          uuid NOT NULL REFERENCES platform_operators (user_id),
  operator_role             text NOT NULL REFERENCES operator_roles (code),
  service_authorization_id  uuid NOT NULL,
  status                    text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  valid_from                timestamptz NOT NULL DEFAULT now(),
  valid_until               timestamptz,
  assigned_by               uuid NOT NULL REFERENCES users (id),
  created_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, service_authorization_id) REFERENCES service_authorizations (tenant_id, id)
);
CREATE UNIQUE INDEX operator_assignments_one_active_uq ON operator_assignments (tenant_id, operator_user_id) WHERE status = 'active';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service_authorizations', 'operator_assignments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON service_authorizations, operator_assignments TO lsc_app;
GRANT SELECT ON operator_roles, operator_role_permissions, delegable_scopes TO lsc_app;
ALTER TABLE platform_operators ENABLE ROW LEVEL SECURITY;
CREATE POLICY platform_operators_self ON platform_operators FOR SELECT TO lsc_app USING (user_id = app_current_user());
GRANT SELECT ON platform_operators TO lsc_app;

-- ---------------------------------------------------------------- access functions

-- Effective operator access to one shop, or no row. The caller's home membership must be in the
-- platform tenant; the operator, assignment and authorization must all be active and in validity.
CREATE FUNCTION auth_operator_access(p_user uuid, p_home_tenant uuid, p_target_tenant uuid)
RETURNS TABLE (assignment_id uuid, operator_role text, permissions text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT a.id, a.operator_role,
         coalesce(array_agg(orp.permission_code ORDER BY orp.permission_code)
                    FILTER (WHERE orp.permission_code = ANY (sa.scopes)), '{}')
    FROM tenants home
    JOIN tenant_members hm ON hm.tenant_id = home.id AND hm.user_id = p_user AND hm.status = 'active'
    JOIN platform_operators po ON po.user_id = p_user AND po.status = 'active'
    JOIN operator_assignments a ON a.tenant_id = p_target_tenant AND a.operator_user_id = p_user AND a.status = 'active'
                               AND a.valid_from <= now() AND (a.valid_until IS NULL OR a.valid_until > now())
    JOIN service_authorizations sa ON sa.tenant_id = a.tenant_id AND sa.id = a.service_authorization_id
                                  AND sa.status = 'active' AND sa.valid_from <= now() AND sa.valid_until > now()
    JOIN tenants target ON target.id = a.tenant_id AND target.status = 'active' AND target.kind = 'shop'
    LEFT JOIN operator_role_permissions orp ON orp.role_code = a.operator_role
   WHERE home.id = p_home_tenant AND home.kind = 'platform' AND home.status = 'active'
   GROUP BY a.id, a.operator_role
$$;

-- Shops the CALLER (app.user_id) may currently operate. Computed from the caller alone, so a bug
-- that passes a wrong tenant list cannot widen it (refinement of ADR-005 §5).
CREATE FUNCTION ops_operator_shops()
RETURNS TABLE (tenant_id uuid, slug text, name text, assignment_id uuid, operator_role text, scopes text[], valid_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, t.slug, t.name, a.id, a.operator_role, sa.scopes, least(sa.valid_until, a.valid_until)
    FROM platform_operators po
    JOIN operator_assignments a ON a.operator_user_id = po.user_id AND a.status = 'active'
                               AND a.valid_from <= now() AND (a.valid_until IS NULL OR a.valid_until > now())
    JOIN service_authorizations sa ON sa.tenant_id = a.tenant_id AND sa.id = a.service_authorization_id
                                  AND sa.status = 'active' AND sa.valid_from <= now() AND sa.valid_until > now()
    JOIN tenants t ON t.id = a.tenant_id AND t.status = 'active' AND t.kind = 'shop'
   WHERE po.user_id = app_current_user() AND po.status = 'active'
   ORDER BY t.slug
$$;

-- Central dashboard aggregates, only for shops where the caller's role AND the shop's scopes include analytics.read.
CREATE FUNCTION ops_shop_summaries()
RETURNS TABLE (tenant_id uuid, slug text, name text, active_members int, audit_events_24h int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.tenant_id, s.slug, s.name,
         (SELECT count(*)::int FROM tenant_members m WHERE m.tenant_id = s.tenant_id AND m.status = 'active'),
         (SELECT count(*)::int FROM audit_logs l WHERE l.tenant_id = s.tenant_id AND l.occurred_at > now() - interval '24 hours')
    FROM ops_operator_shops() s
   WHERE 'analytics.read' = ANY (s.scopes)
     AND EXISTS (SELECT 1 FROM operator_role_permissions orp WHERE orp.role_code = s.operator_role AND orp.permission_code = 'analytics.read')
$$;

-- Platform operators always need 2FA: extend the login lookup.
CREATE OR REPLACE FUNCTION auth_find_membership(p_user_id uuid, p_tenant_slug text)
RETURNS TABLE (tenant_id uuid, membership_id uuid, requires_2fa boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, m.id,
         EXISTS (SELECT 1
                   FROM tenant_member_roles mr
                   JOIN role_permissions rp ON rp.tenant_id = mr.tenant_id AND rp.role_id = mr.role_id
                   JOIN permissions p ON p.code = rp.permission_code
                  WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id AND p.is_privileged)
         OR EXISTS (SELECT 1 FROM platform_operators po WHERE po.user_id = m.user_id AND po.status = 'active')
    FROM tenants t
    JOIN tenant_members m ON m.tenant_id = t.id
   WHERE t.slug = p_tenant_slug AND t.status = 'active'
     AND m.user_id = p_user_id AND m.status = 'active'
$$;

-- Platform CLI helpers (admin connection only).
CREATE FUNCTION platform_mark_platform_tenant(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE tenants SET kind = 'platform' WHERE id = p_tenant
$$;
CREATE FUNCTION platform_register_operator(p_user uuid, p_is_operations_admin boolean) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tenant_members m JOIN tenants t ON t.id = m.tenant_id
                  WHERE m.user_id = p_user AND t.kind = 'platform' AND m.status = 'active') THEN
    RAISE EXCEPTION 'operator must be an active member of the platform tenant' USING ERRCODE = '23514';
  END IF;
  INSERT INTO platform_operators (user_id, is_operations_admin) VALUES (p_user, p_is_operations_admin)
  ON CONFLICT (user_id) DO UPDATE SET is_operations_admin = EXCLUDED.is_operations_admin, status = 'active';
END $$;

REVOKE EXECUTE ON FUNCTION platform_mark_platform_tenant(uuid), platform_register_operator(uuid, boolean),
  service_authorizations_check_scopes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_operator_access(uuid, uuid, uuid), ops_operator_shops(), ops_shop_summaries() TO lsc_app;
