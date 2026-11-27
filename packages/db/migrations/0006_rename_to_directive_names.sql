-- ADR-004: align table names with the Master Engineering Directive (§14).
-- PostgreSQL keeps grants, RLS policies, triggers, indexes and FKs across a rename, but function
-- bodies are stored as text, so every function that references a renamed table is recreated below
-- (generated mechanically from migrations 0002-0004 with the new names).
-- Column names (e.g. membership_id) are unchanged.

ALTER TABLE memberships      RENAME TO tenant_members;
ALTER TABLE membership_roles RENAME TO tenant_member_roles;
ALTER TABLE audit_events     RENAME TO audit_logs;
ALTER TABLE outbox           RENAME TO outbox_events;

ALTER INDEX memberships_user_idx RENAME TO tenant_members_user_idx;
ALTER INDEX outbox_ready_idx     RENAME TO outbox_events_ready_idx;
ALTER TRIGGER audit_events_chain       ON audit_logs RENAME TO audit_logs_chain;
ALTER TRIGGER audit_events_append_only ON audit_logs RENAME TO audit_logs_append_only;
ALTER TRIGGER audit_events_no_truncate ON audit_logs RENAME TO audit_logs_no_truncate;

-- from 0002_audit_outbox_functions.sql
CREATE OR REPLACE FUNCTION audit_events_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_last_seq  bigint;
  v_last_hash text;
BEGIN
  -- Serialise appends per tenant so seq is gap-free and prev_hash is always the true predecessor.
  PERFORM pg_advisory_xact_lock(hashtextextended('audit:' || NEW.tenant_id::text, 0));
  SELECT e.seq, e.hash INTO v_last_seq, v_last_hash
    FROM audit_logs e WHERE e.tenant_id = NEW.tenant_id ORDER BY e.seq DESC LIMIT 1;
  NEW.seq         := coalesce(v_last_seq, 0) + 1;
  NEW.prev_hash   := coalesce(v_last_hash, repeat('0', 64));
  NEW.occurred_at := clock_timestamp();
  NEW.data        := coalesce(NEW.data, '{}'::jsonb);
  NEW.hash        := audit_event_hash(NEW.prev_hash, NEW.tenant_id, NEW.seq, NEW.occurred_at,
                       NEW.actor_user_id, NEW.action, NEW.entity_type, NEW.entity_id, NEW.data);
  RETURN NEW;
END $$;

