-- Phase 6.3: social accounts, the credential vault, webhook intake and consent records
-- (DATABASE_DESIGN §2.2–2.3, INTEGRATION_SPECIFICATION §2, ADR-010).
-- Honesty rule: no real platform is connected. Facebook Page live comments are DOCUMENTED only, so the
-- API accepts FACEBOOK_PAGE accounts only as simulated (is_simulated), guarded against production.

CREATE TABLE social_accounts (
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  platform      text NOT NULL CHECK (platform IN ('FACEBOOK_PAGE', 'TIKTOK_SHOP', 'MANUAL')),
  external_id   text NOT NULL CHECK (external_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  display_name  text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 200),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected')),
  is_simulated  boolean NOT NULL,
  connected_by  uuid REFERENCES users (id),
  connected_at  timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  UNIQUE (tenant_id, id),
  CHECK ((status = 'disconnected') = (disconnected_at IS NOT NULL))
);
-- Webhooks are routed by (platform, external_id), so an active page belongs to exactly one shop.
CREATE UNIQUE INDEX social_accounts_active_external_uq ON social_accounts (platform, external_id) WHERE status = 'active';
CREATE INDEX social_accounts_tenant_idx ON social_accounts (tenant_id, status);
SELECT attach_simulation_guard('social_accounts');

-- Integration secrets (tokens, webhook secrets). Sealed by the API (AES-256-GCM, AAD = tenant + credential id).
-- The runtime role cannot read `ciphertext` directly: only credential_reveal(), which logs every call.
CREATE TABLE integration_credentials (
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  id           uuid PRIMARY KEY,
  owner_kind   text NOT NULL CHECK (owner_kind IN ('social_account', 'shipping_account', 'payment_provider')),
  owner_id     uuid NOT NULL,
  purpose      text NOT NULL CHECK (purpose IN ('access_token', 'webhook_secret', 'api_token')),
  ciphertext   text NOT NULL CHECK (ciphertext LIKE 'v1.%'),
  key_id       text NOT NULL DEFAULT 'v1',
  expires_at   timestamptz,
  created_by   uuid REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at   timestamptz,
  UNIQUE (tenant_id, id)
);
-- One live secret per owner and purpose.
CREATE UNIQUE INDEX integration_credentials_live_uq ON integration_credentials (tenant_id, owner_kind, owner_id, purpose) WHERE revoked_at IS NULL;

CREATE TABLE credential_access_log (
  tenant_id      uuid NOT NULL,
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  credential_id  uuid NOT NULL,
  actor_user_id  uuid,
  reason         text NOT NULL CHECK (length(reason) BETWEEN 1 AND 200),
  accessed_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, credential_id) REFERENCES integration_credentials (tenant_id, id)
);

CREATE FUNCTION credential_reveal(p_id uuid, p_reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid := app_current_tenant();
  v_cipher text;
BEGIN
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'credential_reveal needs a tenant context' USING ERRCODE = '42501'; END IF;
  SELECT ciphertext INTO v_cipher FROM integration_credentials
   WHERE id = p_id AND tenant_id = v_tenant AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now());
  IF v_cipher IS NULL THEN RETURN NULL; END IF;
  INSERT INTO credential_access_log (tenant_id, credential_id, actor_user_id, reason)
  VALUES (v_tenant, p_id, nullif(current_setting('app.user_id', true), '')::uuid, p_reason);
  RETURN v_cipher;
END $$;
REVOKE EXECUTE ON FUNCTION credential_reveal(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION credential_reveal(uuid, text) TO lsc_app;

-- Webhook routing happens before any tenant is known: the only cross-tenant read is this lookup.
CREATE FUNCTION webhook_resolve_social_account(p_platform text, p_external_id text)
RETURNS TABLE (tenant_id uuid, social_account_id uuid, is_simulated boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.tenant_id, s.id, s.is_simulated FROM social_accounts s
   WHERE s.platform = p_platform AND s.external_id = p_external_id AND s.status = 'active'
$$;
REVOKE EXECUTE ON FUNCTION webhook_resolve_social_account(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION webhook_resolve_social_account(text, text) TO lsc_app;

-- Verified, de-duplicated webhook deliveries. Unroutable or badly signed requests are not stored
-- (flood protection); they are counted in logs and rate-limited per IP. Processing into comments is 6.4.
CREATE TABLE webhook_events (
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider           text NOT NULL CHECK (provider ~ '^[a-z0-9_]+$'),
  provider_event_id  text NOT NULL CHECK (length(provider_event_id) BETWEEN 1 AND 200),
  social_account_id  uuid NOT NULL,
  event_type         text NOT NULL CHECK (event_type ~ '^[a-z_]{1,50}$'),
  sent_at            timestamptz NOT NULL,
  received_at        timestamptz NOT NULL DEFAULT now(),
  payload_hash       text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  payload            jsonb NOT NULL,
  is_simulated       boolean NOT NULL,
  status             text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'failed')),
  processed_at       timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, social_account_id) REFERENCES social_accounts (tenant_id, id)
);
-- D-1 for webhooks: one row per provider event, whatever the number of deliveries (CMT-01).
CREATE UNIQUE INDEX webhook_events_provider_event_uq ON webhook_events (tenant_id, provider, provider_event_id);
CREATE INDEX webhook_events_pending_idx ON webhook_events (tenant_id, received_at) WHERE status = 'received';
SELECT attach_simulation_guard('webhook_events');

-- Consent to be contacted (PDPL / Decree 13): append-only; the latest record per (customer, purpose, channel) wins.
CREATE TABLE consent_records (
  tenant_id       uuid NOT NULL,
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id     uuid NOT NULL,
  purpose         text NOT NULL CHECK (purpose IN ('ORDER_UPDATES', 'MARKETING')),
  channel         text NOT NULL CHECK (channel IN ('MESSENGER', 'ZALO', 'SMS', 'PHONE', 'EMAIL')),
  action          text NOT NULL CHECK (action IN ('GRANTED', 'WITHDRAWN')),
  notice_version  text NOT NULL CHECK (length(notice_version) BETWEEN 1 AND 50),
  evidence_ref    text CHECK (evidence_ref IS NULL OR length(evidence_ref) <= 500),
  recorded_by     uuid NOT NULL REFERENCES users (id),
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
);
CREATE INDEX consent_records_customer_idx ON consent_records (tenant_id, customer_id, purpose, channel, recorded_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['social_accounts', 'integration_credentials', 'credential_access_log', 'webhook_events', 'consent_records'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON social_accounts TO lsc_app;
-- Column-level: everything except the ciphertext; only revocation may change.
GRANT SELECT (tenant_id, id, owner_kind, owner_id, purpose, key_id, expires_at, created_by, created_at, revoked_at) ON integration_credentials TO lsc_app;
GRANT INSERT ON integration_credentials TO lsc_app;
GRANT UPDATE (revoked_at) ON integration_credentials TO lsc_app;
GRANT SELECT ON credential_access_log TO lsc_app;
GRANT SELECT, INSERT ON webhook_events TO lsc_app;
GRANT UPDATE (status, processed_at) ON webhook_events TO lsc_app;
GRANT SELECT, INSERT ON consent_records TO lsc_app;
