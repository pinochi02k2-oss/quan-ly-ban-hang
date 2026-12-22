# Phase 12 — 11.H.1: job logs, masked errors, stalled jobs, one connection per job (step plan)

**Status:** approved on 2026-12-22 ("Approve all"): D-1 to D-8 as recommended. The founder answered FQ-1 on the same day with "Đồng ý". The coordinating session's conditions are in §10. Code was read at `e3f23d4`, BullMQ at 6.7.6. No test was run and nothing was reproduced for this plan. A read-only review (Sonnet) checked it against the code; its findings are worked in, and the corrected text was not reviewed again.

**Governing text:** [ADR-022](../ARCHITECTURE_DECISION_RECORDS/ADR-022-worker-operations.md) (accepted 2026-12-22): WO-1, WO-3 point 1, §4 row 11.H.1, tests WRK-01, 02, 03, 04, 09, 24.

**In scope**
1. One log line per job attempt, with a fixed list of fields and no personal data (WO-1).
2. Error text masked before PostgreSQL stores it; class and code only in Redis (F-10).
3. A job that BullMQ gives up on is marked dead, whatever its attempt count (F-9, first part).
4. One database connection per job (F-4, WO-3 point 1).

**Out of scope:** `traceId`, the health report, the new replay and the re-publish check of F-9 (11.H.2); schedules (11.H.3); routing and the connection budget (11.H.4). No migration, no route, no OpenAPI change, nothing switched on.

---

## 1. Today's behaviour

| Subject | Fact | Code |
|---|---|---|
| Transaction | The BullMQ worker and the inline mode both open a transaction around the handler and pass it as a second argument | `bullmq.ts:105`; `outbox-relay.ts:66`; `outbox-dispatcher.port.ts:11–12` |
| Logs | Two start messages, and the relay error as a whole error object | `worker.ts`, `main()` |
| Stored errors | `err.message` goes raw to `outbox_events.last_error` (three callers) and to the Redis dead-letter copy. BullMQ stores the message and stack of each failed attempt | `outbox-relay.ts:39`, `:69`; `bullmq.ts:117`, `:120`; BullMQ `job.js:474`, `:486–488`, `:946–950` |
| Final failure | The listener acts only when `attemptsMade` has reached the maximum. After two crashes BullMQ fails the job at once, with `attemptsMade` far below it | `bullmq.ts:113`; `worker.js:587–591` |

**Three facts the ADR does not mention**
- **N-1. A database error inside the `failed` listener stops the whole worker.** Its work runs in `void (async () => …)()` without a catch, and no handler for unhandled rejections exists, so Node ends the process.
- **N-2. BullMQ errors are printed raw.** No `error` listener is set on any `Worker` or `Queue`. BullMQ then falls back to `console.error(err)`, message and stack included (`queue-base.js:79–93`).
- **N-3. A failed publish leaves no log line.** The relay stores the error and counts it, even when it was the last try and the event is now dead (`outbox-relay.ts:37–40`).

---

## 2. Who opens the transaction: the full trace

Every use case behind a handler was read, with the services it calls. **Result: every handler that touches the database opens its own transaction for the event's shop, and none needs the outer one.** After the change a job holds **at most one connection at any moment**.

