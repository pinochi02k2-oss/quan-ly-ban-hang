# Task Record — queue tests on a database of their own (QUE-01..05)

## Founder decision
- Plan approved 2026-12-12 ("Duyệt theo đề xuất", Q1–Q3): whole `queue.test.ts`, new branch from `origin/main`, one PR.

## Cause (consistent with the diagnostics of PR #92, run #446; the mechanism is inferred, the fix is unproven until GitHub CI)
- QUE-05's event was `processing` with `runs 0`; 3104 older due outbox rows existed; the BullMQ queue held 2781 failed jobs. `outbox_claim` takes any tenant's due events, the shared test database keeps thousands of rows other files never complete, and the file's workers have no handler for their topics, so each foreign job failed and was retried ahead of ours.

## What changed
- `apps/api/test/queue.test.ts`: `beforeAll` creates `createIsolatedDatabase('queue')` (as `outbox.test.ts`), `admin` and `db` point at it, `afterAll` closes both and drops it. Relay batch 50, the 15 s wait and the diagnostic message are unchanged.
- `docs/TEST_STRATEGY.md`: QUE-05 row notes the isolation.

## Limits
- Not run locally: no Redis here (the suite is skipped) and Docker needs a separate permission. Typecheck, lint and the local CI (suite skipped) only. Acceptance: three consecutive green GitHub runs of the queue suite; if it is red again, the diagnostic message names the cause.
