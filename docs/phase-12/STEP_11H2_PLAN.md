# Phase 12 — 11.H.2: trace id, replay from PostgreSQL, health report (step plan)

**Status:** approved on 2026-12-22 ("Approve all"): D-1 to D-10 as recommended, D-1 with the two pull requests of FQ-1. 11.H.2a is built and tested (`448ba3b`). 11.H.2b is built on top of it, on `phase-12/11h2b-replay-health`, without waiting for its merge (coordinating session, 2026-12-22; D-1 had it wait). Changed after the approval, on the coordinating session's decision of 2026-12-22: how `oldestWaitingSeconds` is counted (§4.6). Code was read at `a41edf2`, BullMQ at 6.7.6. No test was run and nothing was reproduced for this plan. A read-only review (Sonnet) checked it against the code and the ADR; its findings are worked in, and the corrected text was not reviewed again.

**Governing text:** [ADR-022](../ARCHITECTURE_DECISION_RECORDS/ADR-022-worker-operations.md) (accepted 2026-12-22): WO-2, WO-5, the health report and the second part of F-9 (both in WO-1), §4 row 11.H.2, WR-7, tests WRK-05 to 08, 19 to 22, 25, 27, and QUE-02 rewritten.

**In scope**
1. One trace id from the HTTP request to the outbox, the job, its log lines and the audit log (WO-2).
2. Replay of a dead event from PostgreSQL, audited in the same transaction, with a permission per topic (WO-5).
3. A read-only list of a shop's dead events (WO-5).
4. The relay marks an event dead when its current job has finally failed (F-9, second part).
5. The health report `worker.health` (WO-1).

**Out of scope:** schedules (11.H.3), routing and the connection budget (11.H.4), any alert, an API route or a screen. No change to the carrier use cases (WO-0 point 5). No OpenAPI change, nothing switched on, no deploy.

**Depends on:** PR #137 (11.H.1). This branch is cut from it. If #137 changes, this plan is checked again.

---

## 1. Today's behaviour

| Subject | Fact | Code |
|---|---|---|
| Database context | Every shop transaction sets `app.tenant_id` and `app.user_id`, for that transaction only. No trace id exists | `db.ts:48` |
| Request id | The API accepts the client's `X-Request-Id` when it has 8 to 64 characters of `[A-Za-z0-9._-]`, so a phone number passes. It goes to the request log only | `bootstrap.ts:9`, `:24–26` |
| Outbox writer | One place in the application inserts events. The only other insert in `src` is the drill data | `pg-outbox.ts`; `cli/drill/one06-data.ts` |
| Audit writer | One place in the application. Provisioning, bootstrap, the drill and database functions insert directly | `pg-audit-log.ts`; `provisioning.ts:46`; `bootstrap-tenant-core.ts:92`; `0009`, `0054` |
| Relay | Claims due `pending` rows and `processing` rows past their lease of 600 s, and adds one to `attempts` at each claim | `0006:66–80`; `outbox-relay.ts:27` |
| Job id | The event id. Adding a job whose id already exists does nothing; a failed job is kept for good, a completed one for a day | `bullmq.ts:51–61` |
| Replay | Reads the dead job from Redis, reopens the row as `processing`, adds a job `<id>:replay:<time>`, and audits last in a separate transaction. The actor is never checked | `dead-letters.ts:14–42` |
| Its command | Prints the whole error object. The two queues it opens have no `error` listener, so BullMQ prints raw errors itself | `queue-replay.ts`, last lines; `dead-letters.ts:18–19` |
| Stuck job | If the process stops before the `failed` listener ends, the row stays `processing`. The relay publishes it again every 10 minutes, which does nothing | `bullmq.ts:174–194` |

---

## 2. Two pull requests

I recommend the split you suggested. The code does not argue against it.

| PR | Content | Migration | Tests |
|---|---|---|---|
| **11.H.2a** | Trace id | `0058`: `trace_id` | WRK-05, 06, 07, 08 |
| **11.H.2b** | Replay, list, F-9 part 2, health report | `0059`: `replay_count`, functions, one index | WRK-19, 20, 21, 22, 25, 27; QUE-02; WRK-08 again |