| Topic | Use cases, in order | Transactions |
|---|---|---|
| `membership.roles_changed`, `carrier.item_failed`, `carrier.cod_mismatch`, `carrier.exception_opened`, `order.hold_opened`, `order.hold_resolved`, `carrier.absence_declaration_incident`, `shipping.dispatch_completed`, `message.sent`, `shipment.exception_opened`, `export.version_stale` | none (no-op) | none |
| `order.created`, `.changed`, `.confirmed`, `.cancelled`; `payment.recorded`, `.verified`, `.rejected`, `.refund_recorded` | `MarkStaleVersions`, `CheckPostSubmissionChange` | one each, one after the other |
| `policy.activated` | `RefreshOrderSummaries`, `MarkStaleVersions`, `CheckPostSubmissionChangeForTenant` | one each; the last opens one per page and then one per order, never inside the page's |
| `webhook.received` | `ProcessWebhookEvent` | one |
| `livestream.ended` | `ConsolidateLivestream` | one |
| `consolidation.completed` | `CreateBatchForRun` | one |
| `export.version_generated` | `GenerateExportFiles` | one; the file store uses it |
| `export.files_generated` | `OpenApprovalRequest` | one |
| `approval.requested`, `.granted`, `.rejected`, `.invalidated` | `NotifyApprovalEvent` | one |
| `carrier.item_succeeded` | `CreateShipment`, then for a late result `CheckPostSubmissionChange` | one each |
| `order.late_waybill_kept` | `CheckPostSubmissionChange` | one |
| `carrier.submit_item` | `ProcessDispatchItem`, which calls `SubmitApprovedItem` between its two transactions | first; then plan, `MarkStaleVersions` when stale, carrier call, result; then last. All in sequence |
| `carrier.lookups_due` | `RunDueLookups`, which calls `SubmitApprovedItem.lookupDue` | claim; per row: plan, carrier call, result (or defer); per version found: one. All in sequence |
| `shipment.status_changed` | `StopFollowUps`, `RecordShipmentOutcome` | one each, or none when the status does not matter |
| `followup.tick` | `RunFollowUps` | policy, start, due list, then one per follow-up |
| `followup.handed_to_staff` | `NotifyFollowUpHandedToStaff` | one |
| `privacy.retention` | `RunRetention` | one |
| `audit.anchor` | `AnchorAuditHead` | one to read the head; the anchor store is outside it |
| `ai.review_decided` | `ApplyAiReview` | one, or none |
| `tracking.poll` | `PollActiveShipments`, which calls `RefreshShipment` and `IngestTrackingEvents` | list; per shipment: read, carrier call, ingest. All in sequence |

**Hidden places checked**
- **Data keys:** `Db.inTenant` loads the shop's keys **before** it takes its connection (`db.ts:40–43`), and the key ring's own transaction has ended by then. Sealing and opening use the memory copy.
- **The carrier simulator opens its own transaction** for create, lookup and tracking (`simulated-carrier.ts:42`, `:71`, `:87`). All three are called outside the use case's transaction.
- `requestFollowUp` is called **inside** the follow-up's transaction (`followup.ts`, `runOne`), but the simulator opens none there. **A real adapter that used the database in that call would hold two connections.** WRK-28 (§6) would show it.

**What else changes when the outer transaction goes**
- No connection stays idle in a transaction during a carrier call.
- A no-op event no longer opens a tenant transaction or loads the shop's keys, so a key service failure no longer fails it.
- Nothing was written in the outer transaction and no lock was taken in it, so no guarantee is lost.

---

## 3. What will be built

### 3.1 Handler contract
- `OutboxHandler` becomes `(event: OutboxEvent) => Promise<void>`. The comment says that a handler opens a transaction for `event.tenantId` itself.
- The BullMQ worker and `InlineDispatcher` call `handler(event)`. Both still need the transaction runner to update the outbox row.

| Caller | Change |
|---|---|
| `worker.ts` handlers | None: no handler uses the second argument |
| `test/queue.test.ts` | QUE-03's handler opens its own transaction; other handlers unchanged |
| `test/outbox.test.ts` | "inside the right tenant context": same change |
| `test/concurrency/k0.repro.ts`, `k0dead.probe.ts`, `k0dead-transition.repro.ts` | None: their handlers take one argument, and the constructor stays compatible |

The type checker finds any handler still taking a second argument.

### 3.2 The log lines
Written through a small function type `JobLog`, so tests can pass their own. The worker passes one that uses the existing logger.

| Field | `job.completed` | `job.retry` | `job.dead` | `job.stalled` |
|---|---|---|---|---|
| `event`, `topic`, `queue`, `jobId`, `eventId`, `tenantId` | yes | yes | yes | yes |
| `attempt`, `maxAttempts` | yes | yes | yes | yes |
| `durationMs`, `waitMs` | yes | yes | yes | — |
| `errorClass`, `errorCode` | — | yes | yes | — |
| Level | info | warn | error | warn |

