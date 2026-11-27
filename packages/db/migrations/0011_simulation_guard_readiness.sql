-- ADR-010: simulators are never allowed to produce data in production, and every integration has an
-- explicit, evidence-backed readiness level.

-- Deployment environment, set by operations with the admin connection (never writable by lsc_app,
-- unlike a session setting the application could change itself).
CREATE TABLE deployment_environment (
  singleton    boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  environment  text NOT NULL CHECK (environment IN ('development', 'test', 'staging', 'production')),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
INSERT INTO deployment_environment (environment) VALUES ('development');
GRANT SELECT ON deployment_environment TO lsc_app;

CREATE FUNCTION forbid_simulated_in_production() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_simulated AND (SELECT environment FROM deployment_environment) = 'production' THEN
    RAISE EXCEPTION 'simulated data is not allowed in production (table %)', TG_TABLE_NAME USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- Attaches the guard to a table that has an is_simulated column (used by later migrations).
CREATE FUNCTION attach_simulation_guard(p_table regclass) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format(
    'CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF is_simulated ON %s FOR EACH ROW EXECUTE FUNCTION forbid_simulated_in_production()',
    'simulation_guard', p_table);
END $$;
REVOKE EXECUTE ON FUNCTION attach_simulation_guard(regclass) FROM PUBLIC;

CREATE TABLE integration_readiness (
  provider     text PRIMARY KEY CHECK (provider ~ '^[a-z0-9_]+$'),
  category     text NOT NULL CHECK (category IN ('carrier', 'social', 'payment', 'messaging', 'ai', 'other')),
  level        text NOT NULL CHECK (level IN ('NOT_VERIFIED', 'DOCUMENTED', 'SANDBOX_VERIFIED', 'CONTRACT_SIGNED', 'PRODUCTION_VERIFIED')),
  evidence     text NOT NULL,
  verified_at  date,
  fallback     text NOT NULL
);
GRANT SELECT ON integration_readiness TO lsc_app;

-- Initial state = docs/INTEGRATION_SPECIFICATION.md §1 (desk research 2026-11-27, no sandbox exercised).
INSERT INTO integration_readiness (provider, category, level, evidence, verified_at, fallback) VALUES
  ('ghn',               'carrier',   'DOCUMENTED',   'https://developer.ghn.vn/en/docs/getting-started/overview', '2026-11-27', 'carrier_excel'),
  ('ghtk',              'carrier',   'DOCUMENTED',   'https://api.ghtk.vn/en/docs/submit-order/logistic-overview', '2026-11-27', 'carrier_excel'),
  ('viettel_post',      'carrier',   'NOT_VERIFIED', 'No official public API documentation found', NULL, 'carrier_excel'),
  ('jnt_express',       'carrier',   'NOT_VERIFIED', 'Not researched', NULL, 'carrier_excel'),
  ('spx_express',       'carrier',   'NOT_VERIFIED', 'Not researched', NULL, 'carrier_excel'),
  ('facebook_page_live','social',    'DOCUMENTED',   'https://developers.facebook.com/docs/graph-api/reference/live-video/comments (app review required)', '2026-11-27', 'manual_capture'),
  ('tiktok_shop',       'social',    'NOT_VERIFIED', 'Partner Center ISV flow; Vietnam availability unverified', NULL, 'manual_capture'),
  ('tiktok_live',       'social',    'NOT_VERIFIED', 'No official LIVE comment API found; unofficial libraries prohibited', NULL, 'manual_capture'),
  ('vietqr',            'payment',   'DOCUMENTED',   'EMVCo-based NAPAS VietQR; exact spec version unverified', '2026-11-27', 'manual_verification'),
  ('bank_api',          'payment',   'NOT_VERIFIED', 'Requires bank or aggregator agreement', NULL, 'manual_verification'),
  ('ai_provider',       'ai',        'NOT_VERIFIED', 'Requires account; behind provider-independent port', NULL, 'rules_only'),
  ('zalo_zns',          'messaging', 'NOT_VERIFIED', 'Commercial agreement required', NULL, 'in_app_email');
