-- ---------------------------------------------------------------- audit hash chain

CREATE FUNCTION audit_event_hash(
  p_prev text, p_tenant uuid, p_seq bigint, p_at timestamptz, p_actor uuid,
  p_action text, p_entity_type text, p_entity_id text, p_data jsonb
) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|',
    p_prev,
    p_tenant::text,
    p_seq::text,
    to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    coalesce(p_actor::text, ''),
    p_action,
    p_entity_type,
    coalesce(p_entity_id, ''),
    p_data::text            -- jsonb text output is canonical (sorted keys, normalised spacing)
  ), 'UTF8')), 'hex')
$$;

CREATE FUNCTION audit_events_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_last_seq  bigint;
  v_last_hash text;
BEGIN
  -- Serialise appends per tenant so seq is gap-free and prev_hash is always the true predecessor.
  PERFORM pg_advisory_xact_lock(hashtextextended('audit:' || NEW.tenant_id::text, 0));
  SELECT e.seq, e.hash INTO v_last_seq, v_last_hash
    FROM audit_events e WHERE e.tenant_id = NEW.tenant_id ORDER BY e.seq DESC LIMIT 1;
  NEW.seq         := coalesce(v_last_seq, 0) + 1;
  NEW.prev_hash   := coalesce(v_last_hash, repeat('0', 64));
  NEW.occurred_at := clock_timestamp();
  NEW.data        := coalesce(NEW.data, '{}'::jsonb);
  NEW.hash        := audit_event_hash(NEW.prev_hash, NEW.tenant_id, NEW.seq, NEW.occurred_at,
                       NEW.actor_user_id, NEW.action, NEW.entity_type, NEW.entity_id, NEW.data);
  RETURN NEW;
END $$;

CREATE TRIGGER audit_events_chain BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_chain();

CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is not allowed on append-only table %', TG_OP, TG_TABLE_NAME
    USING ERRCODE = '42501';
END $$;

CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

-- Recomputes the chain. Detects edits, inserted/removed rows in the middle and re-ordering.
-- Removal of the most recent events cannot be detected from the chain alone; see
-- docs/phase-0/SECURITY_NOTES.md (head-hash anchoring is a Phase 6 item).
CREATE FUNCTION audit_verify_chain(p_tenant uuid)
RETURNS TABLE (ok boolean, events_checked bigint, first_bad_seq bigint, reason text, head_hash text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  r              audit_events%ROWTYPE;
  v_expect_prev  text := repeat('0', 64);
  v_expect_seq   bigint := 1;
  v_n            bigint := 0;
BEGIN
  FOR r IN SELECT * FROM audit_events e WHERE e.tenant_id = p_tenant ORDER BY e.seq LOOP
    v_n := v_n + 1;
    IF r.seq <> v_expect_seq THEN
      RETURN QUERY SELECT false, v_n, r.seq, 'sequence gap'::text, NULL::text; RETURN;
    END IF;
    IF r.prev_hash <> v_expect_prev THEN
      RETURN QUERY SELECT false, v_n, r.seq, 'prev_hash mismatch'::text, NULL::text; RETURN;
    END IF;
    IF r.hash <> audit_event_hash(r.prev_hash, r.tenant_id, r.seq, r.occurred_at, r.actor_user_id,
                                  r.action, r.entity_type, r.entity_id, r.data) THEN
      RETURN QUERY SELECT false, v_n, r.seq, 'hash mismatch'::text, NULL::text; RETURN;
    END IF;
    v_expect_prev := r.hash;
    v_expect_seq  := r.seq + 1;
  END LOOP;
  RETURN QUERY SELECT true, v_n, NULL::bigint, NULL::text, v_expect_prev;
END $$;

-- ---------------------------------------------------------------- outbox relay (cross-tenant)

CREATE FUNCTION outbox_claim(p_limit int, p_lease_seconds int)
RETURNS SETOF outbox LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox o
     SET status = 'processing',
         attempts = o.attempts + 1,
         locked_until = now() + make_interval(secs => p_lease_seconds)
   WHERE o.id IN (
     SELECT c.id FROM outbox c
      WHERE (c.status = 'pending' AND c.available_at <= now())
         OR (c.status = 'processing' AND c.locked_until < now())
      ORDER BY c.available_at
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED)
  RETURNING o.*
$$;

CREATE FUNCTION outbox_complete(p_id uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH u AS (
    UPDATE outbox SET status = 'done', processed_at = now(), locked_until = NULL
     WHERE id = p_id AND status = 'processing' RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;

CREATE FUNCTION outbox_fail(p_id uuid, p_error text, p_max_attempts int, p_backoff_seconds int)
RETURNS text LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE outbox
     SET status = CASE WHEN attempts >= p_max_attempts THEN 'dead' ELSE 'pending' END,
         available_at = now() + make_interval(secs => p_backoff_seconds * attempts),
         locked_until = NULL,
         last_error = left(p_error, 2000)
   WHERE id = p_id AND status = 'processing'
  RETURNING status
$$;
