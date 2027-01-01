# Phase 12 — 11.H.3: schedules through the outbox, all switched off (step plan)

**Status:** D-1 to D-11 decided by the coordinating session on 2026-12-23, all as recommended. FQ-1 is with the founder and blocks nothing. The founder accepted D-11 on 2027-01-01, with PR #154 ([Phase 12 report](PHASE_12_REPORT.md) §10). Code was read at `ffab0bb` (11.H.2b with 11.H.2a and `main`). A read-only review (Sonnet) checked the plan against the code and the ADR; its findings are worked in, and the corrected text was not reviewed again. What was built, and what differs from this plan: [Task Record](../tasks/2026-12-23-phase-12-11h3-schedules.md).

**Since 2026-12-31 the migration is `0069`,** because `0061` to `0068` were merged first. The file is the same. Where this plan says `0061`, it means `0069_job_schedules.sql`.

**Governing text:** [ADR-022](../ARCHITECTURE_DECISION_RECORDS/ADR-022-worker-operations.md) (accepted 2026-12-22): WO-4 option S3, WO-0, §4 row 11.H.3, WR-1, WR-6, WR-7, and tests WRK-14 to 18, 23, 26. Founder decision D2 (2026-12-18): no database function lists the shops for the application role.

**In scope**
1. The table `job_schedules` and one database function for `carrier.lookups_due` (migration `0061`).
2. The worker part that calls the function, behind one setting that is off by default.
3. The command `job-schedules` for the four topics of the D2 host.

**Out of scope:** switching anything on, any timer or host, the staging infrastructure, routing (11.H.4), alerts, deleting old outbox rows. No change to a use case, a handler or the carrier code. No OpenAPI change.

**Depends on:** PR #143 and PR #144 (merged), and PR #148, which holds migration `0060`. This step's migration is therefore `0061`.

---

## 1. Today's behaviour

| Subject | Fact | Code |
|---|---|---|
| Producers | Nothing inserts the five scheduled topics. Their handlers ignore the payload and work on the event's shop | `worker-handlers.ts` |
| Lookups | `RunDueLookups` claims at most 50 due UNKNOWN rows with `SKIP LOCKED` and a 2-minute lease, so two runs never look the same row up at once | `lookups.ts`; `claimDueLookups` |
| A due row | UNKNOWN, `next_lookup_at` empty or past, and no running lookup lease. A partial index covers it | `pg-carrier-result.repository.ts`; `0049` |
| D2 command | `carrier-lookups` runs for every tenant row, also a suspended shop and the platform tenant | `cli/carrier-lookups.ts` |
| Suspended shops | `tenants.status` can be `suspended`, but no application code sets it | text search |
| Event states | `pending` and `processing` are open; `done` and `dead` are final until a replay | `0001`, `0006`, `0059` |
| Outbox reads | The relay's index covers open rows only, and `0059` indexes dead ones. No index finds the last event of a shop and topic | `0001:144`; `0059` |
| Audit anchor | The store is `disabled` by default in production, so `audit.anchor` does nothing there | `config.ts`; `audit-queries.ts` |

---

## 2. Migration `0061`

### 2.1 Table `job_schedules`

| Column | Type | Meaning |
|---|---|---|
| `tenant_id` | `uuid NOT NULL`, references `tenants` | |
| `id` | `uuid` primary key, default random | |
| `topic` | `text NOT NULL`, check: one of the five topics | |
| `next_due_at` | `timestamptz NOT NULL` | No event before this time |
| `last_event_id` | `uuid`, nullable | The event of the last slot |

- **Keys:** `UNIQUE (tenant_id, id)`; `UNIQUE (tenant_id, topic)`; composite foreign key `(tenant_id, last_event_id)` to `outbox_events (tenant_id, id)`, `ON DELETE SET NULL (last_event_id)`. The last part lets a future clean-up delete old events (D-3).
- **Row-level security:** enabled, with one `SELECT` policy for `lsc_app` on `tenant_id = app_current_tenant()`.
- **Grants:** `SELECT` only. `lsc_app` gets no `INSERT`, `UPDATE` or `DELETE`.
- **Test classification:** a tenant table, so `rls.test.ts` checks it without an entry in its list of global tables.
- A row is created with the shop's first event. Provisioning does not change.

