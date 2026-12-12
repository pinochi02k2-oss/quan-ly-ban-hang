# Task Record — STP-08: lock order of the step-up actions

## Founder decision
- Plan approved 2026-12-12 ("Duyệt theo đề xuất", Q1–Q3): accept STP-08 ✅ with the stated limits; all four parts in one PR; then `PROJECT_STATUS.md` for 11.B and one `HANDOFF.md` update for 13a, ROL-36 and STP-08 (asked first).

## What changed
- Tests only; no product code, no migration, no route (no OpenAPI change).
- `apps/api/test/support/call-order.ts`: the spy helper of the File B start order test, shared.
- `resolution.test.ts` (STP-08, `ResolveCarrierOutcome`) and `order-hold-resolution.test.ts` (STP-08, `ResolveHold`): the first call of each lock step, in order, against Round 27 BP; one shared role lock and no exclusive one; no `tenant_members` lock; no policy head; audit after the step-up and every row lock.
- `order-hold-resolution.test.ts`: a revocation of the hold resolver role while a hold resolution holds the shared role lock waits and then runs; the resolution commits; the member can no longer ask for a challenge (403).
- Docs: TEST_STRATEGY row STP-08 ✅ with its limits.

## Finding
- The real order equals the BP table in both actions. Nothing had to be changed in the code.

## Limits (stated)
- Spies on application ports: the advisory audit lock taken by the trigger is shown as the `AuditLog.record` call only.
- `ResolveCarrierOutcome` locks no order row.
- The enrolment case has little overlap; each later action needs its own proof.

## Gate
- STP-08 ✅: of the 71 PC-5 gate rows (the TRN-06 gate of ADR-016, as counted in the earlier Task Records), 67 ✅ and 4 open (ONE-06, 13, 18, 22). Other ONE rows outside that gate keep their own status.

## Local CI
- `npm run ci` exit 0 (db 283, API 867 passed with 6 skipped, web 6). The first run had one failure in `file-b-placeholder.test.ts` (an UPDATE that should have been refused resolved); it passed alone and in the second full run. Nothing in this change touches it (each test file has its own app; the spies are restored); not explained, watched.
- Rerun after the review fixes: exit 0 (db 283, API 867 passed with 6 skipped, web 6).

## Reviews
- Separate-context review (Sonnet): "Not ready" (no HIGH). Fixed: the `tenant_members` row lock (`lockMembership`) is now spied and asserted absent in both tests, and the wording no longer names `lockRoleChanges` as rank 4; the collision test releases its gate in `finally` and races the pid against the request, and the patched property is writable; the carrier test asserts no order lock; the doc says only the named calls are spied.
