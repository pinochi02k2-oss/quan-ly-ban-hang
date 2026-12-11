# Task Record — gate evidence, package 3a (ONE-11, ONE-14)

## Founder decision
- Plan approved on 2026-12-12 ("Duyệt theo đề xuất", Q1–Q4):
  - Q1: the R-12 package split into 3a (tests only) and 3b (O-07 / ONE-25, its own design plan).
  - Q2: ONE-14 goes ✅ only if all four clauses have a test.
  - Q3: the rest of ONE-13 waits for the O-08 design.
  - Q4: one PR.

## Findings that shaped the split
- ONE-25 (O-07): `CheckPostSubmissionChange` reads shipments only and returns `opened: 0` when none exists; exceptions hang on `shipment_id`. Covering REQUESTING, SUCCEEDED without shipment, FAILED_RETRYABLE, UNKNOWN, MANUAL_RECONCILIATION and MANUAL_SUBMITTING needs a storage decision and a trigger channel (ADR-016 O-07, open). Package 3b.
- ONE-13, the rest (O-08): the path after a retry refused `STALE_ITEM` (lookup, then close) is an open design. Not in 3a.

## What changed (tests and documents only)
- No business code, no migration. `R13_SWITCHED_ON` stays `false`.
- `submission.test.ts`:
  - ONE-14 also covers a create call that throws (`NETWORK`).
  - ONE-11: a 5xx marks the row UNKNOWN; with the lookup down nothing is sent although a rejection is queued; the lookup verifies the absence; the resend is rejected and the row ends FAILED_FINAL (attempts 2, both marks set, no carrier order, no further call). For a marked row without the verified absence the database refuses FAILED_FINAL (23514).
  - ONE-14: a garbled answer and a duplicate code mark the row at attempts = 1; the mark survives the lookup, the resend and the success unchanged; the database refuses clearing it.
- TEST_STRATEGY: ONE-11 and ONE-14 are ✅. The gate is 52 ✅ and 19 open of 71.

## Limits stated
- The simulator's fault queue is consumed in order (create and lookup faults are separate pools); the tests queue exactly what they consume. `faults([])` is refused by the controller (`.min(1)`), so it is not used to reset.
- FAILED_FINAL frees the order by design (the unique index excludes it, ONE-04). What the tests show is the guard that makes FAILED_FINAL safe on a marked row: it needs the verified absence, on the application path (the lookup comes first, nothing is sent while it is down) and on the database path (`carrier_batch_results_r12_backstop`).
- ONE-11 does not combine a retried row with a carrier order that exists; that case is the lost-answer tests (SHP-01) and the duplicate code of ONE-14. A rejection after a lookup that finds the order does not happen: a found order is SUCCEEDED.
- ONE-14: lookup exhaustion (`LOOKUP_THRESHOLD`, marked with `uncertain: true`) is covered by `lookup-schedule.test.ts` for the schedule and not re-asserted for the mark here.
- GitHub CI not yet run.

## Local CI
- `npm run ci` exit 0 twice, before and after the review fixes (db 283/283, API 815 passed with 6 skipped over 82 files, web 6/6).

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH.
  - M1 (fixed): `faults([])` is refused by the controller; the calls are removed and the Task Record says so.
  - M2 (fixed): the Task Record misdescribed the order lock after FAILED_FINAL; reworded (FAILED_FINAL frees the order by design; the guard is the verified absence).
  - M3 (stated): ONE-11 does not combine a retried row with an existing carrier order; named in Limits.
  - M4 (fixed in part): a create call that throws (`NETWORK`) is now tested; lookup exhaustion is named as covered elsewhere.
  - LOW 5 and 6 (fixed): the constraint name `carrier_batch_results_r12_backstop` and the trigger message are pinned in the assertions.
