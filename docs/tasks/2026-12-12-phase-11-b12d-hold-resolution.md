# Task Record — 12d: resolving an order hold

## Founder decision
- Plan approved 2026-12-12 ("Duyệt theo đề xuất", Q1–Q5): step-up target type `order` instead of `shipment`; two decisions (`EXTRA_WAYBILL_CANCELLED`, `NO_DUPLICATE`) that create or change no carrier row; the read route `GET /orders/:id/hold` inside 12d; separation of duties = A-5 on all carrier rows of the order plus H-3 (nobody with an event on the case); after 12d, report the gate, update `PROJECT_STATUS.md` and `HANDOFF.md` only on a yes, and do not switch R-13 on.

## What changed
- ADR-016 amendment of 2026-12-12: H-6 (the resolution), H-5 reworded (the limit it described ended).
- `PROTECTED_ACTIONS`: `shipment_hold_resolve` now has `targetType: 'order'` (the hold belongs to the order, HD-1). No other action changed; `step-up.test.ts` only used `shipment` as a wrong type for another action.
- `ResolveHold` (`application/hold-resolution.ts`): step-up, shared role lock (O-21), order row `FOR UPDATE`, hold row `FOR UPDATE`, separation of duties with the `NO_ELIGIBLE_RESOLVER` answer (O-25), evidence file, RESOLVED event, hold update (the 0052 guard refuses it without the event), audit `order.hold_resolved`, outbox `order.hold_resolved`. A refusal rolls back (the step is not consumed) and is audited as `order.hold_resolution_refused`.
- `ReadOrderHold`: the hold and its events, no file bytes or storage key (`hasEvidence` only).
- Routes `POST /orders/:id/hold-resolution` and `GET /orders/:id/hold` in `OrderHoldsController`; worker handler for `order.hold_resolved`.
- `domain/hold-resolution.ts` (role rules, decisions); `OrderHoldRepository` gained `orderExists`, `resolve`, `sodRefusal`, `anotherEligibleResolver`, `events`, `rowOf`. No migration: the 0052 grants and guard already allow the update.
- Tests: `order-hold-resolution.test.ts` (HOLD-15 … HOLD-21, 7 tests). OpenAPI and the web `api-types.ts` regenerated.
- Docs: TEST_STRATEGY (HOLD-15 … 21, STP-05 ✅, STP-01 note), SECURITY_AND_PRIVACY, API_SPECIFICATION, HOLD_DESIGN_12A §6 note.

## Limits (stated, not hidden)
- **STP-01 stays "Partly executed":** "without a code" and "a member with `totp_enabled` but no code" are `400` by the body schema for all three actions, and no test of a `401` for them exists for any action. The row's wording needs a founder decision (accept 400, or ask for a 401 from the verifier).
- HOLD-18 shows the reporter and the dispatch requester by tests; the creator and the reconciliation requester are in the same query (`sodRefusal`, `anotherEligibleResolver`) without a test of their own.
- HOLD-21 is one observed wait, not a stress run of resolution against report or submission.
- Reading a stored evidence file is not built: only whether one exists. Keeping the late waybill instead of LSC's own is not built.
- The routes must not be given to real users yet; the R-13 switch stays off. No `HANDOFF.md` edit without a yes.

## Gate
- STP-05 ✅. TRN-06: 71 rows, 63 ✅, 8 open (ONE-06, 13, 18, 22, 30, ROL-36, STP-01, STP-08).

## Local CI
- `npm run ci` exit 0 (db 283, API 853 passed with 6 skipped, web 6), run again after the review fixes (see the end of this record). The first run failed two cross-tenant tests: `GET /orders/:id/hold` checked the permission before the order lookup (403 for another shop's order); the permission is now checked after the order is found, as in the other resolution routes.

## Reviews
- Separate-context review (Sonnet): "Ready after fixes", no HIGH. Fixed: a test that two holders who are both excluded (one dispatched, one reported) get `NO_ELIGIBLE_RESOLVER` (the exclusion list of `anotherEligibleResolver` was untested); the exact rule asserted (`CREATOR`: the rows a dispatch creates are created by the dispatcher, so that rule answers before `DISPATCH_REQUESTER`) and the TEST_STRATEGY wording aligned; a refused attempt leaves its challenge unconsumed (asserted); HOLD-20 labelled a pure-function test; the mangled STP-05 sentence; stale text in SECURITY_AND_PRIVACY, ADR H-3 and HOLD-14; `stepUpStep` no longer returned by `GET /orders/:id/hold`.
- Not changed: the consumed-challenge case in HOLD-16 shares a time step with the used code, so it does not show the challenge check alone (the new-challenge case shows `STEP_ALREADY_USED`); the replay check in HOLD-15 counts hold events only, not audit and outbox rows.
