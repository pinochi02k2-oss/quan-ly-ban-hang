# ADR-022 — Worker: job logs, trace id, queue routing, schedules, dead-letter replay (11.H)

**Status:** Accepted · 2026-12-22 by the founder ("Duyệt cả hai", relayed by the coordinating session) · proposed 2026-12-22. **Accepted means the design is fixed; nothing here is built**, and each step of §4 needs its own plan before its code. The acceptance grants no deploy, installs no scheduler and does not turn on R-13.

- **Source:** `docs/phase-12/ADR_11H_WORKER_PROPOSAL.md`, accepted as committed at `e207213`. Sections 1 to 6 are copied unchanged; section 7 records the founder's answers.
- **Effect on accepted ADRs (their text is not edited):**
  - it replaces ADR-008 decision 4, "BullMQ repeatable jobs handle … schedules";
  - it narrows ADR-008 decision 3: the queues per concern and the audited replay stay, the dead-letter queue becomes a copy for inspection, and the dashboard that decision 3 asks for is **not** built in this phase.
- **Names:** the parts are WO-0 … WO-5, because ADR-016 already has founder decisions W-1 … W-4.
- **Not affected:** the R-13 switch stays off, and no carrier rule of ADR-016 changes.

Names, numbers and test IDs may still be fixed differently by the step plans. Code was read at `ae1ba6d`. **No test was run, and no fault below was reproduced**; each comes from reading the code. BullMQ behaviour was read in the installed version 6.7.6.

---

## 1. Context: what the worker does today

One process runs the outbox relay and the job handlers. The relay claims rows from `outbox_events` and publishes each one to BullMQ (Redis), and a handler then runs the matching use case. Without `REDIS_URL` the handlers run inside the relay ("inline mode", development only; `worker.ts:189–190`).

| # | Finding | Code |
|---|---|---|
| F-1 | **No job is logged.** The worker logs its start and relay errors only. A relay error is logged as the whole error object | `worker.ts:187`, `:190`, `:199` |
| F-2 | **No link between a request, its events and their audit rows.** Neither the outbox table nor the audit input has a trace field, and the queued job carries only event id, shop, topic and payload | `0001_foundation.sql:113–143`; `pg-outbox.ts:12`; `audit-log.port.ts:3–11`; `bullmq.ts:31–36` |
| F-3 | **Every topic goes to the queue `events`**, five jobs at a time. Ten queues exist and a worker listens on each, but no route is configured | `bullmq.ts:8`, `:27–29`, `:108`; `worker.ts:184–186` |
| F-4 | **Each job holds two database connections.** The worker opens a transaction around the handler; every handler in `worker.ts` ignores it, and the use case opens its own. The pool has 10 connections and no wait limit | `bullmq.ts:105`; `outbox-relay.ts:66`; `worker.ts:51–169`; `db.ts:24` |
| F-5 | **Nothing is scheduled.** Five topics have a handler but no producer: `carrier.lookups_due`, `tracking.poll`, `followup.tick`, `privacy.retention`, `audit.anchor` | `worker.ts:133–167`; `DEPLOYMENT_AND_OPERATIONS.md` §8 |
| F-6 | **The existing schedule helper does not fit the worker.** `upsertSchedule` sends whatever data it is given, but the worker rejects a job without an event id, and there would be no outbox row to complete. The QUE-04 test uses a plain BullMQ worker, so it does not show this | `bullmq.ts:101`, `:130–132`; `queue.test.ts:154–170` |
| F-7 | **Replay depends on Redis.** It reads the dead job from a Redis queue. If Redis is lost, or the process stops between marking the row dead and copying the job, the event is dead in PostgreSQL and cannot be replayed. In inline mode there is no copy and the command refuses to run | `dead-letters.ts:21–22`; `bullmq.ts:116–124`; `queue-replay.ts:29` |
| F-8 | **Replay is audited last, in a separate transaction.** If the audit write fails, the job is already queued. The result of reopening the row is ignored, and `--actor` is any UUID, never checked | `dead-letters.ts:25–36`; `outbox-store.ts:36–38`; `queue-replay.ts:11` |
| F-9 | **A job that crashes its worker twice gets stuck.** BullMQ then fails it at once, before its fifth attempt. Our listener treats any failure before the fifth attempt as "will retry" and does nothing. The row stays `processing`; the relay publishes it again every 10 minutes under the same id, which BullMQ ignores because the failed job still exists | `bullmq.ts:50`, `:55`, `:110–113`; `outbox-relay.ts:25`; BullMQ `worker.js:43`, `:587–591` |
| F-10 | **Error text is stored raw** in `outbox_events.last_error`, in the Redis dead-letter copy, and by BullMQ itself on the failed job. Whether any library puts personal data in a message was **not verified** | `bullmq.ts:117`, `:120`; BullMQ `job.js:474–488` |

