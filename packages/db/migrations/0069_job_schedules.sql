-- Phase 12, step 11.H.3 (ADR-022 WO-4, option S3; docs/phase-12/STEP_11H3_PLAN.md): schedules through the outbox.
--
-- - job_schedules: one row per shop and topic. next_due_at is the end of the slot that got the last event, last_event_id is
--   that event. The unique row is what keeps two runs apart; there is no advisory lock.
-- - outbox_schedule_lookups: one carrier.lookups_due event for every shop with a due UNKNOWN carrier row. It takes no
--   argument and returns only how many events it inserted, so no shop id leaves it. The 30 seconds are LOOKUP_JOB_INTERVAL_MS
--   (a test compares them): a change needs a migration, and no caller can change them.
-- - The other four topics are inserted by the command job-schedules with the admin connection, under the same rules.
--
-- NOTHING IS SWITCHED ON HERE: the table starts empty, the worker calls the function only when its setting is on, and no
-- timer runs the command. Additive: no existing table, function or row changes.

CREATE TABLE job_schedules (
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  topic          text NOT NULL CHECK (topic IN ('carrier.lookups_due', 'tracking.poll', 'followup.tick', 'audit.anchor', 'privacy.retention')),
  next_due_at    timestamptz NOT NULL,
  last_event_id  uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, topic),
  -- A later clean-up of the outbox may delete old events.
  FOREIGN KEY (tenant_id, last_event_id) REFERENCES outbox_events (tenant_id, id) ON DELETE SET NULL (last_event_id)
);

ALTER TABLE job_schedules ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON job_schedules FOR SELECT TO lsc_app USING (tenant_id = app_current_tenant());
GRANT SELECT ON job_schedules TO lsc_app;

-- One statement. An event exists only for a schedule row that this call won: a second call waits for the row, reads its new
-- next_due_at and returns nothing. The rule asks for a previous event that is KNOWN TO BE FINISHED: at a slot boundary the
-- event of the other call is not visible yet, and must count as open. After ten minutes an open event blocks no longer.
CREATE FUNCTION public.outbox_schedule_lookups() RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp SET lock_timeout = '5s' AS $$
  WITH due AS (
    SELECT DISTINCT r.tenant_id
      FROM public.carrier_batch_results r
     WHERE r.status = 'UNKNOWN_NEEDS_RECONCILIATION'
       AND (r.next_lookup_at IS NULL OR r.next_lookup_at <= now())
       AND (r.lookup_lease_until IS NULL OR r.lookup_lease_until <= now())
  ), slot AS (
    INSERT INTO public.job_schedules AS j (tenant_id, topic, next_due_at, last_event_id)
    SELECT due.tenant_id, 'carrier.lookups_due', date_bin('30 seconds', now(), 'epoch') + interval '30 seconds', gen_random_uuid()
      FROM due
     ORDER BY due.tenant_id
    ON CONFLICT (tenant_id, topic) DO UPDATE
       SET next_due_at = EXCLUDED.next_due_at, last_event_id = EXCLUDED.last_event_id
     WHERE j.next_due_at <= now()
       AND (j.last_event_id IS NULL
            OR (SELECT e.status FROM public.outbox_events e WHERE e.id = j.last_event_id) IN ('done', 'dead')
            OR j.next_due_at <= now() - interval '10 minutes')
    RETURNING j.tenant_id, j.last_event_id
  ), ev AS (
    INSERT INTO public.outbox_events (id, tenant_id, topic, payload, trace_id)
    SELECT slot.last_event_id, slot.tenant_id, 'carrier.lookups_due', '{}', gen_random_uuid() FROM slot
    RETURNING 1
  )
  SELECT count(*)::int FROM ev
$$;
REVOKE EXECUTE ON FUNCTION public.outbox_schedule_lookups() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.outbox_schedule_lookups() TO lsc_app;
