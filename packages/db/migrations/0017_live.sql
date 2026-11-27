-- Phase 6.4: livestreams, live codes, comments with edit history, and the review queue
-- (DATABASE_DESIGN §2.2, PRD FR-LIVE-1..2, FR-CMT-1..5, AUTOMATION_WORKFLOWS §1).

CREATE TABLE livestreams (
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  social_account_id  uuid NOT NULL,
  platform_live_id   text CHECK (platform_live_id IS NULL OR platform_live_id ~ '^[A-Za-z0-9._:-]{1,128}$'),
  title              text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  status             text NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'LIVE', 'ENDED')),
  scheduled_at       timestamptz,
  started_at         timestamptz,
  ended_at           timestamptz,
  created_by         uuid REFERENCES users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, social_account_id) REFERENCES social_accounts (tenant_id, id),
  CHECK ((status = 'SCHEDULED') = (started_at IS NULL)),
  CHECK ((status = 'ENDED') = (ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX livestreams_platform_live_uq ON livestreams (tenant_id, social_account_id, platform_live_id) WHERE platform_live_id IS NOT NULL;
CREATE INDEX livestreams_status_idx ON livestreams (tenant_id, status, created_at DESC);

-- The order link reserved in 0014.
ALTER TABLE orders ADD CONSTRAINT orders_livestream_fk FOREIGN KEY (tenant_id, livestream_id) REFERENCES livestreams (tenant_id, id);

-- Live codes (e.g. "A12") announced on air; a code points at a product, the parser picks the variant.
CREATE TABLE livestream_items (
  tenant_id      uuid NOT NULL,
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  livestream_id  uuid NOT NULL,
  product_id     uuid NOT NULL,
  live_code      text NOT NULL CHECK (live_code ~ '^[A-Z]{1,3}[0-9]{1,4}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, livestream_id, live_code),
  FOREIGN KEY (tenant_id, livestream_id) REFERENCES livestreams (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id)
);

CREATE TABLE live_comments (
  tenant_id            uuid NOT NULL,
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  livestream_id        uuid NOT NULL,
  platform             text NOT NULL CHECK (platform IN ('FACEBOOK_PAGE', 'TIKTOK_SHOP', 'MANUAL')),
  platform_comment_id  text NOT NULL CHECK (length(platform_comment_id) BETWEEN 1 AND 200),
  author_platform_id   text NOT NULL CHECK (length(author_platform_id) BETWEEN 1 AND 200),
  author_name          text NOT NULL CHECK (length(author_name) BETWEEN 1 AND 200),
  raw_text             text NOT NULL CHECK (length(raw_text) BETWEEN 1 AND 2000),
  platform_created_at  timestamptz,
  received_at          timestamptz NOT NULL DEFAULT now(),
  -- FR-CMT-3: order by the platform timestamp; arrival time only as a flagged fallback.
  ordering_source      text NOT NULL CHECK (ordering_source IN ('PLATFORM', 'ARRIVAL')),
  order_key            timestamptz GENERATED ALWAYS AS (coalesce(platform_created_at, received_at)) STORED,
  edit_seq             int NOT NULL DEFAULT 0 CHECK (edit_seq >= 0),
  parse_status         text NOT NULL DEFAULT 'PENDING' CHECK (parse_status IN ('PENDING', 'NO_INTENT', 'NEEDS_REVIEW', 'ORDERED', 'DISMISSED')),
  parse_result         jsonb,
  customer_id          uuid,
  order_item_id        uuid,
  webhook_event_id     uuid,
  is_simulated         boolean NOT NULL DEFAULT false,
  processed_at         timestamptz,
  UNIQUE (tenant_id, id),
  -- FR-CMT-4: one row per platform comment, however often it is delivered.
  UNIQUE (tenant_id, platform, platform_comment_id),
  FOREIGN KEY (tenant_id, livestream_id) REFERENCES livestreams (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES order_items (tenant_id, id),
  FOREIGN KEY (tenant_id, webhook_event_id) REFERENCES webhook_events (tenant_id, id),
  CHECK ((ordering_source = 'PLATFORM') = (platform_created_at IS NOT NULL)),
  CHECK ((parse_status = 'ORDERED') = (order_item_id IS NOT NULL))
);
CREATE INDEX live_comments_replay_idx ON live_comments (tenant_id, livestream_id, order_key, platform_comment_id);
CREATE INDEX live_comments_pending_idx ON live_comments (tenant_id, livestream_id, order_key) WHERE parse_status = 'PENDING';
SELECT attach_simulation_guard('live_comments');

CREATE TABLE live_comment_edits (
  tenant_id      uuid NOT NULL,
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  comment_id     uuid NOT NULL,
  edit_seq       int NOT NULL CHECK (edit_seq >= 1),
  previous_text  text NOT NULL,
  new_text       text NOT NULL,
  edited_at      timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, comment_id, edit_seq),
  FOREIGN KEY (tenant_id, comment_id) REFERENCES live_comments (tenant_id, id)
);

-- Human decisions the system will not make on its own (uncertain parses, edits of ordered comments).
CREATE TABLE review_queue_items (
  tenant_id    uuid NOT NULL,
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('COMMENT_PARSE', 'COMMENT_EDITED')),
  comment_id   uuid NOT NULL,
  reasons      text[] NOT NULL CHECK (cardinality(reasons) >= 1),
  status       text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'RESOLVED', 'DISMISSED')),
  resolution   jsonb,
  resolved_by  uuid REFERENCES users (id),
  resolved_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, comment_id) REFERENCES live_comments (tenant_id, id),
  CHECK ((status = 'OPEN') = (resolved_at IS NULL))
);
CREATE UNIQUE INDEX review_queue_open_uq ON review_queue_items (tenant_id, comment_id, kind) WHERE status = 'OPEN';
CREATE INDEX review_queue_status_idx ON review_queue_items (tenant_id, status, created_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['livestreams', 'livestream_items', 'live_comments', 'live_comment_edits', 'review_queue_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON livestreams, live_comments, review_queue_items TO lsc_app;
GRANT SELECT, INSERT ON livestream_items, live_comment_edits TO lsc_app;
