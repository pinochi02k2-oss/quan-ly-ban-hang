# Task Record: Phase 12 — 11.H.2a, trace id

Date: 2026-12-22. Branch: `phase-12/11h2-trace-replay-health`, cut from `phase-12/11h1-worker-logs` (PR #137, not merged). Plan: [STEP_11H2_PLAN.md](../phase-12/STEP_11H2_PLAN.md), D-1 to D-10 approved on 2026-12-22 ("Approve all"). Governing text: ADR-022 WO-2. The R-13 switch stays off, and nothing is deployed.

## What was built
- **Trace context** (`shared/application/trace-context.ts`): `{ traceId, eventId }`, held with `AsyncLocalStorage`. The HTTP middleware opens one per request with a new UUID; the BullMQ worker and the inline mode open one per job.
- **Transaction:** `Db` sets `app.trace_id` and `app.trace_event_id` in the statement that sets the shop and the user. Empty means none.
- **Outbox:** migration `0058` adds the nullable `outbox_events.trace_id`; `PgOutbox` fills it from the setting. The queued job carries it as an optional field.
- **Audit:** `PgAuditLog` adds `_trace: { id, eventId }` inside `data`, and drops a caller's own `_trace`.
- **Logs:** `traceId` in every job line, in the `relay.error` line of one event, and in the request line beside the request id.
- **Replay:** `queue:replay` reads the dead job with the same schema as the worker, so a replayed event keeps its trace.
- No use case, route or OpenAPI change.

## Tests actually executed (in this worktree: no PostgreSQL, no Redis)
- **Written first and seen failing:** seven tests and two whole files of the no-database suite failed before the code existed. One of the seven was a rule about reading migration files in a test; the test was changed to a fixed hash.
- **After the code:** no-database suite 21 files, 266 tests passed. `tsc` (app and tests), `eslint`, the architecture check and `openapi:check` passed.
- **NOT run:** every test that needs PostgreSQL or Redis: `trace.test.ts` (WRK-05 to 07), `migration-0058.test.ts` (WRK-08), the new test and the extended QUE-02 in `queue.test.ts`, and the four files whose exact audit comparisons gained the key. They were therefore not seen failing before the code either.

## Review
A read-only review by a subagent (Sonnet) read the code and traced the tests that cannot run here by hand. Three findings, all handled:
1. **Bug:** the replay of a dead letter dropped the trace id, so the replayed job would have used the event's own id. Fixed; QUE-02 now asserts it (not run here, needs Redis).
2. The check that nothing stays on the connection proved little, because every shop transaction sets the values again. WRK-07 now also reads the raw connections.
3. This section was still empty.

It found nothing else in the tests it traced. These fixes were not reviewed again.
