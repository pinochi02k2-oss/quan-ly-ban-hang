# Phase 11 — Completion report (ADR-016: one live carrier submission per order, post-submission work)

**Status:** **11.A + 11.B accepted by the founder on 2026-12-21** (§10). §1–§9 are the report as written before the acceptance; §10 records the answers and what happened after them. Parts 11.C–11.I move to a new phase (Phase 12) with its own plan, which is not yet approved. Prepared 2026-12-21 at `origin/main` `ade0fe4` (merge of PR #115). Documentation only: no code, migration or ADR changed by this report.

Sources checked for every claim: `git log --merges --first-parent origin/main`, the Task Records in `docs/tasks/`, `HANDOFF.md`, `docs/TEST_STRATEGY.md`, `docs/FOUNDER_DECISIONS_NON_CODE.md`, `docs/phase-11/PHASE_11_PLAN.md`, ADR-016, and the public GitHub Actions run list of the repository (read 2026-12-21; job logs need a sign-in and were not opened). Statements that could not be verified are marked **(unverified)**.

---

## 1. Scope

### 1.1 What the plan set out to do
`docs/phase-11/PHASE_11_PLAN.md` (scope chosen by the founder 2026-11-28; ADR-016 accepted 2026-12-07; 11.A accepted and the start decided on 2026-12-10, P1–P4) lists nine parts:

| Part | Content | State at this report |
|---|---|---|
| 11.A | ADR-016, TEST_STRATEGY §2.6, the plan | **Accepted 2026-12-10** (P1) |
| 11.B | One live carrier submission per order, with R-10, R-12 and R-13 and everything they need (roles, step-up, channel, File B, reconciliation, holds) | **Built** (this report, §2) |
| 11.C | Separation of duties on payment and reconciliation rejection, database backstop (ADR-016 D3) | **Not built** |
| 11.D | `orders.content_version`, confirmation inside `DecideApproval` (D1) | **Not built** |
| 11.E | Carrier lock, change requests `CHANGE` / `CANCEL_AFTER_SUBMISSION` (D2.4–D2.6) | **Not built** (only the `policy.activated` recheck of carrier rows, 11.B.11, exists) |
| 11.F | Review items before and after submission (D2.7) | **Not built** |
| 11.G | Simulated flag on CSV comments | **Not built** |
| 11.H | Worker logs, queue routing, outbox schedules, dead-letter replay | **Not built** |
| 11.I | Retention and erasure policy, design only (counsel input) | **Not built** |

Verified in the repository: no migration adds `content_version`, and no migration or source file mentions `change_request` or `CANCEL_AFTER_SUBMISSION`. The plan's own order of work is 11.B, then 11.C, 11.G, 11.F, 11.H, 11.D, 11.E and the 11.I design. **Phase 11 is "complete" only in the sense that 11.B is complete.** What happens to 11.C–11.I is a founder decision (checklist item 2).

### 1.2 The plan's gates, against what exists
| Gate (plan, "Gates") | State |
|---|---|
| Every test of TEST_STRATEGY §2.6 passes in CI | **Not met.** §2.6 also covers 11.C–11.I and the late-waybill amendment. A scripted count of its status column (2026-12-21; 285 table rows, also confirmed by counting the table lines of §2.6) gives 285 rows: 114 ✅, 19 "Partly executed", 143 📝 planned, and 9 with other wording. The R-13 switch-on gate TRN-06 is a subset (§5) and is 71/71 |
| Existing suites still pass (APR, CON, PAY, REC, SHP, QUE, OBX, SIM, DOC; E2E-04/06) | Met on GitHub CI for every merged PR (the `protect-main` ruleset requires `verify`, `e2e`, `load` and `mutation`). SHP-01, SHP-02, APR-06 and E2E-06 were rewritten to the R-12 rules in 11.B.8a/8b |
| Restore drill BKP-01 still passes with the new migrations | Met on CI (`load` job) **(per-run logs unverified)** |
| Docs in sync | The Task Records claim it per step. Two known stale places: `docs/AI_AGENT_BLUEPRINT.md` still says "four jobs", and many §2.6 rows still say "GitHub CI not yet run" although their PRs merged with green CI |
| `demo-b` E2E rerun with the simulated carrier, if authorised | **Not run, not authorised** |

---

## 2. What was built

Each step had a founder-approved plan (or, after 2026-12-12, an agent plan under the founder's delegation), a Task Record in `docs/tasks/`, a separate-context review, and green GitHub CI before its merge.

### 2.1 Steps 11.B.1 – 11.B.11
| Step | What | Migration | PR |
|---|---|---|---|
| 11.B.1 | Per-order unique index `carrier_batch_results_one_live_per_order`, composite FK to the export item's order, `ALREADY_SUBMITTED`, `ORDER_ALREADY_SUBMITTED`, `db:preflight-0041` | 0041 | #67 |
| 11.B.2 | Three dedicated carrier roles (`carrier_file_submitter`, `carrier_reconciliation_resolver`, `carrier_outcome_resolver`), single-role grant/revoke by the shop owner, self-revoke; `PUT /members/:id/roles` needs a reason | 0042 | #68 |
| 11.B.3 | Step-up TOTP: challenges, failed verifications, policy SU-1, `StepUpVerifier` in the action's transaction | 0043 | #69 |
| 11.B.4 | Submission channel (API / FILE_B, set once), dormant switch `R13_SWITCHED_ON = false`, approval history immutable | 0044 | #70 |
| 11.B.5 | Operator block of the old File B result import; service-authorization history frozen; grant and revoke need a reason | 0045 | #71 |
| 11.B.6 | File B start: placeholder rows `MANUAL_SUBMITTING` and the starter backstop (6a); `POST /export-versions/:id/file-b-start` in the Round 27 lock order (6b) | 0046 | #72, #73 |
| 11.B.7 | File B result import completes placeholders; late path (OD-7 option A) | 0047 | #74 |
| 11.B.8 | R-12: every uncertain outcome marked, ABSENT only under E-1…E-5, no immediate 5xx resend (8a); UNKNOWN lookup schedule `RunDueLookups`, 24 h threshold, OD-5 (8b) | 0048, 0049 | #75, #76 |
| 11.B.9 | Reconciliation requests and resolutions schema (9a); `ResolveCarrierOutcome` with step-up, role lock, separation of duties, evidence up to 2 MB (9b) | 0050 | #77, #78 |
| 11.B.10 | R-10 S1: order `FOR SHARE` in `SubmitApprovedItem`; statement import and auto-match lock the order first (gate package 2b) | — | #85 |
| 11.B.11 | O-07: post-submission COD change opens a carrier-result exception; `policy.activated` recheck per tenant | 0051 | #90 |

### 2.2 Holds, gate rows and web screens
| Item | What | Migration | PR |
|---|---|---|---|
| 12a | Hold design `docs/phase-11/HOLD_DESIGN_12A.md` (design only) | — | #93 |
| 12b | Durable order hold: `order_holds`, `order_hold_events`, guard triggers; `SubmitApprovedItem` refuses `ORDER_HOLD_OPEN` | 0052 | #91 |
| 12c | `shipments.reconciliation.report_late_success`, `POST /orders/:id/hold-reports` | 0053 | #96 |
| 12d | `ResolveHold`, `POST /orders/:id/hold-resolution`, `GET /orders/:id/hold`; STP-01 and STP-05 ✅ | — | #97 |
| 13a | `AWAITING_INDEPENDENT_RESOLVER` view, `GET /carrier-results/:id/resolution-status` (ONE-30) | — | #99 |
| ROL-36 | `system_role_change_audit()` and system principals | 0054 | #100 |
| STP-08 | Lock order of `ResolveCarrierOutcome` and `ResolveHold` proven with spies | — | #101 |
| W1–W7 | Web: orders and hold view, dedicated roles, hold resolution, carrier outcome and requests, File B start and import, late-waybill report, evidence download | — | #103 |
| Hold evidence read | `GET /orders/:id/hold/events/:eventId/evidence`, every read audited (HOLD-22) | — | #103 |
| O-08 | A FAILED_RETRYABLE row that can no longer be sent is closed `STALE_AFTER_FAILURE` (ADR-016 C-1…C-4) | — | #103 |
| ONE-13 | Tests, plus a fix: after a closure the version is rechecked | — | #103 |
| ONE-18 | Fix of a deadlock (`40P01`) between two concurrent statement imports | — | #103 |
| ONE-22 | A person's ABSENT also meets E-1 and E-2, audited with the criteria | — | #106 |
| `db:preflight-o08` | Read-only check of legacy FAILED_RETRYABLE rows before a database with real data is used (ADR-016 C-4) | — | #107 |
| ONE-06 | Restore drill, local, made-up data (4 tenants, 10,000 orders), `restore-drill-one06.test.ts` | — | #109 |
| ONE-06 staging kit | `dist/cli/one06-drill.js` (`generate`, `summary`, `regression`), `on-database` helper, runbook §8 (DRL-01…09) | — | #115 |

Gate evidence packages (tests and documents only): #82 (package 1), #84 (2a), #86 (3a), #87 (3c), #88 (3d). Gate narrowing PC-5 (eight X-1 rows out): #80. Queue suite stabilisation: #92, #94.

### 2.3 Reconciliation lists (PR #117)
`GET /order-holds?state=OPEN|RESOLVED` (`shipments.reconciliation.read_evidence`) and `GET /carrier-results/awaiting-reconciliation` (`shipments.dispatch`; filters for status, carrier, open request and awaiting independent resolver). Both are tenant-scoped, keyset-paginated (oldest first) and carry no personal data. Web pages `/app/order-holds` and `/app/carrier-reconciliation`. Tests RQL-01…07, RQL-W1…W3, NAV-05. No migration, no new permission. Limit: no index serves the two orderings.

### 2.4 Late-waybill decision (PR #116): designed in Phase 11, built after the acceptance (§10)
"Keep the late waybill" (FOUNDER_DECISIONS D5). Two designs were debated. The founder chose **option B** on 2026-12-21: an adoption record and an adoption-origin shipment, with no carrier row created or changed. Q1–Q12 were answered as recommended, and the amendment text **K-1…K-8** was approved the same day. It is now in ADR-016 §3.6. Documents: `docs/phase-11/LATE_WAYBILL_OPTIONS.md` and `ADR-016_LATE_WAYBILL_AMENDMENT_PROPOSAL.md`. Tests LWK-01…19 are planned (📝; 19 rows in TEST_STRATEGY). **By Q12 (a), the build starts only after the founder accepts Phase 11.** It would bring migration 0055.

### 2.5 Staging (PRs #111, #112, #114, #115): written, not applied
- #111: a `Dockerfile` with targets `api` and `web` (distroless, non-root, pinned digests) and a CI job `images` that builds and smoke-tests both. No push.
- #112: `infra/staging` (OpenTofu, AWS): VPC, PostgreSQL 16 on EC2 with WAL archiving to S3, ElastiCache Redis, ECR, ECS Fargate `api`/`worker`/`web`/`oneoff`, internal ALB behind CloudFront, an optional D2 jobs host. `tofu validate` runs on CI. `docs/STAGING_RUNBOOK.md` holds the founder's steps.
- #114: region Sydney (ap-southeast-2), keeping the 150 USD monthly hard spending limit.
- #115: the ONE-06 staging drill kit (§2.2) and runbook §8.
- **Nothing exists on AWS.** The account is still being verified (support case open; CloudShell refuses to start).

Documentation and HANDOFF PRs of the phase: #79, #81, #83, #89, #95, #98, #102, #104, #105, #108, #110, #113, #118.

---

## 3. PR list (#67 – #124)

Merge commits on `origin/main` (first-parent), read with `git log --merges --first-parent origin/main`. All are Phase 11 work. The PR titles are shortened.

| PR | Merge | Date | Branch / content |
|---|---|---|---|
| #67 | `64bb6b2` | 2026-12-10 | 11.B.1 per-order index (0041) |
| #68 | `b363d7d` | 2026-12-10 | 11.B.2 dedicated roles (0042) |
| #69 | `cf703a9` | 2026-12-10 | 11.B.3 step-up (0043) |
| #70 | `5f97cc8` | 2026-12-10 | 11.B.4 submission channel (0044) |
| #71 | `a046730` | 2026-12-10 | 11.B.5 import operator block (0045) |
| #72 | `7cd22bf` | 2026-12-10 | 11.B.6a File B placeholder (0046) |
| #73 | `e42e8e6` | 2026-12-11 | 11.B.6b File B start |
| #74 | `0f646f6` | 2026-12-11 | 11.B.7 File B import (0047) |
| #75 | `a75cd54` | 2026-12-11 | 11.B.8a R-12 rules (0048) |
| #76 | `aa8d740` | 2026-12-11 | 11.B.8b lookup schedule (0049) |
| #77 | `00e55ba` | 2026-12-11 | 11.B.9a resolution schema (0050) |
| #78 | `dcf7aee` | 2026-12-11 | 11.B.9b `ResolveCarrierOutcome` |
| #79 | `15776f8` | 2026-12-11 | HANDOFF for 11.B.9b |
| #80 | `6cd04ea` | 2026-12-11 | PC-5 gate narrowing (ADR-016 amendment) |
| #81 | `f42aeab` | 2026-12-11 | HANDOFF for #80 |
| #82 | `d703534` | 2026-12-11 | Gate evidence package 1 |
| #83 | `6d379af` | 2026-12-11 | HANDOFF for #82 |
| #84 | `a96c642` | 2026-12-11 | Gate evidence package 2a |
| #85 | `4b5fa8a` | 2026-12-12 | 11.B.10 order `FOR SHARE` lock (package 2b) |
| #86 | `147827d` | 2026-12-12 | Gate evidence package 3a |
| #87 | `9049afb` | 2026-12-12 | Gate evidence package 3c |
| #88 | `9398a71` | 2026-12-12 | Gate evidence package 3d |
| #89 | `8d7f31b` | 2026-12-12 | HANDOFF for packages 2b–3d |
| #90 | `65cf5ce` | 2026-12-12 | 11.B.11 post-submission exceptions (0051) |
| #91 | `26c0a2b` | 2026-12-12 | 12b order hold (0052) |
| #92 | `98fac47` | 2026-12-12 | QUE-05 diagnostics |
| #93 | `9c1e992` | 2026-12-12 | 12a hold design |
| #94 | `93b04b2` | 2026-12-12 | Queue suite on its own database |
| #95 | `41c44fa` | 2026-12-12 | HANDOFF for 11.B.11, 12a, 12b |
| #96 | `fc02830` | 2026-12-12 | 12c report late success (0053) |
| #97 | `da6d8ac` | 2026-12-12 | 12d hold resolution |
| #98 | `4049bf5` | 2026-12-12 | HANDOFF for 12c, 12d |
| #99 | `f7b1cc3` | 2026-12-12 | 13a awaiting-resolver view |
| #100 | `01a4ba1` | 2026-12-12 | ROL-36 system role audit (0054) |
| #101 | `47b9bb0` | 2026-12-12 | STP-08 lock order |
| #102 | `ae245f5` | 2026-12-12 | PROJECT_STATUS for 11.B |
| #103 | `48cb45e` | 2026-12-18 | W1–W7, O-08, ONE-13/18, hold evidence, import deadlock fix |
| #104 | `e0bdfa6` | 2026-12-18 | Gate stamps (69 of 71) |
| #105 | `0db43c8` | 2026-12-18 | HANDOFF for #103, #104 |
| #106 | `1da6b0a` | 2026-12-18 | ONE-22 E-1/E-2 in `ResolveCarrierOutcome` |
| #107 | `212e470` | 2026-12-18 | `db:preflight-o08`; gate 70 of 71 |
| #108 | `701da2e` | 2026-12-18 | HANDOFF for #105–#107 |
| #109 | `0f612be` | 2026-12-18 | ONE-06 restore drill (local); gate 71 of 71 |
| #110 | `a5eb873` | 2026-12-18 | HANDOFF for #108, #109 |
| #111 | `7b17a59` | 2026-12-18 | Staging images |
| #112 | `25d6545` | 2026-12-18 | Staging OpenTofu and runbook |
| #113 | `82c6321` | 2026-12-18 | HANDOFF for #110–#112 |
| #114 | `c02fe58` | 2026-12-18 | Staging region Sydney |
| #115 | `ade0fe4` | 2026-12-21 | ONE-06 staging drill kit |
| #116 | `3c1171e` | 2026-12-21 | Late-waybill options; ADR-016 K-1…K-8 |
| #117 | `14f40c7` | 2026-12-21 | Reconciliation lists |
| #118 | `f5d480a` | 2026-12-21 | HANDOFF for #113, #114, #116, #117 |
| #119 | `9836e75` | 2026-12-21 | Lint ignores session worktrees (tooling; open when the report was written) |

**PRs merged or opened after the report was written (2026-12-21).** They are listed for completeness and are not part of the accepted scope:

| PR | Merge | Content |
|---|---|---|
| #120 | `c0ba91f` | CI: Trivy scan of both staging images (CRITICAL gate) and CycloneDX SBOM. This was an item of §7.9 still to plan |
| #121 | — | This report and its updates. Open |
| #122 | `462ff1d` | Staging: `bootstrap-tenant` CLI for the first shop and its owner. This was an item of §7.9 still to plan; it has not run against staging |
| #123 | `ba1201c` | Late waybill parts a and b: migration 0055, `AdoptLateWaybill` (ADR-016 K-1…K-8), and 14 LWK rows ✅ |
| #124 | `90706bb` | Late waybill part c: K-7 secondary shipments, LWK-03/13/15/16/17 ✅. With it all 19 LWK rows are ✅ on `main` |

Every number from #67 to #118 is a merged PR on `main`. Before #67, PRs #63–#66 (A2 acceptance record, the `0040` decision and release, the Phase 11 start record) prepared the phase.

---

## 4. Migrations

Fourteen migrations, all added in Phase 11. There was none after 0054 when the report was written. After the acceptance, the late-waybill build added `0055_late_waybill_adoptions.sql` (PR #123, merged).

| File | PR | Purpose |
|---|---|---|
| `0041_one_live_submission_per_order.sql` | #67 | Per-order unique index, composite FK, preflight R-14 |
| `0042_dedicated_carrier_roles.sql` | #68 | Three dedicated roles, four permissions, grant triggers |
| `0043_step_up_challenges.sql` | #69 | `step_up_challenges`, `step_up_failed_verifications` |
| `0044_submission_channel.sql` | #70 | `submission_channel`; approval tables immutable |
| `0045_import_operator_block.sql` | #71 | Service-authorization reasons and lock |
| `0046_file_b_placeholder_rows.sql` | #72 | `MANUAL_SUBMITTING`, `uncertain_at`, `absence_verified_at`, starter backstop |
| `0047_file_b_completion.sql` | #74 | `completed_import_id` |
| `0048_r12_marker_grant.sql` | #75 | UPDATE grant on the R-12 markers, `duplicate_code_seen_at` |
| `0049_lookup_schedule.sql` | #76 | Lookup columns; PARTIALLY_SUBMITTED → SUBMITTED |
| `0050_carrier_resolutions.sql` | #77 | `carrier_reconciliation_requests`, `carrier_result_resolutions`, `resolution_id` |
| `0051_carrier_result_exceptions.sql` | #90 | `carrier_result_exceptions` |
| `0052_order_holds.sql` | #91 | `order_holds`, `order_hold_events`, hold guard on carrier rows |
| `0053_report_late_success_permission.sql` | #96 | `shipments.reconciliation.report_late_success` |
| `0054_system_role_change_audit.sql` | #100 | `system_role_change_audit()` |

**Where they ran:** on disposable PostgreSQL 16.16 databases only (local test runs and the CI jobs), under the standing G-SCHEMA of P3. **They have not been applied to any persistent database.** `lsc_dev` stays at 0039 (founder decision Q3 (a), 2026-12-10). `db:preflight-0041` and `db:preflight-o08` have run only on disposable test databases.

---

## 5. Tests actually executed

Only numbers recorded in Task Records, `HANDOFF.md` or the GitHub run list are given. Nothing was run to write this report.

### 5.1 Last full local `npm run ci` that passed
- **2026-12-18, PR #109 (ONE-06 drill),** Windows, disposable PostgreSQL 16.16: exit 0 on the third run. **db 283; API 884 passed, 6 skipped; web 29.** The first run failed at `typecheck` and the second failed TRN-06; both were fixed (`docs/tasks/2026-12-18-phase-11-one06-restore-drill.md`).
- The 6 skipped tests need Redis (QUE-01…05, RATE-04). They are **not** passed locally; they run on GitHub CI.

### 5.2 Later local runs (partial)
These worktrees had no disposable PostgreSQL binaries, so the database-backed API tests did not run locally:
- **PR #117 (2026-12-20):** `npm run ci` exit 1. Lint, arch (280 modules), typecheck, `openapi:check` and **db 283** passed; **web: 10 files, 34 tests** passed. The API step stopped at `DisposableRefused: MANIFEST_UNREADABLE`, so the 7 RQL tests ran on GitHub CI only.
- **PR #115 (2026-12-20):** lint and arch passed, typecheck was clean, **`@lsc/db` 286 passed**, and the **API configuration without a database passed 215**. DRL-01…09 ran on GitHub CI only.

### 5.3 GitHub Actions
- **Latest completed run on `main`: ci #541 at `f5d480a` (merge of #118): success, 6m 16s, five jobs** (`verify`, `e2e`, `images`, `load`, `mutation`). Read from the public run page on 2026-12-21. **The per-job test counts are not shown without a sign-in and were not read.**
- ci #543 at `ade0fe4` (merge of #115) was **in progress** when this report was written. Its result is not recorded here.
- The runs on `main` after every Phase 11 merge from #91 to #118 show success in the run list (for example #535 for #117, #537 for #116, #515 for #109, #495 for #103). PR-level runs named in Task Records: #379/#380 (#73), #383/#384 (#74), #387/#388 (#75), #393/#394 (#76), #397/#398 (#77), #401/#402 (#78), #413/#414 (#82), #494 (#103), #502/#503/#504 (#106), #518/#519 (#111/#112), #529 (#117).
- Failures recorded and fixed during the phase: the "Web API types match OpenAPI" step failed on #73 and #96 (types not regenerated), E2E-06 failed on #76 (it expected the old 5xx resend), and QUE-05 flaked on #86 (fixed by #92 and #94).
- **QUE-05** counts as fixed only after three consecutive green GitHub runs of the queue suite (FOUNDER_DECISIONS D6). Whether three in a row have passed was **not checked (unverified)**.

### 5.4 Growth over the phase
The local API count rose from **710 passed** (11.B.1, 2026-12-10) to **884 passed** (ONE-06, 2026-12-18), each with 6 skipped. The db package stayed at **283** (286 on the #115 branch). Web rose from **6** to **29** (34 on the #117 branch).

---

## 6. Gate TRN-06 (switch-on gate of R-13): 71 / 71, with limits

The gate (ADR-016, amended 2026-12-11, G-1…G-4) has **71 rows**: ONE-01…ONE-30 (30), ROL-01…ROL-29 plus ROL-35 and ROL-36 (31), and STP-01…STP-10 (10). The eight X-1 rows (ROL-30…34, ROL-37…39) are outside it. **All 71 are ✅** in `docs/TEST_STRATEGY.md` (scripted check, 2026-12-21). `submission-channel.test.ts` (TRN-06) fails if the switch is on while any gate row is not ✅.

**The eight rows whose status reads "✅ with limits" or that carry a "Limits" paragraph** (from TEST_STRATEGY). Other ✅ rows carry smaller notes. ROL-21 and STP-07 have overlap counts sampled from `pg_stat_activity`, which are indications and not exact counts. ONE-07 is shown on a populated copy only through ONE-06. Many rows also say "GitHub CI not yet run", although their PRs merged with green CI. Those notes are not repeated here:

| Row | Limit |
|---|---|
| ONE-06 | Run locally on made-up data (4 tenants, 10,000 orders), not on staging and not on real data. The copy is made with `CREATE DATABASE … TEMPLATE`, not `pg_dump`/`pg_restore` (BKP-01 covers those in CI). Rows were inserted in their final status, with no REQUESTING or MANUAL_RECONCILIATION rows. SHP-01/02/03 and the retry path of APR-06 did not run on the copy. The timing says nothing about production size. **The founder keeps R-13 off until this drill has run on staging (D1).** |
| ONE-13 | `VERSION_NOT_CURRENT` and `VERSION_NOT_SUBMITTABLE` cannot be reached by an approved item with a carrier row, so they are kept as triggers without a test. No real adapter declares a pre-send error yet. |
| ONE-18 | A payment *verification* of a pending payment cannot be held inside the window by design. A File B start against an API submission of the same version is unreachable. The amount-and-time match test guards an existing order; it does not prove a fix. |
| ONE-22 | E-1 checks the row against its account, not which portal page the person looked at. E-5 is the database index (`e5` is recorded as true). The cross-carrier case and the scheduled `lookupDue` path are not covered. |
| ONE-30 | Only the creator branch of the exclusions is shown for the view. With no open request, the future requester is not yet excluded, so the view may say "resolvable" for a lone holder. The log line is not asserted. |
| ROL-36 | The migration path has no real caller yet. The static check misses dynamic SQL and cascade deletes. Changes before 0054 are not back-filled. Only member roles are covered, not role permissions. The seed CLI itself was not run. |
| STP-01 | The expired-challenge and unknown-challenge cases are shown at route level for the hold resolution only; the other two actions rely on the shared verifier tests. |
| STP-08 | The order is shown through spies on application calls, so the audit advisory lock appears only as the `AuditLog.record` call. Later steps are outside the spies. The enrolment case shows little overlap. The proof covers the three protected actions only (limits accepted by the founder 2026-12-12). |

Common to every gate row: simulated carriers only, disposable PostgreSQL 16.16, no Redis locally, and no persistent database.

---

## 7. Known limits and open items

1. **ONE-06 has not run on staging.** The kit is merged (#115) and the runbook is `docs/STAGING_RUNBOOK.md` §8. It needs staging first.
2. **R-13 is off** (`R13_SWITCHED_ON = false` in `apps/api/src/modules/exports/application/r13-switch.ts`). Founder decision D1 of 2026-12-18 keeps it off until ONE-06 has run on staging. Until then, the File B start answers `409 FILE_B_START_NOT_ENABLED`. The two hold routes are not yet for real users (ADR-016 H-5, cited in `LATE_WAYBILL_OPTIONS.md` Q12). Turning it on is a separate founder decision.
3. **AWS is not applied.** The account is waiting for AWS verification (support case open). Nothing exists on AWS. Applying the stack, migrating the first persistent database (an explicit G-SCHEMA go-ahead) and the D2 jobs host all come after verification.
4. **RT-1 waits for a real carrier.** The immediate-retry list is empty (11.B.8 Q1). That needs B1/B2: a carrier choice and a sandbox account.
5. *(Superseded by §10: built in PRs #123 and #124 after the acceptance.)* **The late-waybill build waits for this acceptance** (Q12 (a)). ADR-016 K-1…K-8 is accepted. LWK-01…19 are planned, and migration 0055 is not written.
6. **The list index depends on the staging timing.** No index serves the two orderings of PR #117. Runbook §8.4b times both queries at drill volume, and an index (a migration) is added only if the timing shows a need.
7. *(Resolved by §10, item 2 (a): moved to Phase 12.)* **The plan's parts 11.C–11.I are not built** (§1.1). The plan's gate "every §2.6 test passes in CI" is therefore not met for the phase as planned.
8. **The founder's non-code decisions** (`docs/FOUNDER_DECISIONS_NON_CODE.md`):
   - **A1** hosting for production (managed PostgreSQL with PITR, Redis, object storage, secret manager; also the real KMS of ADR-014 and the anchor store of ADR-015). Staging is decided (A4); production is not.
   - **A2** Vietnamese counsel sign-off (privacy notice, consent, retention, cross-border transfer).
   - **A3** external penetration-test vendor.
   - **A4** staging: decided (AWS Sydney, CloudFront, PostgreSQL on EC2); account creation, payment and every `apply` stay with the founder.
   - **A5** independent human review of `0040`, required before any database with real data.
   - **B1** first carrier (GHN or GHTK); **B2** sandbox account with File B sample, portal result file and COD statement (it also decides whether E-4 can exist for that carrier); **B3** sample bank statements, VietQR in three banking apps, optional Meta Business Verification; **B4** administrative dataset against Decision 19/2025.
   - **C** plans and prices; soft or hard order limit; AI provider; messaging channel.
9. Other open points recorded in HANDOFF and the Task Records:
   - the `carrier.lookups_due` job is not scheduled anywhere (D2 decided: a dedicated, locked-down host; not installed);
   - `db:preflight-o08` has not run on a persistent database;
   - H1 (`0040`, application queries on pooled connections) stays HIGH / Open;
   - QUE-05 still needs three consecutive green runs (D6);
   - no browser end-to-end test of the Phase 11 web screens exists;
   - 11.B.6a residual: `lsc_app` can still insert a `MANUAL_IMPORT` FAILED_FINAL row without `uncertain_at`;
   - 11.B.8a residual: FAILED_RETRYABLE rows written before 0048 have no marker. `db:preflight-o08` O1 blocks on them;
   - 11.B.6b residuals: `tenant_members` is not locked, and a refused starter can retry and write more refusal audits;
   - still to plan: an image scan and SBOM, a CI job that pushes images (OIDC), and the first shop and user on staging.
10. **PR #119** (lint ignore for session worktrees) was open when the report was written; it was merged afterwards (`9836e75`). It is tooling and not part of the acceptance.

---

## 8. Acceptance checklist

The founder is asked to answer each item. A one-line answer such as "1 có, 2 (a), 3 có, 4 có, 5 có, 6 có" is enough. No item allows a deploy, applies anything on AWS or a persistent database, or turns on R-13.

1. **Accept 11.B as built** as the result of Phase 11. That is the code PRs of §2.1–§2.3 (11.B.1–11.B.11, the hold work, ROL-36, STP-08, W1–W7, O-08, ONE-13/18/22/06, `db:preflight-o08`, the reconciliation lists), migrations 0041–0054, and gate TRN-06 71/71 (yes / no). Staging is item 4; the documentation PRs need no acceptance.
2. **The plan's parts 11.C–11.I, which are not built.** Choose (a) or (b):
   - (a) move them to a new phase with its own plan, and close Phase 11 with 11.A + 11.B. This also drops the plan gate "every §2.6 test passes in CI" for the moved parts.
   - (b) keep Phase 11 open until they are built. Item 1 is then a partial acceptance.
3. **Accept the stated limits of the gate rows** in TEST_STRATEGY. §6 lists the eight largest (ONE-06, 13, 18, 22, 30, ROL-36, STP-01, STP-08). ONE-06 on staging stays a precondition of R-13 (D1, unchanged) (yes / no).
4. **Accept the staging work as written, not applied** (PRs #111, #112, #114, #115). Applying it after AWS verification stays under the existing grants: the 150 USD limit, and an explicit G-SCHEMA go-ahead for the first persistent database (yes / no).
5. **The late-waybill build** (ADR-016 K-1…K-8, LWK-01…19, migration 0055 on disposable databases only) **starts once item 1 is yes**, as Q12 (a) already decided (yes / no). If item 1 is no, this item is moot.
6. **Carry the open items of §7 forward unchanged** (yes / no). Answer "no" with the number of any item you want to change.

---

## 9. What this report did not do
- It ran no test, CI, migration or database command.
- It did not open GitHub job logs (sign-in needed), so per-run CI test counts are not given.
- It did not check QUE-05's three consecutive green runs.
- It did not read every Task Record line by line. The step summaries come from `HANDOFF.md` and were cross-checked against the PR list, the migration files and TEST_STRATEGY.

---

## 10. Founder acceptance 2026-12-21

The founder answered the checklist of §8 on 2026-12-21: **"Nghiệm thu theo đề xuất"** ("accepted as proposed"). The coordinating session relayed the answer and recorded it as the recommended answer to each item:

| Item | Answer | Effect |
|---|---|---|
| 1 | **Yes** | 11.B is accepted as built: PRs of §2.1–§2.3, migrations 0041–0054, gate TRN-06 71/71. No deploy and no R-13 switch follow from it |
| 2 | **(a)** | 11.C–11.I move to a new phase with its own plan: `docs/phase-12/PHASE_12_PLAN_PROPOSAL.md`, **a proposal, not approved**. Phase 11 is closed with 11.A + 11.B. The plan gate "every §2.6 test passes in CI" is dropped for the moved parts and carried to Phase 12 |
| 3 | **Yes** | The stated limits of the gate rows are accepted. ONE-06 on staging stays a precondition of R-13 (D1) |
| 4 | **Yes** | The staging work is accepted as written, not applied. Applying it stays under the existing grants |
| 5 | **Yes** | The late-waybill build (ADR-016 K-1…K-8, LWK-01…19, migration 0055 on disposable databases only) may start now. It runs separately and does not wait for the Phase 12 plan |
| 6 | **Yes** | The open items of §7 are carried forward unchanged |

This acceptance grants no deploy, applies nothing on AWS or to a persistent database, and does not turn on R-13. The founder still decides those separately.

**After the acceptance (2026-12-21, as of `origin/main` `90706bb`):**
- **Late-waybill build, item 5:**
  - PR #123 (merged as `ba1201c`) brings migration 0055 and `AdoptLateWaybill`, with 14 LWK rows ✅.
  - PR #124 (merged as `90706bb`) brings K-7 secondary shipments and LWK-03, 13, 15, 16 and 17.
  - **All 19 rows LWK-01…19 are ✅ on `main`.** 0055 is the last migration.
  - It runs on disposable databases only, like every migration after 0039.
- **Staging tooling:** PR #120 adds the image scan and the SBOM; PR #122 adds the `bootstrap-tenant` CLI. Nothing is applied on AWS.

