# Task Record — 13a: the AWAITING_INDEPENDENT_RESOLVER view (ONE-30)

## Founder decision
- Plan approved 2026-12-12 ("Duyệt theo đề xuất", Q1–Q4): 13a first (then ROL-36, STP-08, `PROJECT_STATUS.md`); a separate route `resolution-status`; permission `shipments.dispatch` checked after the row is found.

## What changed
- `ReadResolutionStatus` (in `application/resolution.ts`) and `GET /carrier-results/:id/resolution-status`: the row's status, its open reconciliation request, and `awaitingIndependentResolver` (a manual row and nobody could resolve it now, using the existing `anotherEligibleResolver`). Read only, no lock; a warn log when true, at most once per ten minutes per row and process (ADR-016 O-25: "logged as a known operational limit"; a polling screen must not flood the log). No evidence, no storage key. No migration.
- Tests: `resolution-status.test.ts` (4). OpenAPI and the web `api-types.ts` regenerated.
- Docs: TEST_STRATEGY ONE-30 ✅, API_SPECIFICATION, ADR-016 O-25 note.

## Limits
- Of the exclusions of the separation of duties only the creator branch is shown for the view; the requester and dispatch-requester branches share the query (ONE-26 shows the POST answer). With no open request the future requester is not excluded yet, so the view may say "resolvable" for a lone holder who would be excluded once they open the request.
- The permission is `shipments.dispatch` (decision Q3); a pure resolver who lacks it cannot read the view. A founder decision if resolvers should see it too.
- The log line is not asserted by a test.
- Web screens for the view are not built.

## Gate
- ONE-30 ✅: 71 rows, 65 ✅, 6 open (ONE-06, 13, 18, 22, ROL-36, STP-08).

## Local CI
- `npm run ci` exit 0 (db 283, API 856 passed with 6 skipped, web 6) before the review fixes; run again after them: exit 0 (API 857 passed with 6 skipped).

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH. Fixed: a test of the creator exclusion for the view (the only enrolled resolver excluded: still waiting; a second one ends it); the 403 test is labelled a permission refusal, not an SoD proof; the log is throttled; a stale test comment. Noted, not changed: the `shipments.dispatch` permission and the no-open-request nuance (both in Limits).
