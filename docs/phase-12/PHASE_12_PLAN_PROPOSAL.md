# Phase 12 — The rest of ADR-016 (parts 11.C–11.I): plan proposal

**The phase was accepted by the founder on 2027-01-01** ([PHASE_12_REPORT.md](PHASE_12_REPORT.md) §10). This is its plan, as approved.

**Status: APPROVED by the founder on 2026-12-21 ("Duyệt theo đề xuất"), Q1–Q10 as proposed.** Written 2026-12-21 by the engineering agent; the coordinating session relayed the approval the same day. As §6 says, the approval fixes the scope, the order and the answers Q1–Q10. It does not by itself approve any code, migration, ADR text or deploy. Each step still gets a detailed plan, approved before its code (the founder delegated technical step-plan approval to the coordinating session). Step 1 (11.C): [STEP_11C_PLAN.md](STEP_11C_PLAN.md).

**Pending founder edit:** Q3 extends the standing G-SCHEMA grant (disposable databases only) to migrations 0056 onward. Recording that in ADR-021 is the founder's own edit and has not been made. Until then the Q3 answer stands as recorded here.

**Why this phase exists.** On 2026-12-21 the founder accepted Phase 11 as 11.A + 11.B and moved the unbuilt parts 11.C–11.I to a new phase with its own plan (`docs/phase-11/PHASE_11_REPORT.md` §10, item 2 (a)). The parts keep their Phase 11 names below so that ADR-016, `PHASE_11_PLAN.md` and `TEST_STRATEGY.md` §2.6 stay readable. Proposal question Q1 asks whether to rename them.

