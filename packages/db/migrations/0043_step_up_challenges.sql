-- Phase 11 step 11.B.3 (ADR-016 §3.4 O-18, O-22, O-23; design docs/phase-11/O22_STEP_UP_DESIGN.md Rounds 18–27):
-- the storage of step-up TOTP. No protected action uses it yet (they come with R-13 and the carrier resolution).
--
-- step_up_challenges: one row per challenge, bound to the actor, the tenant, the step-up policy (one per protected
-- action), the permission, the target and the action; 5 minutes; used once; at most 5 verification attempts. The
-- binding never changes; only attempt_count (one at a time), consumed_at (once) and quota_refusal_audited_at move.
--
-- step_up_failed_verifications: failures only (a success is the challenge's consumed_at and its audit record),
-- append-only like audit_logs and with the same lifecycle: never updated, never deleted, no purge job. Its growth is
-- bounded by the limit of 5 failed step-ups per actor per tenant per 15 minutes (code constant).
--
-- Times are written by the application from its clock (they are compared with that clock); the codes and the TOTP
-- secret are never stored here (users.totp_last_used_step stays the replay state, shared with login, D5).

CREATE TABLE step_up_challenges (
  tenant_id                 uuid NOT NULL REFERENCES tenants (id),
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id             uuid NOT NULL REFERENCES users (id),
  step_up_policy_id         text NOT NULL CHECK (step_up_policy_id ~ '^[a-z_]{3,60}$'),
  policy_version            text NOT NULL CHECK (policy_version ~ '^[A-Z0-9-]{1,20}$'),
  permission                text NOT NULL REFERENCES permissions (code),
  target_type               text NOT NULL CHECK (target_type ~ '^[a-z_]{3,40}$'),
  target_id                 uuid NOT NULL,
  action                    text NOT NULL CHECK (action ~ '^[a-z_]{3,60}$'),
  attempt_count             int NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 5),
  issued_at                 timestamptz NOT NULL,
  expires_at                timestamptz NOT NULL,
  consumed_at               timestamptz,
  correlation_id            uuid NOT NULL,
  quota_refusal_audited_at  timestamptz,
  UNIQUE (tenant_id, id),
  CHECK (expires_at > issued_at),
  CHECK (consumed_at IS NULL OR consumed_at >= issued_at)
);
CREATE INDEX step_up_challenges_binding_idx ON step_up_challenges (tenant_id, actor_user_id, step_up_policy_id, issued_at);

CREATE FUNCTION step_up_challenges_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW.tenant_id, NEW.id, NEW.actor_user_id, NEW.step_up_policy_id, NEW.policy_version, NEW.permission, NEW.target_type, NEW.target_id, NEW.action, NEW.issued_at, NEW.expires_at, NEW.correlation_id)
     IS DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.actor_user_id, OLD.step_up_policy_id, OLD.policy_version, OLD.permission, OLD.target_type, OLD.target_id, OLD.action, OLD.issued_at, OLD.expires_at, OLD.correlation_id) THEN
    RAISE EXCEPTION 'step_up_challenges: the binding of a challenge is immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.attempt_count NOT IN (OLD.attempt_count, OLD.attempt_count + 1) THEN
    RAISE EXCEPTION 'step_up_challenges: attempt_count only grows by one' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.consumed_at IS NOT NULL AND NEW.consumed_at IS DISTINCT FROM OLD.consumed_at THEN
    RAISE EXCEPTION 'step_up_challenges: a challenge is consumed once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER step_up_challenges_guard BEFORE UPDATE ON step_up_challenges FOR EACH ROW EXECUTE FUNCTION step_up_challenges_guard();

CREATE TABLE step_up_failed_verifications (
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id      uuid NOT NULL REFERENCES users (id),
  challenge_id       uuid NOT NULL,
  step_up_policy_id  text NOT NULL CHECK (step_up_policy_id ~ '^[a-z_]{3,60}$'),
  occurred_at        timestamptz NOT NULL,
  reason_code        text NOT NULL CHECK (reason_code IN ('WRONG_CODE', 'STEP_ALREADY_USED')),
  correlation_id     uuid NOT NULL,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, challenge_id) REFERENCES step_up_challenges (tenant_id, id)
);
CREATE INDEX step_up_failed_verifications_actor_idx ON step_up_failed_verifications (tenant_id, actor_user_id, occurred_at);
CREATE INDEX step_up_failed_verifications_challenge_idx ON step_up_failed_verifications (tenant_id, challenge_id);

-- Append-only, also for the table owner (STP-09): the existing forbid_mutation() of the audit log.
CREATE TRIGGER step_up_failed_verifications_append_only BEFORE UPDATE OR DELETE ON step_up_failed_verifications
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER step_up_failed_verifications_no_truncate BEFORE TRUNCATE ON step_up_failed_verifications
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['step_up_challenges', 'step_up_failed_verifications'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON step_up_challenges, step_up_failed_verifications TO lsc_app;
GRANT UPDATE (attempt_count, consumed_at, quota_refusal_audited_at) ON step_up_challenges TO lsc_app;

REVOKE EXECUTE ON FUNCTION public.step_up_challenges_guard() FROM PUBLIC;