-- from 0002_audit_outbox_functions.sql
CREATE OR REPLACE FUNCTION audit_verify_chain(p_tenant uuid)
RETURNS TABLE (ok boolean, events_checked bigint, first_bad_seq bigint, reason text, head_hash text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  r              audit_logs%ROWTYPE;
  v_expect_prev  text := repeat('0', 64);
  v_expect_seq   bigint := 1;
  v_n            bigint := 0;
BEGIN
  FOR r IN SELECT * FROM audit_logs e WHERE e.tenant_id = p_tenant ORDER BY e.seq LOOP
    v_n := v_n + 1;
    IF r.seq <> v_expect_seq THEN
      RETURN QUERY SELECT false, v_n, r.seq, 'sequence gap'::text, NULL::text; RETURN;
    END IF;
    IF r.prev_hash <> v_expect_prev THEN
      RETURN QUERY SELECT false, v_n, r.seq, 'prev_hash mismatch'::text, NULL::text; RETURN;
    END IF;
    IF r.hash <> audit_event_hash(r.prev_hash, r.tenant_id, r.seq, r.occurred_at, r.actor_user_id,
                                  r.action, r.entity_type, r.entity_id, r.data) THEN
      RETURN QUERY SELECT false, v_n, r.seq, 'hash mismatch'::text, NULL::text; RETURN;
    END IF;
    v_expect_prev := r.hash;
    v_expect_seq  := r.seq + 1;
  END LOOP;
  RETURN QUERY SELECT true, v_n, NULL::bigint, NULL::text, v_expect_prev;
END $$;

-- from 0002_audit_outbox_functions.sql
CREATE OR REPLACE FUNCTION outbox_claim(p_limit int, p_lease_seconds int)
RETURNS SETOF outbox_events LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox_events o
     SET status = 'processing',
         attempts = o.attempts + 1,
         locked_until = now() + make_interval(secs => p_lease_seconds)
   WHERE o.id IN (
     SELECT c.id FROM outbox_events c
      WHERE (c.status = 'pending' AND c.available_at <= now())
         OR (c.status = 'processing' AND c.locked_until < now())
      ORDER BY c.available_at
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED)
  RETURNING o.*
$$;

-- from 0002_audit_outbox_functions.sql
CREATE OR REPLACE FUNCTION outbox_complete(p_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH u AS (
    UPDATE outbox_events SET status = 'done', processed_at = now(), locked_until = NULL
     WHERE id = p_id AND status = 'processing' RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;

-- from 0002_audit_outbox_functions.sql
CREATE OR REPLACE FUNCTION outbox_fail(p_id uuid, p_error text, p_max_attempts int, p_backoff_seconds int)
RETURNS text LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox_events
     SET status = CASE WHEN attempts >= p_max_attempts THEN 'dead' ELSE 'pending' END,
         available_at = now() + make_interval(secs => p_backoff_seconds * attempts),
         locked_until = NULL,
         last_error = left(p_error, 2000)
   WHERE id = p_id AND status = 'processing'
  RETURNING status
$$;

-- from 0003_auth_functions.sql
CREATE OR REPLACE FUNCTION auth_find_membership(p_user_id uuid, p_tenant_slug text)
RETURNS TABLE (tenant_id uuid, membership_id uuid, requires_2fa boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, m.id,
         EXISTS (SELECT 1
                   FROM tenant_member_roles mr
                   JOIN role_permissions rp ON rp.tenant_id = mr.tenant_id AND rp.role_id = mr.role_id
                   JOIN permissions p ON p.code = rp.permission_code
                  WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id AND p.is_privileged)
    FROM tenants t
    JOIN tenant_members m ON m.tenant_id = t.id
   WHERE t.slug = p_tenant_slug AND t.status = 'active'
     AND m.user_id = p_user_id AND m.status = 'active'
$$;

-- from 0003_auth_functions.sql
CREATE OR REPLACE FUNCTION auth_rotate_refresh_token(p_old_hash text, p_new_hash text, p_ttl_seconds int)
RETURNS TABLE (o_status text, o_user_id uuid, o_tenant_id uuid, o_membership_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r      refresh_tokens%ROWTYPE;
  v_mid  uuid;
  v_new  uuid;
BEGIN
  SELECT * INTO r FROM refresh_tokens t WHERE t.token_hash = p_old_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, NULL::uuid; RETURN;
  END IF;
  IF r.revoked_at IS NOT NULL THEN
    UPDATE refresh_tokens t SET revoked_at = now() WHERE t.family_id = r.family_id AND t.revoked_at IS NULL;
    RETURN QUERY SELECT 'reused'::text, r.user_id, r.tenant_id, NULL::uuid; RETURN;
  END IF;
  IF r.expires_at <= now() THEN
    RETURN QUERY SELECT 'expired'::text, r.user_id, r.tenant_id, NULL::uuid; RETURN;
  END IF;
  SELECT m.id INTO v_mid
    FROM tenant_members m JOIN tenants tn ON tn.id = m.tenant_id JOIN users u ON u.id = m.user_id
   WHERE m.tenant_id = r.tenant_id AND m.user_id = r.user_id
     AND m.status = 'active' AND tn.status = 'active' AND u.status = 'active';
  IF v_mid IS NULL THEN
    UPDATE refresh_tokens t SET revoked_at = now() WHERE t.family_id = r.family_id AND t.revoked_at IS NULL;
    RETURN QUERY SELECT 'inactive'::text, r.user_id, r.tenant_id, NULL::uuid; RETURN;
  END IF;
  INSERT INTO refresh_tokens AS t (tenant_id, user_id, family_id, token_hash, expires_at)
       VALUES (r.tenant_id, r.user_id, r.family_id, p_new_hash, now() + make_interval(secs => p_ttl_seconds))
    RETURNING t.id INTO v_new;
  UPDATE refresh_tokens t SET revoked_at = now(), replaced_by = v_new WHERE t.id = r.id;
  RETURN QUERY SELECT 'ok'::text, r.user_id, r.tenant_id, v_mid;
END $$;

-- from 0004_rbac_catalog.sql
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
       SELECT v_tenant, v_mid, r.id FROM roles r WHERE r.tenant_id = v_tenant AND r.code = 'tenant_owner';
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, data)
       VALUES (v_tenant, NULL, 'tenant.provisioned', 'tenant', v_tenant::text,
               jsonb_build_object('slug', p_slug, 'owner_user_id', p_owner_user_id));
  RETURN v_tenant;
END $$;
