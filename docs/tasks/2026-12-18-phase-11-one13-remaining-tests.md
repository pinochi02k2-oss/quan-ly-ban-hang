# Task Record — ONE-13: the remaining branches

## Plan
Founder (2026-12-18, "viết thêm test còn thiếu cho one 13"): cover what the O-08 change left untested.

## What changed
- `submission.test.ts`: three tests: an OPEN hold refuses first and closes nothing; after the closure a regenerated version is approved and its item reaches the carrier once; a payment verified during the carrier call ends SUCCEEDED with one carrier order and one post-submission exception.
- `SubmitApprovedItem`: **a fix found by the second test.** After a closure on the approval-refusal path the order's current version still listed the order as already submitted (it was regenerated while the row was live), and nothing rechecked it, so the order could not be approved again without a manual recheck. `closeFailedRetry` now returns whether it closed the row, and the caller rechecks the order's version after the commit (the `STALE_ITEM` path already did).
- ADR-016 amendment C-3: one sentence on the recheck (no change of rule). TEST_STRATEGY ONE-13 row rewritten.

## Local CI
- `npx vitest run test/submission.test.ts`: 21 passed (6 of them ONE-13).
- Full `npm run ci` exit 0 (db 283, API 874 passed with 6 skipped, web 29), after replacing a direct assignment of `createOrder` (refused in the full run) with `Object.defineProperty`.

## Reviews
Sonnet: "Ready", no HIGH or MEDIUM. Checked: the recheck slot cannot be overwritten; `MarkStaleVersions` never restales a SUBMITTING or PARTIALLY_SUBMITTED version; the unreachability claim holds. Fixed: variable `v2` renamed `v3`; the ADR sentence no longer says "no change of rule"; the TEST_STRATEGY wording on the unreachable refusals. Left (LOW, same as the existing `STALE_ITEM` path): a recheck of an APPROVED version can invalidate other orders whose content changed; if the recheck throws after the commit the caller gets an error although the row is closed.

## Limits
- `VERSION_NOT_CURRENT` and `VERSION_NOT_SUBMITTABLE` cannot be reached through the public path for an item with a carrier row (a leaving version always invalidates its approving decision first); kept as defensive triggers, untested.
- The in-flight payment test wraps the simulator's `createOrder`; it shows the order, not timing under load.
- GitHub CI not yet run.