- **`attempt`:** the attempt that ended, from 1. A crash does not raise BullMQ's count, so a stalled attempt's number is used again.
- **`durationMs`:** from the start of this attempt to its end. **`waitMs`:** from publishing to the start of this attempt, so on a retry it includes the earlier attempts.
- **`job.completed` is written on BullMQ's `completed` event.** If the job's lock was lost meanwhile, BullMQ emits neither `completed` nor `failed`; that attempt shows as `job.stalled` and a `worker.error`.
- **Inline mode** writes the same fields: `queue` is `inline`, `jobId` is the event id, and `waitMs` is `null` because the claimed event carries no time.
- **A job whose data cannot be read** has `eventId` and `tenantId` `null`, and `topic` is the job's name.
- **No `msg`.** The logger adds only its own `level`, `time`, `pid` and `hostname`.
- With `LOG_LEVEL` above `info`, completed jobs are not shown. Staging uses `info`.

**How "exactly these fields" is enforced**
1. One function builds the line field by field. It never spreads the job, the event or the error.
2. The type is a union with one exact shape per event name.
3. The test reads real JSON lines from the logger, removes the four base keys, and compares the **sorted key list for equality** with the table above. An extra or missing field fails. It follows the pattern of `test/request-log.test.ts` in `fix/request-log-query`.

**Error class and code**
- **Class:** the constructor's name, not `err.name` (for a database error that is only `error`).
- **Code:** the code of an `AppError`, if it looks like a constant (`A–Z`, digits, `_`), or the SQLSTATE of a `pg` `DatabaseError`. **Anything else is `UNCLASSIFIED`,** including `RetryLaterError`. Since FQ-1 was answered, the five connection codes listed there are shown too.

**Other lines**
- `relay.error`, with class and code only. It replaces the raw relay error. For a failed publish (N-3) it also has `topic`, `eventId` and `tenantId`.
- `worker.error`, with `queue`, class and code: BullMQ connection errors (N-2) and a failure inside the listener (N-1).

### 3.3 Masking
- `maskPii` and its `Masked` type move from `modules/ai/domain/guardrails.ts` to **`shared/domain/mask-pii.ts`**, unchanged. It is a pure function, and both callers may import shared domain code. `decide` stays in the AI module.
- Imports change in `modules/ai/application/ai.ts` and `test/ai.test.ts`. No behaviour of the AI module changes.
- `OutboxStore.fail` and `OutboxStore.dead` mask the text themselves. They are the only two ways to write `last_error`, so no caller can forget. Masking comes before the database cuts the text at 2,000 characters.
- **Side effect:** a run of 8 to 19 digits is masked wherever it stands, so part of an id in a message can become `[SỐ]`.

### 3.4 The clean error for BullMQ
- The **whole** processor body is wrapped, not only the handler: reading the job data, a missing handler and completing the outbox row can fail too, the last with a database error. Whatever is thrown becomes a `JobFailure`:
  - its `message` is `<class>:<code>`;
  - it has no `stack`, so BullMQ stores none (`job.js:948` skips an empty one);
  - the original error is kept in a private field that is never serialised. The listener reads it to write the masked `last_error`.
- **An error that is not a `JobFailure`** comes from BullMQ itself (a stalled job, or a failure while it completes the job). The listener then uses that error for class, code and `last_error`.
- The dead-letter copy gets `errorClass` and `errorCode` instead of `lastError`. Its payload stays, because replay needs it, and by rule it holds no personal data (`0001_foundation.sql`, comment above `outbox`).
- BullMQ's own texts, such as "job stalled more than allowable limit", are stored by BullMQ as they are. They hold no data of ours.

