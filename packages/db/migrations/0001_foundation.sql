-- Phase 0 foundation: tenancy, identity, RBAC, audit log, outbox.
-- Conventions: every tenant-scoped table has tenant_id NOT NULL, UNIQUE (tenant_id, id), and
-- composite foreign keys (tenant_id, x_id) so a row can never reference another tenant's row.

-- Request context helpers. Values are set per transaction with set_config(..., true) by the API.
CREATE FUNCTION app_current_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app_current_user() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

-- ---------------------------------------------------------------- global (platform) tables

CREATE TABLE tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email               text NOT NULL CHECK (position('@' IN email) > 1),
  display_name        text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  password_hash       text NOT NULL,
  totp_secret_enc     text,
  totp_enabled        boolean NOT NULL DEFAULT false,
  totp_last_used_step bigint,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT totp_enabled OR totp_secret_enc IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));

CREATE TABLE permissions (
  code           text PRIMARY KEY CHECK (code ~ '^[a-z]+(\.[a-z_]+)+$'),
  description    text NOT NULL,
  -- Holding any privileged permission forces TOTP 2FA for the membership.
  is_privileged  boolean NOT NULL DEFAULT false
);

CREATE TABLE system_role_templates (
  code  text PRIMARY KEY,
  name  text NOT NULL
);

CREATE TABLE system_role_template_permissions (
  role_code        text NOT NULL REFERENCES system_role_templates (code) ON DELETE CASCADE,
  permission_code  text NOT NULL REFERENCES permissions (code),
  PRIMARY KEY (role_code, permission_code)
);

-- ---------------------------------------------------------------- tenant-scoped tables

CREATE TABLE memberships (
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships (user_id);

CREATE TABLE roles (
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,62}$'),
  name        text NOT NULL,
  is_system   boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE role_permissions (
  tenant_id        uuid NOT NULL,
  role_id          uuid NOT NULL,
  permission_code  text NOT NULL REFERENCES permissions (code),
  PRIMARY KEY (tenant_id, role_id, permission_code),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE membership_roles (
  tenant_id      uuid NOT NULL,
  membership_id  uuid NOT NULL,
  role_id        uuid NOT NULL,
  granted_at     timestamptz NOT NULL DEFAULT now(),
  granted_by     uuid REFERENCES users (id),
  PRIMARY KEY (tenant_id, membership_id, role_id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES memberships (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles (tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE refresh_tokens (
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id),
  family_id    uuid NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  replaced_by  uuid,
  UNIQUE (tenant_id, id)
);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);

-- Append-only, hash-chained per tenant. seq / prev_hash / hash / occurred_at are always set by
-- the trigger below; values supplied by callers are ignored.
CREATE TABLE audit_events (
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  seq            bigint NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  occurred_at    timestamptz NOT NULL,
  actor_user_id  uuid,
  action         text NOT NULL CHECK (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  entity_type    text NOT NULL,
  entity_id      text,
  data           jsonb NOT NULL DEFAULT '{}'::jsonb,
  prev_hash      text NOT NULL,
  hash           text NOT NULL,
  PRIMARY KEY (tenant_id, seq)
);

-- Transactional outbox: written in the same transaction as the domain change, relayed later.
-- Payloads must not contain PII (the relay can see every tenant's queue).
CREATE TABLE outbox (
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic         text NOT NULL CHECK (topic ~ '^[a-z_]+(\.[a-z_]+)+$'),
  payload       jsonb NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'dead')),
  attempts      int NOT NULL DEFAULT 0,
  available_at  timestamptz NOT NULL DEFAULT now(),
  locked_until  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  last_error    text,
  UNIQUE (tenant_id, id)
);
CREATE INDEX outbox_ready_idx ON outbox (available_at) WHERE status IN ('pending', 'processing');
