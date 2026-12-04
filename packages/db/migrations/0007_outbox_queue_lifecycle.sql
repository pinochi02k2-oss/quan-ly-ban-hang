-- ADR-008: outbox events stay "processing" while a queue job exists for them, and become "done"
-- only when the consumer finished. If Redis loses the job, the lease expires, outbox_claim()
-- reclaims the event and the relay re-publishes it (BullMQ jobId = event id prevents duplicates
-- while the original job still exists).

-- Final failure after all queue retries: dead-letter the event.
CREATE FUNCTION outbox_dead(p_id uuid, p_error text) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH u AS (
    UPDATE outbox_events
       SET status = 'dead', locked_until = NULL, last_error = left(p_error, 2000)
     WHERE id = p_id AND status IN ('processing', 'pending')
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;

-- Manual replay of a dead-lettered event (audited by the caller).
CREATE FUNCTION outbox_reopen(p_id uuid, p_lease_seconds int) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH u AS (
    UPDATE outbox_events
       SET status = 'processing', locked_until = now() + make_interval(secs => p_lease_seconds), last_error = NULL
     WHERE id = p_id AND status = 'dead'
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;

REVOKE EXECUTE ON FUNCTION outbox_dead(uuid, text), outbox_reopen(uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION outbox_dead(uuid, text), outbox_reopen(uuid, int) TO lsc_app;
