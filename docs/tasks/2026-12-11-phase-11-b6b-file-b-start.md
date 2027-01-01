# Task Record: phase-11-b6b-file-b-start (2026-12-11)

## Task ID, agent identity and role
- Task ID: `phase-11-b6b-file-b-start` (Phase 11 step 11.B.6b, the use case "start manual File B submission"; no migration)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop side session started by session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer. Reviewer: a separate-context AI agent on model Sonnet (OP-5). Not Human Review; the founder reviews the diff (FQ-2).

## Original request (founder's words, quoted)
- "Duyệt theo đề xuất" (2026-12-10) to the 11.B.6 plan, Q1–Q6. For 6b this means:
  - Q3: the version moves to SUBMITTING at the start.
  - Q4: the start is refused while an effective delegation exists.
  - Q5: an order with a live row refuses the whole start.
  - Q6: the R-13 switch is turned on only in tests.
- "Trình kế hoạch 6b", then "Duyệt theo đề xuất" (2026-12-10) to the detailed 6b plan:
  - Q1: the request takes `shippingAccountId`; the carrier comes from that active account; simulated data never goes to a real account.
  - Q2: `NO_ELIGIBLE_SUBMITTER` when the caller is refused by the separation of duties and no other member could start; otherwise `SEPARATION_OF_DUTIES`.
  - Q3: NR-5 locks the active money policies `FOR SHARE`, then the orders `FOR UPDATE` by id, and reuses the live-hash comparison.
  - Q4: the existing `IdempotencyInterceptor` (STP-05).
  - Q5: one PR. ONE-34 and ONE-48 move to a separate 6c only if the change exceeds about 1,500 lines; it did not.

## Task scope
- Use case `StartFileBSubmission` (`shipping/application/file-b-start.ts`) and its pure role rule (`shipping/domain/file-b-start.ts`).
- Port and repository `FileBStartRepository` / `PgFileBStartRepository`.
- `CarrierResultRepository.insertPlaceholder`.
- `SubmissionGate.lockFileBTarget`, `checkFileBFresh`, `markFileBStarted`.
- `ExportRepository.lockFreshnessInputs`.
- Route `POST /export-versions/:id/file-b-start` in `DispatchController`.
- `IdentityModule` exports `StepUpVerifier`; `ShippingModule` imports `IdentityModule`.
- Tests: `file-b-start.test.ts`.
- Docs:
  - `TEST_STRATEGY.md`;
  - `EVENT_CATALOG.md` (two events);
  - `API_SPECIFICATION.md`;
  - `docs/api/openapi.json` (generated);
  - this record.
- The `HANDOFF.md` commit of 11.B.6a (`3be10d7`) is on this branch already; it was approved and pushed separately.
- Out of scope:
  - turning the R-13 switch on;
  - the import completing placeholders (11.B.7);
  - R-12 lookups (11.B.8);
  - resolutions (11.B.9);
  - the operational warning of OD-8;
  - any persistent database.

## Granted permissions, gates and resource limits
- The plans above. No migration. No commit, push, PR or merge without the founder's permission for each.
- No `npm run db:*`, no `lsc_dev`, no Docker.

## What changed
1. **Order of the start, one transaction (Round 27 ranks):**
   1. Step-up (`StepUpVerifier.run`, action `file_b_start`, target the version). A wrong code commits its failure, then answers 401.
   2. The tenant role lock `roles:<tenant>`, shared. Grants and revocations take it exclusively.
   3. The shop's service-authorization lock, shared (the 11.B.5 key). An active operator assignment of the same user refuses `OPERATOR_NOT_ALLOWED`. An effective `shipments.dispatch` delegation refuses `IDENTITY_UNVERIFIED` (Q4).
   4. The starter's roles: the File B role, then no other carrier role (`ROLE_CONFLICT`), then `order_staff` or `shop_manager` (`FILE_B_NOT_ELIGIBLE`).
   5. The batch, then the version. The version must be current, have an effective approving decision, be `APPROVED` or `PARTIALLY_APPROVED`, have no channel, and have approved items.
   6. Separation of duties through `file_b_starter_refusal()` of 0046, the same predicate as the database backstop. When it refuses: `SEPARATION_OF_DUTIES`, or `NO_ELIGIBLE_SUBMITTER` when no other member qualifies.
   7. The shipping account: active; simulated data never to a real account.
   8. NR-5: active `shipping_fee` and `payment_rules` policy rows `FOR SHARE`, then the orders `FOR UPDATE` by id, then the live hash. A difference refuses `STALE_VERSION`.
   9. Any live carrier row of an order refuses the whole start with `ORDER_ALREADY_SUBMITTED` (Q5). An insert race is caught through the 0041 index.
   10. The version moves to SUBMITTING with an event. The channel becomes FILE_B. One `MANUAL_SUBMITTING` placeholder is written per approved item, with no shipping account, the account's carrier code and `uncertain_at` now. The audit `carrier.file_b_started` is written last and carries the step.
2. **Refusals of the starter** (steps 3, 4 and 6, and an operator caller): thrown inside the transaction, so it rolls back. Nothing is written and the TOTP step and the challenge are not consumed. They are then audited as `carrier.file_b_start_refused` in their own transaction.
3. **While the R-13 switch is off:** `409 FILE_B_START_NOT_ENABLED` before anything is read.
4. **Fix during implementation:** the first draft set the channel before checking live rows. The 0044 trigger then failed with a 500 on a version holding an API row. The live-row check now comes before any write on the version.

