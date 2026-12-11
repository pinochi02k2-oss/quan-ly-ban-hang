# Task Record: phase-11-b9a-resolution-schema (2026-12-11)

## Task ID, agent identity and role
- Task ID: `phase-11-b9a-resolution-schema` (Phase 11 step 11.B.9a: the database of ResolveCarrierOutcome and the reconciliation requests; migration `0050`)
- Agent: Claude (model `claude-opus-5-5`), Claude Code desktop side session started by session `local_116e33c4-76b8-4aa9-a3f0-6252f40f7a97`
- Roles: Implementer. Reviewer: a separate-context AI agent on model Sonnet (OP-5). Not Human Review; the founder reviews the diff (FQ-2).

## Original request (founder's words, quoted)
- "Trình kế hoạch 11.B.9", then "Duyệt theo đề xuất" (2026-12-11), with every question answered as recommended:
  - Q1: split into 9a (database) and 9b (use case and routes), one PR each.
  - Q2: the hold resolution (`shipment_hold_resolve`) is not part of 11.B.9.
  - Q3: CONFIRMED_ABSENT only for API rows whose adapter declares a verified E-4.
  - Q4: requests are opened by `shipments.dispatch` holders.
  - Q5: the evidence is base64 in JSON, at most 5 MB, PNG, JPEG or PDF.
  - Q6: the system request is opened by the use case.
  - Q7: `read_evidence` goes with the hold step.

## Task scope
- Migration: `packages/db/migrations/0050_carrier_resolutions.sql`. `verify-migrations.ts` now expects `0050` last.
- Code: `CarrierResultRepository.openReconciliationRequest`; `SubmitApprovedItem.finish` opens the system request (Q6). This also covers the scheduled lookups, which write through it.
- Tests:
  - new: `resolution-schema.test.ts`;
  - changed: `function-privileges`, `temp-shadowing-runtime` (SHD-02), `migration-plan`, `migration-0042`.
- Docs: `DATABASE_DESIGN.md` (two tables, DB-16), `EVENT_CATALOG.md`, `TEST_STRATEGY.md`, this record.
- The `HANDOFF.md` commit of 11.B.8b (`f3d3eeb`) is on this branch already.
- Out of scope:
  - the use case and routes (9b);
  - the hold resolution (Q2);
  - `read_evidence` (Q7);
  - the R-13 switch;
  - any persistent database.

## Granted permissions, gates and resource limits
- The plan above; standing G-SCHEMA for `0050` on disposable databases only.
- No commit, push, PR or merge without the founder's permission for each. No `npm run db:*`, no `lsc_dev`, no Docker.

## What changed
1. **`carrier_reconciliation_requests`.**
   - Columns: the row, the requester (NULL for the system), a reason, OPEN or RESOLVED.
   - At most one open request per row (partial unique index).
   - `resolved_by <> requested_by` (CHECK).
   - A trigger keeps the facts immutable, makes RESOLVED final and refuses DELETE. TRUNCATE is refused.
   - RLS and grants follow the tenant pattern.
2. **`carrier_result_resolutions`.**
   - Content: FOUND (waybill, COD accepted) or CONFIRMED_ABSENT; reason, evidence file (stored_files, SHA-256), resolver, step-up time step.
   - One resolution per row; append-only (`forbid_mutation`).
   - An insert trigger checks that:
     - the resolver is the acting user;
     - the row is in MANUAL_RECONCILIATION or MANUAL_SUBMITTING (X-6);
     - CONFIRMED_ABSENT is used only on an API row (W-2);
     - the request is open and belongs to the same row;
     - the resolver is not the row's creator (the File B starter of a placeholder), not the request's requester, and not a requester of any dispatch containing the item (O-13, A-5).
3. **`carrier_batch_results.resolution_id`.** The completion guard of 0047 is replaced:
   - A row leaves MANUAL_RECONCILIATION only with a resolution of that row that matches its new state: FOUND with the same waybill and COD gives SUCCEEDED, and CONFIRMED_ABSENT gives FAILED_FINAL.
   - A placeholder leaves MANUAL_SUBMITTING with the import (unchanged) or with such a resolution.
   - `resolution_id` is set once, in that move.
4. **System request (Q6).** When `SubmitApprovedItem` writes MANUAL_RECONCILIATION, it opens a request with no requester in the same transaction, unless one is open, and audits it as `carrier.reconciliation_requested`.

