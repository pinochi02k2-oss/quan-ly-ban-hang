# Task Record: Phase 12 — 11.H.2a, trace id

Date: 2026-12-22. Branch: `phase-12/11h2-trace-replay-health`, cut from `phase-12/11h1-worker-logs` (PR #137, merged on 2026-12-23). Plan: [STEP_11H2_PLAN.md](../phase-12/STEP_11H2_PLAN.md), D-1 to D-10 approved on 2026-12-22 ("Approve all"). Governing text: ADR-022 WO-2. The R-13 switch stays off, and nothing is deployed.

## What was built
- **Trace context** (`shared/application/trace-context.ts`): `{ traceId, eventId }`, held with `AsyncLocalStorage`. The HTTP middleware opens one per request with a new UUID; the BullMQ worker and the inline mode open one per job.
- **Transaction:** `Db` sets `app.trace_id` and `app.trace_event_id` in the statement that sets the shop and the user. Empty means none.
- **Outbox:** migration `0058` adds the nullable `outbox_events.trace_id`; `PgOutbox` fills it from the setting. The queued job carries it as an optional field.
- **Audit:** `PgAuditLog` adds `_trace: { id, eventId }` inside `data`, and drops a caller's own `_trace`.
- **Logs:** `traceId` in every job line, in the `relay.error` line of one event, and in the request line beside the request id.
- **Replay:** `queue:replay` reads the dead job with the same schema as the worker, so a replayed event keeps its trace.
- No use case, route or OpenAPI change.

## Tests actually executed
In this worktree (no PostgreSQL, no Redis):
- **Written first and seen failing:** seven tests and two whole files of the no-database suite failed before the code existed. One of the seven was a rule about reading migration files in a test; the test was changed to a fixed hash.
- **After the code:** no-database suite 21 files, 266 tests passed. `tsc` (app and tests), `eslint`, the architecture check and `openapi:check` passed.

Reported by the coordinating session, on `448ba3b`:
- **CI run #605:** all five jobs green. API 108 files, 1042 of 1042 passed, none skipped, so the Redis tests ran (WRK-05 and WRK-07 on BullMQ, QUE-02 with the replay). db 286, web 33.
- **Main checkout, disposable PostgreSQL 16.16:** `trace.test.ts`, `migration-0058.test.ts`, `trace-unit.test.ts` and `worker-logs-unit.test.ts`, 15 of 15 passed.
- **Seven deliberate faults,** each noticed by `trace.test.ts` and then taken out: `Db` does not set the trace; the setting stays on the connection; the outbox does not store it; the inline mode opens no trace; a job uses its event id instead of the request's trace; a caller can write `_trace`; the client's `X-Request-Id` is used as the trace. The database tests were not seen failing before the code, so this takes that place for WRK-05 to WRK-07.
- **Not broken on purpose:** the BullMQ worker, the replay (QUE-02) and migration `0058` (WRK-08). Their tests have only been seen passing.

**After `main` was merged in (2026-12-23, main checkout, disposable PostgreSQL 16.16):**
- `main` now also enqueues many events in one statement (`enqueueAll`, PR #140). Both ways share one INSERT, which stores the trace. WRK-07 checks it.
- Full API suite: 1066 passed, 3 failed, 14 skipped (no Redis here). The three were REC-10, new on `main`, which compares whole audit rows and did not expect `_trace`. Its expectation now holds the key, and the file passes (10 of 10).
- db 286, no-database suite 269, docs tests 4, `lint`, `typecheck`, architecture check and `openapi:check` passed.

## Review
A read-only review by a subagent (Sonnet) read the code and traced the tests that cannot run here by hand. Three findings, all handled:
1. **Bug:** the replay of a dead letter dropped the trace id, so the replayed job would have used the event's own id. Fixed; QUE-02 now asserts it and passed in CI run #605.
2. The check that nothing stays on the connection proved little, because every shop transaction sets the values again. WRK-07 now also reads the raw connections.
3. This section was still empty.

It found nothing else in the tests it traced. The coordinating session then read the diff of `src` and the migration and found nothing to change.