**A correction to the plan.** `PHASE_12_PLAN_PROPOSAL.md` §1 says `worker.ts` "schedules several jobs per shop". It only has their handlers (F-5).

### How UNKNOWN carrier rows are resolved today
An UNKNOWN row is resolved by a lookup, never by a resend (ADR-016). Three things can start one:
1. **The jobs host (founder decision D2):** a timer runs `carrier-lookups.js` every 30 seconds. It calls the use case directly and uses neither Redis nor a queue. For staging it is written but off by default (`infra/staging/jobs_host.tf:79–102`; `STAGING_RUNBOOK.md` §7).
2. **The same command by hand.** (A redelivered or replayed `carrier.submit_item` of the same item also looks up first. "Retry failed" does not pick UNKNOWN rows up, `dispatch.ts:12–14`; the sentence in `DEPLOYMENT_AND_OPERATIONS.md` §8.1 that a new dispatch does is out of date.)
3. **The topic `carrier.lookups_due`**, which nothing produces (F-5).

**No timer is installed in production, and nothing in this ADR installs one.** Until someone does, only a person starts lookups.

Two overlapping runs are safe: rows are claimed with `SKIP LOCKED`, a two-minute lease and a claim token (`pg-carrier-result.repository.ts:211–225`; `submit-approved-item.ts:284`).

---

## 2. Decision

### WO-0. The safety rule: lookups never depend on one path
This rule comes before the other five and limits them.
1. **The D2 timer stays the primary path** wherever the product runs, outside Redis and the queues. No step of 11.H removes, replaces or reroutes it.
2. The scheduled topic (WO-4) is a second, independent path. Turning it off returns to today's behaviour.
3. **Every queue worker keeps the full handler table**, as today. A topic sent to the wrong queue is then still handled; it only shares the wrong queue's capacity.
4. **A health report** (WO-1) shows unresolved carrier rows, whatever path should have served them. The worker and the `carrier-lookups` command both print it, so one of them being down does not hide it.
5. No change here touches the carrier use cases. A lookup still never sends.

### WO-1. Structured job logs without personal data
**Decision.** One JSON line for each attempt that ends, from a fixed list of fields:

| Field | Content |
|---|---|
| `event` | `job.completed`, `job.retry`, `job.dead`, `job.stalled` |
| `topic`, `queue`, `jobId`, `eventId`, `traceId`, `tenantId` | identifiers only; `traceId` is added in 11.H.2 |
| `attempt`, `maxAttempts`, `durationMs`, `waitMs` | numbers |
| `errorClass`, `errorCode` | the error's class name, and an application code or SQLSTATE; anything else is logged as `UNCLASSIFIED` |

- **Added on 2026-12-22 (§7, row 9):** `errorCode` may also be one of exactly these five connection codes: `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`, `EPIPE`.
- **Never logged:** the payload, the error message, the stack, the database `detail`, waybills, names, phones, addresses. Someone investigating uses `eventId` to read the row under the shop's access rules.
- The relay error line (F-1) follows the same rule.
- **Stored error text (F-10).** Before an error is stored in PostgreSQL, phone numbers, e-mail addresses and long digit runs are masked with the existing rules of `maskPii` (moved to shared code, because the AI module may not be imported). Redis gets the class and code only.
  - BullMQ itself stores the message and stack of every failed attempt. The worker therefore passes it a clean error that holds only class and code.
  - Masking cannot recognise a name or a street. That limit is accepted for `last_error`, which stays under row-level security.
