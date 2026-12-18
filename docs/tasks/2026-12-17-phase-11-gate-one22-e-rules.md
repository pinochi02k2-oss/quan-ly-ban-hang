# Task Record — gate row ONE-22: E-1, E-2 and E-5 asserted one by one

## Plan
- ONE-22 was "Partly executed": E-3, E-4 and the visibility delay were asserted, E-1, E-2 and E-5 were said to hold "by construction" and were not asserted. Of the four open gate rows (ONE-06 restore drill, ONE-13 and ONE-18 depending on O-08 or on concurrency work, ONE-22) this is the one that can be closed by a test alone, with no code change.
- The test drives the system's ABSENT lookup (`SubmitApprovedItem.absent`, R-12). ADR-016 W-2 requires E-1 … E-5 for a person's ABSENT too; that path (`ResolveCarrierOutcome`) is unchanged and still not asserted for E-1, E-2, E-5.

## What changed
- One test in `apps/api/test/submission.test.ts`: E-1 as a refusal (an uncertain row is refused `SHIPPING_ACCOUNT_MISMATCH` through another account of the same carrier; zero calls on either simulator; row untouched), the audit of the verified ABSENT (criteria all true, the row's own account, carrier and exact client order code) as a regression guard, and E-5 as the database refusing a duplicate client order code in the shop. The test creates a second GHN account in the shared world; it is the last test of the file.
- `docs/TEST_STRATEGY.md` ONE-22 row updated. No source code, migration or API change.

## Local CI
- `npx vitest run test/submission.test.ts -t ONE-22`: 1 passed. Full `npm run ci` exit 0 (db 283, API 868 passed with 6 skipped, web 28).

## Limits
- The row stays "Partly executed" until GitHub CI has run the test.
- Mutation check done: with the `SHIPPING_ACCOUNT_MISMATCH` refusal disabled the test fails (source restored). Not done and not caught: deleting the `e1`/`e2` comparisons in `absent()` leaves the test green, because no negative case exists and `e5` is hard-coded; `lookupDue` and the cross-carrier case are not covered.

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH. Fixed: the row wrongly said E-1, E-2, E-5 are not criteria of a person's ABSENT (ADR-016 W-2 says they are; the earlier wording is restored: not asserted); the claims for E-2 and E-5 are reworded to guards (see Limits). Left: the distinct-code assertion only echoes the function's inputs.
