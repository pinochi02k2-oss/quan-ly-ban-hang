-- Row-level security and least-privilege grants for the runtime role lsc_app.
-- lsc_app owns nothing, so RLS always applies to it. The migration owner bypasses RLS as table
-- owner; it is used only by migrations and platform CLIs, never by the API or worker.

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO lsc_app;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Tenant-scoped tables: one uniform isolation policy.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['memberships', 'roles', 'role_permissions', 'membership_roles',
                           'refresh_tokens', 'audit_events', 'outbox'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- tenants: a request sees only its own tenant row.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants FOR SELECT TO lsc_app USING (id = app_current_tenant());

-- users: global identities. Visible if it is the caller, or a member of the current tenant.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY users_visible ON users FOR SELECT TO lsc_app
  USING (id = app_current_user() OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id));
CREATE POLICY users_update_self ON users FOR UPDATE TO lsc_app
  USING (id = app_current_user()) WITH CHECK (id = app_current_user());

-- Table privileges.
GRANT SELECT ON permissions TO lsc_app;
GRANT SELECT ON tenants TO lsc_app;
-- Column-level: password_hash and totp_secret_enc are never readable by the app role.
GRANT SELECT (id, email, display_name, status, totp_enabled, totp_last_used_step, created_at) ON users TO lsc_app;
GRANT UPDATE (totp_secret_enc, totp_enabled, totp_last_used_step) ON users TO lsc_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON memberships, roles, role_permissions, membership_roles TO lsc_app;
GRANT SELECT, INSERT, UPDATE ON refresh_tokens TO lsc_app;
GRANT SELECT, INSERT ON audit_events TO lsc_app;      -- append-only: no UPDATE / DELETE
GRANT SELECT, INSERT ON outbox TO lsc_app;            -- state changes only via outbox_* functions

-- Function privileges.
GRANT EXECUTE ON FUNCTION app_current_tenant(), app_current_user() TO lsc_app;
GRANT EXECUTE ON FUNCTION audit_event_hash(text, uuid, bigint, timestamptz, uuid, text, text, text, jsonb) TO lsc_app;
GRANT EXECUTE ON FUNCTION audit_verify_chain(uuid) TO lsc_app;
GRANT EXECUTE ON FUNCTION auth_find_user_by_email(text) TO lsc_app;
GRANT EXECUTE ON FUNCTION auth_find_membership(uuid, text) TO lsc_app;
GRANT EXECUTE ON FUNCTION auth_user_totp_secret(uuid) TO lsc_app;
GRANT EXECUTE ON FUNCTION auth_rotate_refresh_token(text, text, int) TO lsc_app;
GRANT EXECUTE ON FUNCTION outbox_claim(int, int), outbox_complete(uuid), outbox_fail(uuid, text, int, int) TO lsc_app;