- **The lookup command** (`carrier-lookups.ts`) prints raw error messages today. It follows the same rule.
- **Health report** `worker.health`, once a minute from the worker and once per run from the `carrier-lookups` command. It holds counts only, with no shop id:
  - dead events; rows stuck in `processing` past their lease; age of the oldest waiting event;
  - UNKNOWN rows whose lookup is more than five minutes late, **including rows with no lookup time yet**;
  - UNKNOWN rows uncertain for more than one hour, and for more than 25 hours. This is needed because a lookup that throws, or whose account or adapter cannot be used, moves its row one hour ahead (`lookups.ts:54`). A row that fails this way every time never looks late;
  - REQUESTING rows whose lease has expired, which no scheduled job picks up.
  - **Limit:** no alert exists yet. If both the worker and the D2 host are down, nothing reports it.
- **F-9 is fixed in two parts:**
  - in 11.H.1, the listener marks the event dead when BullMQ has finally failed the job, whatever its attempt count;
  - in 11.H.2, together with the new replay, the relay does the same when it publishes an event again and finds that the job **of the current replay number** has finally failed. This covers a process that stopped before the listener finished.
  - **Why the second part must wait:** today's replay runs under a different job id while the old failed job stays in the queue (`dead-letters.ts`). A relay that looked at the old job would mark an event dead while its replay is still running. Until 11.H.2, an event whose process stopped at that moment stays stuck, as today.

**Alternatives.** Logging the error message with redaction: rejected, because the redaction list works on field names, not on text inside a message (`logging.ts:12–27`). OpenTelemetry only: rejected as the sole answer, because its export has never been verified (`tracing.ts:8–12`).

### WO-2. A trace id from request to outbox to audit
**Decision.** One server-made UUID follows a piece of work.
- **Origin:** a new UUID per HTTP request, or per scheduled event. An event without one, such as a row from before the change, uses its own event id.
- **Transport:** it is held per request or job and set as a transaction-local database setting beside `app.tenant_id` (`db.ts:48`). Use cases do not change.
- **Outbox:** a new nullable column `outbox_events.trace_id`, filled from that setting (an empty setting counts as none). The queued job carries it as an optional field, which an older worker ignores.
- **Audit:** the audit writer adds `_trace: {id, eventId}` inside `data`. It is therefore covered by the hash chain, and neither the hash function nor the audit table changes.
- **Never the `X-Request-Id` header.** A client may choose that value, and its pattern accepts a phone number (`bootstrap.ts:9`, `:24–25`). It must not reach the audit log, where nothing can be erased. The request log line shows both ids, so they can be matched.
- **Limit:** audit rows written by the database itself, such as system role changes (`0054`), carry no trace.

**Alternatives.**
- A `trace_id` column on `audit_logs`: easier to index, but outside the hash, so it could be altered unnoticed; adding it to the hash would change the verification of every existing chain.
- Trace in the outbox payload, with no column: no migration, but it mixes transport data into every event's business payload.

**Cost to expect.** Some tests compare audit `data` exactly and will need the new key. A text search finds roughly 25 places; the step plan makes the exact list.

### WO-3. Queue routing
**Decision, in this order:**
1. **One connection per job (fixes F-4, required first).** The worker and the inline mode stop opening a transaction around the handler, and the handler contract changes with them (`outbox-dispatcher.port.ts:11–12`). A handler that needs one opens it for the event's shop, as every use case already does.
   - **Why it must come first:** today at most five jobs run, so five outer and five inner transactions just fit the pool of 10. If routing let ten jobs run at once, their outer transactions could take every connection and each would wait for a second one, without end. The whole worker would stop, scheduled lookups included. Only the D2 timer, a separate process, would continue.