- **Why split:** 2a touches every transaction and writes a new key into the audit log, which can never be removed again. 2b changes the state machine of events. Each is easier to review and to revert alone.
- **Cost:** both change `bullmq.ts`, `outbox-relay.ts`, `outbox-store.ts` and the dispatcher port, and the tests that count migrations change twice. So 2b starts after 2a is merged, not in parallel.
- **0058 is free** on `main` at `9842a54`, where the last file is `0057`. The number is checked again before each PR.

---

## 3. What will be built: 11.H.2a, the trace id

### 3.1 Where the id lives
- **A trace context in shared code**, `{ traceId, eventId }`, held with Node's `AsyncLocalStorage`. It follows the asynchronous calls of one request or job, so use cases do not change.
- **HTTP:** the middleware in `configureApp` makes a new UUID for each request, keeps it on the request object for the log line, and runs the rest of the request inside the context with `eventId: null`. The client's header is never read for it.
- **Jobs:** the BullMQ worker and the inline mode run each handler, and the completion of its row, inside `{ traceId: event.traceId ?? event.id, eventId: event.id }`.
- **Name:** always `traceId`. OpenTelemetry (`tracing.ts`) has its own trace id, which is a different value and is not used here; a code comment says so.

### 3.2 Database
- `Db.inTenantRaw` sets `app.trace_id` and `app.trace_event_id` in the statement that already sets the shop and the user. No extra round trip. With no context both are empty, and empty counts as none.
- **`0058`:** `ALTER TABLE outbox_events ADD COLUMN trace_id uuid`. Nullable, no default, no back-fill.
- `PgOutbox` fills it from the setting. An event created inside a handler therefore inherits the trace of the request that started the chain.

### 3.3 Audit
- `PgAuditLog.record` builds the stored value in its SQL: the caller's data without any `_trace` of its own, plus `_trace: { id, eventId }` when the setting is not empty. `eventId` is `null` for an HTTP request.
- The chain trigger hashes the row after that, so the key is covered by the hash. The hash function and the table do not change.
- **No context, no key:** command-line runs, provisioning and database functions write no `_trace`. This is the "limit" of WO-2.
- `GET /audit-logs` returns `data` as it is, so holders of `audit.read` will see the key. The OpenAPI document does not change, because `data` is an open object. The web page does not show `data`.

### 3.4 Queue and logs
- `jobData` gains an optional `traceId`. An older worker drops unknown keys, so it still handles the job. A malformed value counts as none; it does not fail the job.
- Every job log line gains `traceId`, and so does the `relay.error` line of one event. The value comes from the job's data, because BullMQ's listeners run outside the handler's context.
- The request log line gains `traceId` beside `req.id`, so the two can be matched.

### 3.5 Which tests need the `_trace` key
The ADR expected about 25 places. **Eight comparisons in four files** really change. All eight compare a row that an HTTP request wrote through `PgAuditLog`, and compare it exactly:

| File | Lines |
|---|---|
| `file-b-start.test.ts` | 181 |
| `import-operator-block.test.ts` | 172, 176, 199 |
| `order-hold-resolution.test.ts` | 312 |
| `dedicated-roles.test.ts` | 278, 279, 319–322 |

Each gets `_trace: { id: expect.any(String), eventId: null }` through one shared test helper, so the test still fails on any other extra key.

**Checked and unchanged:**
- **Exact, but the use case is called directly, with no request:** `step-up.test.ts:118`, `resolution-schema.test.ts:108`. They also prove that no trace is invented.
- **Exact, but written outside `PgAuditLog`:** `bootstrap-tenant.test.ts:111`; the comparisons in `system-role-audit.test.ts`.
- **A row compared with itself:** `dedicated-roles.test.ts:323`.
- **Tolerant** (`toMatchObject`, `objectContaining`, or one field only): the rest.

The list was made by a text search plus reading each hit. The CI run is the final proof; a further place it finds is reported, not silently fixed.

Tests of exact log fields also change (`support/worker-logs.ts:50–63`, `worker-logs-unit.test.ts:145`), as do tests that build an event by hand (`queue.test.ts:70–78`, `worker-logs-unit.test.ts`, the files in `test/concurrency` that use `OutboxEvent`).

