# Task Record: phase-11-b9b-resolve-outcome (2026-12-11)

## Task ID, agent identity and role
- Task ID: `phase-11-b9b-resolve-outcome` (Phase 11 step 11.B.9b: the reconciliation request route and ResolveCarrierOutcome; no migration)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop side session started by session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer. Reviewer: a separate-context AI agent on model Sonnet (OP-5). Not Human Review; the founder reviews the diff (FQ-2).

## Original request (founder's words, quoted)
- "Duyệt theo đề xuất" (2026-12-11) to the 11.B.9 plan, Q1–Q7. Then "Bắt đầu 9b".
- Evidence size: the founder chose "Giảm bằng chứng còn 2 MB (Recommended)" (2026-12-11). This amends Q5 (5 MB), so the API-wide 3 MB body limit of SR-05 stays unchanged.

## Task scope
- Code:
  - `shipping/domain/resolution.ts`: resolver roles, evidence types and size, magic bytes;
  - `ResolutionRepository` and `PgResolutionRepository`;
  - `OpenReconciliationRequest` and `ResolveCarrierOutcome` (`shipping/application/resolution.ts`);
  - `ResolutionsController` (two routes);
  - module wiring;
  - the tenant entity kind `carrier_result` (decorators; cross-tenant world fixture).
- Tests: new `resolution.test.ts`; cross-tenant probe fixture.
- Docs: `API_SPECIFICATION.md`, `EVENT_CATALOG.md`, `TEST_STRATEGY.md`, `docs/api/openapi.json` and `apps/web/src/lib/api-types.ts` (generated), this record.
- The `HANDOFF.md` commit of 11.B.9a (`dac74ed`) is on this branch already.
- Out of scope:
  - the hold resolution and `read_evidence` (Q2, Q7);
  - the `AWAITING_INDEPENDENT_RESOLVER` view (ONE-30);
  - the web screens;
  - the R-13 switch;
  - any persistent database.

## Granted permissions, gates and resource limits
- The plan above. No migration. No commit, push, PR or merge without the founder's permission for each.
- No `npm run db:*`, no `lsc_dev`, no Docker.

## What changed
1. **`POST /carrier-results/:id/reconciliation-requests`** (`shipments.dispatch`, not an operator).
   - A request for a MANUAL_RECONCILIATION or MANUAL_SUBMITTING row, as the acting user.
   - Refused with `REQUEST_ALREADY_OPEN` or `RESULT_NOT_RESOLVABLE`.
   - Audited as `carrier.reconciliation_requested` (`by: USER`).
