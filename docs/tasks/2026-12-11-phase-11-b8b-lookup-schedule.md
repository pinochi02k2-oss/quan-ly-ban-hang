# Task Record: phase-11-b8b-lookup-schedule (2026-12-11)

## Task ID, agent identity and role
- Task ID: `phase-11-b8b-lookup-schedule` (Phase 11 step 11.B.8b: the lookup schedule of UNKNOWN carrier rows, the 24-hour threshold, OD-5; migration `0049`)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop side session started by session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer. Reviewer: a separate-context AI agent on model Sonnet (OP-5). Not Human Review; the founder reviews the diff (FQ-2).

## Original request (founder's words, quoted)
- "Trình kế hoạch 8b", then "Duyệt theo đề xuất" (2026-12-11), with every question answered as recommended:
  - Q1: RT-1 is not built.
  - Q2: "retry failed" no longer picks UNKNOWN.
  - Q3: the job runs every 30 s with a 2-minute lease, both code constants.
  - Q4: no scheduler is built; the cron is documented.
  - Q5: `unknownCount` in the submissions view and the round audit.
  - Q6: one PR.

## Task scope
- Migration: `packages/db/migrations/0049_lookup_schedule.sql`. `verify-migrations.ts` now expects `0049` last.
- Code:
  - `shipping/domain/lookup-schedule.ts` (pure rules);
  - `SubmitApprovedItem`: the clock, `last_sent_at`, the schedule, the threshold, the E-4 delay, and `lookupDue`;
  - `CarrierResultRepository`: `RecordOutcome`, `markSent`, `claimDueLookups`;
  - `RunDueLookups`;
  - `SubmissionGate.completeIfAllSucceeded`;
  - `dispatch.ts`: the round does not wait for UNKNOWN; retry-failed leaves UNKNOWN; `unknownCount`;
  - the worker key `carrier.lookups_due`;
  - the CLI `carrier-lookups.ts` and the `carrier:lookups` npm scripts.
- Tests:
  - new: `lookup-schedule.test.ts`;
  - changed: `dispatch.test.ts` (APR-06), `migration-plan`, `migration-0042`.
- Docs: `INTEGRATION_SPECIFICATION.md`, `DEPLOYMENT_AND_OPERATIONS.md` §8, `ORDER_APPROVAL_WORKFLOW.md`, `DATABASE_DESIGN.md`, `EVENT_CATALOG.md`, `API_SPECIFICATION.md`, `TEST_STRATEGY.md`, this record. The OpenAPI document and the web API types are unchanged: the response has no schema there.
- The `HANDOFF.md` commit of 11.B.8a (`b1e72db`) is on this branch already.
- Out of scope:
  - RT-1 (Q1);
  - a scheduler (Q4);
  - the web screen;
  - ResolveCarrierOutcome (11.B.9);
  - any persistent database.

## Granted permissions, gates and resource limits
- The plan above; standing G-SCHEMA for `0049` on disposable databases only.
- No commit, push, PR or merge without the founder's permission for each. No `npm run db:*`, no `lsc_dev`, no Docker.

## What changed
1. **Migration 0049.**
   - New columns `last_sent_at`, `lookups_since_send`, `next_lookup_at`, `lookup_lease_until`, with their grants and a due index on UNKNOWN rows.
   - The version guard of 0028 is replaced, unchanged except that PARTIALLY_SUBMITTED may now become SUBMITTED (OD-5). Its privileges are kept.
2. **Schedule (pure).**
   - Slots of 30 s, 2 min, 10 min, 30 min and 1 h from `uncertain_at`, then hourly.
   - The next slot strictly after now: one catch-up after missed slots (NR-1).
   - After a send not yet looked up, 30 s after it (OD-2).
   - The threshold: 24 hours from `uncertain_at`, and never on the first lookup of the latest send (NR-2, OD-1).
3. **Stamps.** The R-12 markers and the schedule times are written with the application's clock (`Clock`), so the schedule is testable and coherent. The REQUESTING lease stays on database time.
4. **`SubmitApprovedItem`.**
   - Every send records `last_sent_at` and resets the lookup count.
   - An UNKNOWN outcome gets `next_lookup_at`.
   - A failed lookup past the threshold gives MANUAL_RECONCILIATION (`LOOKUP_THRESHOLD`).
   - E-4 accepts a visibility delay measured from `last_sent_at`.
   - `lookupDue` looks up one claimed row, never sends, and does not need the approval to be effective.
5. **`RunDueLookups`.**
   - Claims due UNKNOWN rows (SKIP LOCKED, lease 2 min, 50 per run) and looks each up.
   - Then makes a PARTIALLY_SUBMITTED version SUBMITTED when its last unknown item was found, audited as `shipping.version_completed`.
6. **Dispatch (NR-4, Q2, Q5).**
   - The round ends without waiting for an UNKNOWN item.
   - "Retry failed" picks FAILED_RETRYABLE and expired REQUESTING only.
   - `unknownCount` is in the round audit and in `GET .../submissions`.