## Actual tests, reviews, CI results and evidence
- **New tests** (Windows, disposable PostgreSQL 16.16, R-13 switch on in this file only): `file-b-start.test.ts` **13/13** (the switch-off test also checks the 404 of an unknown version). It covers:
  - switch off;
  - the start, then replay;
  - wrong code;
  - no dedicated role;
  - base role lost;
  - role order (pure);
  - one live order refuses all;
  - decider refused, then nobody eligible, then a non-decider proceeds;
  - effective delegation;
  - stale version;
  - ONE-34 forced in both orders;
  - ONE-48 forced with the start first.
- **Catalogue statuses** in `TEST_STRATEGY.md`:
  - **Executed:** ONE-20, 21, 32, 34, 38, 39, 42, 46, STP-05.
  - **Partly executed, with what is missing:**
    - ONE-33: TOTP not enrolled not tested; the resolver role only through the pure check.
    - ONE-36: the approval SoD waiver not exercised.
    - ONE-37: the 0042 index stops forcing two carrier roles in a fixture.
    - ONE-48: the decision-first order not forced.
    - STP-01: the File B start only.
  - **Unchanged from 6a, with a note:** ONE-35 and ONE-45. The use case calls the same function, but no use-case test builds a version with a creator or with several versions.

## Local CI
- **First run: exit 1.** db 283/283; API 764 passed, **2 failed**, 6 skipped; web 6/6. Both failures were in `cross-tenant.test.ts`:
  - The probe calls every route as tenant A's owner. No role template holds `batches.submit_file_b` (O-24), so the new route answered 403 at the guard instead of reaching the data and answering 404.
  - **Fixes, nothing loosened:**
    - `grantProbeDedicatedRoles` (test support) gives the probe owner a base role and the File B role. It is granted by another owner of the shop, as 0042 requires.
    - While the R-13 switch is off, the use case answers 404 for a version that does not exist here before 409 `FILE_B_START_NOT_ENABLED`. A test checks it.
- **Second run, after the cross-tenant fix and the review fixes: exit 0.** db 283/283; API 766 passed, 6 skipped (Redis), 78 files; web 6/6. `file-b-start.test.ts` is 13/13.

## Reviews
- **AI review** (separate context, model Sonnet, OP-5; read-only; ran no tests). Not Human Review.
- **Verdict: Ready after fixes.** No HIGH finding.
- **The review confirmed:**
  - step-up first and commit-then-refuse;
  - refusals rolled back and audited separately;
  - the advisory key texts;
  - no deadlock cycle with grant and revoke, `DecideApproval`, `MarkStaleVersions`, policy activation, or the 0044/0046 triggers;
  - the placeholder against the 0046 CHECKs and the DB-4/DB-6 guard;
  - the SQL of `anotherEligibleStarter`;
  - the module wiring and the idempotency.
- **Fixed:**
  - ONE-39 now asserts `generated_by` NULL before and after the start.
  - Statuses corrected: ONE-20 and ONE-46 are "Partly executed".
  - The stale sentence in STP-08 is updated.
  - The policy-head gap is narrowed: proposed rows are locked too, so a first activation of an existing proposal waits for the start.
  - The test that gives the owner the File B role restores it in a `finally`.
- **Checked, no change:** the money ledger rows. Payment verification and ledger writes lock the order row first (`payments/application/use-cases.ts:69, 122, 159, 203`; `reconciliation.ts:219, 273`), so the start's `FOR UPDATE` on the orders covers them.
- **Accepted residuals, for the founder to know:**
  1. A policy proposal created **and** activated entirely after the start took its locks, for a key with no row locked, is not waited for. Closing it needs a lock taken by activation too, which is a change in the policies module. *(Closed 2026-12-24 by step 1 of 11.D: [Task Record](2026-12-24-phase-12-11d-step1.md).)*
  2. `tenant_members` is not locked (rank 4). A membership disabled during the start is not seen; the request was authenticated at entry, and role changes are covered by the role lock.
  3. A starter refused after a valid code can retry the same challenge, because the refusal rolls back the attempt count. Each retry writes one `carrier.file_b_start_refused` row. This is bounded by the 30-second steps.
  4. `IDENTITY_UNVERIFIED` is reused for "an effective delegation exists", consistent with 11.B.5.
- The fixes were not reviewed again.

## GitHub CI (PR #73)
- Run #377 (push of `cf4453a`) failed in `verify` at the step "Web API types match OpenAPI". The generated `apps/web/src/lib/api-types.ts` had not been regenerated for the new route; local `npm run ci` does not run this step.
- Fix: `npm run api-types -w @lsc/web` regenerated the file (155 lines added, the new route only). It is committed separately after the founder's permission.

## Proposed follow-ups (for the founder; none done by the agent)
1. 11.B.7: the result import completes placeholders and the late path (OD-7); decide whether an import into a NULL-channel version stays allowed once R-13 is on.
2. Use-case tests for ONE-35 and ONE-45 (a version with a creator; a batch with several versions), and the decision-first order of ONE-48.

## Never recorded, never fabricated
- No secret, TOTP code or credential is recorded here. `docs/evidence/migration-0040/` and `apps/web/next-env.d.ts` were not read or changed. Test counts are from the runs above.