### 3.5 Final failure and stalled jobs (F-9)
- **Final** means that BullMQ has set `job.finishedOn`, or that the attempts are used up. BullMQ sets `finishedOn` only when it will not retry (`job.js:504–514`).
- **`OutboxStore.dead` and `fail` return what the database functions already answer** (row changed or not; `dead` or `pending`). Today both results are dropped. The copy, the choice between `job.retry` and `job.dead` in inline mode, and the N-3 line need them.
- **Order in the listener:** write `job.dead`, mark the row dead, then make the dead-letter copy.
- **The copy is made only if the row became dead.** If the handler had finished and only BullMQ's own step failed, the row is `done`. A copy would let someone replay finished work, because today's replay ignores whether the row could be reopened.
- A failure in the listener is caught and logged as `worker.error` (N-1). The row then stays `processing`, as today; the second part of F-9 (11.H.2) covers it.
- **`job.stalled`:** BullMQ gives only the job id, so the listener reads the job from Redis to fill the line. If it is gone, `topic`, `eventId` and `tenantId` are `null`. It changes nothing in the database: the job is either run again or fails for good, and the `failed` listener handles that.
- **What a reader sees after two crashes:** `job.stalled` twice, then one `job.dead` with class `UnrecoverableError`.

### 3.6 Settings for the test
`QueueSettings` gets an optional `stall: { lockDurationMs, checkIntervalMs }`. The worker never sets it, so BullMQ's defaults stay: 30 s, 30 s, one stall allowed. It is not an environment variable.

### 3.7 The lookup command
- The loop moves to a module of its own, as a function that takes the shops, the use case and an output. It cannot stay in the command file: importing that file runs the command.
- For the same reason, one turn of the relay loop, with its error line, moves out of `worker.ts`.
- A failing shop prints `tenantId`, class and code. The slug is replaced by the id in both kinds of line, because a shop's name can be a person's.
- **Its own start refusals keep their fixed text** ("DATABASE_ADMIN_URL is required to list the tenants", "Invalid configuration: …", and a tenant that was not found, without repeating the slug). They are written by us, and the CI smoke test checks the first (`ci.yml:137`). Any other error prints class and code only.
- The result line, the exit codes and the lookup rules do not change. The timer of decision D2 is not touched (WO-0).

---

## 4. Overlap with `fix/request-log-query`
That branch changes `logging.ts` for request lines. This step **does not edit `logging.ts`**: a job line has no request, so the new serializer does not apply to it. Trivial conflicts are possible in `vitest.nodb.config.ts`, `SECURITY_AND_PRIVACY.md` §3.4 and `TEST_STRATEGY.md`. The build should start after that branch is merged.

---

## 5. Decisions

| # | Question | Options | Recommendation |
|---|---|---|---|
| D-1 | How the listener gets the original error | (a) the private field of `JobFailure`; (b) write `last_error` in the processor; (c) store only class and code in `last_error` too | **(a)**. (b) cannot cover a stalled job. (c) would drop the masked message that the founder chose (ADR §7, question 6) |
| D-2 | Where masking happens | (a) inside `OutboxStore`; (b) at each caller | **(a)** |
| D-3 | Lines beyond the four job events | (a) add `relay.error` and `worker.error`; (b) only the relay error | **(a)**. Without a listener BullMQ prints raw errors (N-2), which breaks "never logged". The ADR fixes the job lines and does not forbid others |
| D-4 | Fields that do not apply | (a) left out, by the table in §3.2; (b) always present as `null` | **(a)**. Easier to read, and the test is just as strict |
| D-5 | Move `buildHandlers` out of `worker.ts` | (a) move it unchanged to `worker-handlers.ts`, in its own commit; (b) leave it | **(a)**. Importing `worker.ts` starts the worker, so no test can use the real table today. WRK-28 needs it now and WRK-11 in 11.H.4. `followup.test.ts:61` reads the file by name and must follow |
| D-6 | Proof that no real handler takes two connections | (a) new row WRK-28, the real handler table on a pool of **one** connection; (b) the trace in §2 only | **(a)**. WRK-09 uses test handlers, so it proves the wrapper, not our use cases. WRK-28 needs no Redis |
| D-7 | Proof that the CI-only tests fail without the change | (a) push in two steps on the draft PR: first the logs, settings and tests with the old listener condition, where WRK-04 must fail; then the fix; (b) push everything at once | **(a)**. It costs one extra CI run. WRK-09 carries its own proof |
| D-8 | QUE-02 | (a) here only what this step changes (class and code in the copy); the new replay with 11.H.2; (b) rewrite it now | **(a)**. ADR §5 says it is rewritten "to the new replay", which §4 puts in 11.H.2 |

