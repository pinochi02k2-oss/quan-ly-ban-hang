-- Phase 9.7: subscription plans and usage metering (PRD FR-BIL-1). No invoicing or payment collection (FR-BIL-2:
-- provider not chosen). Plans and prices are the founder's decision: only an internal UNLIMITED plan is seeded and
-- every shop is on it until a plan is assigned.
-- - Usage is metered by the database itself, in the transaction that creates the thing (an order, a sent message,
--   an AI call to a provider), so no code path can forget it. Append-only.
-- - Seats and channels are limits on what exists now; the database refuses one over the plan's limit.
-- - Orders per month is a soft limit: an order is never refused (a livestream comment must not be lost); the
--   shop and the operations team see that the plan is exceeded.

CREATE TABLE subscription_plans (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code             text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_]{2,40}$'),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  -- NULL = no limit.
  orders_per_month int CHECK (orders_per_month IS NULL OR orders_per_month > 0),
  staff_seats      int CHECK (staff_seats IS NULL OR staff_seats > 0),
  channels         int CHECK (channels IS NULL OR channels > 0),
  -- Monthly price in whole đồng, for display; NULL until the founder sets it. Nothing is charged here.
  price_vnd        numeric(19,0) CHECK (price_vnd IS NULL OR price_vnd >= 0),
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RETIRED')),
  created_at       timestamptz NOT NULL DEFAULT now()
);
INSERT INTO subscription_plans (code, name) VALUES ('UNLIMITED', 'Nội bộ — không giới hạn');
GRANT SELECT ON subscription_plans TO lsc_app;

CREATE TABLE tenant_subscriptions (
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id     uuid NOT NULL REFERENCES subscription_plans (id),
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ENDED')),
  started_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz,
  UNIQUE (tenant_id, id),
  CHECK ((status = 'ENDED') = (ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX tenant_subscriptions_one_active ON tenant_subscriptions (tenant_id) WHERE status = 'ACTIVE';

INSERT INTO tenant_subscriptions (tenant_id, plan_id) SELECT t.id, p.id FROM tenants t, subscription_plans p WHERE p.code = 'UNLIMITED';

-- FR-TEN-1: a new shop starts on the default plan.
CREATE FUNCTION tenants_default_subscription() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO tenant_subscriptions (tenant_id, plan_id) SELECT NEW.id, id FROM subscription_plans WHERE code = 'UNLIMITED';
  RETURN NEW;
END $$;
CREATE TRIGGER tenants_default_subscription AFTER INSERT ON tenants FOR EACH ROW EXECUTE FUNCTION tenants_default_subscription();

CREATE TABLE usage_records (
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  metric       text NOT NULL CHECK (metric IN ('ORDER_CREATED', 'MESSAGE_SENT', 'AI_REQUEST')),
  quantity     int NOT NULL DEFAULT 1 CHECK (quantity > 0),
  source_ref   text NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 200),
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- Each source is metered once.
  UNIQUE (tenant_id, metric, source_ref)
);
CREATE INDEX usage_records_period_idx ON usage_records (tenant_id, metric, occurred_at);

CREATE FUNCTION usage_record(p_tenant uuid, p_metric text, p_ref text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO usage_records (tenant_id, metric, source_ref) VALUES (p_tenant, p_metric, p_ref) ON CONFLICT DO NOTHING;
$$;

CREATE FUNCTION usage_meter_order() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN PERFORM usage_record(NEW.tenant_id, 'ORDER_CREATED', 'order:' || NEW.id); RETURN NEW; END $$;
CREATE TRIGGER usage_meter_order AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION usage_meter_order();

CREATE FUNCTION usage_meter_message() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status = 'SENT' AND OLD.status IS DISTINCT FROM 'SENT' THEN PERFORM usage_record(NEW.tenant_id, 'MESSAGE_SENT', 'message:' || NEW.id); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER usage_meter_message AFTER UPDATE OF status ON messages FOR EACH ROW EXECUTE FUNCTION usage_meter_message();

-- Only calls that reached a provider cost anything (NO_PROVIDER is the rules-only path).
CREATE FUNCTION usage_meter_ai() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.outcome <> 'NO_PROVIDER' THEN PERFORM usage_record(NEW.tenant_id, 'AI_REQUEST', 'ai_request:' || NEW.id); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER usage_meter_ai AFTER INSERT ON ai_requests FOR EACH ROW EXECUTE FUNCTION usage_meter_ai();

-- Seats and channels: the database refuses one over the active plan's limit (the API checks first for a clean 409).
CREATE FUNCTION plan_limit(p_tenant uuid, p_kind text) RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE p_kind WHEN 'staff_seats' THEN p.staff_seats WHEN 'channels' THEN p.channels END
    FROM tenant_subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
   WHERE s.tenant_id = p_tenant AND s.status = 'ACTIVE';
$$;

CREATE FUNCTION plan_limit_seats() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE lim int := plan_limit(NEW.tenant_id, 'staff_seats');
BEGIN
  IF NEW.status = 'active' AND lim IS NOT NULL
     AND (SELECT count(*) FROM tenant_members WHERE tenant_id = NEW.tenant_id AND status = 'active' AND id <> NEW.id) >= lim THEN
    RAISE EXCEPTION 'PLAN_LIMIT_REACHED: staff seats (%)', lim USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER plan_limit_seats BEFORE INSERT OR UPDATE OF status ON tenant_members FOR EACH ROW EXECUTE FUNCTION plan_limit_seats();

CREATE FUNCTION plan_limit_channels() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE lim int := plan_limit(NEW.tenant_id, 'channels');
BEGIN
  IF NEW.status = 'active' AND lim IS NOT NULL
     AND (SELECT count(*) FROM social_accounts WHERE tenant_id = NEW.tenant_id AND status = 'active' AND id <> NEW.id) >= lim THEN
    RAISE EXCEPTION 'PLAN_LIMIT_REACHED: channels (%)', lim USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER plan_limit_channels BEFORE INSERT OR UPDATE OF status ON social_accounts FOR EACH ROW EXECUTE FUNCTION plan_limit_channels();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant_subscriptions', 'usage_records'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- The application only reads: subscriptions change through the platform (not built yet), usage through the meters.
GRANT SELECT ON tenant_subscriptions, usage_records TO lsc_app;
