# Phase 7 Report — Export and approval

Date: 2026-11-28 · Branch `phase-7/export-approval` (branched from `phase-6/core-commerce`; none of phases 5–7 is merged into `main`) · Repository `github.com/pinochi02k2-oss/quan-ly-ban-hang` (private).
Status: **accepted by the founder on 2026-11-28** (deviations 1–10 accepted; EXP-12, APR-01 and the carrier-call halves of APR-02/03 and COD-11/12 move to the Phase 8 gate). Acceptance criteria: [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §Phase 7.

## 1. Results per step
| Step | What was built | Result | Evidence (actually executed) |
|---|---|---|---|
| 7.1 Consolidation | `livestream.ended` → one automatic run per livestream (manual runs allowed). Under the livestream lock it: processes pending comments; reallocates DRAFT items by platform time, so a late-arriving comment wins stock back; refreshes the financial summaries; validates every address; emits `consolidation.completed` | ✅ | CON-01..05, CI #31 |
| 7.2 Addresses | Public dataset `vnpd-v5.2.0` (34 provinces, 3,321 wards; MIT; SHA-256 pinned). Address judgement VALID / NEEDS_REVIEW / INVALID with reasons, a validation log, and the carrier-mapping table (empty until Phase 8) | ✅ · dataset **NOT_VERIFIED** against Decision 19/2025 | ADDR-01..08, CI #33 |
| 7.3 Excel | ADR-012: write-excel-file 4.1.1 behind an `ExcelWriter` port with typed cells. Formula-injection-safe text, NFC, exact `#,##0` money cells, autofilter, protection, simulated banner | ✅ | EXP-05/06/09/11 (writer level), CI #35 |
| 7.4 Versions | Batches, immutable versions and items. Personal data in a frozen row is sealed. Content and item hashes. A change (order, ledger, policy) → STALE → v(n+1) automatically; unchanged → nothing | ✅ | EXP-01/02/03/08, ORD-02, COD-12 basis, CI #38 |
| 7.5 Files | File A: 7 sheets, 22 columns, header block, Statistics with the File B exclusion list. File B from the versioned `carrier_templates` (GENERIC_CARRIER v1, ours). The exact bytes are stored with SHA-256; download re-verifies the hash and is audited | ✅ · no real carrier template yet | EXP-01..04 (golden file), EXP-07, EXP-10, EXP-11, CI #42 |
| 7.6 Approval gate | Requests, append-only decisions and items, invalidations. V-1..V-9 in one transaction with the same lock order as invalidation. SoD-2 with an owner-approved waiver. A DB trigger refuses a decision unless the version is current, pending and has the same hash | ✅ | APR-02/07/09/10 (basis), V-9, SoD-2, CI #45 |
| 7.7 Approval UI | Inbox with status filters; read-only snapshot review; totals and eligibility from the API; File A/B with SHA-256; approve all / selected / reject the version; decision and history | ✅ · no version diff yet | E2E-04/05, FMT-01/02, NAV-03, CI #47 |
| 7.8 Notifications | In-app notifications from the approval events (once per event and recipient); unread badge; inbox | ✅ · in-app only (no email) | NTF-01/02, E2E-04, CI #49 |
| Gate | Live end → approval demo with simulated data clearly marked | ✅ (see §2) | E2E-04 on a simulated channel, CI #52 |

## 2. Acceptance criteria (IMPLEMENTATION_PLAN §Phase 7)
| Criterion | Result |
|---|---|
| EXP-01..12 | **EXP-01..11 ✅.** EXP-12 (importing tracking codes matches only approved items) is part of the manual-import fallback of EXCEL §7, which needs carrier results: **proposed for Phase 8**, together with the import itself |
| ADDR-01..04 | ✅ ADDR-01..08 (real codes, e.g. 01/00004 Phường Ba Đình; 79/25747 Phường Thủ Dầu Một). The dataset itself is NOT_VERIFIED (§7) |
| APR-01..04, APR-07..10 | Covered up to the decision, which is everything Phase 7 can test without a carrier.
  - **APR-02 ✅:** wrong permission, stale hash, ineligible and unknown items, and a missing reason are all refused, and nothing is recorded.
  - **APR-03 ✅ at decision level:** a stale hash or changed live data → `STALE_VERSION`.
  - **APR-04 ✅:** the cross-tenant suite posts a decision on tenant B's version → 404.
  - **APR-07 ✅:** decisions, rejected items and invalidations are in the audit log, and the chain verifies.
  - **APR-08 ✅:** an operator without the `batches.approve` scope → 403.
  - **APR-09 ✅:** an edit after approval → STALE, decision INVALIDATED, v2 needs a new decision.
  - **APR-10 ✅ basis:** a payment verified before the stale check is caught by the live re-hash. Both paths lock the batch then the version, so they serialize. A truly concurrent race test is not written yet.
  - **APR-01** and the "0 carrier calls" parts of APR-02/03 need a carrier adapter and the submission job: **Phase 8** (its plan already lists APR-05/06). |
| COD-09..12 | **COD-09 ✅:** fully paid → All Orders + Fully Paid, COD 0 in File A and File B.
  **COD-10 ✅:** deposit → COD = remaining.
  **COD-11 ✅ at decision level:** an item with PAYMENT_REVIEW_REQUIRED cannot be approved (V-6), and it is excluded from File B.
  **COD-12 ✅ at decision level:** a verified payment after approval → invalidation, and the new version must be approved again.
  The "carrier mock receives 0 calls" halves are Phase 8 |
| Playwright review → approve | ✅ **E2E-04.** Steps:
  1. With the real API, outbox worker and PostgreSQL, the livestream ends. The worker builds the batch, v1, File A/B and the request, and notifies the approver.
  2. The manager follows the notification, sees COD 0 / 300,000 / 500,000 ₫ and the total 800,000 ₫. The order without an address cannot be selected.
  3. The manager downloads File A; the checksum header equals the SHA-256 shown.
  4. The manager approves → PARTIALLY_APPROVED, with the outcomes.
  **E2E-05:** order staff see no controls |
| **Gate:** live end → approval demo, simulated data clearly marked | ✅ E2E-04 runs on a **simulated** channel. The version carries `is_simulated`, the review page shows "DỮ LIỆU MÔ PHỎNG — SIMULATED — NOT REAL", and File A/B carry the same banner on every sheet (EXP-11). Runs in every CI build |

## 3. CI run history (Phase 7)
| Run | Commit | Result | Notes |
|---|---|---|---|
| #29 | `0d95f08` | cancelled | Phase 6 report commit (superseded by the next push) |
| #30 | `192401d` | ✅ | Phase 6 acceptance recorded |
| #31 | `2a5631b` | ✅ 251 + 2, E2E, mutation 94.78 % | 7.1. **PROJECT_STATUS wrongly said "CI #29" for 7.1; corrected in this report's commit** |
| #33 | `53935d3` | ✅ 259 + 2, E2E, mutation 95.01 % | 7.2 |
| #34 | `802a91f` | ❌ 258/259 | Status-only commit. **Flaky test REC-02 (Phase 6), not reported at the time:** its random deposit could exceed the 800,000đ order, which the calculator correctly flags as overpayment. About 1 run in 8 failed. Fixed in this report's commit (§5.1) |
| #35 | `e9af353` | ✅ 267 + 2, E2E | 7.3 |
| #37 | `4978fe6` | ❌ 2 failures | 7.4. The cross-tenant suite found an empty 200 for tenant B's livestream (existence leak), and version events of one transaction were out of order |
| #38 | `42b4e40` | ✅ 272 + 2, E2E, mutation 94.78 % | Both fixed: 404 for another shop's livestream; `clock_timestamp()` for events |
| #40 | `82ec966` | ❌ verify | 7.5: web API types not regenerated after new routes |
| #41 | `de6f279` | ❌ 278/279 | Test bug: `audit_logs.entity_id` is text; the test cast to uuid |
| #42 | `6e13ad7` | ✅ 279 + 2, E2E, mutation 94.78 % | 7.5 |
| #44 | `cf65ed2` | ❌ 290/291 | 7.6: the policy route kept its own hard-coded key list, without the new `approval` key |
| #45 | `e27ed09` | ✅ 291 + 2, E2E, mutation 94.78 % | The route now uses the domain catalog |
| #47 | `6a7725d` | ✅ 292 + 5, 5 E2E, mutation 95.01 % | 7.7 (E2E-04/05 confirmed in the job log) |
| #49 | `4ffce34` | ✅ 294 + 5, 5 E2E, mutation 95.01 % | 7.8 |
| #51 | `176a449` | ❌ E2E 4/5 (verify ✅ 295 + 5, mutation ✅) | Report commit. My gate-demo change asked for a simulated **MANUAL** account, which the API correctly refuses (`MANUAL_ACCOUNTS_ARE_REAL`) |
| #52 | `2d9ae49` | ✅ **295 + 5, 5 E2E, mutation 94.78 %** | Gate run. The demo uses a simulated FACEBOOK_PAGE account; E2E-04 asserts the banner. APR-08 and the REC-02 fix are included. [run 46048902376](https://github.com/pinochi02k2-oss/quan-ly-ban-hang/actions/runs/46048902376) |

Status-only commits (#32, #36, #39, #43, #46, #48, #50) were green, except #34, which is listed above. The mutation score moves between 94.78 % and 95.01 % from run to run: one mutant sometimes times out, and a timeout counts as killed. Either value is above the 90 % gate.

## 4. Migrations added in Phase 7
`0020_consolidation` · `0021_addresses` · `0022_exports` · `0023_export_files` · `0024_approvals` · `0025_notifications`.
All 25 migrations apply to a fresh database (`npm run db:verify-migrations`, run locally before each push).
- **Tenant tables:** every new one has RLS, composite FKs and the narrowest grants. Versions, items, files, decisions, approval items, invalidations, file bytes and validation logs have no DELETE grant, and only the lifecycle columns can be updated.
- **Guard triggers:**
  - versions: facts immutable, legal status transitions only;
  - approval requests: OPEN → DECIDED / CLOSED only;
  - decisions: current, pending, same hash;
  - notifications: only `read_at`, once.
- **Global tables (read-only for the app):** admin units and the dataset registry, carrier area mappings, carrier templates.

## 5. Incidents and lessons (transparent record)
1. **A flaky Phase 6 test went unreported (CI #34).** I saw a green run after it and moved on, without checking why a status-only commit had failed. Fix: the random amount now stays below the order price. Lesson: I now read the cause of every red run, including status-only ones, before reporting.
2. **A wrong CI number in the status file (7.1 "CI #29", really #31).** I had written it from memory. This report's table is built from the GitHub Actions run list.
3. **Real defects found by the suites:**
   - the cross-tenant suite found an existence leak on `GET /livestreams/:id/export-batches` (an empty 200 for another shop's livestream, now 404);
   - same-transaction version events were misordered (`now()` → `clock_timestamp()`);
   - the policy route had a second, drifting key list.
4. **My own build mistakes caught by CI:**
   - forgetting to regenerate the web API types (#40);
   - a uuid/text cast in a test (#41).
5. **Script edits:** a JavaScript `String.replace` treated `` $` `` in a replacement as a special pattern and corrupted the E2E spec. I noticed it before committing, restored the file from git and reapplied the edit with a literal replacement. Since then all scripted edits use split/join.
6. **The first gate-demo run failed (CI #51).** I wrote the simulated channel as a MANUAL account, but the API correctly refuses that combination. The demo now uses a simulated FACEBOOK_PAGE account, the same way as INT-01.
7. **Checked locally before CI:** the File A/B layouts, the GENERIC golden file and the approval rules were run against the compiled code, since vitest cannot run here.

## 6. Deviations from the plan (for acceptance)
1. **File storage is PostgreSQL** (`stored_files`, RLS, write-once) behind a `FileStore` port, not an object store. Downloads stream through the API after a hash check, instead of presigned URLs. An S3-compatible adapter replaces it before production.
2. **No real carrier template.** File B uses our own GENERIC_CARRIER v1 (NOT_VERIFIED); GHN/GHTK templates wait for the founder's sample files.
3. **File B and approval share one eligibility rule** (critical exceptions or a calculator block). Consequence: an ADDRESS_NEEDS_REVIEW order appears in File B and can be approved after review. In 7.5 it was excluded at first; this was aligned in 7.6.
4. **Every item of a decision gets an outcome.** Unselected items are recorded as REJECTED with the reason `NOT_SELECTED`, and a decision that approves nothing is refused (`NOTHING_TO_APPROVE`).
5. **SoD-2 waiver as a policy key** `approval.sodWaiver`: versioned and owner-approved. This replaces the planned standalone `sod2_waiver` setting.
6. **`session_id` on decisions is empty**, because the access token carries no session id yet.
7. **Notifications are in-app only.** Email needs a verified sender (a real account, which is not allowed without permission). Operators are not notified in a shop's inbox.
8. **Not built in 7.7:** the version diff (vN vs vN-1) and the warning filters inside a batch.
9. **Moved to Phase 8:**
   - EXP-12 and the manual tracking import (EXCEL §7);
   - APR-01 and the "0 carrier calls" halves of APR-02/03 and COD-11/12;
   - the per-item recheck before each carrier call (ORDER_APPROVAL §7 layers 1–4).
10. **APR-10** is tested sequentially (both interleavings) rather than with a true concurrent race.

## 7. Known limitations and risks carried forward
- **Dataset:** the administrative dataset is public (MIT) and marked NOT_VERIFIED. It must be checked against Decision 19/2025 before production use. Carrier area mappings are empty until a carrier is chosen.
- **Snapshot cost:** each staleness re-check rebuilds the live snapshot of the whole livestream. That is fine at demo sizes, but needs measurement at thousands of orders per livestream.
- **Excel memory:** the Excel writer builds sheets in memory (EXP-09: 10k rows in about 0.3 s, +20 MB). A streaming adapter is ready to slot in behind the port if needed.
- **Inline worker mode:** the outbox worker runs inline without Redis. This is development only, as in E2E; production uses BullMQ.
- **Email:** no email notifications until a sender is verified.

## 8. Decisions requested
1. **Accept Phase 7**, with deviations 1–10 above, and EXP-12 / APR-01 plus the carrier-call halves moved to Phase 8.
2. **Merge** `phase-5/foundation`, `phase-6/core-commerce` and `phase-7/export-approval` into `main` via a GitHub pull request (from the GitHub website).
3. **Inputs needed for Phase 8:**
   - the first carrier (GHN or GHTK), its File B sample template and a sandbox account;
   - a check of the administrative dataset against Decision 19/2025;
   - optionally, an email sender for notifications;
   - still open from Phase 6: bank-statement samples, and a VietQR check in three banking apps.