### For the founder
Everything above stays inside ADR-022's text. One optional question would depart from it, and the step does not wait for it:

- **FQ-1. May a log line also show a short fixed list of connection codes?** The ADR says that anything but an application code or SQLSTATE is `UNCLASSIFIED`. So "database unreachable" and "Redis unreachable" look like any unknown error, just when someone needs to know. The list would be `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND` and `EPIPE`: constants of Node.js without personal data. **Recommendation: yes**, as a one-line addition to WO-1. **Answer (founder, 2026-12-22): "Đồng ý"** to "Cho log ghi thêm 5 mã lỗi mất kết nối?". Exactly these five, compared for equality; everything else stays `UNCLASSIFIED`.

---

## 6. Tests

**Rows marked CI need Redis. They run on GitHub CI only and cannot be shown before the pull request.** Locally they are reported as skipped, never as passed.

| Row | Where | Expected result |
|---|---|---|
| WRK-01 | **CI** | A success, a retry and a final failure each write one line; key lists are equal to §3.2 |
| WRK-01, inline half | local, no database | The same three through the inline mode, plus the line builder with an error that carries extra fields |
| WRK-02 | local, database | A handler raises a real PostgreSQL error whose message and `detail` hold a phone, an e-mail and an address. None of them, nor the stack, is in any captured line. `errorCode` is the SQLSTATE |
| WRK-03 | **CI** | The same error: `last_error` has phone and e-mail masked. Every stored field of the Redis job and of its dead-letter copy is read; none holds the phone, e-mail, address or a stack. The same when completing the outbox row is what fails |
| WRK-03, database half | local, database | `last_error` is masked through the inline mode |
| WRK-04 | **CI** | Two workers in turn take a job and are closed by force while the handler hangs; a third finds it stalled for the second time. The row becomes `dead`, with fewer attempts than the maximum. Lines: `job.stalled` twice, `job.dead` once. Uses short lock and check times |
| WRK-09 | **CI** | Pool of 10; ten handlers on two queues wait for each other before they open their transaction; all finish. With a copy of today's wrapper in the test, the same setup must time out. Afterwards the test makes the waiting handlers fail. That rolls back their outer transactions and frees the connections, so nothing hangs (the pool itself has no wait limit) |
| WRK-09, inline half | local, database | The same with ten parallel inline deliveries, with the same control |
| WRK-24 | local, no database | A relay error, a failed publish and a failing shop in the lookup command write class and code only; the other shops still run |
| **WRK-28 (new, D-6)** | local, database | The real handler table on a pool of one connection: a shop's events from livestream to shipment, plus the five topics that nothing produces, finish within a time limit. The test sets the pool's size itself (`db.ts:24` fixes it at 10). **It also checks the results** (lookups, follow-ups and polled shipments without a failure), because those three use cases count errors of single rows and carry on. The test compares the topics it ran with the handler table and names every topic it did not cover |
| **WRK-29 (new, N-1)** | **CI** | Marking the row dead fails in the listener: the worker keeps running, writes `worker.error` and finishes the next job |
| **WRK-30 (new, §3.5)** | **CI** | The test handler completes the row and then throws until the attempts run out. This leaves the row `done` and makes no dead-letter copy |
| QUE-03 | **CI** | Rewritten: the handler opens its own transaction for the event's shop and cannot see another shop's rows |
| QUE-02 | **CI** | Replay part unchanged; also checks that the copy has class and code and no message (D-8) |
| QUE-01, 04, 05 | **CI** | Unchanged |
| `outbox.test.ts` | local, database | The tenant context test, rewritten as QUE-03; `last_error` is still `carrier down` |
| AI tests | local | Only the import changes |

