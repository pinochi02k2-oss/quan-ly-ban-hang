# Phase 12 — 11.D: step plan for the code

**Status:** 2026-12-23, third draft, after two rounds of review by a second agent (§9). **All six steps are built** (2026-12-24 and 25; migrations 0061 to 0064; Task Records of [step 0](../tasks/2026-12-24-phase-12-11d-step0.md), [step 1](../tasks/2026-12-24-phase-12-11d-step1.md), [step 2](../tasks/2026-12-25-phase-12-11d-step2.md), [step 3](../tasks/2026-12-25-phase-12-11d-step3.md), [step 4](../tasks/2026-12-25-phase-12-11d-step4.md) and [step 5](../tasks/2026-12-25-phase-12-11d-step5.md)). **The founder accepted all five points of §1 on 2026-12-24** ("Đồng ý cả chín"): they are in [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md) §3.10, where A-1 to A-10 are called `11.D-A1` to `11.D-A10`, and in [ADR-023](../ARCHITECTURE_DECISION_RECORDS/ADR-023-audit-entries-last.md). The design and its evidence are in [STEP_11D_PROOF.md](STEP_11D_PROOF.md); this plan says in which order it is built, how it is tested and how it is put into use.

**Basis:** the code of PR #150 (migrations up to 0060). 11.H.3 brings 0061 (`0069` since 2026-12-31). The migrations of this plan take the next free numbers. The migrator refuses a file below one that was applied, so of two branches with a migration the one that is merged second gets a new number.

---

## 1. What has to be decided first

| # | For the founder | Recommended | Without it |
|---|---|---|---|
| 1 | The text changes A-1 to A-10 of ADR-016 (§5 of the proof) | yes | Nothing of this plan can start |
| 2 | LO-2 of the [lock proposal](ADR_LOCK_ORDER_PROPOSAL.md), the weaker lock of the step-up (it is also A-10) | yes | Steps 1 and 4 need another design, which was not tried |
| 3 | LO-1 of the same proposal, audit entries written last | yes | Step 2 falls away. A comment of a new buyer and a change by staff can still end in a deadlock, sometimes at the cost of an approval. CNF-10 asks for "no deadlock" and cannot be met in full |
| 4 | An order without any product can no longer be approved. Confirming such an order by hand is refused already today | yes | It is approved and confirmed, and is never sent |
| 5 | The points at which the test CNF-30 breaks a call off (§4.2). `TEST_STRATEGY.md` asks for the founder's approval of this list | yes | CNF-30 stays open |

LO-3 is a step of its own and does not hold up 11.D.

Everything else in this plan is a technical decision of the coordinating session (§8).

---

## 2. The steps

One pull request each, with a Task Record, a review by a second agent and green CI. Every step can be deployed without the next one.

| Step | Content | Migration | Tests |
|---|---|---|---|
| 0 | Preparation: the weaker lock of the step-up (LO-2), the version of an erased order, the key rotation through its function, a command that checks all live versions again | yes | STP-08 (new words), LOR-09, CV-08 (first part), the KEY rows |
| 1 | Policy heads | yes | CNF-15, 19, 23, 26 to 29 |
| 2 | Audit entries written last (LO-1), with the three fixes of the lock proposal | none | LOR-01 to 08, 10 and 11 |
| 3 | The database counts the content | yes | CV-01 to CV-19 |
| 4 | The decision confirms, and a review item can reach a confirmed order | none | CNF-01 to 08, 10 to 14, 16 to 18, 20 to 22, 24, 30; RVW-02 |
| 5 | Manual confirmation only with its own role | yes | CNF-09, 25; ROL-30 to 34 and 37 to 39 |