---

## 4. What will be built: 11.H.2b, replay, F-9 and health

### 4.1 Migration `0059`

| Object | Content |
|---|---|
| `outbox_events.replay_count` | `int NOT NULL DEFAULT 0 CHECK (replay_count >= 0)`. A constant default does not rewrite the table |
| `outbox_replay(p_id uuid)` | Only for a `dead` row **of `app_current_tenant()`**: sets `pending`, `attempts = 0`, due now, no lease, `replay_count + 1`. Returns the new number, or null |
| `outbox_dead(p_id uuid, p_error text, p_replay int)` | As today's function, and only when `replay_count = p_replay`. The two-argument one stays for an older worker |
| `replay_operator_access(p_target uuid)` | Calls the existing `auth_operator_access` for `app_current_user()` with the platform tenant as home (4.3) |
| `worker_health()` | One row of counts (4.6) |
| Index on `outbox_events (tenant_id, created_at) WHERE status = 'dead'` | For the list and the dead count, which would otherwise read the whole table once a minute |

- **Rights:** the four functions are `SECURITY DEFINER` with a pinned `search_path` and `public.`-qualified names, in the style of `0040`. `EXECUTE` is revoked from PUBLIC and granted to `lsc_app`. All four join the allow-list of `function-privileges.test.ts`.
- `lsc_app` still has no `UPDATE` on `outbox_events`. Its table-wide `INSERT` (`0005:44`) covers both new columns, so no column grant is needed.
- `outbox_reopen` stays, unused, because the rollback needs it.

**Why `outbox_claim` and an older worker survive (both migrations):**
- `outbox_claim` returns `SETOF outbox_events` and `RETURNING o.*`, so after `ADD COLUMN` it returns the new columns too. No function is replaced.
- The application selects named columns from it (`outbox-store.ts`, `claim`), so an older worker does not see them.
- An older API inserts named columns, so its rows get no trace and `replay_count = 0`.
- This is reasoning from the SQL. **WRK-08 proves it:** it claims, completes, fails and kills events with the exact statements of today's code, kept as text in the test. It covers a connection that already used `outbox_claim` before the migration ran.

### 4.2 Replay
A new module `modules/worker-operations` holds the use cases `ReplayDeadEvent`, `ListDeadEvents` and `ReadWorkerHealth`. It cannot live in the outbox module: it needs identity and operations, and identity already imports the outbox module.

**Wiring.** Modules may use only each other's application ports, and `OutboxStore` is infrastructure. So the outbox module gets a small port for replay, list and health; the identity module exports the new service of 4.3; and `app.module.ts` imports the new module.

**`ReplayDeadEvent`, one transaction in the given shop, with the actor as `app.user_id`:**
1. Read the event under row-level security. Missing, or another shop's: `EVENT_NOT_FOUND` for both.
2. Resolve the actor's rights in this shop (4.3) and check the topic's permission (4.4).
3. Call `outbox_replay`. Null means the row is not dead, or no longer: `EVENT_NOT_DEAD`. Two replays at once are settled here, because only one can change the row.
4. Write the audit record `queue.dead_letter_replayed` with topic, replay number, previous error class and code, actor kind, assignment id and reason.

If step 4 fails, the transaction rolls back and the event stays dead. The reason goes through `maskPii` first, because nothing can be erased from the audit log.

**Publishing.** One function gives the job id in both modes: the event id, or `<event id>-r<number>` after a replay. The job data gains an optional `replay` number; a job without it counts as 0. The dead-letter copy uses the same id, so a second death is copied too.

**Command:** exactly the form in the ADR: `queue:replay -- --tenant <id> --event <id> --actor <id> --reason "…"`.
- It needs no Redis. The worker publishes the event within about a second.
- It opens no queue any more, so the missing `error` listeners disappear with the code that needed them.
- Refusals print fixed words and their code. Any other error prints class and code only, as `carrier-lookups` does since 11.H.1.
- `dead-letters.ts` and `OutboxStore.reopen` are removed.