- **Order:** the local tests are written first and seen to fail. For the CI rows see D-7.
- **Who runs what:** this worktree can run only the tests without a database. The coordinating session runs the database tests and the full suite.
- **What stays unproven until CI:** everything about BullMQ, above all F-9.

---

## 7. Files expected to change
- **Outbox:** `outbox-dispatcher.port.ts`, `bullmq.ts`, `outbox-relay.ts`, `outbox-store.ts`. `dead-letters.ts` stays: its reader ignores the changed fields.
- **Shared:** new `domain/mask-pii.ts`; new `infrastructure/observability/job-log.ts` (line builder, class and code).
- **Others:** `worker.ts`, new `worker-handlers.ts`, `cli/carrier-lookups.ts`, new modules for the lookup loop and for the relay turn (§3.7), `ai/domain/guardrails.ts`, `ai/application/ai.ts`.
- **Tests:** `queue.test.ts`, `outbox.test.ts`, `ai.test.ts`, `followup.test.ts`; new files for the local rows; `vitest.nodb.config.ts`.
- **Documents:** `DEPLOYMENT_AND_OPERATIONS` §8.1 (new output) and runbook 4 (the message is now in `last_error`, masked; the queue copy has class and code), `SECURITY_AND_PRIVACY` §3.4, `EVENT_CATALOG` §6 (the handler file), `TEST_STRATEGY`, `PROJECT_STATUS`, a Task Record.

## 8. Risks

| Risk | Answer |
|---|---|
| A handler needed the outer transaction after all | The trace in §2, the type checker and WRK-28 |
| Someone investigating misses the error text | The masked message is in `last_error`, found by `eventId`. Stack traces are gone from Redis: a cost that the ADR accepted |
| A name or a street stays in `last_error` | Accepted in ADR WO-1; the column stays under row-level security |
| WRK-04 depends on short times and may be unstable | Lock and check times well apart, and waiting for a condition with a time limit instead of fixed sleeps |
| More log volume: one line per job | Small lines; the level can be raised |
| Failed jobs already in a Redis keep their old raw text | Only new failures are clean. Production does not exist. A Redis used for staging should have its old failed jobs removed by whoever runs it |

**Rollback:** revert the code. No data changes shape. Dead-letter copies without `lastError` are still readable by the older replay, which ignores that field.

**Acceptance:** the local rows and the full API suite pass on PostgreSQL; type check, lint, architecture and `openapi:check` pass without a contract difference; then all WRK and QUE rows above pass on CI, with WRK-04 seen failing before the fix (D-7).

## 9. Follow-ups found, not in this step
1. `queue-replay.ts` prints a raw error when it fails. The command is replaced in 11.H.2.
2. `Db` reports a dropped idle connection with its raw message (`db.ts`, `emitWarning`). It is not a job path, and the message comes from the driver.
3. OpenTelemetry spans, if switched on, can hold SQL errors. Already noted by `fix/request-log-query`.

## 10. Conditions of the approval (coordinating session, 2026-12-22)
1. The base is `origin/main` at `1572685`. Main is merged again when the erasure fix is in.
2. Every BullMQ object has an `error` listener: the workers, the dispatcher's queues, and the queue that makes the dead-letter copy.
3. `JobFailure` has a fixed name and never looks like a BullMQ control error; one test checks it.
4. Runbook 4 says that a `job.dead` line can belong to an event that is `done`.
5. `DEPLOYMENT_AND_OPERATIONS` §8.1 no longer says that a new dispatch picks UNKNOWN rows up.
6. D-7 without a draft pull request: the first part is pushed, and nothing more until the coordinating session has read that CI run.
7. Local tests first and seen failing; the coordinating session runs the database rows and the full suite.
