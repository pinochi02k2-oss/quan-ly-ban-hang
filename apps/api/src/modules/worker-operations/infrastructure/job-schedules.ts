import type pg from 'pg';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MIDNIGHT_UTC = '1970-01-01T00:00:00Z';

/**
 * The topics that the command `job-schedules` inserts from the D2 host (ADR-022 WO-4). `carrier.lookups_due` is not one of
 * them: the worker schedules it through `outbox_schedule_lookups()` (0069), which follows the same rules.
 * Slots lie on a fixed grid from `origin`, so a timer that fires a second early never skips one.
 */
const SCHEDULES = {
  'tracking.poll': { everySeconds: 30 * MINUTE, origin: MIDNIGHT_UTC },
  'followup.tick': { everySeconds: 15 * MINUTE, origin: MIDNIGHT_UTC },
  'audit.anchor': { everySeconds: HOUR, origin: MIDNIGHT_UTC },
  'privacy.retention': { everySeconds: DAY, origin: '1970-01-01T19:00:00Z' }, // 02:00 in Vietnam
  'shipping.cod_sweep': { everySeconds: DAY, origin: '1970-01-01T18:00:00Z' }, // 01:00 in Vietnam
} as const;

export type CommandTopic = keyof typeof SCHEDULES;
export const COMMAND_TOPICS = Object.keys(SCHEDULES) as readonly CommandTopic[];
export const isCommandTopic = (topic: string): topic is CommandTopic => Object.hasOwn(SCHEDULES, topic);

/** An open event blocks the next one for five intervals, counted from the start of its slot. `next_due_at` is the end of it. */
const LIMIT_AFTER_SLOT = 4;

/** The statement of `outbox_schedule_lookups()` with the active shops instead of the shops with a due lookup. Change both together. */
const INSERT_EVENTS = `
  WITH shop AS (
    SELECT id FROM public.tenants WHERE status = 'active' AND kind = 'shop' AND ($1::text IS NULL OR slug = $1)
  ), slot AS (
    INSERT INTO public.job_schedules AS j (tenant_id, topic, next_due_at, last_event_id)
    SELECT shop.id, $2::text, date_bin(make_interval(secs => $3), now(), $4::timestamptz) + make_interval(secs => $3), gen_random_uuid()
      FROM shop
     ORDER BY shop.id
    ON CONFLICT (tenant_id, topic) DO UPDATE
       SET next_due_at = EXCLUDED.next_due_at, last_event_id = EXCLUDED.last_event_id
     WHERE j.next_due_at <= now()
       AND (j.last_event_id IS NULL
            OR (SELECT e.status FROM public.outbox_events e WHERE e.id = j.last_event_id) IN ('done', 'dead')
            OR j.next_due_at <= now() - make_interval(secs => $5))
    RETURNING j.tenant_id, j.last_event_id
  ), ev AS (
    INSERT INTO public.outbox_events (id, tenant_id, topic, payload, trace_id)
    SELECT slot.last_event_id, slot.tenant_id, $2::text, '{}', gen_random_uuid() FROM slot
    RETURNING 1
  )
  SELECT (SELECT count(*)::int FROM shop) AS shops, (SELECT count(*)::int FROM ev) AS inserted`;

/**
 * One event of `topic` for each active shop (or the one with this slug), at most one per slot. Needs the admin connection:
 * the application role can neither list the shops nor write the table. Its events do the work later, in a worker.
 */
export async function insertScheduledEvents(client: Pick<pg.ClientBase, 'query'>, topic: CommandTopic, slug: string | null): Promise<{ shops: number; inserted: number }> {
  const { everySeconds, origin } = SCHEDULES[topic];
  const { rows } = await client.query<{ shops: number; inserted: number }>(INSERT_EVENTS, [slug, topic, everySeconds, origin, LIMIT_AFTER_SLOT * everySeconds]);
  return { shops: rows[0]!.shops, inserted: rows[0]!.inserted };
}
