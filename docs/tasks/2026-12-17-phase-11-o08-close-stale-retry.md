# Task Record — O-08: closing a FAILED_RETRYABLE row whose item can no longer be sent

## Plan
Founder decisions of 2026-12-17: option A of `docs/phase-11/O08_PLAN.md` ("duyệt phương án A"), then `APPROVAL_INVALIDATED` added to the triggers (asked during the work: the tests showed it is the refusal a retry meets after the recheck).

## What changed
- `SubmitApprovedItem.closeFailedRetry`: on `STALE_ITEM`, `APPROVAL_INVALIDATED`, `VERSION_NOT_CURRENT`, `VERSION_NOT_SUBMITTABLE` (not under an OPEN hold) a FAILED_RETRYABLE row is closed FAILED_FINAL `STALE_AFTER_FAILURE` when nothing can exist at the carrier (never uncertain; or verified absent with no later send, or a later send that failed with a declared pre-send error). Audit `shipping.retry_closed_stale` with the basis; `finish()` adds its usual audit and `carrier.item_failed`. Nothing is sent; the answer stays REFUSED.
- ADR-016: amendment of 2026-12-17 (C-1 … C-4), O-08 marked decided in §3.2, §6 and §8; a stale line reference in §3.2 replaced.
- `O08_PLAN.md` status; TEST_STRATEGY ONE-13 row; three tests in `submission.test.ts` (one rewritten).
- No migration, no route, no web change.

## Local CI
- Before the review fix: `npm run ci` exit 0 (db 283, API 870 passed with 6 skipped, web 28).
- After the review fix: `npm run ci` exit 0 (db 283, API 871 passed with 6 skipped, web 28).
- Mutation check: replacing the no-later-send comparison with `true` fails the O-08 test (source restored).

## Reviews
- Plan review (Sonnet): "Not ready", fixed before the founder's decision (see the plan's Task Record).
- Code review (Sonnet): "Ready after fixes", no HIGH. Fixed: a verified row resent and failed cleanly had no exit; such a send can only be a declared pre-send error (W-1: any other retryable failure goes UNKNOWN), so it is now closed with basis `ABSENCE_VERIFIED_LATER_SEND_PRE_SEND`, and the never-uncertain branch is reachable for adapters with pre-send errors (tested with overridden capabilities); test title and loose reason assertion fixed; stale ADR line reference fixed. Left: `last_error_code` is overwritten by `STALE_AFTER_FAILURE` (the previous code stays in the audit log).

## Limits
- No test of an OPEN hold refusing first, of `VERSION_NOT_CURRENT` / `VERSION_NOT_SUBMITTABLE` themselves, or of a new version's item submitted after the closure.
- The simulator declares no pre-send errors; the pre-send tests override its capabilities.
- Legacy rows (before 0046): the preflight query is described in the ADR (C-4) but not written; no real database exists.
- GitHub CI not yet run.