**List:** `queue:dead -- --tenant <id>` prints id, topic, time, error class and code, newest first, at most 100, and the total. "Time" is when the event was created: the table does not store when it died, but the `job.dead` log line does.

**Class and code are not stored in PostgreSQL today**, only the masked message. From 2b on, `OutboxStore` puts `[Class:CODE] ` before the masked message in `storedErrorText`, which both of its writing methods (`fail` and `dead`) use. The database functions only store the text they get, so `outbox_fail` does not change. The list reads only that prefix, by a strict pattern; an older row prints `UNKNOWN`. See D-5.

### 4.3 The actor's rights
Today only `AuthenticateRequest` knows how to resolve them. A small service in the identity module's application layer returns the same facts for a user and a shop. The two paths are tried in this order:

| Path | Must hold |
|---|---|
| Member | Active user, active membership, active shop; the permissions of their roles in that shop |
| Operator (ADR-005) | Active user, active platform membership, active operator, an assignment valid now and the shop's authorization valid now; the permissions are role ∩ authorized scopes |

- **The operator check needs the platform tenant's id**, which the command does not get and the application role cannot read. `replay_operator_access` fills it in inside the database. The ADR-005 rule itself stays in one place, `auth_operator_access`, and is not copied.
- That function does not look at the user's own status or two-factor setting, because the HTTP path checks both earlier. `replay_operator_access` returns them too.
- **Two-factor:** see D-6.

### 4.4 Permission per topic
**Rule used:** the permission that a person needs today to cause the same effect through the API. A read permission is never enough, because a replay writes.

| Permission | Topics |
|---|---|
| `orders.manage` | `order.created`, `order.changed`, `order.confirmed`, `order.cancelled`, `ai.review_decided` |
| `payments.record` | `payment.recorded` |
| `payments.verify` | `payment.verified`, `payment.rejected` |
| `payments.reverse` | `payment.refund_recorded` |
| `live.manage` | `webhook.received`, `livestream.ended` |
| `batches.generate` | `consolidation.completed`, `export.version_generated`, `export.files_generated`, `export.version_stale`, `approval.requested` |
| `batches.approve` | `approval.granted`, `approval.rejected`, `approval.invalidated` |
| `shipments.dispatch` | `carrier.submit_item` (fixed by the ADR), `carrier.item_succeeded`, `carrier.item_failed`, `carrier.cod_mismatch`, `carrier.exception_opened`, `carrier.lookups_due`, `shipping.dispatch_completed`, `shipment.status_changed`, `shipment.exception_opened`, `tracking.poll`, `followup.handed_to_staff` |
| `shipments.reconciliation.report_late_success` | `order.hold_opened` |
| `shipments.reconciliation.resolve` | `order.hold_resolved`, `order.late_waybill_kept`, `carrier.absence_declaration_incident` |
| `messaging.send` | `message.sent`, `followup.tick` |
| `members.manage` | `membership.roles_changed` |
| `tenant.settings_manage` | `policy.activated`, `privacy.retention`, `audit.anchor` |

These are all 40 topics of `worker-handlers.ts`. Notes on the less obvious ones:
- **`consolidation.completed`** creates the export batch, so it follows the right to generate batches, not the right to start a consolidation (`live.manage`).
- **`shipments.reconciliation.resolve`** belongs to a dedicated role only (`0042`). A shop where nobody holds that role must grant it before those three topics can be replayed.
- **`followup.tick`** can write to buyers, so it needs the right to send messages, not the right to stop a follow-up.
- **No permission really fits `privacy.retention` and `audit.anchor`:** no person starts them today. I propose `tenant.settings_manage`. It is the permission that erasing a customer needs, and only the owner and the admin hold it. The next scheduled run does the same work, so a replay is rarely needed.
- **Operators** can never hold `tenant.settings_manage`, `members.manage` or the two `shipments.reconciliation` rights above, because a shop cannot delegate them (`0010:28–33`). Those eight topics therefore need someone from the shop.
- **Topics that do nothing** still need an entry: completing the row can fail, so such an event can die too.
- **A topic missing from the table** is refused with `TOPIC_NOT_REPLAYABLE`. A test compares the table with the handler table in both directions, so a new handler without an entry fails CI.

