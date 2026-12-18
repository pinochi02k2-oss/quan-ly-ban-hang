# Phase 11 — Post-E2E Hardening (plan)

**Status:** planned. The scope was chosen by the founder on 2026-11-28. No code, migration, schema or data change has been made. Implementation starts only after the founder approves this plan and [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md). *(Historical text, see the update below: ADR-016 was accepted on 2026-12-07 and 11.A on 2026-12-10; PR #44 built the enrolment per-user limit; implementation of 11.B needs the approved detailed plan of 11.B.1.)*

**Update of 2026-12-10 (founder decisions P1 to P4, "Duyệt P1–P4"; recorded by the agent):** ADR-016 was accepted on 2026-12-07. Migration `0040` was released from the held list for disposable databases (ADR-018, PR #65); applying it to `lsc_dev` or any persistent database is not approved. Applying the migrations after it is governed by P3 below.
- **P1:** 11.A (ADR-016, TEST_STRATEGY §2.6, this plan) is **accepted** as the basis to start Phase 11. 11.I stays a design to be done last, on the founder's counsel decisions of 2026-12-04 (`COUNSEL_DECISIONS_T10_O26_ROUND2.md`). This grants no permission.
- **P2:** the first implementation step is **11.B.1** (the first step inside 11.B, defined here), **the per-order unique index** (ADR-016 D2.2 and D2.3): migration `0041` (preflight, `UNIQUE (tenant_id, id, order_id)` on `order_export_items`, the composite foreign key on `carrier_batch_results`, the partial unique index), `ALREADY_SUBMITTED`, and its tests. The order inside 11.B stays as decided in O-30 (the index, O-20, O-22, then R-13). A detailed plan for 11.B.1 is approved before any code.
- **P3:** a standing G-SCHEMA authorization for every new Phase 11 migration (`0041` onward) on **disposable databases only** (the jobs of `ci.yml` and local test runs, PostgreSQL 16.16); never a persistent database such as `lsc_dev`. Recording it in ADR-021 is the founder's edit; until then each run is checked against the existing ADR-021 text and the guard.
- **P4:** the restore-drill measurement (ONE-06, BKP-01) needs Docker on the development machine (G-DOCKER for each run); it is deferred and recorded as not run until the founder authorizes it. **Update 2026-12-18:** the founder decided to run ONE-06 locally on the disposable PostgreSQL 16.16 with made-up data, without Docker (`restore-drill-one06.test.ts`, TEST_STRATEGY ONE-06); BKP-01 is unchanged.
- Phase 11 implementation beyond PR #44 has not started at this update.

## Why
The `demo-b` E2E run (simulated carrier, 3 orders submitted) and the read-only audit that followed found:
- orders never leave DRAFT;
- shipped orders can still be edited;
- a second waybill for the same order is possible after a MANUAL consolidation;
- the recorder of a payment can reject it;
- simulated CSV comments are flagged as real;
- review items can be resolved after submission without a guard;
- the worker logs nothing per job, routes every topic to one queue, and has no wired schedule.

## Scope
| Part | Content | Reference |
|---|---|---|
| 11.A | Documentation: ADR-016, test catalog §2.6, this plan | this document |
| 11.B | One live carrier submission per order: export item ↔ order FK, partial unique index, `ALREADY_SUBMITTED` | ADR-016 D2.2–D2.3 |
| 11.C | SoD on payment and reconciliation rejection, with a database backstop | ADR-016 D3 |
| 11.D | `orders.content_version`, snapshot on content version, confirmation inside `DecideApproval`, restricted manual confirmation | ADR-016 D1 |
| 11.E | Carrier lock, change requests (`CHANGE`, `CANCEL_AFTER_SUBMISSION`), `orders.change_request.approve`, `policy.activated` recheck | ADR-016 D2.4–D2.6 |
| 11.F | Review items: candidate check, idempotency, before/after submission rules | ADR-016 D2.7 |
| 11.G | Simulated flag: CSV comments take the social account's flag | post-E2E audit, item D |
| 11.H | Worker: structured job logs, outbox ↔ audit trace id, queue routing, outbox-based schedules, inline dead-letter replay with audit | post-E2E audit, item E |
| 11.I | Personal-data retention, anonymisation and erasure policy (design only; counsel input) | ADR-016 D2.8, T-10 |

Founder decisions of 2026-11-29 and where they land:
- 11.B: R-12 (lookup before FAILED_FINAL, MANUAL_RECONCILIATION otherwise), R-13 (one submission channel per version, `ResolveCarrierOutcome`), R-10 (order `FOR SHARE` until REQUESTING).
- 11.C and 11.D: R-08 (statement import locks orders by ascending `order_id`).
- 11.D: R-02 (`content_version` owned by database triggers on `orders` and `order_items`), R-05 (ascending `order_id` lock order), R-07 (`itemHash` recheck under the lock), R-09 (policy lock during the decision).
- 11.E: R-09 (exception for every carrier-locked order a policy change affects).
- 11.I: R-03 (DSR bumps `version` and `content_version`; never bypasses the lock; own audited process).
- Second round: 11.B gets O-11 (File B placeholder rows under the per-order index) and O-13 (`carrier.reconciliation.resolve`, SoD); 11.D gets O-02 (deferred version check) and O-04 (`NOWAIT` lock trigger on `order_items`); 11.B/11.E get O-10 (`batches.submit_file_b`); 11.I gets O-05 (partial DSR).
- Third round: existing tenants get the roles `carrier_file_submitter` and `carrier_reconciliation_resolver` with no members (O-15). Only `shop_owner`/`shop_manager` members can be assigned the resolver role (O-17). Both File B start and `ResolveCarrierOutcome` need a fresh server-side TOTP code (O-18). No operator delegation (O-19). DSR with open orders is partial (O-16).
- Prerequisites before the File B start and `ResolveCarrierOutcome` can be built: a single-role grant/revoke that keeps existing roles (O-20) and server-side step-up TOTP (O-22). `SetMemberRoles` replaces the whole role list today and cannot be used for these roles.
- No migration grants a permission or role to an existing member. These are design decisions, not grants.
- Fourth round:
  - The two new permissions are in no `shop_owner`/`shop_manager` template; they exist only in the two dedicated roles, which start with no members in every tenant, new ones included (O-24).
  - Resolvers are re-checked at every call (O-21).
  - One TOTP use per time step across login and step-up (O-23).
  - No bypass without an independent resolver; a future ADR covers a controlled exception process (O-25).
  - Only `shop_owner`/`shop_manager` with `members.manage` grant `carrier_file_submitter`, never to themselves, with a reason (O-27).
- Fifth round:
  - Only `shop_owner` grants or revokes the two dedicated roles (O-29, O-31).
  - File B recipients hold `order_staff` or `shop_manager` (O-32).
  - Members may revoke their own dedicated role (O-33).
- Order inside 11.B (Founder Decision O-30):
  1. the per-order unique index and its tests;
  2. O-20 (single-role grant/revoke);
  3. O-22 (step-up TOTP);
  4. only then the R-13 submission channel.
- Until R-13 is switched on, the existing File B result import stays as a transition mechanism, with risks TR-1 … TR-7 and pause conditions PC-1 … PC-5 (ADR-016). It is not the target design and does not meet step-up.
- Sixth round: the two dedicated roles are mutually exclusive (O-34); self-revocation needs no step-up (O-35); the old import refuses operators in code (O-36).
- **Pause that applies now (procedure only, nothing enforces it):** tenants with an active authorization including `shipments.dispatch` do not import File B results until the O-36 block is deployed and OPR-04 … OPR-18 and TRN-05 pass (ADR-016, PC-3). `lsc_dev` had none on 2026-11-29.
- Seventh round: File B start re-checks every condition (O-37); a restricted token may only revoke the own dedicated role (O-38); the old import also refuses a dual operator/member, and refuses when identity is uncertain (O-39).
- **Founder Decision O-40:** a shop with an effective `shipments.dispatch` authorization cannot import File B results at all, even after the block ships. No account linking in this scope.
- Eighth round, work added:
  - 11.B: the operator and authorization block in the old import, with the lock shared with grant and revoke, and a mandatory reason on grant and revoke (O-36, O-42). The mechanism is unproven until OPR-15 passes.
  - 11.B, with R-13: the File B start refuses the version's creator (when `generated_by` is set) and everyone who ever approved or rejected any version of the batch (O-41, O-43, O-44, O-45); decision history protected by trigger.
- PC-3 lifts only for shops without an effective authorization, once the block is deployed and OPR-04 … OPR-18 and TRN-05 pass.
- *(Superseded 2026-12-10 by P2 for the first step: 11.B.1 is the per-order unique index.)* Proposed: the O-36 block is the first, smallest change of 11.B, because it ends that pause. The founder confirms the order; nothing is implemented before ADR-016 is accepted, unless the founder authorises this fix separately.
Each mechanism is implemented only after its O-point is proven or decided.

11.G and 11.H get their own ADR or ADR section when they are designed in detail. They are listed here so the phase covers the whole audit.

Decisions X-1 … X-9 (2026-11-29) and where they land:
- 11.B: UNKNOWN is only queried; `ResolveCarrierOutcome` acts only on MANUAL_RECONCILIATION and MANUAL_SUBMITTING (X-6); audit fields for role changes, self-revocation with a reason (X-8, X-9); File B imports bound by PC-1 … PC-3, every active unexpired authorization blocks (X-3, X-4).
- 11.D: dedicated, empty role for manual confirmation (X-1); comment processing locks existing orders by ascending `order_id` (X-2); no way back from CONFIRMED to DRAFT (X-5).
- 11.E: dedicated, empty role for `orders.change_request.approve` (X-1); no third request kind (X-5).
- 11.I: DSR-02 changes with the partial erasure (X-7).

Decisions Y-1 … Y-4 (2026-11-29) and where they land:
- 11.B: ABSENT retries only with the evidence criteria E-1 … E-5, else MANUAL_RECONCILIATION (Y-1); lookup failures keep UNKNOWN until an operational threshold (Y-2); reason and before/after audit on every role change (Y-3).
- **Before the carrier status handling is built:** a separate proposal and tests for the retry count, intervals, schedule and threshold (N-3 chooses the UNKNOWN lookup schedule provisionally; RT-1 chooses at most three immediate resends, also provisionally).
- 11.D / 11.E: the two X-1 roles follow Y-4. Their separation of duties is defined by Z-3.
- Nothing changes today: SHP-01, SHP-02 and the code keep the current behaviour.

Decisions Z-1 … Z-6 (2026-11-29) and where they land:
- 11.B: one lookup rule before and after FAILED_FINAL (Z-1); retry gate with the same code and request identifier (Z-6); system-principal audit of role changes (Z-2).
- 11.D / 11.E: recipients and separation of duties of the two X-1 roles (Z-3); self-revocation without TOTP (Z-4); no exception for a one-person shop (Z-5).

Decisions W-1 … W-4 (2026-11-29) and where they land:
- 11.B: 5xx becomes UNKNOWN; each adapter declares and tests the errors eligible for immediate retry (W-1); one ABSENT standard E-1 … E-5 for system and people (W-2). SHP-02 and `INTEGRATION_SPECIFICATION` change in the same commit.
- **Operational consequence to plan for (W-2):** File B rows and carriers without a verified E-4 declaration can never be recorded ABSENT; their orders stay locked unless the carrier order is found.
- 11.D / 11.E: one-person shop (W-3); re-check at every operation (W-4).

Decisions V-1, T-1, T-9, T-11 and C-1 (2026-11-29) and where they land:
- 11.B: a File B row with insufficient evidence stays MANUAL_SUBMITTING (V-1).
- 11.D: `orders.confirm` (not privileged) in `order_confirmer` (T-1).
- 11.E: `order_change_approver` (T-1); cancellation by hand on the carrier portal, three outcomes (T-9, C-1); order: approve, portal cancel, shipment CANCELLED on evidence, refund, order CANCELLED, with every refund of the order refused, and no earlier refund verified, while pending or UNKNOWN (U-1, U-4, U-5); a confirmation after pickup counts as not possible (U-3); the two roles exist empty in every tenant (U-2).
- 11.F, **additional work because the current flow cannot create a new order from a review item** (T-11): a second order for the same customer and livestream with its own source reference; stored links to the original order and the review item; a defined target for that customer's later comments; stock and idempotency for the new path; lock order per X-2. It needs the change requests of 11.E, so this part of 11.F follows 11.E.

Decisions N-1 … N-3 (2026-11-29; N-1 and N-2 with conditions, N-3 partial) and where they land:
- 11.B: lookup schedule on the result row, periodic job with an expiring lease, 24 hours from the first `uncertain_at`, dispatch round ending without waiting (N-3).
- Policy head row (N-1) and post-submission check on result rows with outbox and sweep (N-2): in the steps that already carry O-06 and O-07. The policy lock position is fixed only after a deadlock proof, and an activation never waits without bound.
- Tests: CNF-26 … CNF-30, ONE-60 … ONE-68.
- The readings NR-1 … NR-6 raised here are decided below.

Decisions NR-1 … NR-6 and MT-1 (2026-11-29) and where they land:
- 11.B: schedule from `uncertain_at` with one catch-up lookup (NR-1); one lookup of a new send before the 24-hour threshold (NR-2); no new version status, round state from dispatch rows, UNKNOWN distinct from not sent (NR-4); File B start locks and freshness check (NR-5); blocked File B imports keep their rows and raise a warning (MT-1).
- With O-07: portal COD stored separately (NR-3).
- With O-06: D1.5 and the R-10 lock order stay hypotheses until proven (NR-6).
- Tests: ONE-62, ONE-64, ONE-65, ONE-68 restated; ONE-69 … ONE-72 added.
- 11.B: late File B results complete their placeholder row through a separate path (OD-7, option A); `EXCEL_EXPORT_SPECIFICATION` §7 changes in the same commit. Tests: ONE-73, ONE-74.
- OD-1 … OD-6 and OD-8 are decided (ADR-016 §2); the lock modes of OD-6 stay open for design.

## Order of work
Each step is one change, checked in CI before the next starts:
1. Acceptance of 11.A, that is of its documentation and design (ADR-016, the test catalog §2.6, this plan). **Given on 2026-12-10 (P1, see the update under the Status line).** The text that follows is as written before it: Not yet given; it would not by itself approve or start Phase 11. All founder decisions are in ADR-016 §2 and §3 (history in its appendix). X-1 … X-9, Y-1 … Y-4 and Z-1 … Z-6, W-1 … W-4, V-1, T-1, T-9, T-11 and U-1 … U-5 and N-1 … N-3 (with conditions or in part), NR-1 … NR-6, MT-1, OD-1 … OD-8 and the immediate-retry count (RT-1) are decided; the lock modes of OD-6 stay open for design. Acceptance still needs: counsel input for O-26 and T-10. The designs for O-06, O-07, the lock order (NR-6) and the lookup schedule are accepted as unproven and are confirmed only by their tests during Phase 11; no lock order is treated as decided before then (NR-6).
2. 11.B.
3. 11.C.
4. 11.G.
5. 11.F, the parts that do not need 11.E.
6. 11.H.
7. 11.D.
8. 11.E (change requests first, then the lock).
9. 11.I design.

## Gates
- Every test of TEST_STRATEGY §2.6 passes in CI.
- Verification types R, C and I, their results and criteria are defined only in [TEST_STRATEGY §6](../TEST_STRATEGY.md#6-verification-types-r-c-and-i).
- The existing suites still pass: APR, CON, PAY, REC, SHP, QUE, OBX, SIM, DOC; E2E-04/06.
- The restore drill (BKP-01) still passes with the new migrations.
- The docs are in sync: ORDER_APPROVAL_WORKFLOW, FINANCIAL_AND_COD_RULES, AUTOMATION_WORKFLOWS, DATABASE_DESIGN, SECURITY_AND_PRIVACY, PROJECT_STATUS.
- A `demo-b` E2E rerun with the simulated carrier, if the founder authorises it.

## Not in scope
- Any implementation before the founder accepts ADR-016: the Phase 11 implementation has not started. *(ADR-016 accepted 2026-12-07; see the update of 2026-12-10 under the Status line.)*
- A real carrier API, Redis in the development environment, deployment.
- Changing the existing E2E data on `demo-b`.
- Re-shipping returned goods: a future flow (ADR-016, OPEN-11).
