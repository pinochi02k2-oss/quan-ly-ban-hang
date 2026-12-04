-- API idempotency (API_SPECIFICATION.md §1, SYSTEM_ARCHITECTURE.md §8).
-- One row per (tenant, route scope, client key). A repeated request with the same body replays the
-- stored response; a different body under the same key is a conflict. Financial use cases must
-- additionally enforce business-level uniqueness (e.g. provider transaction refs) in their own
-- transaction — this table alone cannot cover a crash between commit and recording the response.
CREATE TABLE idempotency_keys (
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope            text NOT NULL CHECK (length(scope) BETWEEN 1 AND 300),
  key              text NOT NULL CHECK (key ~ '^[A-Za-z0-9._:-]{8,200}$'),
  request_hash     text NOT NULL,
  status           text NOT NULL CHECK (status IN ('in_progress', 'completed')),
  response_status  int,
  response_body    jsonb,
  created_by       uuid REFERENCES users (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz,
  expires_at       timestamptz NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, scope, key),
  CHECK (status <> 'completed' OR (response_status IS NOT NULL AND completed_at IS NOT NULL))
);
CREATE INDEX idempotency_keys_expiry_idx ON idempotency_keys (expires_at);

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON idempotency_keys TO lsc_app
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_keys TO lsc_app;