### 2.2 Function `outbox_schedule_lookups()`
No argument, returns `int`: how many events it inserted. `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `SET lock_timeout = '5s'`, all names qualified. `EXECUTE` is revoked from PUBLIC and granted to `lsc_app`.

One statement does everything:

```sql
WITH due AS (
  SELECT DISTINCT tenant_id FROM public.carrier_batch_results
   WHERE status = 'UNKNOWN_NEEDS_RECONCILIATION'
     AND (next_lookup_at IS NULL OR next_lookup_at <= now())
     AND (lookup_lease_until IS NULL OR lookup_lease_until <= now())
), slot AS (
  INSERT INTO public.job_schedules AS j (tenant_id, topic, next_due_at, last_event_id)
  SELECT tenant_id, 'carrier.lookups_due', <next slot>, gen_random_uuid() FROM due ORDER BY tenant_id
  ON CONFLICT (tenant_id, topic) DO UPDATE
     SET next_due_at = EXCLUDED.next_due_at, last_event_id = EXCLUDED.last_event_id
   WHERE j.next_due_at <= now()
     AND (j.last_event_id IS NULL
          OR (SELECT e.status FROM public.outbox_events e WHERE e.id = j.last_event_id) IN ('done', 'dead')
          OR j.next_due_at <= now() - interval '10 minutes')
  RETURNING j.tenant_id, j.last_event_id
), ev AS (
  INSERT INTO public.outbox_events (id, tenant_id, topic, payload, trace_id)
  SELECT last_event_id, tenant_id, 'carrier.lookups_due', '{}', gen_random_uuid() FROM slot
  RETURNING 1
)
SELECT count(*)::int FROM ev
```

- **An event exists only if the schedule row was won.** The insert into the outbox reads what the first insert returned.
- **`trace_id`** is a new UUID per event, as WO-2 says and as D-2 of 11.H.2 requires.
- **Only a number leaves the function.** The remaining exposure is the one the ADR accepts for S3.
- **No interval argument** (D-4).
- **The previous event is read by its primary key.** A plain subquery is used and not `EXISTS`, because PostgreSQL may turn `EXISTS` into one read of all finished events. The build checks the plan with `EXPLAIN` on a large table.
- **One statement serves all shops,** so an error in it stops the run for every shop. `carrier-lookups`, the primary path, handles each shop on its own.

### 2.3 Two workers at the same moment
- **The unique row per shop and topic decides.** The second call waits for the first one's row, then `ON CONFLICT … WHERE` is evaluated again on the committed row. `next_due_at` is now in the future, so nothing is returned and no event is inserted.
- **Close to a slot boundary,** the second call may belong to the next slot and find `next_due_at` already past. The first call's event is not visible in its snapshot. The rule therefore asks for a previous event *known to be finished*, not for one *known to be open*: an event it cannot see counts as open.

**Locks, in this order:**

| # | Lock | Who can wait for it |
|---|---|---|
| 1 | Rows of `job_schedules`, in the order of the shop id | Only another call for the same topic |
| 2 | New rows of `outbox_events` | Nobody, before the commit |
| 3 | `FOR KEY SHARE` on the shop's row in `tenants` and on the new event (foreign keys, checked at the end of the statement) | Only a transaction that locks a `tenants` row `FOR UPDATE` or changes its key; I found none in the code |

- Carrier rows, orders and the audit lock are read without a lock or not touched, so the function cannot join the known lock cycles (ADR-016 §6).
- A call that waits more than five seconds for a lock ends with `55P03`. That is one log line, and the next call tries again.
- **Remaining exposure:** a misused application role could call the function and leave its transaction open. That blocks the schedule rows, and so this path, until the transaction ends. Every call then writes an error line, and the D2 timer is not affected.

---

## 3. Rules shared by the five topics

### 3.1 Intervals and slots

| Topic | Interval | Time limit (3.2) |
|---|---|---|
| `carrier.lookups_due` | 30 s | 10 min after the end of the slot |
| `tracking.poll` | 30 min | 2 h 30 min after its start |
| `followup.tick` | 15 min | 1 h 15 min after its start |
| `audit.anchor` | 1 h | 5 h after its start |
| `privacy.retention` | 1 day | 5 days after its start |

- **Slots lie on a fixed grid:** `<next slot>` is `date_bin(interval, now(), origin) + interval`. The origin is midnight UTC, except for retention: 19:00 UTC, which is 02:00 in Vietnam.
- **Why not "now plus the interval":** a daily timer that fires one second earlier than yesterday would find the row not yet due and skip a whole day.
- **All times come from the database clock,** in both parts. One exception exists already: `next_lookup_at` is written by the application's clock (`0049`). A difference of some seconds only moves a lookup by that much.

### 3.2 When a slot is skipped
A due slot inserts nothing while **both** hold:
1. the last event of that shop and topic is not finished: its status is `pending` or `processing`, or it is not visible yet (2.3). A retry that is waiting counts as open. `done` and `dead` do not. A dead event that someone replays counts as open again while it is still the last one;
2. the time limit has not passed: five intervals, and for lookups at least ten minutes.

- **The limit counts from the slot, not from the moment of the insert.** The slot is known from `next_due_at`, which a skip does not change. Counted from the insert, a timer that fires a second earlier than five runs before would miss the limit, and retention would wait six days. For lookups it counts from the end of the slot, so ten full minutes always pass.
- **A skip changes no value in the row** (it is locked for a moment). The slot stays due, so the next call inserts the event as soon as the previous one ends.
- **After the limit one more event is inserted,** and the limit starts again from it. A shop whose events never finish gets at most one per limit: for lookups, one about every ten minutes.
- **Two events of one topic can then run at once.** Reading the five use cases, I found no harm: lookups claim their rows, follow-ups lock theirs, redaction happens once, an unchanged audit head is not written again, and a second poll asks the carrier once more. A second retention run writes its audit record and run records again. WRK-16 checks only the event count.

### 3.3 After a downtime
`next_due_at` is one time, not a list of slots. After ten missed slots it lies in the past, one event is inserted, and the next slot is the first one after now.

**This holds when the part that inserts was down.** If only the workers or Redis are down while the timers go on, the time limit of 3.2 lets one more event in per limit, and all of them run on return. For one shop and one day without workers these are about 10 for tracking, 19 for follow-ups, 5 for anchoring and 1 for retention. For lookups it is at most about 140, and only when a worker still runs without Redis. This follows from the ADR's own limit; the runbook will say: during a long outage, stop the timers.

---

## 4. The worker part (`carrier.lookups_due`)

- **Setting:** `CARRIER_LOOKUP_SCHEDULE`, `on` or `off`, default `off`. Any other value refuses the start. It is a word and not a boolean, because the usual conversion reads the text `false` as true.
- **Where:** `worker.ts` starts it beside the health report, with its own timer and its own transaction, outside the relay loop. When it is off, no timer exists and the function is never called.
- **Period:** a call every 10 seconds (D-5). The grid still allows one event per shop and 30-second slot. A call every 30 seconds would drift against the grid and sometimes miss a slot.
- **Overlap:** a call is skipped while the previous one is still running. Shutdown stops the timer and waits for the running call.
- **A call that hangs** must not end the schedule in silence. Its transaction sets a statement timeout of 8 seconds. If the connection itself is dead, the server cannot end the call: after six skipped calls one `worker.error` line with the code `SCHEDULE_STUCK` is written, and again after every six.
- **Errors:** one `worker.error` line with `queue: "schedule"`, class and code. The error never reaches the relay, and the next call runs as usual.
- **Success:** no line of its own. Every event writes its `job.completed`, `job.retry` or `job.dead` line. At its start the worker says in one fixed sentence whether the schedule is on.
- **Two workers with different settings:** the schedule runs as long as one has it on, as the ADR says.
- **Connections:** it takes one of the pool's ten for a short time and never holds one while waiting for another. 11.H.4 must remember that its two spare connections serve the relay, the health report and this call.
- **Code:** a port in `outbox/application`, its SQL in `outbox/infrastructure`, a use case `ScheduleDueLookups` in `modules/worker-operations`, and the timer in a small file beside `worker-health.ts`. Both timers share one helper.

**The D2 timer stays the primary path (WO-0).** If it has just claimed the rows, they are not due and no event is inserted. If the event comes first, the timer finds nothing.

---

## 5. The command `job-schedules` for the D2 host

`npm run job-schedules -- --topic <topic> [--tenant <slug>]`, built form `dist/cli/job-schedules.js`.

- **One topic per run, and it must be named.** Without `--topic`, with an unknown one, or with `carrier.lookups_due`, the command prints its usage and exits 2 before it opens a connection. Each topic therefore has its own timer and its own switch.
- **Shops:** every tenant with `status = 'active'` and `kind = 'shop'`. A suspended shop gets no new event. One inserted before the suspension still runs, because no handler checks the status. After a reactivation the topic runs once (3.3).
- **`--tenant`** limits the run to one shop, for a first trial. An unknown, suspended or platform slug is refused.
- **Connection:** `DATABASE_ADMIN_URL` only. The command does not start the application, so it needs no key and no Redis.
- **SQL:** the statement of 2.2 with the shops instead of `due`, and the topic's interval, origin and limit as parameters. They are constants in one TypeScript table. Two runs at once are safe for the same reason as in 2.3. The command sets its own limits: 10 seconds for a lock and 60 for the statement.
- **Output:** one JSON line with counts only: `{"topic", "shops", "inserted"}`. No shop id, name or slug. It does not say why a shop got no event: under two runs at once such a count would be wrong, because the statement sees an older state than the one the rule was checked on.
- **Exit code:** 0 when the statement ran, also with 0 events; 1 for a refusal or an error, printed as fixed words or as class and code; 2 for wrong usage.
- **It inserts events and does not run them.** A worker must be running. Without one, each shop gets one more event per time limit.

**Timers (text for the runbook, nothing is installed):**

| Topic | Timer | Note |
|---|---|---|
| `tracking.poll` | at :05 and :35 | A few minutes after the slot, so a small clock difference cannot skip one |
| `followup.tick` | at :03, :18, :33 and :48 | |
| `audit.anchor` | at :10 | Useless until a real write-once store exists (§1) |
| `privacy.retention` | 02:15 Vietnam time | No catch-up at boot, because that could run at midday |

The command does not check the time of day. Someone who runs `privacy.retention` by hand at noon starts it at noon.

---

## 6. Health report
**I propose no change to `worker.health`** (D-7).
- **Lookups are covered already:** `lookupsLate` shows UNKNOWN rows that no path served in time, which is what matters.
- **A count of overdue schedules would mislead.** The database does not know which topics are on, so a topic that was switched off would look overdue for good.
- **Scheduled events are ordinary events.** They already appear in `deadEvents`, `stuckEvents`, `reclaimedEvents` and `oldestWaitingSeconds`.
- **What stays invisible:** a timer of the D2 host that has stopped. It shows only as missing lines in that host's log. This belongs to the alerts, which no step builds yet (ADR WO-1, "Limit").

---

## 7. Growth of `outbox_events`

| Source | Rows |
|---|---|
| The four topics of the D2 host | 169 per shop and day, about 62,000 a year |
| Lookups | Only while a due UNKNOWN row exists. One row has 5 lookups in its first hour and then one an hour, so about 28 events in its first day; rows of one shop that are due together share an event |
| Lookups, upper limit | One per slot: 2,880 per shop and day |

**Until a clean-up rule exists:**
- **Nothing grows from this step alone,** because everything is off.
- **The frequent queries stay fast by design:** the relay, the health report and the list of dead events use partial indexes that leave `done` rows out; dead ones stay in. This is read from the indexes, not measured. Storage, backups and any query without such an index do grow.
- **Proposed limit (D-8):** the four topics are not switched on for more than ten shops before the clean-up exists. Ten shops add about 1,700 rows a day. The number is a judgement, not a measurement.
- **Redis grows with dead events.** Failed jobs and their dead-letter copies are never removed there. A topic whose handler always fails leaves two entries per dead event, and lookups could add over a thousand such events per shop and day (§12).
- **Other tables grow too:** each retention run writes one audit record and four rows in `data_retention_records` per shop, even when it changed nothing.

**What the clean-up needs** (a separate follow-up, not designed here):
1. a decision on how long finished events are kept, and for `dead` ones whether they are deleted at all, because a deleted event cannot be replayed;
2. the same for the failed jobs and dead-letter copies in Redis;
3. a role that may delete, because `lsc_app` has no `DELETE`, and deletion in small batches;
4. an index for finding old finished rows;
5. a check of the references: `job_schedules.last_event_id` becomes empty by its foreign key, while `notifications.source_event_id` and the `_trace` key in the audit log hold ids without one.

---

## 8. Decisions

### For the coordinating session

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D-1 | Pull requests | (a) one; (b) migration and worker, then the command | **(a)**. The parts share the table and the rules, and the ADR asks for one PR per step |
| D-2 | How two runs are kept apart | (a) the unique schedule row (2.3); (b) an advisory lock | **(a)**. The unique row is needed anyway and is enough alone. A lock would be a second mechanism with the same weakness (2.3) |
| D-3 | How the previous event is found | (a) `last_event_id` with a foreign key; (b) a search in `outbox_events` with a new index | **(a)**. (b) adds an index to the busiest table |
| D-4 | Where the lookup interval lives | (a) in the function, and a test compares it with `LOOKUP_JOB_INTERVAL_MS`; (b) an argument | **(a)**. The interval is a founder decision, and the caller then cannot change it for all shops at once. A change needs a migration |
| D-5 | How often the worker calls | (a) every 10 s; (b) every 30 s | **(a)**. See §4 |
| D-6 | Lookups of suspended shops | (a) include them; (b) active shops only | **(a)**. The ADR limits this topic only by the due row, the D2 command includes them, and their parcels may exist at the carrier |
| D-7 | Schedules in the health report | (a) nothing new; (b) a count of overdue rows | **(a)**. See §6 |
| D-8 | Limit until the clean-up exists | (a) ten shops, written in the runbook; (b) no number | **(a)**, or a number you prefer |
| D-9 | `--tenant` on the command | (a) add it; (b) all shops only | **(a)**. It only narrows, and a first retention run on one shop is safer |
| D-10 | CI smoke check that the built command loads and refuses | (a) one line in `ci.yml`; (b) none | **(a)**. `carrier-lookups` has the same line |
| D-11 | Audit record for the scheduling itself. `CLAUDE.md` asks one of every mutating use case | (a) none; (b) one per event; (c) one per run | **(a)**, as a named exception. The handlers audit what they do; the event keeps time and trace. One statement serves all shops, so (b) would take the audit lock of many shops in one transaction and join the known lock cycles (ADR-016 §6). It would also add up to thousands of rows per shop and day to a log that nothing can shorten; (c) has no shop to belong to |

### For the founder
**FQ-1, privacy.** The ADR gives the four topics to "every active shop". A suspended shop then gets no retention run, so its customers' texts stay beyond the period in its policy. Today nothing suspends a shop, so this affects nobody yet. Question: is that acceptable, or should retention also run for suspended shops? The second answer changes the ADR's text. I build what the ADR says; the question can wait until a way to suspend shops exists, but not longer.

**Nothing in this plan needs a change of the accepted text.** These readings are close enough to name:
- **"Every active shop"** leaves out the platform tenant, whose kind is `platform`. Its audit log is then not anchored by the schedule. `audit:anchor` by hand still covers it, because that command takes every tenant.
- **"Intervals stay code constants"**: for lookups the constant is in the migration as well (D-4).
- **"A slot is skipped"**: I keep the slot due instead of moving it to the next one. For retention, a slot blocked at night is used by the next night's timer.
- **The extra column** `last_event_id` goes beyond "the next due time". The skip rule needs it.
- **"After downtime each topic runs once"** is true for the inserting part only (3.3), because the ADR also limits how long an open event may block.

**Switching on** is not part of this step. Each topic needs its own go-ahead, as §4 of the ADR says.

---

## 9. Tests
Tests are written first and seen failing. **All rows marked "database" need PostgreSQL and run in the main checkout and on CI. No row needs Redis:** a scheduled event uses the same relay and queues as every other, which the QUE and WRK rows of 11.H.1 and 11.H.2 cover. The database rows use a database of their own, because the function reads all shops.

Time is never waited for. The tests move `next_due_at` and the lookup times with the admin connection. In the rows with two calls, the test asks PostgreSQL every 10 ms whether the second is blocked and then commits at once, well inside the function's five seconds.

| ID | Where | What is checked | How it is forced |
|---|---|---|---|
| WRK-14 | database | Two calls, one due slot: one event per shop and topic, both when they overlap and when the second comes later in the same slot and the first event is already `done`, or `dead`. After downtime: one event, and the next slot is in the future | Overlap: the first call stays uncommitted until the second is blocked. Later: `next_due_at` is set to a fixed time ahead, so the clock cannot cross a slot. Only this half fails if the `next_due_at` condition is missing. Downtime: the event is `done` and `next_due_at` is ten slots back |
| WRK-14b | database | At a slot boundary, an event the second call cannot see counts as open | An uncommitted transaction writes a new event and a schedule row whose `next_due_at` is already past; the call blocks on it, then the test commits |
| WRK-15 | database | An event only for shops with a due row; none for a future lookup time, a running lookup lease or another status; a suspended shop is included; with the setting off nothing is called | One shop per case, rows copied as in WRK-22. Off: the decision "setting to timer" moves out of `main()` into a function of its own, which the test calls with a counting stub |
| WRK-16 | database | An open previous event blocks its shop until the limit, not longer, and no other shop; `done` and `dead` do not block | The event is set to each status; `next_due_at` is moved to a few seconds before and after the limit. The same cases run against the function and against the command's statement |
| WRK-17 | database | The function returns a number and creates lookup events only, each with its own `trace_id`; PUBLIC cannot run it; `lsc_app` can read only its own shop's rows and write none | Privileges read from the catalog, and each write tried as `lsc_app` (`42501`) |
| WRK-18 | database | With no relay running, the `carrier-lookups` loop resolves an UNKNOWN row. With both paths at once, the carrier gets one lookup per due row | Simulator with a lost answer; the test wraps the adapter so that a lookup waits for a signal. Order 1: the command holds the row, and the function inserts no event. Order 2: the event is inserted first, then handler and command run together and one of them holds the row. `sim.calls` shows one lookup each time. The command's loop is called, not its process; the start-up is covered by the CI smoke check |
| WRK-23 | database | The function fails on every call: the relay still delivers `carrier.submit_item`, and each failed call writes one clean line | `EXECUTE` is revoked from `lsc_app` in the test's own database |
| WRK-26 | database | One event per active shop and topic; none for a suspended shop or the platform tenant; two runs at once, or one after the other in a slot, add nothing; `--tenant` reaches one shop, and an unknown, suspended or platform slug is refused; exit codes 0 and 1 | As WRK-14, for all four topics. The command's body is a function that takes arguments and connection and returns the exit code |
| WRK-31 | no database | The setting is off by default and refuses other values; the timer skips a call while one runs, reports a stuck one, survives an error and stops cleanly | Fake timers and a stub |
| WRK-32 | no database | The command refuses a missing, unknown or lookup topic with exit 2 and never connects; its output has only the listed fields | Argument parser and output function called directly |
| WRK-33 | database | The function's slot is `LOOKUP_JOB_INTERVAL_MS` long; the grid of each topic gives the expected next slot, retention at 02:00 Vietnam time; each limit is five intervals, for lookups at least ten minutes | The expected slot is computed from the event's `created_at`, which the same transaction wrote. Limits as in WRK-16 |

WRK-31 to 33 are new numbers; the highest in use is WRK-30. **Also changed:** the tests that list every migration or function (`migration-plan`, `migration-0042`, `function-privileges`, `verify-migrations.ts`), and a new `migration-0061.test.ts` with the file's hash and the statements of the older code after the migration, as for `0059`. `QUE-04` and the unused helper `upsertSchedule` stay, because the ADR keeps that test.

**Deliberate faults worth trying in the review,** in the function and in the command: remove the `next_due_at` condition; ask for an open event instead of a finished one; remove the time limit; drop the lease condition; drop the shop status; remove the `catch` around the call.

---

## 10. Files expected to change
- **New:** migration `0061`; a port and its SQL in the outbox module; the use case in `worker-operations`; the timer file; `cli/job-schedules.ts`, with its statement and the table of intervals in `worker-operations/infrastructure`; the tests above.
- **Changed:** `worker.ts`, `config.ts`, `worker-health.ts` (shared timer), the module files, both `package.json`, `ci.yml` (D-10), and the example environment file, because the test DOC-01 asks for every setting there.
- **Documents:** `DEPLOYMENT_AND_OPERATIONS` §4, §8 and the D2 checklist, `EVENT_CATALOG` §6.1, `AUTOMATION_WORKFLOWS` §4 and §5, `INTEGRATION_SPECIFICATION`, `SYSTEM_ARCHITECTURE` §7, `DATABASE_DESIGN`, `SECURITY_AND_PRIVACY`, `TEST_STRATEGY`, `PROJECT_STATUS` and a Task Record. `HANDOFF.md` and `infra/` are not touched.

---

## 11. Rollout and rollback
Nothing is deployed by this step.

**Rollout, for the runbook:** run the migration, then deploy the code. An older worker does not notice the table and already handles all five topics. Then one topic at a time, each with its own go-ahead: `carrier.lookups_due` first, with the D2 timer already running, watched for a day.

**Rollback**
1. Set `CARRIER_LOOKUP_SCHEDULE` to `off` and restart the workers; stop the topic's timer on the D2 host. The D2 lookup timer keeps running.
2. Events already inserted still run. To see them: `SELECT topic, status, count(*) FROM outbox_events WHERE topic IN (<the five>) AND status IN ('pending', 'processing') GROUP BY 1, 2`, with the admin connection; row-level security hides every row from the application role.
3. Revert the code. The table and the function stay, unused.
4. What `privacy.retention` erased cannot be restored.

---

## 12. Risks

| Risk | Mitigation |
|---|---|
| A topic is switched on by mistake, erases text or writes to buyers (WR-6) | The setting is off, the command needs a topic, no timer is delivered |
| The schedule fails silently | An error line per failed call; `lookupsLate`; the D2 timer as the other path. A stopped D2 timer stays invisible (§6) |
| A handler that always fails adds a dead event per slot, because `dead` does not block | Visible as `deadEvents` and `job.dead` lines; the reaction is to switch the topic off. `RunDueLookups` handles a failing row itself, so this needs a wider fault, such as the database |
| All shops become due at once and delay other events | At most one event per shop and topic; the timers start at different minutes. The relay still takes the oldest first (ADR WO-3), which 11.H.4 does not change |
| A long call of the function holds its rows | Limits for locks and statements (2.2, 4, 5); nobody else locks these rows |
| The outbox grows | §7 |
| `ON CONFLICT … WHERE` with a subquery, or the foreign key inside one statement, behaves differently than I read it | Settled on 2026-12-23: the coordinating session ran the statement of 2.2 on PostgreSQL 16.16, with a small table as the source of due shops. Eight cases passed, among them two calls at once, the slot boundary and a deleted event. With 200,000 finished events the previous event was read by its primary key, without a scan |

---

## 13. Follow-ups, not in this step
1. The clean-up rule for `outbox_events` (§7).
2. FQ-1, before shops can be suspended.
3. Timers and their log on the D2 host for staging (`infra/staging/jobs_host.tf`), with the go-ahead for the first topic.
4. An alert for a timer that has stopped.
