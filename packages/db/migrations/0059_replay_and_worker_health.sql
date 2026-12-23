-- Phase 12, step 11.H.2b (ADR-022 WO-5 and the health report of WO-1): replay of a dead event from PostgreSQL, and the
-- counts of the line worker.health.
--
-- - outbox_events.replay_count: how often the event was replayed. It is part of the job id, so the failed job of an
--   earlier number never blocks the new one, and the number says which job a failure belongs to.
-- - outbox_replay: a dead event of the CURRENT shop waits again with all its attempts. NULL when it is not dead.
-- - outbox_dead with three arguments: as the two-argument one, but only while the event still has that replay number, so
--   a late failure of an old job never kills a replay. The two-argument one stays for an older worker, and
--   outbox_reopen stays for a rollback.
-- - replay_operator_access: auth_operator_access for the current user. It fills in the platform tenant, which the
--   application cannot read, and returns the user's status and two-factor setting, which the caller must check.
-- - worker_health: counts only, for all shops together; no shop id leaves it.
--
-- Additive. outbox_claim() returns whole rows and is not replaced. A constant default does not rewrite the table. The
-- table grant of 0005 (INSERT) covers the column; lsc_app still cannot UPDATE the table.

ALTER TABLE outbox_events
  ADD COLUMN replay_count int NOT NULL DEFAULT 0,
  ADD CONSTRAINT outbox_events_replay_count_check CHECK (replay_count >= 0);

-- The list of a shop's dead events and the dead count, which runs once a minute.
CREATE INDEX outbox_events_dead_idx ON outbox_events (tenant_id, created_at) WHERE status = 'dead';

CREATE FUNCTION public.outbox_replay(p_id uuid) RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.outbox_events
     SET status = 'pending', attempts = 0, available_at = now(), locked_until = NULL, replay_count = replay_count + 1
   WHERE id = p_id AND tenant_id = public.app_current_tenant() AND status = 'dead'
  RETURNING replay_count
$$;

CREATE FUNCTION public.outbox_dead(p_id uuid, p_error text, p_replay int) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH u AS (
    UPDATE public.outbox_events
       SET status = 'dead', locked_until = NULL, last_error = left(p_error, 2000)
     WHERE id = p_id AND status IN ('processing', 'pending') AND replay_count = p_replay
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;

CREATE FUNCTION public.replay_operator_access(p_target uuid)
RETURNS TABLE (user_status text, totp_enabled boolean, assignment_id uuid, operator_role text, permissions text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT u.status, u.totp_enabled, a.assignment_id, a.operator_role, a.permissions
    FROM public.users u
    JOIN public.tenants home ON home.kind = 'platform'
   CROSS JOIN LATERAL public.auth_operator_access(u.id, home.id, p_target) a
   WHERE u.id = public.app_current_user()
$$;

CREATE FUNCTION public.worker_health()
RETURNS TABLE (dead_events int, stuck_events int, reclaimed_events int, oldest_waiting_seconds int,
               lookups_late int, unknown_over_1h int, unknown_over_25h int, requesting_expired int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT
    (SELECT count(*)::int FROM public.outbox_events WHERE status = 'dead'),
    p.stuck, p.reclaimed, w.oldest, c.late, c.over_1h, c.over_25h,
    (SELECT count(*)::int FROM public.carrier_batch_results WHERE status = 'REQUESTING' AND (lease_until IS NULL OR lease_until < now()))
  FROM
    (SELECT count(*) FILTER (WHERE locked_until < now())::int AS stuck, count(*) FILTER (WHERE attempts > 1)::int AS reclaimed
       FROM public.outbox_events WHERE status = 'processing') p,
    -- A replayed event is old by nature, so it counts from its replay; every other one from its creation, because a failed
    -- publish moves available_at ahead each time. 0 when nothing waits.
    (SELECT greatest(0, coalesce(floor(extract(epoch FROM max(now() - CASE WHEN replay_count = 0 THEN created_at ELSE available_at END))), 0))::int AS oldest
       FROM public.outbox_events WHERE status = 'pending') w,
    (SELECT count(*) FILTER (WHERE next_lookup_at IS NULL OR next_lookup_at < now() - interval '5 minutes')::int AS late,
            count(*) FILTER (WHERE uncertain_at < now() - interval '1 hour')::int AS over_1h,
            count(*) FILTER (WHERE uncertain_at < now() - interval '25 hours')::int AS over_25h
       FROM public.carrier_batch_results WHERE status = 'UNKNOWN_NEEDS_RECONCILIATION') c
$$;

REVOKE EXECUTE ON FUNCTION public.outbox_replay(uuid), public.outbox_dead(uuid, text, int), public.replay_operator_access(uuid), public.worker_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.outbox_replay(uuid), public.outbox_dead(uuid, text, int), public.replay_operator_access(uuid), public.worker_health() TO lsc_app;