### 4.5 F-9, second part
In `BullmqDispatcher.dispatch`, after the job is added, and only when `attempts > 1` (a first publish cannot meet an old job):
1. Read the state of the job with the **current** id. An old failed job has another id once the event was replayed, so it is never looked at.
2. State `failed`: mark the row dead for this replay number, write the `job.dead` line and the dead-letter copy. The listener and the relay call one shared function.
3. Class and code come from the job's stored `failedReason`, which holds `Class:CODE` since 11.H.1. Any other text gives `Error` and `UNCLASSIFIED`. One small difference follows: for a stalled job the listener sees BullMQ's error object and records `UnrecoverableError`, while the relay has only its text and records `Error`.

- **An error while reading the state is only logged.** If it counted as a failed publish, the row would go back to `pending` while its job may be running.
- **A late listener cannot hurt a replay:** it passes the replay number of its own job, and `outbox_dead` ignores it when the row has moved on.

### 4.6 Health report
`worker_health()` returns one row, and the application prints it as the line `worker.health`. It takes no argument and returns no shop id.

| Field | Counts |
|---|---|
| `deadEvents` | rows with status `dead` |
| `stuckEvents` | `processing` and past the lease, as the ADR words it |
| `reclaimedEvents` | `processing` and claimed more than once (`attempts > 1`). **An addition, see below** |
| `oldestWaitingSeconds` | the greatest age of a `pending` row: from `created_at` if it was never replayed (`replay_count = 0`), from `available_at` if it was, because a replayed event is old by nature |
| `lookupsLate` | UNKNOWN rows whose lookup is more than 5 minutes late, or that have no lookup time |
| `unknownOver1h`, `unknownOver25h` | UNKNOWN rows, by `uncertain_at` |
| `requestingExpired` | REQUESTING rows whose lease has expired |

- **Why `reclaimedEvents`:** a running relay claims an expired row again within about a second and renews its lease (`0006:74–77`). So `stuckEvents` stays near 0 while any worker runs, and shows trouble only when the relay is down or far behind. A row that is published again and again without effect shows only in the second number. That number can also include a normal retry for a short time; a value that stays is the signal.
- **Worker:** its own timer, once a minute, apart from the relay loop. A run is skipped while the previous one is still going. An error becomes one `worker.error` line with class and code, and never stops the relay.
- **`carrier-lookups`:** once per run, after the lookups, even when a shop failed. An error is printed as class and code and does not change the exit code, which keeps its meaning of "a shop's lookups failed".
- **Two workers print two lines.** Nothing adds them up, and no alert exists.
- Lookup times are written with the application's clock and compared with the database's. The five-minute margin is far above any normal difference.

---

## 5. Decisions

### For the coordinating session

| # | Decision | Options | Recommendation |
|---|---|---|---|
| D-1 | Split | (a) two PRs in order; (b) one | **(a)**, see §2 and FQ-1 |
| D-2 | How `trace_id` is filled | (a) in `PgOutbox`; (b) a column default that reads the setting | **(a)**. It is visible in the code, and a bad setting cannot break an unrelated insert. 11.H.3 must then fill it in its own insert function |
| D-3 | Late `failed` listener | (a) the replay number in the job and a third argument for `outbox_dead`; (b) accept the race | **(a)**. WRK-27 demands that an old job never marks a replayed event dead |
| D-4 | Dead-letter copy when the relay notices the failure | (a) copy as the listener does; (b) no copy | **(a)**. Same result on both paths, no extra logic |
| D-5 | Class and code for the list | (a) a prefix in `last_error`; (b) two new columns | **(a)**. It stays within the ADR's migration text. (b) is cleaner to query but adds columns the ADR does not name |
| D-6 | Actor without two-factor login although their role requires it | (a) refuse, as the API does; (b) allow | **(a)**. Otherwise the command would give more than the API does |
| D-7 | Replay table (§4.4) | The table, or changes to it | **As listed.** The weakest entries are `privacy.retention` and `audit.anchor`; the alternative is to refuse both |
| D-8 | Who may use the list | (a) `--tenant` only, as in the ADR; (b) also `--actor` and a permission | **(a)**. It shows no message and no payload, and whoever has the host can read more than that anyway |
| D-9 | Index on dead rows | (a) add it in `0059`; (b) leave it out | **(a)**. The report runs once a minute and nothing deletes old outbox rows |
| D-10 | `reclaimedEvents` beside `stuckEvents` (§4.6) | (a) add it; (b) only the ADR's count | **(a)**. Without it the report hides exactly the rows it was meant to show |

