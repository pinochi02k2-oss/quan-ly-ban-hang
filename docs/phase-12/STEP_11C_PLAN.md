# Phase 12, step 1 — 11.C: the recorder cannot reject (detailed plan)

**Status: APPROVED on 2026-12-22 by the coordinating session** (under the founder's delegation of technical step-plan approval), at commit `eefaeb5`, with D-1 to D-7 as recommended. D-2 (a) stands as the ADR's literal text, and its trade-off (the harmless case is refused too) is accepted. F-1 and F-2 stay out of 11.C as follow-ups. REC-05 may change its rejecter to the owner, with no assertion weakened. Written 2026-12-22 at `origin/main` `ae1ba6d`.

**Governing text:**
- [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md): D3, OPEN-9, T-4, §3.2 "Recorder cannot reject (D3)" items 1–5.
- [PHASE_12_PLAN_PROPOSAL.md](PHASE_12_PLAN_PROPOSAL.md) §1 (11.C), §3 (Q3: migrations from 0056 on, disposable databases only) and §5 (gate item 1).
- [FINANCIAL_AND_COD_RULES.md](../FINANCIAL_AND_COD_RULES.md) §3 (L-1, L-4).
- `docs/TEST_STRATEGY.md` §2.6, block "D3 — the recorder cannot reject": SOD-R01…R08.

This step adds no product or architecture decision. ADR-016 already decides what is built; the choices below are about how.

---

## 1. Current state (checked in the code)

| Path | File | Refuses the recorder today? |
|---|---|---|
| `VerifyPayment` | `apps/api/src/modules/payments/application/use-cases.ts:126` | Yes: `403 SEPARATION_OF_DUTIES`, after the status check |
| `ConfirmReconciliationItem` | `apps/api/src/modules/payments/application/reconciliation.ts:246` | Yes |
| Auto-verify by policy (`ImportBankStatement.applyPolicy`) | `reconciliation.ts:134` | Yes: the policy approver must differ from the recorder |
| **`RejectPayment`** | `use-cases.ts:145–178` | **No** |
| **`RejectReconciliationItem`** | `reconciliation.ts:279–321` | **No.** When the item's payment was created by the import (`created_transaction`) and is PENDING, it is moved to REJECTED, and its `recorded_by` is the importing user (`reconciliation.ts:196`) |
| Database | `payment_transactions` (0015) | `CHECK (verified_by IS NULL OR verified_by <> recorded_by)` covers verification only. `payment_transactions_guard` (0015) checks immutability and transitions, not the actor |

Other facts that shape the plan:
- **T-4 holds.** Rows of `payment_transactions` are inserted only by `RecordPayment`, `RecordRefund` (both `recorded_by = auth.userId`) and `ImportBankStatement.match` (`recorded_by` = the importing user). `recorded_by` is `NOT NULL`. A status moves to REJECTED only in `RejectPayment` (`use-cases.ts:163`) and `RejectReconciliationItem` (`reconciliation.ts:299`). No worker, CLI or seed rejects a payment (the ONE-06 drill writes no payment rows).
- **Refunds and reversals** are ordinary rows of `payment_transactions` with their own `recorded_by`. `RejectPayment` and `VerifyPayment` take any transaction id, so one check in `RejectPayment` covers them (SOD-R07).
- **`app.user_id`** is set for every request transaction by `Db.withTenant` (`apps/api/src/shared/infrastructure/db/db.ts:48`); worker actors have no user, so `app_current_user()` is NULL for them.
- **`payment_transactions_guard` has no pinned `search_path`.** 0040 restated only functions that name relations; this one names none.
- **The existing test REC-05 conflicts with the new rule.** In `apps/api/test/reconciliation.test.ts:208–218` the `reviewer` imports the statement and the same `reviewer` rejects the proposal whose payment the import created. Under D3 that is refused. SOD-R08 says "REC-05 still passes", so REC-05 is changed to reject as another user (the owner); what it asserts is unchanged.
- **No web screen rejects a payment or a reconciliation item** (searched `apps/web/src`). No web change is needed.
- **OpenAPI** lists only the generic problem-details responses for these routes (`docs/api/openapi.json`, `/api/v1/payments/{id}/reject`), so no route shape changes. It is regenerated anyway in step B to prove there is no difference.

---

## 2. What will be built

### 2.1 `RejectPayment` (ADR-016 D3.1, D3.3)
- After the order lock, the row lock and the status check (`PENDING` or `DISPUTED`, else `409 PAYMENT_NOT_PENDING`), and before any write: `if (current.recordedBy === auth.userId) throw forbidden('SEPARATION_OF_DUTIES')`. This is the same place as in `VerifyPayment`.
- `403 FORBIDDEN` for a caller without `payments.verify` is unchanged: the route guard `@RequirePermission('payments.verify')` refuses before the use case runs.
- It applies to every transaction type (PAYMENT, REFUND, REVERSAL), which gives SOD-R07.

### 2.2 `RejectReconciliationItem` (ADR-016 D3.2, OPEN-9)
- After the item check and the order lock, before any write: when the item has `created_transaction` and that payment's `recorded_by` is the caller (the importing user), throw `403 SEPARATION_OF_DUTIES`, whatever the payment's status. Nothing is written: neither the item nor the payment.
- An item whose payment was recorded by staff (`created_transaction = false`) never touches the payment, so the rule does not apply (decision D-2).
- **Outbox unchanged:** this path writes no `payment.rejected` outbox event today, and 11.C does not add one (follow-up F-1).

### 2.3 Database backstop, migration `0056_payment_reject_sod.sql` (ADR-016 D3.4)
- `CREATE OR REPLACE FUNCTION payment_transactions_guard()`, with the body of 0015 kept word for word and one added check:

  ```sql
  IF NEW.status = 'REJECTED' AND OLD.status <> 'REJECTED' AND public.app_current_user() = OLD.recorded_by THEN
    RAISE EXCEPTION 'D3: the recorder of a payment cannot reject it' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  ```
- A NULL `app_current_user()` (system actor, worker, a superuser session without the setting) makes the comparison NULL, so nothing is refused (SOD-R06, second half).
- `SET search_path = public, pg_temp` is added to the function, as 0040 did for the guards that name relations. `CREATE OR REPLACE` keeps the owner, the ACL (PUBLIC's EXECUTE was revoked in 0039) and the trigger binding. No grant changes.
- It applies to new rejections only. Rows already REJECTED are not touched, and no history is rewritten (D3.5).
- **Runs on disposable databases only** (Q3). `lsc_dev` stays at 0039. Nothing persistent or on AWS is touched.

### 2.4 Error codes
- New use of an existing code: `403 SEPARATION_OF_DUTIES` on `POST /payments/:id/reject` and `POST /reconciliation/items/:id/reject`.
- No new code. The backstop's SQLSTATE `23000` with the prefix `D3:` is not mapped to an HTTP code (decision D-4).

### 2.5 Audit and outbox
- **Unchanged.** A successful rejection writes what it writes today, in the same transaction: `RejectPayment` writes the `payment_transaction_events` row, the audit `payment.rejected` and the outbox `payment.rejected`; `RejectReconciliationItem` writes the events row and the audit `reconciliation.match_rejected`.
- A refused attempt writes nothing (the transaction rolls back), as for `VerifyPayment` and `ConfirmReconciliationItem` today (decision D-5).

### 2.6 Files expected to change in step B
- `apps/api/src/modules/payments/application/use-cases.ts`, `reconciliation.ts`;
- the controllers' doc comments (`payments.controller.ts`, `reconciliation.controller.ts`): "403 SEPARATION_OF_DUTIES for the person who recorded it";
- `packages/db/migrations/0056_payment_reject_sod.sql`;
- the migration lists: `apps/api/test/migration-plan.test.ts`, `apps/api/test/migration-0042.test.ts`, `packages/db/src/cli/verify-migrations.ts` (0056 last);
- tests: `apps/api/test/payments.test.ts` (SOD-R01…R07), `apps/api/test/reconciliation.test.ts` (SOD-R08, REC-05 actor);
- docs: `docs/TEST_STRATEGY.md` (SOD rows, REC-05 wording), `docs/FINANCIAL_AND_COD_RULES.md` §3 (L-4 at line 41 extended to rejection; the enforcement line 48 gains the guard trigger's actor check), `docs/API_SPECIFICATION.md` (the two reject routes), `docs/DATABASE_DESIGN.md` (`payment_transactions` row: the guard's actor check, 0056), `PROJECT_STATUS.md`, a Task Record `docs/tasks/2026-12-2x-phase-12-11c-reject-sod.md`;
- `docs/api/openapi.json` and `apps/web/src/lib/api-types.ts` regenerated; expected no difference.

Not changed: ADR-016 and its history appendix (no new decision; the ADR's own line references `reconciliation.ts:174` and `:114` are stale, today `:196` and `:134`, and only the founder edits the ADR), `EVENT_CATALOG.md`, any permission, role, step-up or web screen.

The migration's header comment says that `CREATE OR REPLACE` keeps the trigger binding, the owner and the ACL.

---

## 3. Decisions (options and recommendation)

| # | Question | Options | Recommendation |
|---|---|---|---|
| D-1 | Order of the checks in `RejectPayment` | (a) status check, then SoD, as `VerifyPayment` and ADR-016 D3.1 say; (b) SoD first | **(a).** A recorder rejecting an already rejected payment then gets `409 PAYMENT_NOT_PENDING`, the same as anyone (SOD-R05). Same order as `VerifyPayment` |
| D-2 | When `RejectReconciliationItem` refuses | (a) whenever the item has `created_transaction` and the caller is that payment's recorder, whatever the payment's status; (b) only when the rejection would actually move that payment to REJECTED (it is PENDING) and the caller recorded it; (c) whenever the caller uploaded the statement run, for every item | **(a).** It is the ADR's wording as written (§3.2 item 2: the importing user "cannot reject it"; SOD-R08: that user "gets 403"), with no condition on the payment's status. The trade-off: (a) also refuses a harmless case, the importer rejecting an item whose payment someone else has already verified, where the payment would not change. (b) would allow that case, but it is a reading of the ADR, not its text. The backstop still fires only when a payment actually moves to REJECTED. (c) goes beyond OPEN-9: an item that points at a staff-recorded payment never touches that payment |
| D-3 | Where the backstop lives | (a) restate `payment_transactions_guard` in 0056 with the added check and a pinned `search_path`; (b) a new, separate trigger function | **(a).** ADR-016 D3.4 names this guard. No new function means no new ACL to revoke and no change to the function-privileges list (RLS-11/12). The body of 0015 is kept word for word, and a test compares it |
| D-4 | Map the backstop's error to HTTP | (a) leave it unmapped (500 `INTERNAL_ERROR`); (b) map `23000` + `D3:` to `403 SEPARATION_OF_DUTIES` in the repository | **(a).** `recorded_by` never changes (L-1), so the use-case check always runs first and the backstop cannot be reached through the API. If it fires, that is a code bug and should show as one, not as a normal refusal |
| D-5 | Audit a refused attempt | (a) no audit, as `VerifyPayment` and `ConfirmReconciliationItem` today; (b) audit the refusal in its own transaction, as the carrier resolution paths do | **(a).** Consistent within the payments module. SOD-R01 asks that nothing changes. The refusal is visible in the request log |
| D-6 | Permission, role or step-up | (a) none new; (b) a dedicated role like 11.B.2 (migration 0042), or TOTP step-up like O-22 (0043) | **(a).** ADR-016 D3 asks for neither. `payments.verify` keeps guarding `RejectPayment`; `reconciliation.manage` keeps guarding the item rejection. The proposal says "no new permission, no new route" |
| D-7 | When nobody else can reject | (a) plain `403 SEPARATION_OF_DUTIES`, as `VerifyPayment`; (b) `NO_ELIGIBLE_*` when no other holder of `payments.verify` exists, as the carrier resolution paths do | **(a).** The payments module has never used (b), and the ADR names only `SEPARATION_OF_DUTIES`. The operational effect is in risk R3 |

---

## 4. Tests (written first; money and approval logic)

The tests below are written and seen failing before the use-case and migration changes, then made to pass.

| Row | Where | What the test does |
|---|---|---|
| SOD-R01 | `payments.test.ts` | The owner records and the owner rejects: `403 SEPARATION_OF_DUTIES`; the row is still PENDING; its events are still `['PENDING']`; no `payment.rejected` row in `outbox_events` or `audit_events` for that transaction |
| SOD-R02 | `payments.test.ts` | Staff records, the owner rejects: 200, REJECTED; the REJECTED event's `actor_user_id` is the owner; the financial view is as in PAY-07 (COD back to the full amount, `UNPAID`); one `payment.rejected` outbox row |
| SOD-R03 | `payments.test.ts` | Staff (no `payments.verify`) rejects a payment recorded by the owner: `403` with code `FORBIDDEN`, not `SEPARATION_OF_DUTIES` |
| SOD-R04 | `payments.test.ts` | A payment recorded by the owner, verified by a reviewer, then set DISPUTED by an admin SQL fixture (no dispute route exists): the owner's rejection gets `403 SEPARATION_OF_DUTIES`; the row stays DISPUTED |
| SOD-R05 | `payments.test.ts` | Rejecting a payment twice, by the rejecter and by the recorder: both `409 PAYMENT_NOT_PENDING`; the events stay `['PENDING', 'REJECTED']` |
| SOD-R06 | `payments.test.ts` (direct SQL inside a transaction, with `set_config('app.user_id', …, true)`; the trigger runs for `lsc_app` and for the admin pool alike) | With `app.user_id` = `recorded_by`: `UPDATE … SET status = 'REJECTED'` fails with `23000` and a message starting `D3:`, from PENDING and from DISPUTED. With `app.user_id` empty: it succeeds. With another user: it succeeds. Moves to VERIFIED and FAILED are unaffected. The guard's L-1 checks still fire (PAY-06 unchanged) |
| SOD-R07 | `payments.test.ts` | A refund recorded by the owner: the owner's reject and verify both get `403 SEPARATION_OF_DUTIES`; a reviewer can reject it |
| SOD-R08 | `reconciliation.test.ts` | The reviewer imports a line `LSC <ref>`, so the import creates the payment: the reviewer's item rejection gets `403 SEPARATION_OF_DUTIES`, and the item stays PROPOSED and the payment PENDING. The owner's rejection succeeds, and it writes no `payment.rejected` outbox row (unchanged behaviour, F-1). The importer is also refused for an import-created payment that another user has already verified (D-2 (a)). An item pointing at a payment the reviewer recorded by hand (`created_transaction = false`) can still be rejected by the reviewer, and that payment stays PENDING |
| REC-05 | `reconciliation.test.ts` | Unchanged assertions; the rejection is made by the owner instead of the importing reviewer |
| Migration lists | `migration-plan.test.ts` (the `AFTER_0040` array and the "0001 to 0055" titles), `migration-0042.test.ts` (the list and its comment), `verify-migrations.ts` (`EXPECTED_LAST_MIGRATION` and its comment) | 0056 appended after 0055; MIG-18/19 expectations extended by one. Before the commit, `grep -rn 0055_late_waybill` finds every other place that names the last migration |
| Guard text | `payments.test.ts` or a source test | The 0056 body equals the 0015 body plus the D3 block and the pinned `search_path` (D-3) |

**Rows to flip in `docs/TEST_STRATEGY.md` §2.6, once they pass on GitHub CI:** SOD-R01, SOD-R02, SOD-R03, SOD-R04, SOD-R05, SOD-R06, SOD-R07, SOD-R08, from 📝 to ✅. The REC-05 row (§2, "rejecting a proposal …") gets "rejected by another user than the importer (D3)". Existing rows PAY-03, PAY-05, PAY-07 and REC-05 must still pass (ADR-016 appendix: "the existing PAY-03, PAY-05, PAY-07 and REC-05 unchanged").

**Where they run.** The worktree of this step has no disposable PostgreSQL. Lint, typecheck and the tests without a database run here; the coordinating session runs the database tests in the main checkout on disposable PostgreSQL 16.16, and GitHub CI runs the full suite.

---

## 5. Risks and assumptions

**Risks**
- **R1 — Existing flows where one person records and rejects.** Found: REC-05 only (changed, see §4). None in the web, the seed, the drill or the E2E scripts. Any shop user who today rejects their own entry will get a 403 after the change; that is the decided behaviour.
- **R2 — Restating the L-1 guard.** A copy mistake would weaken immutability or the transitions. Mitigation: the body is copied from 0015 word for word and a test compares it; PAY-06 (immutability and transitions) still runs.
- **R3 — A shop with one finance person.** A payment that person recorded by mistake cannot be rejected by them; it stays PENDING and the order stays `PAYMENT_REVIEW_REQUIRED` (blocks submission) until another holder of `payments.verify` rejects it. This is the same limit `VerifyPayment` has had since Phase 6. Stated in FINANCIAL_AND_COD_RULES.
- **R4 — Function tests that pin definitions.** The temp-shadowing tests (SHD) and the function-privileges test (RLS-11/12) read function definitions and ACLs. `payment_transactions_guard` is not among the functions 0040 restated, and `CREATE OR REPLACE` keeps its ACL, so they should pass unchanged. If one fails, its expectation is updated with a written reason, never loosened.
- **R5 — Migration scope.** 0056 runs only on disposable databases (Q3, as recorded in PHASE_12_PLAN_PROPOSAL.md).
- **R6 — A D3 gap this step does not close (F-2).** A user with `reconciliation.manage` but without `payments.verify`, who did not import the statement, can still reject an import-created payment through the item route. 11.C's acceptance does not cover this.

**Assumptions**
- R-13 stays off; nothing here touches the carrier paths.
- `recorded_by` is always a real user (T-4, `NOT NULL`, checked in §1).
- The lock order is unchanged: order, then payment row, as today.

---

## 6. Observed but not in this step (follow-ups for the coordinating session)

- **F-1 — `RejectReconciliationItem` writes no `payment.rejected` outbox event** (risk: after such a rejection the worker does not re-check the order's export version or post-submission COD, so a stale snapshot may not be marked stale) when it rejects the import-created payment, while `RejectPayment` does, and the worker reacts to `payment.rejected` (`worker.ts:61`: stale versions and the post-submission check). The import also writes no `payment.recorded` for the payment it creates. This predates 11.C and changes worker behaviour, so it needs its own small step and test row.
- **F-2 — `POST /reconciliation/items/:id/reject` needs `reconciliation.manage`, not `payments.verify`** (risk: a user without `payments.verify` can reject an import-created payment, which bypasses the gate of `RejectPayment`). A user with `reconciliation.manage` alone can therefore reject an import-created payment, which `POST /payments/:id/reject` would refuse with `403 FORBIDDEN`. ADR-016 D3 does not cover this; it needs a decision.

---

## 7. Acceptance criteria of the step

1. SOD-R01…R08 pass on GitHub CI, and so do PAY-01…09, REC-00…06 (REC-05 as amended), the migration-list tests, SHD and RLS-11/12.
2. `RejectPayment` and `RejectReconciliationItem` refuse the recorder with `403 SEPARATION_OF_DUTIES` before any write; a caller without `payments.verify` still gets `403 FORBIDDEN` on `/payments/:id/reject`.
3. Migration 0056 restates `payment_transactions_guard` with the D3 check and a pinned `search_path`, changes no grant, and was applied only to disposable databases.
4. A successful rejection writes the same history row, audit and outbox as before, in the same transaction; a refusal writes nothing.
5. OpenAPI and `api-types.ts` regenerated with no difference (or the difference explained).
6. Docs in sync (the list of §2.6), SOD rows flipped, a Task Record written, a separate-context review done before the commit.
7. No merge, deploy, `lsc_dev` or AWS action by this session.