2. **A complete route table.** Every topic has an explicit route. The worker refuses to start if a handler has no route, or if a route names an unknown queue. There is no silent default.
3. **A connection budget.** Jobs that can run at once on the routed queues, plus two spare connections, must fit the pool; otherwise the worker refuses to start. The pool size becomes a setting: the API keeps 10, and the worker gets 14 with the values below.

| Queue | Topics | At once |
|---|---|---|
| `events` | everything not listed below, including webhooks, orders, payments, approvals and notifications | 5 (as today) |
| `carrier-submit` | `carrier.submit_item` | 2 |
| `reconciliation` | `carrier.lookups_due` **only** | 1 |
| `excel` | `export.version_generated` | 1 |
| `tracking` | `tracking.poll` | 1 |
| `followup` | `followup.tick` | 1 |
| `retention` | `privacy.retention`, `audit.anchor` | 1 |

- `consolidation`, `ai` and `notifications` keep their workers but get no topic yet, so they are outside the budget. Jobs left there after a route change only wait for a connection; they cannot block. Each can be added later by a change of the table.
- **These numbers are starting values, not measurements.** LOAD-01 calls the use case directly and does not run through BullMQ (`nfr.load.ts:113`), so it does not test them.
- **Order between topics** is not guaranteed today either, because five jobs run at once. Routing adds no promise.
- **What routing does not solve:** the relay takes waiting events oldest first, 20 at a time (`0006:76`; `outbox-relay.ts:25`). A long backlog of webhooks still delays a lookup event before it reaches its queue. The D2 timer is not affected.
- **Not decided here:** a limit per carrier account. The numbers above are per worker process, for all shops together.

**Alternatives.** Keep one queue with more slots: simple, but a burst of webhooks still delays lookups and submissions. Separate worker processes per queue: better isolation, but it breaks WO-0 point 3 and adds hosting cost; it can follow when load requires it.

### WO-4. Schedules through the outbox
**Decision.** A scheduled job is an event inserted into the outbox when it is due. It then travels like any other event: logged, retried, dead-lettered and traced. **Who inserts it differs, to keep founder decision D2:**

| Topics | Who inserts the event | Shops |
|---|---|---|
| `carrier.lookups_due` | the worker, through a database function limited to this topic | only shops with a due UNKNOWN row |
| `tracking.poll`, `followup.tick`, `privacy.retention`, `audit.anchor` | a new command on the D2 host (`job-schedules`), writing directly with the admin connection it already holds; no database function is added for it | every active shop |

- **State:** a new tenant table `job_schedules` holds the next due time per shop and topic, so two runs never insert the same slot twice. The application can read it but not write it.
- **Intervals** stay code constants: lookups 30 s (founder decision 11.B.8b Q3), tracking 30 min, follow-up 15 min, anchoring hourly, retention daily and off-peak.
- **No pile-up and no blocking.** A slot is skipped while the previous event of that shop and topic is still waiting or running, but **only for a limited time** (proposed: five intervals, at least ten minutes). Without that limit, one stuck event (F-9) would stop the shop's lookups for good.
- **After downtime** each topic runs once, not once per missed slot.
- **The worker runs the lookup schedule apart from the relay.** An error in it is logged and never stops the relay, which also carries `carrier.submit_item`.
- **Off by default.** Lookups have one worker setting; if two workers differ, the schedule runs as long as one has it on. The other four have one timer each on the D2 host. Turning a topic on in a real environment is a separate go-ahead, above all for `privacy.retention`, which erases text for good, and `followup.tick`, which starts follow-ups.

**Why the split.** On 2026-12-18 (D2) the founder rejected a database function that lists every shop for the application role.

| Option | Content | Assessment |
|---|---|---|
| S1 | One function, called by the worker, inserts events for **every** shop | No superuser password needed for these jobs. **But it undoes D2 in effect:** the application role can claim events of all shops (`outbox_claim`), each shows its shop id, and with an id it can enter that shop's context (`db.ts:46–51`) and read its name and data |
| S2 | The D2 host inserts all five | Keeps D2. But both lookup paths then depend on one host |
| **S3 (proposed)** | The split above | Keeps D2 and gives lookups two independent paths. The function returns only a number. **Remaining exposure:** a misused application role could call it and then claim the new events, and so learn which shops have a due UNKNOWN row now. Those shops have sent orders to a carrier through the outbox, so the role has handled their ids before, but may no longer hold them. The worker's on/off setting does not limit who can call the function |
| S4 | BullMQ job schedulers (ADR-008 decision 4) | The schedule lives in Redis and is lost with it, a shop list is still needed, and today's helper does not fit the worker (F-6) |