**Order.** They are merged in this order. Two pairs can be built at the same time by two sessions, because they share no source file: 0 with 1, and 2 with 3. They share only the migration numbers, the lists of functions and tables, and some documents.
- Step 1 needs LO-2 from step 0. Without it, one person who starts a File B and approves a policy at the same moment can cause a deadlock.
- The policy heads come before LO-1, because the first fix of LO-1 locks the policies. With the heads in place it is written once.
- Step 5 comes after step 4. Until approvals confirm orders, taking away the manual confirmation would leave no way to confirm at all.

**Rows that a step can meet only in part:**

| Row | What is missing, and when it comes |
|---|---|
| CV-02 | The half about approvals: step 4 (done) |
| CV-07 | The decision: step 4 (done). Change requests: 11.E |
| CV-08 | Step 0 raises `version`, step 3 the counter (both done). That an erasure leaves orders at the carrier alone (R-03, O-05) comes with 11.I. Today it still changes the address of a delivered order |
| CNF-20 | Partly done since 11.B.11. Step 4 adds the run through the worker (done) |
| ROL-30 to 34, 37 to 39 | The halves about `order_change_approver`: 11.E |

---

## 3. The content of each step

### Step 0: preparation
1. **Step-up:** `identity/infrastructure/pg-step-up.repository.ts` locks the person with `FOR NO KEY UPDATE`.
2. **Erasure:** `privacy/infrastructure/pg-privacy.repository.ts` raises `orders.version` together with the address (R-03).
3. **Key rotation:** a migration creates `orders_reseal_address` as in the appendix of the proof. `keys/infrastructure/pg-sealed-columns.repository.ts` uses it for `orders.ship_address_enc`; the other columns keep their statement. Without the triggers of step 3 the function is an ordinary conditional update.
4. **A command, `exports:recheck`** (every shop, or one): it compares every live version with the data again and replaces the ones that differ. Today only an event about an order, a payment or a policy starts this check. When the build itself changes how versions are compared (steps 3 and 4, and every way back), no event comes. Such a version can then be neither approved nor rejected (`STALE_VERSION`), and no new one appears. The command runs the existing `MarkStaleVersions` as the system, without a person. So nobody becomes the creator of the new version, and everybody who may approve today still may. It is in this step so that it is also there after going back from step 3. Like `audit:anchor` it needs the admin connection, to list the shops. It prints numbers only.
5. **Tests:** two step-ups of one person still run one after the other. While a step-up is open, another transaction can store a row that refers to that person. An erased order has a higher version. A key rotation reaches the addresses of orders, and their version stays. The command replaces a version that differs without an event, and the person who approves it can be the one who approved the old one.

This is the release that has to be in use before step 3 (§5).

### Step 1: policy heads
1. **Migration:** the second part of the appendix: the table, one row per shop and key, the trigger for new shops, row level security, the entry in the tenant test.
2. **`policies/`:** `PolicyReader.lock(tx, keys)` takes the heads with `FOR SHARE`. `PolicyReader.get` throws when a key was approved once and has no active version (N-1). `DecidePolicy` with `APPROVE` locks the head first, then the proposal, then reads it. `REJECT` changes no active version and needs no head.
3. **The bounded wait:** `statement_timeout` for this one statement, 3 s, then back to the value it had before (not to zero). `409 POLICY_BUSY` is new in the API.
4. **Who locks which heads:**
   - the decision: `approval`, `payment_rules` and `shipping_fee`, before it reads the first policy;
   - the submission of an item: `payment_rules` and `shipping_fee`, before the order;
   - the start of a File B: the same two, instead of the policy rows (`exports/infrastructure/pg-export.repository.ts`). This closes the gap noted in the Task Record of 11.B.6b: a proposal that is made and approved while a File B starts.
5. **Tests:** the rows of §2, and the second half of LOR-07: the approval of a policy and the start of a File B, forced against each other, both finish.

