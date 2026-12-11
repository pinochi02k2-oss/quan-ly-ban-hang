# Task Record — gate evidence, package 3d (resolution: ONE-23, 24, 26, 28, 29)

## Founder decision
- Plan approved on 2026-12-12 ("Duyệt theo đề xuất", Q1–Q4):
  - Q1: tests for ONE-23, 24, 26, 29; ONE-30 (the `AWAITING_INDEPENDENT_RESOLVER` view) is a later code package.
  - Q2: ONE-28 stays partial if `RESOLVER_ROLE_MISSING` cannot be reached.
  - Q3: stop and report if the operator or separation-of-duties setup cannot be built with the existing helpers.
  - Q4: one PR; commit and push after green local CI and review (delegation of 2026-12-12).
- Change while implementing: `RESOLVER_ROLE_MISSING` is reachable through the real path (a resolution authenticated before a revocation waits for the role lock and then sees the loss), so ONE-28 goes ✅ instead of staying partial.

## What changed (tests and documents only)
- No business code, no migration. `R13_SWITCHED_ON` stays `false`.
- `resolution.test.ts`:
  - ONE-24 / ONE-26: with the resolver as the only holder of the role, the creator of a File B placeholder and a requester of a dispatch of the item are refused `NO_ELIGIBLE_RESOLVER` (rule `CREATOR`, `DISPATCH_REQUESTER` in the audit); once another enrolled holder exists, `SEPARATION_OF_DUTIES`; no resolution row is written.
  - ONE-29 / ONE-28: a resolution that starts while a revocation holds the role lock waits (shown in `pg_locks`), then is refused `RESOLVER_ROLE_MISSING`, audited, nothing written.
- `import-operator-block.test.ts` (ONE-23): `carrier.reconciliation.resolve` cannot be authorized as a service scope; an assigned operator is refused on the step-up challenge and on the resolution route of a real result (403); a shop owner without the role is refused 403 `FORBIDDEN`.
- TEST_STRATEGY: ONE-23, 24, 26, 28 and 29 are ✅. The gate is 61 ✅ and 10 open of 71.

## Limits stated
- ONE-30 is not built; it stays 📝.
- The File B placeholder and its request are written directly (the start and the request route are tested elsewhere); the request is opened with the acting user set, as the O-13 trigger requires.
- "Only an enrolled holder counts as eligible" is part of the predicate (`totp_enabled`); the second holder in the test is logged in once to enrol.
- The operator is refused `OPERATOR_NOT_ALLOWED` at the step-up challenge and `FORBIDDEN` at the route; the operator branch of the use case is unreachable because an operator never holds the permission (defence in depth).
- GitHub CI not yet run.

## Local CI
- `npm run ci` exit 0 (db 283/283, API 819 passed with 6 skipped, web 6/6); after the review fixes `resolution.test.ts` and `import-operator-block.test.ts` passed three times (24/24); the full CI was re-run after the fixes: exit 0, same counts.

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH.
  - M1 (fixed): the scope assertion now pins `SCOPE_NOT_DELEGABLE`. M2 (fixed): the challenge is pinned to `OPERATOR_NOT_ALLOWED` and the route to `FORBIDDEN`, with the reason stated.
  - M3 (fixed): the order stays locked is now asserted (a new submission of the item returns the live row, no carrier call). M4 (fixed): the `REQUESTER` rule is asserted in the audit.
  - LOW (fixed): the hook test fails fast if the revocation ends before the hook; the revoke of the second holder is asserted.