2. **`POST /carrier-results/:id/resolution`** (ResolveCarrierOutcome).
   - **Before the step-up:**
     - the row must exist (404, so another shop's id is 404 for anyone);
     - the permission `carrier.reconciliation.resolve`, checked in the use case so the cross-tenant probe sees 404;
     - the operator refusal;
     - the evidence: decoded size at most 2 MB, magic bytes matching PNG, JPEG or PDF;
     - the shape of FOUND and of ABSENT.
   - **One transaction:**
     1. Step-up (`carrier_outcome_resolve`).
     2. The role lock, shared.
     3. The resolver role, no other carrier role, `shop_owner` or `shop_manager` (O-21, A-3, A-4).
     4. The version, then the row: the File B import's order, so the two never wait in a cycle.
     5. The request: open, and of this row.
     6. SoD (O-13, A-5): `SEPARATION_OF_DUTIES`, or `NO_ELIGIBLE_RESOLVER` when no independent eligible member exists.
     7. CONFIRMED_ABSENT only with a verified E-4 declaration (Q3; never a File B placeholder, W-2). FOUND with an unused waybill.
     8. The evidence file in `stored_files`.
     9. The resolution; then the row moves: SUCCEEDED with waybill, COD and `CARRIER_COD_MISMATCH` when it differs, or FAILED_FINAL with `absence_verified_at`.
     10. The request is closed.
     11. The version: PARTIALLY_SUBMITTED → SUBMITTED (OD-5), or a current FILE_B version in SUBMITTING with no placeholder left → SUBMITTED.
     12. The outbox: `carrier.item_succeeded` (shipment) or `carrier.item_failed`, plus `carrier.cod_mismatch` when the COD differs.
     13. The audit `carrier.outcome_resolved`, with the step.
   - **Refusals of the resolver** roll back (the step is not consumed) and are audited as `carrier.resolution_refused` in their own transaction.
3. **Cross-tenant probe:** the entity kind `carrier_result` and the tenant B fixture row `bResult`.

## Actual tests, reviews, CI results and evidence
- **New tests** (Windows, disposable PostgreSQL 16.16): `resolution.test.ts` **9/9** after the review fixes (8/8 before; the added test covers E-3, the E-4 delay and WAYBILL_IN_USE). It covers:
  - FOUND with the step, the request, the audit, the shipment and the COD mismatch events, and a replay;
  - the evidence checks and a wrong code (401);
  - CONFIRMED_ABSENT refused without E-4 and accepted with it;
  - X-6 and one open request;
  - a lost `shop_manager` (`RESOLVER_NOT_ELIGIBLE`, audited, role kept);
  - the requester: `NO_ELIGIBLE_RESOLVER`, then `SEPARATION_OF_DUTIES`, then an independent resolver completes a placeholder (never ABSENT);
  - ONE-29 forced (a revocation waits for a running resolution);
  - the pure role order.
- The cross-tenant probe, step-up and `resolution-schema` together: **18/18**.
- **Catalogue statuses:**
  - **Executed:** ONE-15, ONE-27, ONE-49, ONE-58 (ONE-24 partly, see the review).
  - **Partly executed, with what is missing:**
    - ONE-23: the operator refusal is not tested.
    - ONE-26: one variant of "every holder is excluded".
    - ONE-28: `RESOLVER_ROLE_MISSING` through the pure check only.
    - ONE-29: one direction.
    - STP-01: the hold resolution is a later step.
  - **Unchanged:** ONE-30 (📝: the view is not built).

## Local CI
- **First run: exit 0.** db 283/283; API 799 passed, 6 skipped (Redis), 82 files; web 6/6.
- **Second run, after the review fixes: exit 0.** db 283/283; API 800 passed, 6 skipped, 82 files; web 6/6. OpenAPI regenerated and up to date; web API types regenerated (`api-types.ts` matches).

## Reviews
- **AI review** (separate context, model Sonnet, OP-5; read-only; ran no tests). Not Human Review.
- **Verdict: Ready after fixes.** No HIGH finding.
- **The review confirmed:**
  - 404 before 403 leaks nothing across shops;
  - evidence and shape are checked before the step-up;
  - commit-then-refuse;
  - refusals rolled back and audited separately;
  - no lock cycle with the File B import, the lookups, dispatch or grant and revoke;
  - the SoD SQL;
  - the version settling;
  - the idempotency;
  - docs match the code.
- **Fixed (MEDIUM-1):** a person's CONFIRMED_ABSENT checked only that a declaration existed. It now also refuses inside the declared visibility delay (from `last_sent_at`) and after a DUPLICATE_CLIENT_ORDER_CODE answer (E-3), as 8a does for lookups. A test covers each.
- **Fixed (MEDIUM-2):** the `carrier.item_succeeded` payload lacked `late`. It now carries `late` (the version not current, or its approval not effective), so the worker runs the post-submission COD check, as for a late File B import (OD-7 (5)). A test asserts `late: false` on a current version.
- **Fixed (LOW):**
  - `codAccepted` accepts no leading zeros, so there is no false COD mismatch.
  - The base64 must be strict (alphabet and padding).
  - A concurrent waybill collision on the unique index answers `409 WAYBILL_IN_USE`, not 500, and a test covers WAYBILL_IN_USE.
  - The version event says the item was resolved by a person, and `shipping.version_completed` is audited.
  - `anotherEligibleResolver` filters on the tenant explicitly.
  - ONE-24 is downgraded to "Partly executed": the use case shows only the requester rule.
- **Stated, not changed:** untested cases remain:
  - REQUEST_NOT_OPEN;
  - the exact evidence limit;
  - the PARTIALLY_SUBMITTED → SUBMITTED and FILE_B SUBMITTING → SUBMITTED settling by a resolution;
  - the request-route replay;
  - "nothing stored" on a refusal.
- The fixes were not reviewed again.

## Proposed follow-ups (for the founder; none done by the agent)
1. The hold resolution (`shipment_hold_resolve`) with `read_evidence` and the durable hold design (Q2, Q7).
2. The `AWAITING_INDEPENDENT_RESOLVER` view (ONE-30) and the web screens for requests and resolutions.
3. The R-13 switch-on gate (TRN-06) review, a separate founder decision.

## Never recorded, never fabricated
- No secret, TOTP code or credential is recorded here. `docs/evidence/migration-0040/` and `apps/web/next-env.d.ts` were not read or changed. Test counts are from the runs above.