## Fixes to existing tests (each listed; no rule loosened)
- `function-privileges`: the two new trigger functions are added to the not-executable list.
- SHD-02: the five new trigger bindings are listed in their sorted place.
- `migration-plan`, `migration-0042`: 0050 is added to the counts and lists; the example later file is `0051_later.sql`.
- `one-live-submission.test.ts` ONE-02 failed in the first `npm run ci`.
  - Cause: it walked one row through every live status by direct updates, and left MANUAL_RECONCILIATION for SUCCEEDED. 0050 now refuses that without a resolution, which is the new rule working.
  - Fix: the walk ends at SUCCEEDED, and MANUAL_RECONCILIATION is checked on a fresh row in a new transaction. The index is still checked against the same statuses for both sources.

## Actual tests, reviews, CI results and evidence
- **New tests** (Windows, disposable PostgreSQL 16.16): `resolution-schema.test.ts` **6/6** after the review fixes (5/5 before). It covers:
  - the system request (one open, audited);
  - the way out of MANUAL_RECONCILIATION (refused without a resolution, refused when it does not match, set once);
  - the request lifecycle and immutability;
  - append-only resolutions;
  - SoD against the creator, the request's requester, a dispatch requester and a non-acting user;
  - X-6 (UNKNOWN refused);
  - W-2 (a placeholder is never ABSENT, and leaves with FOUND).
- Neighbouring suites (`submission`, `lookup-schedule`, `file-b-import`, `file-b-placeholder`) together with it: **34/34**.
- **Catalogue statuses:** ONE-15, ONE-24, ONE-49 and ONE-58 are partly executed (database side only); the use case is 9b.

## Local CI
- **First run: exit 1.** db 283/283; API 789 passed, **1 failed** (ONE-02, fixed as described above), 6 skipped; web 6/6.
- **Second run, after that fix and the review fixes: exit 0.** db 283/283; API 791 passed, 6 skipped, 81 files; web 6/6. OpenAPI up to date; web API types unchanged.

## Reviews
- **AI review** (separate context, model Sonnet, OP-5; read-only; ran no tests). Not Human Review.
- **Verdict: Ready after fixes.** No HIGH finding.
- **The review confirmed:**
  - the replaced 0047 guard behaves identically for the import path;
  - the cyclic foreign keys and the insert order for 9b (request, resolution, row, request);
  - the SoD conditions;
  - the partial unique index and its ON CONFLICT;
  - RLS and the 0039 rule;
  - every MANUAL_RECONCILIATION path opens the system request.
- **Fixed (MEDIUM-1):** closing a request was not tied to anything. It now needs a resolution of that request and row, written by the same acting user who closes it. Tests try another person and a non-writer.
- **Fixed (MEDIUM-2):** opening a request was not checked. A new insert trigger, `carrier_reconciliation_requests_open_guard`, now requires:
  - a person opens a request only as themselves, and only for a MANUAL_RECONCILIATION or MANUAL_SUBMITTING row (X-6, ONE-49);
  - a request without a requester is accepted only in the very transaction that wrote the row's MANUAL_RECONCILIATION (the row's `xmin` is the current transaction), so nobody can open an anonymous request later to slip past "the resolver differs from the requester".
  Tests cover each case.
- **Fixed (MEDIUM-3):** the tests ran as the administrator only. A test now runs as `lsc_app` and checks that a request's facts cannot be updated or deleted by the application role. The resolver-is-requester case is now shown on a request opened by a person.
- **Fixed (LOW):**
  - A move to FAILED_FINAL by CONFIRMED_ABSENT needs `absence_verified_at`, and a test checks it.
  - `CHECK (completed_import_id IS NULL OR resolution_id IS NULL)`.
  - An empty error code no longer becomes an empty reason.
- **Stated, not changed:** rows already in MANUAL_RECONCILIATION before 0050 have no request. In 9b a person opens one first; no backfill is done.
- The fixes were not reviewed again.

## Proposed follow-ups (for the founder; none done by the agent)
1. 11.B.9b: the two routes, ResolveCarrierOutcome with step-up and the O-21 re-checks, NO_ELIGIBLE_RESOLVER, AWAITING_INDEPENDENT_RESOLVER.
2. The hold resolution (Q2) and `read_evidence` (Q7), as their own step.

## Never recorded, never fabricated
- No secret or credential is recorded here. `docs/evidence/migration-0040/` and `apps/web/next-env.d.ts` were not read or changed. Test counts are from the runs above.
