# Task Record — ONE-06 restore drill, local with made-up data

## Plan
The founder (2026-12-18) said "làm lần lượt từ trên xuống dưới" for the open items: ONE-06, the R-13 switch, then D2. For ONE-06 the founder chose, through the question asked, "Làm trên máy, dữ liệu giả (khuyên dùng)":
- run on the Windows disposable PostgreSQL, without Docker or staging;
- fill a database at 0040 with made-up data, copy it, and migrate the copy;
- run the preflights and the regression;
- mark ONE-06 ✅ with limits.

The question offered `pg_dump`/`pg_restore` for the copy. Those binaries are not in the embedded PostgreSQL, so the copy is `CREATE DATABASE … TEMPLATE` instead. This is recorded as a limit, and BKP-01 covers the dump tools.

## What changed
- New `apps/api/test/restore-drill-one06.test.ts` (5 tests):
  - A database at 0040 is filled with triggers and foreign keys on: 4 tenants and 10,000 orders.
    - Batch 1 holds 9,000 results: 6,000 SUCCEEDED with shipments, and 1,000 each of FAILED_FINAL, FAILED_RETRYABLE and UNKNOWN_NEEDS_RECONCILIATION. The error codes are the ones the application wrote before 0048.
    - Batch 2 exports again the 1,000 orders that failed finally, and they succeed there.
  - The database is copied with TEMPLATE. On the copy:
    - preflight 0041 passes, then 0041 applies alone and the rest follow;
    - the index and the FK are valid;
    - probes (rolled back): a further FAILED_FINAL row is accepted, and a second live row is refused with `23505`;
    - the fingerprints of five tables are unchanged;
    - `preflightO08` gives O1 = 1,000 (blocking, as C-4 intends);
    - regression through the API: dispatch and ship, a rerun makes no call (APR-05), and a legacy success answers `alreadyDone`.
- `TEST_STRATEGY.md`: ONE-06 is ✅ with limits, and ONE-07 points to it.
- `PROJECT_STATUS.md`: the gate is 71 of 71 with limits, staging is still to do, and the R-13 switch stays off.
- `FOUNDER_DECISIONS_NON_CODE.md` D1 and D3 updated.
- `submission-channel.test.ts` (TRN-06): the branch "switch off ⇒ at least one gate row open" (a statement about the state of the day) failed once the gate was met, and was removed. The safety half is kept: switch on ⇒ every gate row is ✅. With the switch off nothing more is asserted, because a met gate does not turn it on.
- `PHASE_11_PLAN.md` P4: an update note was added; the original decision text is kept.
- Not edited:
  - ADR-016 (line 586 asks to measure the build on the restore-drill copy; the measurement is in TEST_STRATEGY);
  - `HANDOFF.md` (asked separately);
  - no migration and no application code.

## Local CI
- `npx vitest run test/restore-drill-one06.test.ts`: 5 passed, three times (the first run failed on a made-up `row_enc`, which was fixed).
  - Timings: fill 5–7 s; 0041 214–451 ms; 0042 to the last migration 394–737 ms.
- Mutation: when batch 2 re-exports the FAILED_RETRYABLE orders, all 5 tests fail and preflight P1 = 1,000. The source was restored afterwards.
- Full `npm run ci`, first run: it failed at `typecheck` (TS18048 on the fingerprint record). It was first misread as passing, because the wrapper printed the exit code of `echo`. The type was fixed. The second run failed one test, TRN-06 in `submission-channel.test.ts` (see above). After that fix, the third run: exit 0 (db 283; API 884 passed, 6 skipped; web 29).

## Reviews
Sonnet: "Ready after fixes". What was fixed:
- **HIGH:** the data could not violate the index (one result per order). Batch 2 now gives 1,000 orders a FAILED_FINAL row and a live row each.
- **MEDIUM:**
  - The duplicate count after the index build was tautological. It was replaced by insert probes that expect `23505` on the named index.
  - The last migration was hard-coded. It is now read from the migrations folder.
  - The `alreadyDone` path answers before the approval and live-row checks. This is now stated, and so is the fact that no legacy failed or unknown row goes through the application.
  - The header overstated "guarded path" and "every status". Both are now stated exactly.
  - The FAILED_RETRYABLE code was invented. The codes are now the pre-0048 ones: `HTTP_503`, `ABSENT_AFTER_UNKNOWN` and `SIM_REJECTED`.
- **LOW:** the timings are not asserted and say nothing about production size.
- **Docs:** ONE-07, PROJECT_STATUS item 8 and PHASE_11_PLAN P4 updated.
- Listed, not changed: HANDOFF, ADR-016 lines 586, 781 and 791, and the ADR-016 history appendix.

## Limits
- The data is made up, and the run was on a development machine. The same run on staging with a realistic data set is still to do, once staging exists (FOUNDER_DECISIONS A4).
- The copy was made with TEMPLATE, not with `pg_dump`/`pg_restore`.
- One machine; the timings are not asserted.
- The R-13 switch stays off. Turning it on is the founder's decision (D1).

## Founder decisions recorded in the same PR (2026-12-18)
- **D1, R-13:** "Giữ tắt". The switch stays off until the ONE-06 drill has also run on staging. Recorded in `FOUNDER_DECISIONS_NON_CODE.md` D1 and `PROJECT_STATUS.md`; no code change.
- **D2, `carrier.lookups_due`:** "Máy riêng + quyền admin (khuyên dùng)", chosen from three options. The other two were rejected: a scheduler role (new ADR) and a `SECURITY DEFINER` shop list. Recorded in D2. `DEPLOYMENT_AND_OPERATIONS.md` §8.1 gained a checklist for the scheduler host. Nothing is installed; installing it is part of the deployment and needs its own go-ahead.
