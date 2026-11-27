-- SECURITY DEFINER functions for the few auth steps that happen before a tenant context exists.
-- Each returns the minimum needed and is the only path for the app role to read secrets.

CREATE FUNCTION auth_find_user_by_email(p_email text)
RETURNS TABLE (user_id uuid, password_hash text, totp_enabled boolean, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.id, u.password_hash, u.totp_enabled, u.status FROM users u WHERE lower(u.email) = lower(p_email)
$$;

CREATE FUNCTION auth_find_membership(p_user_id uuid, p_tenant_slug text)
RETURNS TABLE (tenant_id uuid, membership_id uuid, requires_2fa boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, m.id,
         EXISTS (SELECT 1
                   FROM membership_roles mr
                   JOIN role_permissions rp ON rp.tenant_id = mr.tenant_id AND rp.role_id = mr.role_id
                   JOIN permissions p ON p.code = rp.permission_code
                  WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id AND p.is_privileged)
    FROM tenants t
    JOIN memberships m ON m.tenant_id = t.id
   WHERE t.slug = p_tenant_slug AND t.status = 'active'
     AND m.user_id = p_user_id AND m.status = 'active'
$$;

-- Returns the caller's own encrypted TOTP secret; refuses for any other user.
CREATE FUNCTION auth_user_totp_secret(p_user_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_user_id IS DISTINCT FROM app_current_user() THEN
    RAISE EXCEPTION 'not permitted' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT u.totp_secret_enc FROM users u WHERE u.id = p_user_id);
END $$;

-- Refresh-token rotation with reuse detection: presenting an already-rotated token revokes the
-- whole token family (likely theft).
CREATE FUNCTION auth_rotate_refresh_token(p_old_hash text, p_new_hash text, p_ttl_seconds int)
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
    FROM memberships m JOIN tenants tn ON tn.id = m.tenant_id JOIN users u ON u.id = m.user_id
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