## Fixes to existing tests (each listed; none loosened)
- `dispatch.test.ts` APR-06:
  - The UNKNOWN item is no longer retried within the round or by "retry failed" (`NOTHING_TO_DISPATCH` is asserted).
  - The scheduled lookup finds a verified ABSENT, which gives FAILED_RETRYABLE, and "retry failed" then sends exactly that item once.

## Actual tests, reviews, CI results and evidence
- **New tests** (Windows, disposable PostgreSQL 16.16, the injected test clock): `lookup-schedule.test.ts` **8/8**. It covers:
  - the slots and the catch-up;
  - OD-2;
  - the threshold rule;
  - the first lookup at 30 s, nothing due before, a failed lookup with the next slot, no send;
  - a day without runs: one catch-up, then MANUAL_RECONCILIATION;
  - OD-5 and NR-4 through a real dispatch: PARTIALLY_SUBMITTED, `unknownCount`, then SUBMITTED after the lookup;
  - two concurrent runs giving one lookup;
  - E-4 with a delay, before and after.
- **Catalogue statuses:**
  - **Executed:** ONE-64, ONE-65, ONE-66.
  - **Partly executed:** ONE-52 (RT-1 not built).

## Local CI
- **First run: exit 0.** db 283/283; API 783 passed, 6 skipped (Redis), 80 files; web 6/6. OpenAPI and web API types unchanged.
- **Second run, after the review fixes: exit 0.** db 283/283; API 785 passed, 6 skipped, 80 files; web 6/6. OpenAPI up to date; web API types unchanged.
- `lookup-schedule.test.ts` is **10/10** after the fixes: two more tests, the claim token with a deferred failing row, and a disabled account.

## Reviews
- **AI review** (separate context, model Sonnet, OP-5; read-only; ran no tests). Not Human Review.
- **Verdict: Ready after fixes.** No HIGH finding.
- **The review confirmed:**
  - the slot math and catch-up;
  - the threshold counting and its reset on a send;
  - rows from before 8b;
  - E-4 against the ADR;
  - the guard replacement is identical apart from OD-5, and its privileges are kept;
  - no comparison between the application clock and database time;
  - no deadlock in the lock order;
  - NR-4 touches only the unsettled list;
  - no `](` in the docs.
- **Fixed (MEDIUM-1):** a version could stay PARTIALLY_SUBMITTED with every item SUCCEEDED. The settle step read the results before locking the version, while a lookup's completion found the version still SUBMITTING. Settle now locks the version first.
- **Fixed (MEDIUM-2):** a row could be looked up twice, or a late answer written over another path's outcome.
  - The claim is now the run's token: `lookupDue` acts only on a row still claimed by that run.
  - A lookup's answer is not written when the row's status changed while the carrier was called.
  - A test covers the token.
- **Fixed (MEDIUM-3):** one failing row stopped the run. Each row is now isolated: it is counted as `ERROR`, released and deferred one hour. The CLI also isolates each shop. A test covers it.
- **Fixed (LOW):**
  - A row whose account is disabled or gone, or has no adapter, is not looked up with it and waits an hour. A test covers it.
  - The docs say the cron should run the built CLI under a non-overlapping lock, and that a crashed REQUESTING row is left to dispatch.
  - ONE-66 wording corrected; ONE-67 and ONE-68 recorded as "Partly executed".
- **Stated, not changed:** the claim query sorts in memory (`NULLS FIRST`) on a small partial set; the `isolate` helper couples the tests of the file.
- The fixes were not reviewed again.

## GitHub CI (PR #76)
- Runs #391 (push of `a7126ec`) and #392 (pull request) failed in the `e2e` job only. `verify` passed: db 283, API 791, web 6.
- **E2E-06** (`apps/web/e2e/approval.spec.ts`) still expected the Phase 8 behaviour:
  - a 5xx resent by the worker within the round;
  - the round ending SUBMITTED.
  Since 8a and 8b, both faults leave the items UNKNOWN, the round ends PARTIALLY_SUBMITTED, and only the scheduled lookups resolve them. No scheduler runs in the e2e environment.
- **E2E-05** failed only as a consequence: the spec's `beforeAll` ran again after the failure, and its first login of an already-enrolled user returned `mfa_required`.
- **Fix (test only; the assertion "exactly one waybill per approved order, no duplicate, every fault consumed" is unchanged):**
  1. E2E-06 waits for "Gửi một phần".
  2. It queues `carrier.lookups_due` the way the scheduler would, until the rows are SUCCEEDED (found) and FAILED_RETRYABLE (verified ABSENT).
  3. It clicks "Gửi lại đơn lỗi" and waits for "Đã gửi".
- Playwright is refused on Windows (ADR-018 D8.3), so this change is verified on GitHub CI only. It typechecks and lints locally.

## Proposed follow-ups (for the founder; none done by the agent)
1. 11.B.9: ResolveCarrierOutcome (MANUAL_RECONCILIATION and MANUAL_SUBMITTING), reconciliation requests.
2. Wiring the 30-second schedule at deployment (BullMQ `upsertSchedule` or a cron), with the other jobs of §8.
3. RT-1 together with the first W-1 list entry, when one is decided.

## Never recorded, never fabricated
- No secret or credential is recorded here. `docs/evidence/migration-0040/` and `apps/web/next-env.d.ts` were not read or changed. Test counts are from the runs above.
