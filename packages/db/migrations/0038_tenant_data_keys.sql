-- Phase 10.6: envelope encryption of personal data (ADR-014). Each shop has data-encryption keys (DEKs); only
-- their wrapped form is stored, wrapped by a key-encryption key (KEK) held by the key provider (a KMS, or the
-- local provider). Ciphertext names its DEK: v2.<keyId>.<iv>.<tag>.<ct>. Legacy v1 ciphertext (the static key)
-- stays readable and is migrated by the re-encryption job.

CREATE TABLE tenant_data_keys (
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version       int NOT NULL CHECK (version >= 1),
  wrapped_key   text NOT NULL CHECK (length(wrapped_key) BETWEEN 16 AND 4000),
  kek_provider  text NOT NULL CHECK (kek_provider ~ '^[a-z0-9-]{2,40}$'),
  kek_id        text NOT NULL CHECK (length(kek_id) BETWEEN 1 AND 200),
  status        text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RETIRED')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  rewrapped_at  timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, version)
);
CREATE UNIQUE INDEX tenant_data_keys_one_active ON tenant_data_keys (tenant_id) WHERE status = 'ACTIVE';

-- A key is never deleted (old ciphertext must stay readable) and its identity never changes; it may be
-- retired (no new writes) and re-wrapped under a new KEK (same key, new envelope).
CREATE FUNCTION tenant_data_keys_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.id, NEW.version, NEW.created_at) IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.version, OLD.created_at) THEN
    RAISE EXCEPTION 'tenant_data_keys: a key''s identity is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'RETIRED' AND NEW.status = 'ACTIVE' THEN
    RAISE EXCEPTION 'tenant_data_keys: a retired key is not reactivated' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_data_keys_guard BEFORE UPDATE ON tenant_data_keys FOR EACH ROW EXECUTE FUNCTION tenant_data_keys_guard();

ALTER TABLE tenant_data_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenant_data_keys TO lsc_app
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());
GRANT SELECT, INSERT ON tenant_data_keys TO lsc_app;
GRANT UPDATE (status, wrapped_key, kek_provider, kek_id, rewrapped_at) ON tenant_data_keys TO lsc_app;

-- Every "sealed column" CHECK accepted v1 only: widen each to v1 or v2 (same column, same NULL rule).
DO $$
DECLARE r record; def text; widened int := 0;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname, pg_get_constraintdef(c.oid) AS d
      FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
     WHERE n.nspname = 'public' AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%~~ ''v1.\%''::text%'
  LOOP
    def := replace(r.d, '~~ ''v1.%''::text', '~ ''^v[12]\.''::text');
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
    EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s', r.tbl, r.conname, def);
    widened := widened + 1;
  END LOOP;
  IF widened < 8 THEN
    RAISE EXCEPTION 'expected to widen 8 sealed-column checks, widened %', widened;
  END IF;
END $$;

-- The re-encryption job re-seals the pickup contact under the active data key.
GRANT UPDATE (pickup_enc) ON shipping_accounts TO lsc_app;