### Step 2: audit entries last (only if LO-1 is accepted)
As written in the lock proposal. It has a short plan of its own ([STEP_11D2_PLAN](STEP_11D2_PLAN.md)), because the three fixes touch other places than 11.D. Three points are fixed here:
1. **The first fix locks the heads** `payment_rules` and `shipping_fee` with `FOR SHARE`, not the policy rows. Every transaction that can create an order takes them first: an order created by hand, the import and the webhook processing of comments, consolidation, resolving a review item, accepting an AI proposal. A lock on the rows would give the approval of a policy a second wait, without a limit.
2. **The proof did not try this combination.** The forced runs get a batch of comments against the approval of a policy, both ways round.
3. **A batch keeps the heads until it ends.** So during a busy livestream the approval of a payment policy can be answered with `POLICY_BUSY` ("try again"). Today it waits, without a limit. The step measures how often this happens.

The lock map is recorded again on the code as it is then.

### Step 3: the database counts
1. **Migration:** the first part of the appendix: the columns, the backfill, three functions, three triggers, the rights. The rights are narrower than in the proof. `lsc_app` may update:
   - `orders`: the status with its reason and time, the ship-to columns, the shipping fee, the order discount, the notes, `version`, `updated_at`;
   - `order_items`: quantity, line discount, status, `updated_at`.
2. **Snapshot:** `orders/infrastructure/pg-order.repository.ts` reads `content_version`, `exports/application/snapshot-builder.ts` freezes it. The key keeps the name `orderVersion`, so the hash of an unchanged order stays the same (CV-03). The API does not show the new number.
3. **What stays:** `address_validation_logs.order_version` keeps the ordinary version. It is a log and is not compared.
4. **Test data** that writes lines with SQL of its own (§6, point 6 of the proof): one transaction, or a higher version.
5. **Two tests that keep it true:**
   - every column of the two tables is either in the list "content" or in the list "not content". A new column in neither list fails the test (CV-05);
   - no code outside `orders_reseal_address` sets its marker.
6. **Lists to extend:** functions and triggers (`function-privileges`), and the table of write paths as a test (CV-07).

### Step 4: the decision confirms
1. **`exports/application/approvals.ts`:** the order of §2.3 of the proof. The orders are locked with one statement by ascending id (`FOR NO KEY UPDATE`), built again, compared, and confirmed with one statement. If fewer rows change than expected, the transaction fails.
2. **Events:** one audit entry and one event `order.confirmed` per order that was a draft, with `decisionId` and `source: 'approval'`. An order that was confirmed by hand before gets neither.
3. **Worker:** `worker-handlers.ts` skips the recheck for `source: 'approval'`.
4. **Review items (RVW-02).** After this step an approved order is CONFIRMED, and a line from a comment may only go into a draft. A line that no person has checked (`parser`, `ai`) keeps this rule; the comment goes to review. A line that a person has checked (`review`, `ai-review`) may go into a confirmed order, as staff can add one by hand today. What happens depends on the order, checked after it is locked:

   | The confirmed order | Answer |
   |---|---|
   | is at the carrier (a carrier row that has not failed for good), or its late waybill was kept | refused, `ORDER_NOT_DRAFT` |
   | is being sent: an approved item without a result, in a version that is `SUBMITTING` | refused, the same code |
   | has an open hold, so it may have a waybill | refused, the same code |
   | none of these, but there is not enough stock for the line | refused, `INSUFFICIENT_STOCK` |
   | is in a version that waits for a decision or has one | the line is added. The order stays CONFIRMED (X-5), the version becomes stale, the next one waits for an approval |
   | failed for good at the carrier, or its version was sent without it | the line is added. No new version appears by itself; the next consolidation takes the order, as after a change by hand today |

   A refusal stores nothing, and the review item stays open. This holds for both ways, resolving a review item and accepting an AI proposal. The second one does not roll back when it is refused, so the stock is checked before the line is written, not after. 11.E gives the first three cases their own answer (RVW-03). Orders that were approved before this step stay drafts and behave as today.
