-- Phase 9.3: customer messaging (PRD FR-MSG-1..3, AUTOMATION_WORKFLOWS §7). Templates per shop and locale;
-- a message is drafted (by staff, from a template, optionally reworded by the AI), checked against consent on
-- every send, and sent by a person — or automatically only for a low-risk template the owner allowed.
-- Channels: CLIPBOARD (staff paste it into their own app) and SIMULATED. No real channel is connected.

ALTER TABLE automation_policies DROP CONSTRAINT automation_policies_key_check;
ALTER TABLE automation_policies ADD CONSTRAINT automation_policies_key_check CHECK (key IN ('shipping_fee', 'payment_rules', 'reconciliation', 'approval', 'ai', 'messaging'));

CREATE TABLE message_templates (
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key          text NOT NULL CHECK (key ~ '^[a-z0-9_]{2,40}$'),
  version      int NOT NULL CHECK (version >= 1),
  locale       text NOT NULL DEFAULT 'vi' CHECK (locale IN ('vi')),
  purpose      text NOT NULL CHECK (purpose IN ('ORDER_UPDATES', 'MARKETING')),
  risk         text NOT NULL CHECK (risk IN ('LOW', 'NORMAL')),
  body         text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  variables    text[] NOT NULL,
  status       text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  created_by   uuid NOT NULL REFERENCES users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key, version),
  -- Marketing is never "low risk" (it can never be sent automatically).
  CHECK (purpose = 'ORDER_UPDATES' OR risk = 'NORMAL')
);
CREATE UNIQUE INDEX message_templates_one_active ON message_templates (tenant_id, key) WHERE status = 'ACTIVE';

CREATE FUNCTION message_templates_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.key, NEW.version, NEW.locale, NEW.purpose, NEW.risk, NEW.body, NEW.variables, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.key, OLD.version, OLD.locale, OLD.purpose, OLD.risk, OLD.body, OLD.variables, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'message_templates: a template version is immutable; create a new version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER message_templates_guard BEFORE UPDATE ON message_templates FOR EACH ROW EXECUTE FUNCTION message_templates_guard();

CREATE TABLE messages (
  tenant_id        uuid NOT NULL,
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id      uuid NOT NULL,
  order_id         uuid,
  template_id      uuid NOT NULL,
  purpose          text NOT NULL CHECK (purpose IN ('ORDER_UPDATES', 'MARKETING')),
  -- The channel the customer is contacted on (what consent is checked against) and how it is delivered.
  contact_channel  text NOT NULL CHECK (contact_channel IN ('MESSENGER', 'ZALO', 'SMS', 'PHONE', 'EMAIL')),
  delivery         text NOT NULL CHECK (delivery IN ('CLIPBOARD', 'SIMULATED')),
  -- The rendered text holds personal data (name, order details): sealed, PII field 'message.body'.
  body_enc         text NOT NULL CHECK (body_enc LIKE 'v1.%'),
  ai_drafted       boolean NOT NULL DEFAULT false,
  ai_request_id    uuid,
  status           text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SENT', 'REFUSED', 'CANCELLED')),
  drafted_by       uuid REFERENCES users (id),
  sent_by          uuid REFERENCES users (id),
  sent_automatically boolean NOT NULL DEFAULT false,
  refusal_reason   text,
  is_simulated     boolean NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  decided_at       timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES message_templates (tenant_id, id),
  FOREIGN KEY (tenant_id, ai_request_id) REFERENCES ai_requests (tenant_id, id),
  CHECK ((status = 'DRAFT') = (decided_at IS NULL)),
  CHECK (status <> 'REFUSED' OR refusal_reason IS NOT NULL),
  -- A sent message was sent by a person, or automatically — and never automatically when the AI drafted it.
  CHECK (status <> 'SENT' OR (sent_by IS NOT NULL) <> sent_automatically),
  CHECK (NOT (sent_automatically AND ai_drafted)),
  CHECK ((delivery = 'SIMULATED') = is_simulated)
);
CREATE INDEX messages_customer_idx ON messages (tenant_id, customer_id, created_at DESC);
SELECT attach_simulation_guard('messages');

CREATE FUNCTION messages_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.customer_id, NEW.order_id, NEW.template_id, NEW.purpose, NEW.contact_channel, NEW.delivery, NEW.body_enc, NEW.ai_drafted, NEW.ai_request_id, NEW.drafted_by, NEW.is_simulated, NEW.created_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.customer_id, OLD.order_id, OLD.template_id, OLD.purpose, OLD.contact_channel, OLD.delivery, OLD.body_enc, OLD.ai_drafted, OLD.ai_request_id, OLD.drafted_by, OLD.is_simulated, OLD.created_at) THEN
    RAISE EXCEPTION 'messages: a message is immutable; draft a new one' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'DRAFT' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'messages: a decided message is final' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_guard BEFORE UPDATE ON messages FOR EACH ROW EXECUTE FUNCTION messages_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['message_templates', 'messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON message_templates, messages TO lsc_app;
GRANT UPDATE (status) ON message_templates TO lsc_app;
GRANT UPDATE (status, sent_by, sent_automatically, refusal_reason, decided_at) ON messages TO lsc_app;
