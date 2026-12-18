# Task Record — db:preflight-o08 (ADR-016 C-4) and ONE-22 gate stamp

## Plan
Founder (2026-12-18, "tiếp tục các bước tiếp theo"): two items left after PR #106. (1) Stamp ONE-22 with its GitHub CI runs. (2) Write the read-only check that ADR-016 C-4 describes (legacy FAILED_RETRYABLE rows without a marker must not meet the O-08 rule); HANDOFF listed it under "Not done".

## What changed
- `TEST_STRATEGY.md` ONE-22: ✅ with limits (GitHub CI runs #502, #503, main #504). `PROJECT_STATUS.md` and `FOUNDER_DECISIONS_NON_CODE.md` D1: gate 70 of 71, only ONE-06 open.
- `packages/db/src/preflight-o08.ts` (`preflightO08`, exported from `@lsc/db`) and `src/cli/preflight-o08.ts`; npm scripts `preflight-o08` and `db:preflight-o08`. O1 (blocking): API rows in FAILED_RETRYABLE, no `uncertain_at`, created before 0048 was applied (all such rows when 0048 is not recorded); it over-counts on purpose. O2 (listed): rows closed by O-08. Read-only transaction, always rolled back, table owner, as the 0041 preflight.
- Test O08-PF1 in `submission.test.ts` (title "O-08 C-4 db:preflight-o08 …"); `DEPLOYMENT_AND_OPERATIONS.md` §10 names both preflights.
- ADR-016 C-4 was not edited (it already requires the check); no migration, no route.

## Local CI
- `npx vitest run test/submission.test.ts -t preflight-o08`: 1 passed; with the marker condition inverted it fails (source restored).
- Full `npm run ci` exit 0 before the review fix (db 283, API 879 passed with 6 skipped, web 29); after it: exit 0 again (same counts); mutation back to 0046 caught.

## Reviews
Sonnet: "Ready after fixes", no HIGH. Fixed (MEDIUM): the cutoff was migration 0046, which only added the marker columns; the application writes the marker only since 0048 (its grant), so a row from between 0046 and 0048 could be unmarked and still risky; the cutoff is now 0048. A test row dated between the two cannot exist on a disposable database (0046 and 0048 are applied in one transaction, same `applied_at`; seen when the test tried it, and a mutation back to 0046 was not caught that way), so the test asserts the query names 0048. Confirmed: the migration names, `source = 'API'`, not excluding verified rows, the over-count, no secret in errors, the gate count consistent in the three files. Fixed (LOW): the test name in this record.

## Limits
- Not run against `lsc_dev` or any real database: running `db:*` is the founder's step.
- O1 uses `created_at` against the time 0048 was applied; a row created before 0048 whose only failures came later is counted too (a person checks it).