5. **An order without a product (if the founder agrees):** a new exception code `NO_ITEMS` in the snapshot, and in the fixed list of V-6. The hash of a version changes only if it holds such an order. `exports:recheck` replaces such versions when this step is put into use (§5).
6. **Time:** the load test of 10.2 gets the decision about its 2,250 orders. The limit is set at 5 s; the proof measured 2.4 s.

### Step 5: manual confirmation by role
1. **Migration,** along the lines of `0042`:
   - the permission `orders.confirm`, not privileged;
   - the role `order_confirmer` in `system_role_templates` and `system_role_template_permissions`, for new shops;
   - its row in `dedicated_roles`: an exclusive group of its own, so it can be held next to a carrier role; only the owner grants it; the eligible roles are the ones that hold `orders.manage`, and a test compares the two lists;
   - its row in `dedicated_role_permissions`. Without it, the trigger of `0042` refuses the permission on this role;
   - the role and its permission in every existing shop, without a member. The migration stops if a shop already has a role with this code.
2. **Lists in the code:** `shared/domain/permissions.ts`, `identity/domain/dedicated-roles.ts`, `apps/web/src/lib/dedicated-roles.ts`.
3. **The operation** needs `orders.confirm` and also `orders.manage` at that moment. W-4 wants every refusal audited, and the check of the route writes no entry. So the route itself asks for nothing. (This plan first said `orders.read`. But a member can hold `order_confirmer` alone, and the route would then refuse them without an entry.) The operation refuses an operator and checks both permissions. For a refusal it looks for the order first, so an order of another shop is still `404`, and writes `order.confirm_refused` in a transaction of its own, as the start of a File B does. The cross-tenant test gives its person the new role (`test/support/cross-tenant.ts`).
4. **Web:** the members page shows the fourth role with its explanation. There is no button for confirming an order by hand in the web today, and this step adds none.
5. **Documents for shops:** nobody can confirm by hand until the owner gives somebody the role, and a shop with one person never can. Approving a batch still confirms.

`order_change_approver`, the second of these roles, belongs to 11.E.

---

## 4. Tests