**Not in this phase.** The late-waybill build (ADR-016 amendment of 2026-12-21, K-1…K-8, LWK-01…19, migration 0055) runs separately and does **not** wait for this plan (acceptance item 5). It is now built and merged (PRs #123 and #124; LWK-01…19 ✅; migration 0055). It overlaps with 11.E on the carrier lock; see risk R4 and question Q6.

The governing design is [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md), accepted 2026-12-07, with its founder decisions D1–D3, OPEN-1…11, R-, O-, X-, Y-, Z-, W-, T-, U- and N- points. The detail and the decision history are in [PHASE_11_PLAN.md](../phase-11/PHASE_11_PLAN.md). This proposal adds no product or architecture decision; its process questions (Q3–Q5) are put to the founder. It orders the work, lists what is still open, and states the acceptance criteria.

---

## 1. Scope per part

State of the code was checked on 2026-12-21 at `origin/main` `ade0fe4`. Test rows are in `docs/TEST_STRATEGY.md` §2.6, and all of them are 📝 planned unless stated.

### 11.C — Separation of duties on rejection (ADR-016 D3, OPEN-9, §3.2)
- **What:**
  - `RejectPayment` refuses the recorder with `403 SEPARATION_OF_DUTIES`.
  - `RejectReconciliationItem` refuses the importing user.
  - A refund transaction cannot be rejected or verified by its own recorder (SOD-R07).
  - A database backstop in `payment_transactions_guard` refuses a move to REJECTED when `app_current_user()` is `recorded_by`.
- **Today:**
  - `VerifyPayment` and the reconciliation confirm path already refuse the recorder (`payments/application/use-cases.ts:126`, `reconciliation.ts:246`).
  - **`RejectPayment` does not** (`use-cases.ts:145–163`, no check).
- **Size:** small. One migration (the guard), two use cases, no new permission, no new route.
- **Tests:** SOD-R01…R08 (8 rows).

### 11.G — Simulated flag on CSV comments (post-E2E audit item D)
- **What:** comments imported from a CSV take the social account's `isSimulated` flag instead of `false`.
- **Today:** `live/application/use-cases.ts:210` passes `isSimulated: false` for every imported comment.
- **Size:** small. The plan says 11.G gets its own ADR section when designed (`PHASE_11_PLAN.md`, "11.G and 11.H get their own ADR or ADR section"). **No test row exists yet**; they are written with the design.

### 11.F — Review items (ADR-016 D2.7, OPEN-10, T-11)
- **Part 1, independent of 11.D and 11.E** (step 3 of §2):
  - the chosen variant must be one of the parser's `candidateVariantIds`, or in the lineup when there are none;
  - `@Idempotent()` on the route.
- **Part 1b, with 11.D:** before submission, resolving a review item bumps `content_version` and invalidates the previous decision through the existing APR-09 path. This comes for free once 11.D makes the database bump `content_version` on line changes.
- **Part 2, after 11.E:** after submission, `409 REVIEW_AFTER_SUBMISSION`. The added goods become a second, linked order for the same customer and livestream, with its own source reference, approval and dispatch (T-11). Today `CommentProcessor.orderLine` adds to the one order of (customer, livestream), so this is new work.
- **Tests:** RVW-01…04, plus rows still to be written for T-11.

### 11.H — Worker (post-E2E audit item E)
- **What:**
  - structured per-job logs;
  - an outbox ↔ audit trace id;
  - queue routing (today every topic goes to one queue);
  - outbox-based schedules;
  - an inline dead-letter replay with audit.
- **Today:**
  - `worker.ts` schedules several jobs per shop (follow-ups, retention redaction, audit anchoring, `carrier.lookups_due`);
  - a `queue:replay` CLI and `dead-letters.ts` exist (Phase 10.8).
  - The scheduler that actually runs the jobs on a host is not installed (D2, staging).
- **Size:** medium. The plan requires its own ADR or ADR section. **No test rows exist yet.**

### 11.D — Order content version and confirmation on approval (ADR-016 D1, §3.1)
- **What:**
  - `orders.content_version` with a backfill (`= version`), bumped only by the database (R-02, O-02);
  - the order → item lock order protected in the database (O-04);
  - the snapshot freezes `content_version`;
  - `DecideApproval` confirms each APPROVED order atomically, with a recheck under the lock (R-05, R-07, R-09);
  - `order.confirmed`;
  - manual confirmation moved to `orders.confirm` in the empty role `order_confirmer` (OPEN-2, X-1, T-1);
  - no way back to DRAFT (X-5).
- **Today:** no `content_version` in any migration.
- **Size:** large. It touches every order write path (table R-01 of ADR-016 §3.1), the snapshot and the approval transaction.
- **Tests:** CV-01…19 and CNF-01…30 (CNF has one row partly executed), plus the X-1 rows ROL-30…34 and ROL-37…39 for `order_confirmer`. Those eight rows were left out of the R-13 gate on 2026-12-11 and "become the acceptance of those roles".

### 11.E — Carrier lock and change requests (ADR-016 D2.4–D2.6, OPEN-4…7, T-9, U-1…U-5, §3.3)
- **What:**
  - **Application lock:** `409 ORDER_LOCKED_AFTER_SUBMISSION` on every `lockForChange` path, `CommentProcessor.orderLine`, consolidation `reallocate` and `ResolveReviewItem`.
  - **Change requests:** the table `order_change_requests` with the kinds `CHANGE` and `CANCEL_AFTER_SUBMISSION`, and the privileged `orders.change_request.approve` (TOTP) in the empty role `order_change_approver`, requester ≠ approver.
  - **Cancellation:** the manual portal flow with three outcomes and the refund lock while it is pending.
  - The `policy.activated` recheck of carrier-locked orders is already built (11.B.11).
- **Today:** none of the above exists.
- **Size:** the largest part. It has a new tenant table with RLS, a new privileged permission, routes, and web screens.
- **Tests:** LCK-01…19 and CHG-01…14, plus the X-1 rows for `order_change_approver`.

### 11.I — Retention, anonymisation and erasure policy (ADR-016 D2.8, OPEN-8, T-10, O-26): design only
- **What:** a design document, not code.
- **Inputs:** the founder's counsel decisions of 2026-12-04 (`docs/phase-11/COUNSEL_DECISIONS_T10_O26_ROUND2.md`, points 1–8):
  - the data role per tenant;
  - the `CARRIER_FINALIZED` boundary;
  - `pii_retention_until`;
  - the erasure workflow tables;
  - exported files to cold storage.
- **Open from that document's engineering reading** (points 1–10):
  - File A must keep the recipient columns;
  - ΔT_claim needs one value per policy;
  - there is no WORM store (hosting, A1);
  - OTP and a buyer channel are not verified integrations;
  - the terms of service are the founder's.
- **Tests:** none until the design.

---

## 2. Proposed order of work

The plan's own order (`PHASE_11_PLAN.md`, "Order of work", steps 3–9) is kept:

1. **11.C** — small and self-contained, and it closes a real gap (the recorder can reject today).
2. **11.G** — small.
3. **11.F part 1** — the candidate check and idempotency. The `content_version` bump waits for 11.D, so part 1 is only what does not need it.
4. **11.H** — after its ADR section.
5. **11.D** — after a deadlock and trigger-correctness proof (R-02, NR-6), as ADR-016 requires.
6. **11.E** — change requests first, then the application lock, as the plan says.
7. **11.F part 2** — after 11.E.
8. **11.I design.**

Each step gets a detailed plan before code, one PR (or a split like 11.B.6a/6b), a Task Record, a separate-context review and green CI. This is the Phase 11 working mode under the founder's standing grants. Steps 1–3 can run in parallel sessions if their files do not overlap.

---

## 3. Decisions the founder is asked to make (proposed answers)

| # | Question | Proposed answer |
|---|---|---|
| Q1 | Name of the parts | Keep the names 11.C…11.I inside Phase 12, so that ADR-016 and TEST_STRATEGY need no renaming |
| Q2 | Order of work | As in §2 (the order already in the Phase 11 plan) |
| Q3 | Migrations | Extend the standing G-SCHEMA of P3 (disposable databases only, never `lsc_dev` or a persistent database) to the new Phase 12 migrations, 0056 onward (0055 is the late waybill's). Recording it in ADR-021 is the founder's edit |
| Q4 | ADR work for 11.G and 11.H | The agent drafts an ADR-016 section (11.G) and a new ADR (11.H worker) as proposals. The founder accepts each before its code |
| Q5 | 11.D proof first | Before any 11.D code, a separate step proves the `content_version` trigger (one increment per change, no double bump, safe after a rollback to an older build) and the batch → version → orders lock order, on disposable PostgreSQL 16.16 (R-02, O-04, NR-6, CNF-10/14/17) |
| Q6 | Overlap with the late waybill (already built) | 11.E treats an adoption record as carrier-locking (K-2): its lock check covers both live carrier rows and adoptions, and the LWK rows stay green |
| Q7 | 11.E cancellation evidence | The evidence file follows the hold evidence rule of ADR-016 H-6 (PNG, JPEG or PDF, at most 2 MB, hash stored and checked on read), unless the founder wants a different rule |
| Q8 | 11.I | Design only in this phase. Three open counsel points need answers first: whether the carrier import file (File A) keeps the recipient columns; one ΔT_claim value per policy; and the terms of service that give LSC the 48-hour authority. No erasure code in Phase 12 |
| Q9 | Phase gate | Accept the criteria of §5 as the gate (yes / no). Its item 1 brings back, for 11.C–11.F, the gate "every §2.6 test passes" that was dropped for these parts on 2026-12-21 |
| Q10 | `demo-b` rerun | The Phase 11 plan listed an end-to-end rerun on the `demo-b` tenant with the simulated carrier as an optional gate, run only if authorised. Proposed: not in this phase's gate. The founder may authorise it at the end |

---

## 4. Risks and assumptions

**Risks**
- **R1 — Deadlocks in 11.D.** The confirmation takes batch → version → policy → orders by id inside `DecideApproval`. ADR-016 says this order is a hypothesis until proven (NR-6). Mitigation: Q5, and the CNF concurrency rows.
- **R2 — Wide blast radius of 11.D and 11.E.** Every order write path changes (R-01 table). Any path missed lets content change without `content_version` or past the lock. Mitigation:
  - CV-07 keeps the path table;
  - a test enumerates the write paths, as CNF-17 does for payments;
  - the database backstop (R-02, O-04).
- **R3 — API and behaviour changes.** The new 409 codes (`ORDER_LOCKED_AFTER_SUBMISSION`, `REVIEW_AFTER_SUBMISSION`, `CARRIER_OUTCOME_UNKNOWN`) and the move of manual confirmation to an empty role change what shops can do today. Mitigation: the X-1 roles start empty by design (U-2, Y-4), the web says so, and OpenAPI and `api-types.ts` are regenerated in each step.
- **R4 — Overlap with the late-waybill build** on the carrier lock and on migration numbering. The late waybill is merged (0055, PRs #123 and #124). Mitigation: Q6; Phase 12 migrations start at 0056.
- **R5 — 11.H changes the worker, which carries the carrier lookups and the anchoring.** A routing mistake can stop UNKNOWN rows from being resolved. Mitigation: its own ADR (Q4), and QUE tests on their own database (as since #94).
- **R6 — 11.I depends on counsel and hosting.** WORM storage needs A1, and OTP needs a real channel. The design can be written, but not built.
- **R7 — Volume of tests.** 94 planned rows (CV 19, CNF 30, LCK 19, CHG 14, RVW 4, SOD 8) plus 8 X-1 ROL rows, plus 11.G/11.H rows not yet written. The phase is larger than 11.B was by row count.

**Assumptions**
- R-13 stays off throughout (D1). Nothing in Phase 12 needs it on.
- Simulated carriers only; no real account is connected.
- Migrations run on disposable databases only (Q3); `lsc_dev` stays at 0039.
- Staging, when it exists, is used only under the existing grants. No production deploy.

---

## 5. Acceptance criteria (phase gate)

1. Every §2.6 row of 11.C, 11.D, 11.E and 11.F (SOD, CV, CNF, LCK, CHG, RVW) and the eight X-1 ROL rows is ✅. Where a row is "✅ with limits", the limits are stated in TEST_STRATEGY.
2. 11.G and 11.H have test rows, written with their ADR sections, and they are ✅.
3. Existing suites still pass on GitHub CI (APR, CON, PAY, REC, SHP, QUE, OBX, SIM, DOC, E2E-04/06, ONE, HOLD, RQL), including BKP-01 and the gate TRN-06 rows.
4. Every new tenant table has `tenant_id`, `UNIQUE (tenant_id, id)`, composite FKs, RLS, grants and a test classification. Every mutating use case writes audit (and outbox where others react). No SQL in controllers. Money is handled only by `OrderFinancialCalculator`.
5. Docs in sync: ORDER_APPROVAL_WORKFLOW, FINANCIAL_AND_COD_RULES, AUTOMATION_WORKFLOWS, DATABASE_DESIGN, SECURITY_AND_PRIVACY, API_SPECIFICATION, EVENT_CATALOG, PROJECT_STATUS.
6. The 11.I design document is delivered and the founder has reviewed it. Its open counsel points are listed, not assumed.
7. A Phase 12 report in the format of `PHASE_11_REPORT.md`, for founder acceptance.

---

## 6. What approving this proposal would and would not do
- **It would:** fix the scope and order above, adopt the answers to Q1–Q10 that the founder accepts, and let the agent write the detailed plan of step 1 (11.C).
- **It would not:** approve any code, migration, ADR text or deploy; turn on R-13; or touch a persistent database.
