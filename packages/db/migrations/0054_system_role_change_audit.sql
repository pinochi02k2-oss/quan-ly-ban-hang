-- 0054: the audit of role changes made by the system (Phase 11 ROL-36; ADR-016 §3.6, Z-2).
--
-- Provisioning, the seed and migrations change member roles too. Each such change writes an audit event with a FIXED reason
-- code and a DISTINCT system principal, with no user id set or borrowed (actor_user_id is NULL, so the principal is
-- inside the hashed `data`), and names the tenant opening, seed run or migration behind it (`source`).
--
-- - system_role_change_audit(): the one place that writes it. It accepts only the known principals and reason codes, and
--   only the pairs that belong together. The action is `membership.roles_changed`, as for a person's change, so one query
--   finds every role change; the system ones carry `principal`, `reasonCode` and `source`.
-- - platform_provision_tenant() now calls it for the owner's role (TENANT_PROVISIONED, source = the slug) and keeps its
--   `tenant.provisioned` event, which now also carries the principal and reason code.
-- Role changes made before this migration are not back-filled (ADR-016 §3.6). A migration after this one that changes
-- tenant_member_roles must call the function (checked by test/system-role-audit.test.ts).

CREATE FUNCTION system_role_change_audit(
  p_tenant       uuid,
  p_membership   uuid,
  p_principal    text,
  p_reason_code  text,
  p_source       text,
  p_before       text[],
  p_after        text[]
) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF p_tenant IS NULL OR p_membership IS NULL OR p_principal IS NULL OR p_reason_code IS NULL THEN
    RAISE EXCEPTION 'Z-2: a system role change names its tenant, membership, principal and reason code' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF p_principal NOT IN ('system:provisioning', 'system:seed', 'system:migration') THEN
    RAISE EXCEPTION 'Z-2: unknown system principal %', p_principal USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT coalesce(
       (p_principal = 'system:provisioning' AND p_reason_code IN ('TENANT_PROVISIONED', 'PLATFORM_MEMBER_ADDED'))
    OR (p_principal = 'system:seed'         AND p_reason_code = 'SEED')
    OR (p_principal = 'system:migration'    AND p_reason_code ~ '^MIGRATION_[A-Za-z0-9_]{1,80}$'), false
  ) THEN
    RAISE EXCEPTION 'Z-2: reason code % does not belong to principal %', p_reason_code, p_principal USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF p_source IS NULL OR length(btrim(p_source)) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Z-2: a system role change names its source (tenant opening, seed run or migration)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, data)
       VALUES (p_tenant, NULL, 'membership.roles_changed', 'membership', p_membership::text,
               jsonb_build_object('principal', p_principal, 'reasonCode', p_reason_code, 'source', p_source,
                                  'before', to_jsonb(coalesce(p_before, ARRAY[]::text[])), 'after', to_jsonb(coalesce(p_after, ARRAY[]::text[]))));
END $$;
REVOKE EXECUTE ON FUNCTION system_role_change_audit(uuid, uuid, text, text, text, text[], text[]) FROM PUBLIC;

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
               jsonb_build_object('slug', p_slug, 'owner_user_id', p_owner_user_id,
                                  'principal', 'system:provisioning', 'reasonCode', 'TENANT_PROVISIONED'));
  PERFORM system_role_change_audit(v_tenant, v_mid, 'system:provisioning', 'TENANT_PROVISIONED', 'tenant:' || p_slug, ARRAY[]::text[], ARRAY['shop_owner']);
  RETURN v_tenant;
END $$;
REVOKE EXECUTE ON FUNCTION platform_provision_tenant(text, text, uuid) FROM PUBLIC;