### For the founder
**FQ-1, wording only.** ADR-022 §4 says "One PR per step". Two PRs for 11.H.2 depart from that sentence, not from the design. Question: may 11.H.2 be delivered as two PRs? If not, everything goes into one PR with one migration, `0058`.

I found nothing else that departs from the accepted text. Five readings are close enough to name:
- **The index (D-9)** and **`replay_operator_access`** are not named in §4, which says "functions for replay and health counts". I read both as part of that.
- **The prefix (D-5)** changes the form of `last_error`. WO-1 says the database keeps a masked message, and it still does.
- **D-6** refuses one case that WO-5 does not list.
- **`oldestWaitingSeconds`** is the age since creation, as WO-1 says ("age of the oldest waiting event"), except for a replayed row, which counts from `available_at`. The first version of this plan counted every row from the time it was due. That would hide an event that fails to publish again and again, because `outbox_fail` moves `available_at` forward each time. No code inserts a future `available_at` today, so nothing is counted too early. What remains: a **replayed** event that keeps failing to publish still looks young; it shows in the `relay.error` lines.
- **`reclaimedEvents`** is one count more than WO-1 lists. It is still a count, with no shop id.

If you read any of these as a departure, it goes to the founder too.

---

## 6. Tests
Tests are written first and seen failing, as agreed after 11.H.1. "Database" rows run where PostgreSQL is available and on CI. **R** rows need Redis and run on CI only.

| ID | PR | Where | Content |
|---|---|---|---|
| WRK-05 | a | database | One request that changes an order: its audit row, its event, the job's log line and the handler's audit rows share one trace id; the handler's rows carry the event id; `audit_verify_chain` passes |
| WRK-06 | a | database | A phone number as `X-Request-Id`: found in no column of the shop's audit and outbox rows. It is still echoed as `req.id`, as today |
| WRK-07 | a | database | Two handlers held at a barrier write audit rows and events: no id crosses over. An event without a trace uses its own id. After a job, the next transaction on the same connection has none |
| WRK-08 | a, b | database | §4.1, last point |
| new | a | no database, except the first | A caller's own `_trace` is dropped (part of WRK-07, because the database builds the value); a malformed `traceId` in a job counts as none; the log lines hold exactly the allowed fields |
| WRK-19 | b | database | The carrier accepts, the answer is lost, the event dies, it is replayed: the first call to the carrier is a lookup, and `createOrder` ran once in total |
| WRK-20 | b | database; second half **R** | Inline: an event that died on its last attempt is replayed and gets its full number of attempts. **R:** the same after Redis is emptied |
| WRK-21 | b | database | An audit insert that fails leaves the row dead with `replay_count` unchanged. Refused, each with its code: every case the ADR lists, plus D-6 and an unknown topic. Two replays at once: one succeeds |
| WRK-22 | b | database | One row for each case of §4.6, with the counts read while the relay is stopped and again after it has claimed the stuck row, including a row deferred by an hour every time; an event that failed twice still shows its full age in `oldestWaitingSeconds`, and a replayed one counts from its replay; the output has only the listed fields; the worker's reporter and the command both print it |
| WRK-25 | b | database | Two shops with dead events: only the given shop's rows; no message, no payload; an older row prints `UNKNOWN` |
| WRK-27 | b | **R** | A failed job whose listener never ran: the next publish marks the event dead. A replayed job that waits, or runs past the lease, is left alone and completes. A late listener of the old job changes nothing |
| QUE-02 | b | **R** | Death after the last attempt, replay through the new use case, job id `<id>-r1`, audit, completion |
| new | b | no database | The topic table equals the handler table; every permission in it exists; the command prints no raw error |

