import { scheduleEvents } from './schedule-events';

/**
 * Inserts the scheduled events of ONE topic for every active shop, or for one (--tenant <slug>): `tracking.poll`,
 * `followup.tick`, `audit.anchor`, `privacy.retention` or `shipping.cod_sweep` (ADR-022 WO-4). For a timer of the D2 host; no timer is installed.
 * The worker runs the events. `followup.tick` can write to buyers and `privacy.retention` erases text: each topic needs its
 * own go-ahead before it is switched on.
 *   npm run job-schedules -- --topic <topic> [--tenant <slug>]
 */
void scheduleEvents(process.argv.slice(2), process.env.DATABASE_ADMIN_URL, console).then((code) => {
  process.exitCode = code;
});
