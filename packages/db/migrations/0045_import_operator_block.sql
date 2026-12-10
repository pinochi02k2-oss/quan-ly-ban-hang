-- Phase 11 step 11.B.5 (ADR-016 §3.7 O-36, O-39, O-40, O-42; TR-3, PC-3): the operator block of the transition File B
-- result import, and the serialisation of service authorizations with it.
--
-- - service_authorizations gains grant_reason, revoke_reason and previous_authorization_id (a re-grant names the
--   shop's earlier authorization). Existing rows get no invented reason (NULL). The application requires the reasons.
-- - A revoked authorization is never re-activated, and valid_until is never extended by an update: a longer access is a
--   new grant. Shortening (an earlier end) and scope changes stay possible and are serialised below.
-- - Serialisation (O-42): every insert, update and delete of service_authorizations takes the shop's lock exclusively
--   (a trigger, so any writer is covered, not only the use cases). The import takes the same lock shared as its first
--   statement, and a trigger on carrier_result_imports takes it shared again and re-checks: while the shop has an
--   effective shipments.dispatch authorization (active and not expired; a future valid_from counts, X-4), no import row
--   is written. Either the import commits before the authorization change, or the change commits first and the import
--   is refused; never both.
-- - Residual risk kept by the founder (A1): direct writes into carrier_batch_results are not covered by this lock.

ALTER TABLE service_authorizations
  ADD COLUMN grant_reason text CHECK (grant_reason IS NULL OR length(btrim(grant_reason)) BETWEEN 3 AND 500),
  ADD COLUMN revoke_reason text CHECK (revoke_reason IS NULL OR length(btrim(revoke_reason)) BETWEEN 3 AND 500),
  ADD COLUMN previous_authorization_id uuid,
  ADD CONSTRAINT service_authorizations_previous_fkey FOREIGN KEY (tenant_id, previous_authorization_id) REFERENCES service_authorizations (tenant_id, id);

CREATE FUNCTION service_authorizations_serialise() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('svc-auth:' || (CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END)::text, 0));
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER service_authorizations_serialise BEFORE INSERT OR UPDATE OR DELETE ON service_authorizations
  FOR EACH ROW EXECUTE FUNCTION service_authorizations_serialise();

CREATE FUNCTION service_authorizations_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status = 'revoked' AND NEW.status = 'active' THEN
    RAISE EXCEPTION 'O-42: a revoked authorization is never re-activated; grant a new one' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.valid_until > OLD.valid_until THEN
    RAISE EXCEPTION 'O-42: valid_until is never extended by an update; grant a new authorization' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.tenant_id, NEW.grant_reason, NEW.previous_authorization_id, NEW.granted_by, NEW.granted_at) IS DISTINCT FROM (OLD.tenant_id, OLD.grant_reason, OLD.previous_authorization_id, OLD.granted_by, OLD.granted_at) THEN
    RAISE EXCEPTION 'O-42: the grant facts of an authorization are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status = 'revoked' AND (NEW.revoked_by, NEW.revoked_at, NEW.revoke_reason) IS DISTINCT FROM (OLD.revoked_by, OLD.revoked_at, OLD.revoke_reason) THEN
    RAISE EXCEPTION 'O-42: the revocation facts of an authorization are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_authorizations_guard BEFORE UPDATE ON service_authorizations
  FOR EACH ROW EXECUTE FUNCTION service_authorizations_guard();

CREATE FUNCTION carrier_result_imports_operator_block() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('svc-auth:' || NEW.tenant_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.service_authorizations a
              WHERE a.tenant_id = NEW.tenant_id AND a.status = 'active' AND a.valid_until > pg_catalog.clock_timestamp()
                AND 'shipments.dispatch' = ANY (a.scopes)) THEN
    RAISE EXCEPTION 'O-40: no File B result import while the shop has an effective shipments.dispatch authorization' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER carrier_result_imports_operator_block BEFORE INSERT ON carrier_result_imports
  FOR EACH ROW EXECUTE FUNCTION carrier_result_imports_operator_block();

REVOKE EXECUTE ON FUNCTION
  public.service_authorizations_serialise(),
  public.service_authorizations_guard(),
  public.carrier_result_imports_operator_block()
FROM PUBLIC;
