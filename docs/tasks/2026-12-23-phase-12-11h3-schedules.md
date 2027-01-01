# Task Record: Phase 12 — 11.H.3, schedules through the outbox

Date: 2026-12-23. Branch: `phase-12/11h3-schedules`, with `fix/erasure-race-2` (PR #148, migration 0060) merged in. Plan: [STEP_11H3_PLAN.md](../phase-12/STEP_11H3_PLAN.md), D-1 to D-11 decided by the coordinating session on 2026-12-23. Governing text: ADR-022 WO-0 and WO-4 (option S3). **Nothing is switched on:** the setting is `off`, no timer exists, nothing is deployed, and the R-13 switch stays off.

## What was built
- **Migration `0061`:** the table `job_schedules` (one row per shop and topic; `lsc_app` may only read) and the function `outbox_schedule_lookups()`, which returns a number only.
- **Worker:** `CARRIER_LOOKUP_SCHEDULE` (`on` or `off`, default `off`). When it is on, the worker calls the function every 10 seconds, apart from the relay. An error is one `worker.error` line with `queue: "schedule"`; a call that hangs gives `SCHEDULE_STUCK`.
- **Command** `job-schedules -- --topic <topic> [--tenant <slug>]` for the other four topics, for the D2 host.
- **One shared timer** (`worker-timer.ts`) for the health report and the schedule. The health report behaves as before.
- **CI:** one smoke line that the built command loads and prints its usage.
- No change to a carrier use case, a handler, a route or OpenAPI.

## Different from the plan
- The migration is `0061`, not `0060`.
- The function's call is a method of the existing port `OutboxOperations`, not of a new port.
- The command treats an empty, repeated or missing value of `--tenant` as wrong usage (exit 2), so a slip never means every shop.

## Open: one line that has to be added by hand
The example environment file must name the new setting, and test DOC-01 fails until it does. The guard hook lets no agent read or write that file (ADR-021), so a person adds the lines below. **Done on 2027-01-01** by the founder (`d6c6e90`).

```
# Phase 12 (ADR-022 WO-4): the worker schedules the due carrier lookups itself. on or off; keep off until the go-ahead.
CARRIER_LOOKUP_SCHEDULE=off
```

## Limits
- "After a downtime each topic runs once" holds for the part that inserts. If only the workers or Redis are down, one more event per shop is inserted after each time limit (plan §3.3).
- Nothing reports a D2 timer that has stopped.
- `outbox_events` has no clean-up rule; the runbook limits the four topics to ten shops until it exists.
- A suspended shop gets no retention run (FQ-1, with the founder).
- Scheduling writes no audit record (D-11, a named exception; the founder is told).

## Tests actually executed
In this worktree (no PostgreSQL, no Redis):
- No-database suite: 24 files, 287 tests passed, among them WRK-31 and WRK-32 (7 tests).
- Eight deliberate faults in the setting, the timer and the argument check, one at a time: each made a test fail.
- `tsc` (app and tests), `eslint`, the architecture check and `openapi:check` passed. The built command without arguments prints its usage and exits 2.
- Documentation tests: 3 passed, **1 failed (DOC-01, see above)**.
- The tests were written before the code, but were not run before it.

In the main checkout, by the coordinating session (disposable PostgreSQL 16.16, no Redis), on commit `feb3ce6`:
- `job-schedules.test.ts` (WRK-14 to 18, 23, 26, 33): 50 passed in the first run, without a correction.
- `migration-0061.test.ts` (WRK-08) and the tests with fixed lists (`function-privileges`, `migration-0042`, `migration-plan`, `rls`, `temp-shadowing-runtime`): 118 passed.
- Full API suite: 1,165 passed, 16 skipped, **1 failed (DOC-01, see above)**.
- `packages/db`: 286 passed.
- 18 deliberate faults in the function, in the statement of the command and in the rights, one at a time: each made at least one of the new tests fail. A run without a fault passed (50).

**Not run:** `npm run db:verify-migrations` (the guard hook refuses every `db:*` command, and CI does not call it). The 16 skipped tests need Redis; CI runs them.

## Review
A read-only review by a subagent (Sonnet) traced the database tests by hand against the schema and found no error in the migration, the command or the worker part. Worked in:
1. WRK-18 used the test clock, which stands still, beside the database clock: on a slow run the row would not have been due, and the test would have hung.
2. WRK-23 called every 20 ms, so a slow call could have added a `SCHEDULE_STUCK` line.
3. WRK-17 did not prove that the payload is empty; WRK-14 had a very small window at a slot boundary.
4. The runbook now names the worker's schedule in §8.1, and says that a worker with a stuck call may have to be killed. The health report already had this limit; the code is unchanged.

The corrections were not reviewed again by that subagent. The coordinating session read the whole change (migration, command, worker, tests, documents) and found no fault.

## Brought up to date on 2026-12-31
`main` with the pull requests #159 to #172 was merged into the branch of PR #154. For this step that means:
- **The migration is `0069` now,** because `0061` to `0068` were merged first. The file is the same (same SHA-256), and only test databases ever had it. Its test is `migration-0069.test.ts`.
- **Its rule in `DATABASE_DESIGN.md` is DB-25,** because DB-21 to DB-24 were taken meanwhile.
- `DEPLOYMENT_AND_OPERATIONS.md` §3 has a point 16: how both steps go into use and back.
- The function, the command and the timer did not change; two comments name the new number.
- Tests: in the Task Record of 11.H.4, which has the same branch.
- 2027-01-01: `migration-0069.test.ts` removes its database with the shared helper `support/drop-database.ts`, as the other test files do since PR #166. The old way could turn a CI run red although every test had passed.
