-- Phase 13 step 13.F (STEP_13F_PLAN §2.3; ADR-016 MT-1, OD-8; ONE-72): the warning that rows of a File B wait because the import of the
-- result file is blocked (O-40).
--
-- The row says only that there is such a warning, since when and why it ended. The figures (how many rows, which versions, until when it is
-- blocked) are read when somebody opens it, so nothing about an order or a buyer is stored here.
-- - At most one is open for a shop.
-- - One that has ended never changes; of an open one only the end can be written.

CREATE TABLE import_block_warnings (
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cause       text NOT NULL CHECK (cause IN ('IMPORT_REFUSED', 'AUTHORIZATION_GRANTED')),
  opened_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at    timestamptz,
  -- NOTHING_WAITS: no row waits any more. NOT_BLOCKED: no authorization is effective, the rows can be imported.
  end_reason  text CHECK (end_reason IN ('NOTHING_WAITS', 'NOT_BLOCKED')),
  UNIQUE (tenant_id, id),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX import_block_warnings_one_open ON import_block_warnings (tenant_id) WHERE ended_at IS NULL;

CREATE FUNCTION public.import_block_warnings_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.ended_at IS NOT NULL OR (NEW.tenant_id, NEW.id, NEW.cause, NEW.opened_at) IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.cause, OLD.opened_at) THEN
    RAISE EXCEPTION 'OD-8: only the end of an open warning can be written, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.import_block_warnings_guard() FROM PUBLIC;
CREATE TRIGGER import_block_warnings_guard BEFORE UPDATE ON import_block_warnings FOR EACH ROW EXECUTE FUNCTION import_block_warnings_guard();

ALTER TABLE import_block_warnings ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_block_warnings TO lsc_app
  USING (tenant_id = app_current_tenant())
  WITH CHECK (tenant_id = app_current_tenant());
GRANT SELECT, INSERT ON import_block_warnings TO lsc_app;
GRANT UPDATE (ended_at, end_reason) ON import_block_warnings TO lsc_app;

ALTER TABLE notifications
  DROP CONSTRAINT notifications_kind_check,
  ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('APPROVAL_REQUIRED', 'APPROVAL_DECIDED', 'APPROVAL_INVALIDATED', 'FOLLOWUP_HANDED_TO_STAFF', 'CHANGE_REQUESTED', 'CHANGE_REQUEST_DECIDED', 'CHANGE_REQUEST_ENDED', 'IMPORT_BLOCKED', 'IMPORT_POSSIBLE'));