Also changed: the tests that name every migration or function (`migration-plan`, `migration-0042`, `function-privileges`, `verify-migrations.ts`) in both PRs; the assertions on `last_error` in `outbox.test.ts`, `queue.test.ts` and `worker-logs-unit.test.ts` in 2b.

---

## 7. Files expected to change
- **2a:** a new trace context in `shared/`, `db.ts`, `bootstrap.ts`, `logging.ts`, `job-log.ts`, `pg-outbox.ts`, `pg-audit-log.ts`, `outbox-dispatcher.port.ts`, `outbox-store.ts`, `bullmq.ts`, `outbox-relay.ts`, migration `0058`.
- **2b:** a new module `worker-operations`, a service in `identity/application` and its export, `app.module.ts`, a replay port in `outbox/application`, `bullmq.ts`, `outbox-relay.ts`, `outbox-store.ts`, `job-log.ts`, `worker.ts`, `cli/queue-replay.ts`, a new `cli/queue-dead.ts`, `cli/carrier-lookups.ts`, both `package.json`, migration `0059`. Removed: `dead-letters.ts`.
- **Documents, each in the PR that changes the behaviour:** the seven that ADR-022 §4 names, plus `TEST_STRATEGY`, `README` (the replay command), `PROJECT_STATUS` and a Task Record per PR. `HANDOFF.md` is not touched.

---

## 8. Rollout and rollback
Nothing is deployed by this step. This is the order for the runbook.

**Rollout**
1. **Before 2b:** let replays started with the old command finish. They run under `<id>:replay:<time>`, which the new relay does not know: after the lease it would find the old failed job and mark the event dead while its replay runs. Check: no job with `:replay:` in its id is waiting, delayed or active.
2. Run the migration, then deploy the code. The new code needs the columns; the old code does not notice them.
3. **Replace every worker before the first new replay.** An older relay would publish a replayed event under its old id, which BullMQ ignores.

**Rollback**
1. Stop using the replay command.
2. Finish or check every replayed event: `SELECT id, status FROM outbox_events WHERE replay_count > 0 AND status IN ('pending', 'processing')` must return nothing.
3. Revert the code. Columns, functions and index stay, unused.
4. Audit rows keep `_trace`. They still verify, because the hash covers whatever `data` holds.

A replayed event that died again can still be replayed by the old command after a rollback, as long as its first dead-letter copy is in Redis.

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| A trace id leaks from one job to another | Set in every transaction, also when empty, and valid for that transaction only; WRK-07 |
| Personal data enters the audit log through the trace | Server-made UUIDs only, and a `uuid` column; WRK-06 |
| Replay gives someone more than the API does | The topic table, the same rights as the API, ADR-005 for operators; WRK-21. `--actor` stays a statement, not a login (ADR WO-5) |
| A second carrier order | The submission rules are not touched; WRK-19 |
| The relay kills a running replay | Current job id only, and the replay number in `outbox_dead`; WRK-27 |
| A replayed dispatch item has already used its own tries | The item counts its tries itself (`dispatch.ts:16`, `:131`), and a replay does not reset that. After five, a replay makes one submission, and an unsettled result is then recorded as not submitted. "Full number of attempts" in WRK-20 is about the event. Changing this would touch a carrier use case (WO-0 point 5) |
| The health query becomes slow | Partial indexes for dead, waiting and UNKNOWN rows. REQUESTING rows have none; the table is small today |

---

## 10. Follow-ups, not in this step
1. **An event whose job finished but whose row stays `processing`.** Found by reading, not reproduced. If Redis accepts a job but the answer is lost, the relay sets the row back to `pending`. When the job finishes meanwhile, `outbox_complete` changes nothing, and each later publish is ignored for a day because the completed job still exists. Then the handler runs again. The place of the fix is the check in §4.5: state `completed` would mark the row done. The ADR does not mention it, so it is not included. The health report would show it in `reclaimedEvents`.
2. **A trace id per `carrier-lookups` run.** The ADR gives ids to requests and scheduled events only, so audit rows of the D2 timer carry none.
3. **`X-Request-Id` can put a phone number in the request log.** Known and accepted in WO-2 for the audit log only; a stricter pattern would be a separate change.
4. **Deleting old outbox rows**, already named in ADR-022 §6.
