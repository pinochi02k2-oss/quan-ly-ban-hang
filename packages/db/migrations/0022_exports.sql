-- Phase 7.4: export batches, immutable versions and items, version status events
-- (EXCEL_EXPORT_SPECIFICATION §1, §6; ORDER_APPROVAL_WORKFLOW §3.1, §6).
-- A version freezes every order of the livestream as it was: money from the calculator, the address,
-- items and exception codes. Items are never changed; a change underneath makes the version STALE
-- and a new version is generated. Personal data inside a frozen row is encrypted (PII field
-- 'export.row'); money columns are kept in clear numeric(19,0) for totals and checks.

CREATE TABLE order_export_batches (
  tenant_id           uuid NOT NULL REFERENCES tenants (id),
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  livestream_id       uuid NOT NULL,
  run_id              uuid NOT NULL,
  current_version_id  uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- One batch per consolidation run.
  UNIQUE (tenant_id, run_id),
  FOREIGN KEY (tenant_id, livestream_id) REFERENCES livestreams (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES consolidation_runs (tenant_id, id)
);
CREATE INDEX order_export_batches_live_idx ON order_export_batches (tenant_id, livestream_id, created_at DESC);

CREATE TABLE order_export_versions (
  tenant_id      uuid NOT NULL,
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id       uuid NOT NULL,
  version_no     int NOT NULL CHECK (version_no >= 1),
  status         text NOT NULL DEFAULT 'GENERATED' CHECK (status IN (
                   'GENERATED', 'PENDING_APPROVAL', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED',
                   'SUBMITTING', 'SUBMITTED', 'PARTIALLY_SUBMITTED', 'STALE', 'SUPERSEDED')),
  content_hash   text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  calc_version   text NOT NULL,
  order_count    int NOT NULL CHECK (order_count >= 0),
  order_ids      uuid[] NOT NULL,
  is_simulated   boolean NOT NULL DEFAULT false,
  generated_by   uuid REFERENCES users (id),
  generated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, batch_id, version_no),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES order_export_batches (tenant_id, id),
  CHECK (cardinality(order_ids) = order_count)
);
ALTER TABLE order_export_batches ADD CONSTRAINT order_export_batches_current_fk FOREIGN KEY (tenant_id, current_version_id) REFERENCES order_export_versions (tenant_id, id);
SELECT attach_simulation_guard('order_export_versions');

-- A version's facts are immutable; its status moves only along the lifecycle (ORDER_APPROVAL §3.1).
CREATE FUNCTION order_export_versions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.tenant_id, NEW.batch_id, NEW.version_no, NEW.content_hash, NEW.calc_version, NEW.order_count, NEW.order_ids, NEW.is_simulated, NEW.generated_by, NEW.generated_at)
     IS DISTINCT FROM (OLD.tenant_id, OLD.batch_id, OLD.version_no, OLD.content_hash, OLD.calc_version, OLD.order_count, OLD.order_ids, OLD.is_simulated, OLD.generated_by, OLD.generated_at) THEN
    RAISE EXCEPTION 'order_export_versions: a version is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'GENERATED'           AND NEW.status IN ('PENDING_APPROVAL', 'STALE', 'SUPERSEDED')) OR
       (OLD.status = 'PENDING_APPROVAL'    AND NEW.status IN ('APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'STALE', 'SUPERSEDED')) OR
       (OLD.status IN ('APPROVED', 'PARTIALLY_APPROVED') AND NEW.status IN ('SUBMITTING', 'STALE', 'SUPERSEDED')) OR
       (OLD.status = 'REJECTED'            AND NEW.status IN ('STALE', 'SUPERSEDED')) OR
       (OLD.status = 'SUBMITTING'          AND NEW.status IN ('SUBMITTED', 'PARTIALLY_SUBMITTED')) OR
       (OLD.status = 'STALE'               AND NEW.status = 'SUPERSEDED')) THEN
    RAISE EXCEPTION 'order_export_versions: transition % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER order_export_versions_guard BEFORE UPDATE ON order_export_versions FOR EACH ROW EXECUTE FUNCTION order_export_versions_guard();

CREATE TABLE order_export_version_events (
  tenant_id      uuid NOT NULL,
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id     uuid NOT NULL,
  from_status    text,
  to_status      text NOT NULL,
  reason         text NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  actor_user_id  uuid REFERENCES users (id),
  -- clock_timestamp(): several events of one transaction (STALE then SUPERSEDED) must keep their order.
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, version_id) REFERENCES order_export_versions (tenant_id, id)
);
CREATE INDEX order_export_version_events_idx ON order_export_version_events (tenant_id, version_id, created_at);

CREATE TABLE order_export_items (
  tenant_id                uuid NOT NULL,
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id               uuid NOT NULL,
  position                 int NOT NULL CHECK (position >= 1),
  order_id                 uuid NOT NULL,
  order_version            int NOT NULL,
  order_ref                text NOT NULL,
  merchandise_total        numeric(19,0) NOT NULL CHECK (merchandise_total >= 0),
  verified_deposits        numeric(19,0) NOT NULL,
  net_verified_paid        numeric(19,0) NOT NULL,
  outstanding_merchandise  numeric(19,0) NOT NULL CHECK (outstanding_merchandise >= 0),
  final_cod                numeric(19,0) NOT NULL CHECK (final_cod >= 0),
  payment_status           text NOT NULL,
  blocks_submission        boolean NOT NULL,
  calc_version             text NOT NULL,
  address_result           text NOT NULL CHECK (address_result IN ('VALID', 'NEEDS_REVIEW', 'INVALID')),
  exception_codes          text[] NOT NULL,
  reason_codes             text[] NOT NULL,
  ship_province_code       text,
  -- Every EXCEL §3 field of the row (names, phone, address, items…), sealed: PII field 'export.row'.
  row_enc                  text NOT NULL CHECK (row_enc LIKE 'v1.%'),
  item_hash                text NOT NULL CHECK (item_hash ~ '^[0-9a-f]{64}$'),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, version_id, order_id),
  UNIQUE (tenant_id, version_id, position),
  FOREIGN KEY (tenant_id, version_id) REFERENCES order_export_versions (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['order_export_batches', 'order_export_versions', 'order_export_version_events', 'order_export_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON order_export_batches, order_export_versions, order_export_version_events, order_export_items TO lsc_app;
GRANT UPDATE (current_version_id) ON order_export_batches TO lsc_app;
GRANT UPDATE (status) ON order_export_versions TO lsc_app;