**Growth.** The four schedules of the D2 host add 169 rows per shop per day (48 + 96 + 24 + 1), about 62,000 a year. No code deletes finished outbox rows today. A clean-up rule is a separate follow-up, needed before these schedules run for many shops.

### WO-5. Dead-letter replay from PostgreSQL, with audit
**Decision.** Replay starts from the dead row in PostgreSQL, not from the Redis copy.
- **One transaction** checks that the row is dead and belongs to the given shop, sets it back to waiting, clears its attempt count (otherwise the relay could mark it dead again after one try), raises a new `replay_count`, and writes the audit record `queue.dead_letter_replayed`. If the audit fails, nothing is replayed. A second replay of the same event is refused, because the row is no longer dead.
- **The relay then publishes it** under a job id that includes the replay number (`<event id>-r<number>`; no colon, because BullMQ restricts ids that contain one), so the old failed job does not block it. The same path works with and without Redis; this is how the plan's "inline dead-letter replay" is read here, because the audit text it comes from is not in the repository.
- **Command line only**, in this phase: `queue:replay -- --tenant <id> --event <id> --actor <id> --reason "…"`, plus a read-only list of a shop's dead events (id, topic, time, error class and code). No API route and no screen.
- **The actor needs a right, not only membership.**
  - A fixed table, built with the replay, names one permission per topic, and the actor must hold it in that shop. For `carrier.submit_item` it is `shipments.dispatch`, the permission a dispatch needs today (`dispatch.ts:60`). The step plan lists the others.
  - An operator needs an active assignment and the shop's authorization for that permission, as ADR-005 requires for every action. There is no general operator right to replay.
  - **Limit:** `--actor` is typed by whoever runs the command, so it is a statement, not a login. The real control is who has access to the host.
- **The Redis dead-letter queue** remains as a copy for inspection. Nothing depends on it.
- **Carrier safety:** replaying `carrier.submit_item` goes through the same submission rules as any retry (ADR-016 R-12: look up first, never resend blindly). WRK-19 must prove it.

**Alternatives.** Keep the Redis replay and only reorder the audit: smaller, but F-7 remains. An API route: it would prove who the actor is, but it needs a screen and a safe view of errors; it can follow later.

---

## 3. Risks

| # | Risk | Mitigation |
|---|---|---|
| WR-1 | **A routing or schedule mistake stops UNKNOWN rows from being resolved** | WO-0: the D2 timer outside the queues, full handler tables, start-up checks, the health report, the schedule kept apart from the relay; WRK-11, 12, 16, 18, 22 and 23 |
| WR-2 | The worker runs out of connections and stops (F-4) | WO-3 points 1 and 3 before any route; WRK-09 and WRK-10. The review of this draft searched the handlers' use cases for a transaction opened inside another and found none; the step plan traces them fully |
| WR-3 | More jobs at once make the known lock cycles likelier (ADR-016 §6: DL-1, DL-2, CONS-1, REC-1; open, not reproduced) | `events` stays at 5; retries as today; `40P01` becomes visible as an `errorCode` |
| WR-4 | A route change while events are in flight can run one event twice, because job ids are unique only within a queue | Handlers must already tolerate repeats (at-least-once). Change routes when the queue is empty; WRK-13 covers a doubled submission |
| WR-5 | Personal data reaches a log, Redis or the audit log | Fixed field list, codes only in Redis, server-made trace ids; WRK-02, 03 and 06 |
| WR-6 | A schedule turned on by mistake erases text or contacts buyers | Off by default, one switch per topic, separate go-ahead |
| WR-7 | The new database functions widen what the application role can do | Allow-list of topics, counts only as results, `EXECUTE` revoked from PUBLIC, the privilege test extended. No function returns a shop id or creates rows for every shop; the lookup function creates rows only for shops with a due UNKNOWN row, and the health function only counts |