### 4.1 What is run
- **First the test, then the code,** for the rules of the decision and of the counter (`CLAUDE.md`).
- **The rows** already exist in `TEST_STRATEGY.md`. The words of CV-07, CV-09, CV-13, CV-18, CNF-29 and STP-08 change as the proof says. New rows: the key rotation with orders, the list of columns, the marker, the command `exports:recheck`, the table of step 4 (point 4), and the import of carrier results beside a decision. (Beside a consolidation it is EXP-19, PR #150.)
- **Forced runs.** The proof stopped a call after every single statement: 9,392 runs, too long for every pull request. The repository gets a smaller set. For each pair of flows that a CNF row names, in both directions, the first call stops only where it has just taken a new lock. The target is one minute with four workers. The number of runs in which one side really waited is part of the result; a pair without any fails the test.
- **The lock order while running** (CNF-17, CNF-24): decision, consolidation, statement import and comment processing, each with at least three orders that arrive in the opposite order of their ids, probed with `FOR NO KEY UPDATE NOWAIT`.
- **Series without force:** 50 runs each for CNF-14, 17, 22 and 24, and one mixed series of 50 for CNF-30, with the numbers of overlapping and of waiting runs that these rows ask for.
- **CV-10** uses the data of the ONE-06 drill, written at the schema just before the migration, with lines added (the drill has none). It records the time of the backfill and shows that a migration that fails leaves the schema as it was.
- **The full set of the proof** is run once more by hand before the pull request of step 4, on the real code, together with the broken runs and the mixed runs. The scripts are with the session notes.
- **What CI adds:** the queue tests with Redis, and the end-to-end tests E2E-04 and E2E-06.

### 4.2 Where CNF-30 breaks a call off (for the founder's approval)
**The rule:** after each lock on a row that the call takes, after its first audit entry, and just before its commit. That gives 30 points:

| Call | After the lock of | Points, with the two at the end |
|---|---|---|
| Decision about a version | the batch; the version; the policy heads; the approval request; the orders | 7 |
| Submission of an item (its first transaction) | the policy heads; the order; the hold, if the order has one; the carrier row, only when the item is sent again | 6 |
| Approval of a policy | the head; the proposal; the active version, if there is one | 5 |
| Change of a line by staff (its quantity) | the order; the stock; the reservation; the line; the payment summary | 7 |
| Verification of a payment | the order; the payment; the payment summary | 5 |

- **Not counted, with the reason:** the locks that PostgreSQL takes for a foreign key. They come with an insert, and the next point follows it. With step 2 all audit entries are written at the end; where a call writes only one, the last two points are the same.
- **What each point has to show:** the point was reached; nothing of the broken call is left; the other call ends as if the broken one had never begun.
- If the code of a step takes another lock, the list gets the same point for it, and the Task Record says so.

---

## 5. Putting it into use, and back

Nothing is deployed today. These rules go into `DEPLOYMENT_AND_OPERATIONS.md` and `STAGING_RUNBOOK.md` with the steps.

| Step | Into use | Back to the build before |
|---|---|---|
| 0 | migrate, then deploy | ordinary; the function stays |
| 1 | migrate, then deploy | the older build ignores the heads. During that time a policy can again change beside a decision, as today |
| 2 | ordinary deployment, but stop the old build before the new one starts (or approve no payment policy and withdraw no consent while both run) | the same |
| 3 | **Step 0 must be in use before.** Stop the API and the worker, migrate, start the new build. No rolling deployment. The migration takes 4.0 s for 200,000 orders | First let running dispatches end (no version is `SUBMITTING`). The older build works on the new schema, but compares `version` with the frozen number. The two differ for every order whose `version` went up without its content: one made from a comment after the migration (from the start), or one confirmed by hand. So run `exports:recheck` of that build before the API and the worker start: the batches concerned get a new version and have to be approved again. The same when the new build comes back. Without the command such an item ends as `STALE_ITEM`, and staff have to regenerate the batch through the API. Nothing is ever sent with other content |
| 4 | **Stop the API and the worker together,** run `exports:recheck` of the new build, then start it (as in step 3). Old and new build disagree about an order without a product, and each would replace the versions of the other. (Without `NO_ITEMS` an ordinary deployment is enough) | Run `exports:recheck` as well. Confirmed orders stay confirmed. Approvals stay valid, except in a version that holds an order without a product: it is replaced, and all its orders need a new approval. The older build adds no line from a review to a confirmed order; the review item stays open |
| 5 | migrate, then deploy. Tell the shops before | the older build asks for `orders.manage` again. The migration stays, and members keep the role |

- **After a restore from a dump into another server:** clear `content_tx` in both tables with the triggers off (A-9). The restore test of 10.6 gets this step.
- **Migrations run on disposable databases only** (Phase 12 plan, Q3). `lsc_dev` stays at 0039.
- **R-13 stays off.** Nothing here needs it.

---

## 6. Risks

| # | Risk | What is done |
|---|---|---|
| 1 | A write path is missed, and content changes without the counter | The database refuses it at the commit. The table of write paths is a test |
| 2 | A deadlock that the proof did not see | The forced runs are repeated on the real code. If one comes up, the step stops and the design goes back to the proof. Done in step 4: 5,134 forced runs (2,479 with a wait), 3,855 broken-off runs and 400 mixed rounds without a deadlock and without an odd end |
| 3 | A large approval blocks the shop for seconds | Measured in the load test: 1.8 s for 2,250 orders. If 5 s is passed, the audit entries and events are written together |
| 4 | Shops are surprised: approved orders need a reload, manual confirmation is gone | Listed in §1 of the proof and in the release notes of steps 4 and 5 |
| 5 | More buyers get the risk level HIGH, because more orders are confirmed | It stays advice. The number is watched on staging |
| 6 | Two sessions change the same files | Only the pairs of §2 run side by side. The shared lists and documents are merged by the coordinating session |
| 7 | A payment policy cannot be approved during a busy livestream | `POLICY_BUSY` says so within 3 s, and nothing is changed. Measured in step 2: it does not happen at 50 comments a second, also spread over four livestreams; it does with a backlog on several livestreams and during the import of a long file ([figures](STEP_11D2_PLAN.md)) |
| 8 | A dispatch starts just after a review line was allowed into the order | The item ends as `STALE_ITEM`: nothing is sent with other content. The next consolidation takes the order, as after a change by hand today. The web has no button for that consolidation, only the API |
| 9 | Staff add a line without stock to a confirmed order by hand | As today: the line waits, the order cannot be approved until it is changed. Only drafts get stock back by themselves |

---

## 7. When is 11.D done?
1. All rows of §2 are ✅ on a disposable PostgreSQL and on CI. The parts listed there as missing stay open, and `TEST_STRATEGY.md` names them.
2. ADR-016 says what the code does, with the founder's acceptance noted.
3. NR-6 and N-1 are closed in ADR-016 with the numbers of the real runs.
4. `ORDER_APPROVAL_WORKFLOW`, `EXCEL_EXPORT_SPECIFICATION`, `DATABASE_DESIGN`, `SECURITY_AND_PRIVACY`, `EVENT_CATALOG`, `API_SPECIFICATION`, `DEPLOYMENT_AND_OPERATIONS` and `STAGING_RUNBOOK` match the code.

---

## 8. Decisions of the coordinating session

| # | Decision | Why |
|---|---|---|
| D-1 | Six steps instead of one | Every pull request stays readable, and a release before step 3 is needed anyway |
| D-2 | Policy heads before LO-1 | The first fix of LO-1 needs a lock on the policies. The other way round it would be built twice |
| D-3 | A review line is refused already in step 4 for an order that is at the carrier, is being sent or has an open hold | The order is confirmed by then, so today's check refuses it anyway. Allowing it would need extra code for a wrong result |
| D-4 | A review line without enough stock is refused for a confirmed order | It would take away the approval, and only drafts get stock back by themselves. The review item stays open, so nothing is lost |
| D-5 | A command checks all live versions again after the build has changed | Otherwise a version that no event reaches can be neither approved nor rejected. A check inside the refused decision was considered and dropped: it would make the person who decides the creator of the new version, whom SoD-2 then stops, and it does not reach a version that is dispatched without another decision |
| D-6 | The route of the manual confirmation asks for no permission, the operation checks everything (first planned: `orders.read` at the route) | W-4 wants every refusal audited. The check of the route writes no entry, and a member can lose `orders.read` and keep the role |
| D-7 | The smaller set of forced runs in CI, the full set by hand once | The full set takes too long for every pull request |
| D-8 | The entries of a decision are not written together yet | 2.4 s is enough for 2,250 orders, and the audit chain is not touched without need |

---

## 9. Review
A second agent read two drafts against the proof, ADR-016, the lock proposal, `TEST_STRATEGY.md` and the code. Nothing was run. Every finding was checked in the code or the documents and is worked in.
- **First round, nine findings:** the policy lock of LO-1 (order of the steps, step 2), versions that no event reaches, the cases of a confirmed order and the missing stock (step 4, point 4), the missing rows of the migration and the audit of refusals (step 5), the way back of steps 3 and 4 (§5), the tests that the CNF rows ask for (§4), the rows met only in part (§2), and the migration numbers.
- **Second round, eight findings:** the first answer to "versions that no event reaches" would have stopped the person who approves (now D-5), it did not reach dispatched versions (§5), a refused AI line would have been stored (step 4, point 4), the cross-tenant test (step 5, point 3), four locks missing in §4.2, one wrong sentence about approvals after going back (§5), LOR-09 to 11, and row 1 of §1.
