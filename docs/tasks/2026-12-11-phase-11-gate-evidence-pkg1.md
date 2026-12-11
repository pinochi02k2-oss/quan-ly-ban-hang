# Task Record — gate evidence, package 1 (ONE-21, ROL-21, STP-07; STP-05 partly)

## Founder decision
- Plan approved on 2026-12-11 ("Duyệt theo đề xuất", Q1–Q4 as recommended):
  - Q1: overlap counts by sampling, stated as such.
  - Q2: STP-05 also for `ResolveCarrierOutcome`.
  - Q3: one PR.
  - Q4: ONE-21 recorded as partial if the "other version" path were unreachable. It was reachable.

## What changed (tests and documents only)
- No business code, no migration, no API change. `R13_SWITCHED_ON` stays `false`.
- **`file-b-start.test.ts`:**
  - ONE-21: after a File B start, an API submission of the same order through another batch is refused `ORDER_ALREADY_SUBMITTED` with zero carrier calls and no new row. The audit record names the live File B placeholder as the cause.
  - STP-05: under a new Idempotency-Key, the consumed challenge is refused, and a new challenge with the used code is refused with the failure recorded as `STEP_ALREADY_USED`. No time passes, so only consumption can refuse.
- **`resolution.test.ts` (STP-05):** a replay returns the first answer and leaves the resolution, audit and outbox counts unchanged; the same two refusals under a new key.
- **`support/concurrency.ts`:** `sampleOverlap` (samples `pg_stat_activity` while a pair runs and reports whether two transactions were open at once and whether a lock wait was seen) and `waitAnyLockWait`.
- **`dedicated-roles.test.ts` (ROL-21):** the 50-run series is sampled and fails if no lock wait is seen in any run.
- **`step-up.test.ts` (STP-07):**
  - Three 50-run series: one challenge twice, two challenges with one code, and login × step-up. In every run exactly one success and one exact refusal; each series fails without a lock wait.
  - Forced cases for step-up before step-up, login before step-up and step-up before login, each with the first transaction rolling back or committing; the first's outcome is asserted too.
- **TEST_STRATEGY:** ONE-21, ROL-21 and STP-07 are ✅ with their evidence; STP-05 is "Partly executed". The gate is 48 ✅ and 23 open of 71.

## Evidence figures (local run; sampled; they vary between runs)
- ROL-21: two open transactions in 50 of 50 runs; a lock wait in 50.
- STP-07: one challenge 50 and 49; two challenges 50 and 50; login × step-up 50 and 50 (open transactions, lock waits).

## Limits stated
- The counts are sampled indications, not exact begin-to-commit counts; the rows say so. A lock wait needs two transactions in conflict, so the validity check uses it.
- The login in flight of "login before step-up" is the single `UPDATE` that consumes the step, held open in a raw transaction, because the HTTP login cannot be held open from the test. The reverse case uses the real HTTP login.
- STP-05 stays partial: its third protected action, the hold resolution, is not built.
- Rate limits across 50 logins were fine locally; GitHub CI is the check on slower runners.

## Local CI
- First run (before the review fixes): exit 0; db 283/283; API 804 passed, 6 skipped, 82 files; web 6/6.
- **Final run, after the review fixes: exit 0.** db 283/283; API 804 passed, 6 skipped, 82 files; web 6/6.

## Reviews
- **AI review** (separate context, model Sonnet; read-only; ran no tests). Not Human Review.
- **Verdict: Not ready**, then fixed. No ✅ claim was accepted without the evidence.
- **HIGH, fixed:** the STP-05 "new key" refusals could pass because the clock had moved (challenge expired, code outside the window). The tests now move no time, and a new challenge with the used code is checked against the recorded `STEP_ALREADY_USED`.
- **HIGH, fixed:** STP-05 is "Partly executed", because the hold resolution is not built.
- **MEDIUM, fixed:**
  - ONE-21 asserts the audit cause (the live File B placeholder), as a control that the refusal is not a stale or unapproved item.
  - The sampler wording no longer claims a lower bound, and the validity check uses the lock wait.
  - STP-07 asserts the loser's exact reason, not only "one success".
- **MEDIUM, stated:** "login before step-up" emulates the login in flight by the consuming `UPDATE`.
- **LOW, fixed:** the redundant ternary; the first transaction's outcome is asserted; the sampler sleeps 1 ms between polls instead of `setImmediate`.
- **LOW, stated:** the CRLF warning on `concurrency.ts` is git normalising the file.
- The fixes were not reviewed again.