---

## 4. Rollout, rollback and migrations

One PR per step, each with its own plan, Task Record, review and green CI:

| Step | Content | Migration | Rollback |
|---|---|---|---|
| 11.H.1 | WO-1 job logs, masking, F-9 in the listener; WO-3 point 1 (one connection per job) | none | revert the code |
| 11.H.2 | WO-2 trace id; WO-5 replay; F-9 at re-publish; the health report | yes: `trace_id` and `replay_count` on `outbox_events`; functions for replay and health counts | revert the code; the unused columns stay. **First finish or check every replayed event:** the older relay publishes it under its old job id, which BullMQ ignores. **Before deploying,** let replays started with the old command finish |
| 11.H.3 | WO-4 schedules, all switched off | yes: `job_schedules` and the insert function for lookups | switch the topic off, or revert. Events already inserted still run, and what `privacy.retention` erased cannot be restored |
| 11.H.4 | WO-3 route table and budget | none | set every route back to `events`, with the queues empty (WR-4). Workers still listen on every queue, so jobs already routed are finished |

- **Routing comes last**, once logs, the health report and the second lookup path exist to show a mistake.
- **Migration numbers:** the next free ones when each step is built. 0056 is used by 11.C on its branch, so 0057 at the earliest. They are additive and run on disposable databases only (Phase 12 Q3).
- **To prove in 11.H.2:** `outbox_claim` returns whole rows of the table (`0006:67`), so the new columns must not break it or an older worker.
- **On a real environment:** the D2 timer runs first and stays on. Then one schedule is switched on at a time, starting with `carrier.lookups_due`, and watched for a day. The D2 host's checklist gains the new command. Each needs its own go-ahead; this ADR deploys nothing.
- **Documents to update with the code:** `DEPLOYMENT_AND_OPERATIONS` §4, §8 and runbook 4, `EVENT_CATALOG` §6, `AUTOMATION_WORKFLOWS`, `INTEGRATION_SPECIFICATION`, `SYSTEM_ARCHITECTURE` §7, `DATABASE_DESIGN`, `SECURITY_AND_PRIVACY`.

---

## 5. New test rows (for TEST_STRATEGY, 📝 planned)

Rows marked **R** need Redis and run on GitHub CI only, like QUE-01…05.

| ID | Step | Expectation |
|---|---|---|
| WRK-01 **R** | 1 | A success, a retry and a final failure each write one line with exactly the allowed fields |
| WRK-02 | 1 | A handler error whose message and database detail contain a phone, an e-mail and an address: none of them appears in any log line |
| WRK-03 **R** | 1 | The same error: `last_error` has the phone and e-mail masked; the Redis job and its dead-letter copy hold only class and code |
| WRK-04 **R** | 1 | A job that BullMQ fails for stalling, before its last attempt, is marked dead and not left `processing` (F-9), and writes `job.stalled` and `job.dead`. Needs the lock and stall times as test settings |
| WRK-05 | 2 | One HTTP request: its audit row, its outbox event, the job's log line and the audit rows of the handler share one trace id; `audit_verify_chain` passes |
| WRK-06 | 2 | A phone number sent as `X-Request-Id` never reaches the audit log or the outbox |
| WRK-07 | 2 | Two jobs running at once never exchange trace ids; an event without one uses its event id |
| WRK-08 | 2 | After the migration, code that reads only the old columns still claims and completes events |
| WRK-09 **R** | 1 | With a pool of 10, ten handlers across several queues wait for each other before they open their transaction; all finish. A copy of today's two-connection wrapper, kept in the test, must time out in the same setup, to prove that the test detects the fault |
| WRK-10 | 4 | The worker refuses to start when the connection budget exceeds the pool |
| WRK-11 | 4 | Every handler has a route to a known queue; a missing or unknown route refuses the start |
| WRK-12 **R** | 4 | `carrier.lookups_due` deliberately sent to a wrong queue is still handled, and the UNKNOWN row is looked up. With `events` full of slow jobs, a lookup on its own queue still runs |
| WRK-13 **R** | 4 | One `carrier.submit_item` event present in two queues at once: exactly one `createOrder` call, and the dispatch and version end in the right state |
| WRK-14 | 3 | Two workers and one due slot: one event per shop and topic. After downtime: one event, not one per missed slot |
| WRK-15 | 3 | A lookup event is created only for shops with a due UNKNOWN row; a switched-off topic creates nothing |
| WRK-16 | 3 | A previous event stuck in `processing` delays the shop's next lookup event only up to the limit, never for good |
| WRK-17 | 3 | The worker's function returns only a count and creates lookup events only; PUBLIC cannot run it; the application role cannot write `job_schedules`; row-level security hides other shops' rows |
| WRK-18 | 3 | With the worker and Redis stopped, the `carrier-lookups` command still resolves an UNKNOWN row. With both paths running, the carrier gets one lookup per due row |
| WRK-19 | 2 | A replayed `carrier.submit_item` after a possibly accepted send looks up first and never creates a second carrier order |
| WRK-20 | 2 | Replay in inline mode, and after Redis lost its data, completes the event (the second part is **R**). An event that died after its last inline attempt gets its full number of attempts again |
| WRK-21 | 2 | A failing audit write leaves the event dead. Refused: a second replay, another shop's event, an unknown or inactive actor, a member without the topic's permission, an operator without assignment or authorization |
| WRK-22 | 2 | The health report counts dead and stuck events, late rows, rows with no lookup time, rows whose lookup fails every time, and expired REQUESTING rows. It contains no shop id, and both the worker and the `carrier-lookups` command print it |
| WRK-23 | 3 | The schedule function fails on every call: the relay still delivers `carrier.submit_item`, and one error line is written without personal data |
| WRK-24 | 1 | A relay error and a failing shop in the `carrier-lookups` command write class and code only |
| WRK-25 | 2 | The list of dead events shows only the given shop's rows, and no error message or payload |
| WRK-26 | 3 | The `job-schedules` command inserts one event per active shop and due topic; running it twice at once inserts no duplicate |
| WRK-27 **R** | 2 | The process stops before the listener finishes: the next publish marks the event dead. A replayed job that is waiting, or runs longer than the lease, is **not** marked dead by the old failed job, and its event completes |

QUE-02 (replay) and QUE-03 (shop context) are rewritten to the new replay and to handlers that open their own transaction. QUE-01, 04 and 05 stay unchanged.

---

## 6. Not in this ADR
- Installing or switching on any scheduler, alert or host.
- A limit per carrier account, separate worker processes, and a screen for dead events.
- Deleting old outbox rows (follow-up, see WO-4).
- Fixes for the open lock findings of ADR-016 §6.

---

## 7. Founder decisions (2026-12-22)

All eight questions were answered as recommended.

| # | Question | Answer |
|---|---|---|
| 1 | Accept ADR-022 | WO-0 to WO-5 are accepted, with the answers below |
| 2 | Two lookup paths (WO-0) | Yes: the D2 timer stays primary, and the queue is only a second path |
| 3 | Who creates the scheduled events (WO-4) | S3: the worker only for lookups, and only for shops with a due row; the D2 host for the other four |
| 4 | Schedules off at first (WO-4) | Yes: all off at first, each switched on by a separate go-ahead |
| 5 | Trace id (WO-2) | Yes: the trace id is stored inside the audit data |
| 6 | Error text (WO-1) | Yes: logs and Redis hold codes only; the database keeps a masked message |
| 7 | Replay (WO-5) | Yes: command line only, with the topic's permission in that shop (operators through ADR-005). The command cannot prove who typed the actor's id |
| 8 | Order of the four steps (§4) | Yes: the order of §4, with routing last |
| 9 | Asked later the same day, for WO-1: "Cho log ghi thêm 5 mã lỗi mất kết nối?" | "Đồng ý": exactly the five codes listed in WO-1; everything else stays `UNCLASSIFIED` |
