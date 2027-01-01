# Phase 12 — Completion report (the rest of ADR-016: parts 11.C to 11.I)

**Status: accepted by the founder on 2027-01-01** (§10). §1 to §9 are the report as it was written before the acceptance; §10 has the answers and what came after them. Documentation only: this report changes no code, migration or ADR.

It describes `main` at `7f1808c` (merge of PR #172, 2026-12-31) together with PR #154, which comes into `main` with this report (PR #173, 2027-01-01). The founder's yes to these merges is not the acceptance of the phase.

**In short.** Everything that the plan wanted to be built is built and merged. Two things are missing before the phase is complete:
1. The founder has not yet looked at the design of 11.I.
2. Eight tests of the gate cannot pass in this phase, because the plan allows no code for them. The founder decides what happens with them.

Nothing has been deployed, and every new schedule is switched off.

**Sources:** `git log --merges --first-parent origin/main`, the Task Records in `docs/tasks/`, `HANDOFF.md`, `docs/TEST_STRATEGY.md` (counted by script on 2027-01-01), the migration files, ADR-016, ADR-022, ADR-023, and GitHub Actions (read on 2027-01-01, with the logs of the runs #613, #624, #690 and #691, and the pages of #692 to #694, #696 to #698 and #700).

---

## 1. Scope

### 1.1 What the plan set out to do
[PHASE_12_PLAN_PROPOSAL.md](PHASE_12_PLAN_PROPOSAL.md), approved by the founder on 2026-12-21, has eight steps.

| Part | Content | State |
|---|---|---|
| 11.C | Whoever recorded a payment cannot reject it (ADR-016 D3) | **Built, merged** |
| 11.G | Imported comments take the simulated flag of their account (ADR-016 §3.9) | **Built, merged** |
| 11.F, part 1 | A waiting comment takes only goods that LSC read from it, or goods of the livestream when LSC read none | **Built, merged** |
| 11.H | The worker: logs, trace id, replay, schedules, queue routes (ADR-022) | **Built, merged**; 11.H.3 and 11.H.4 on 2027-01-01 (PR #154) |
| 11.D | The database counts the content of an order, and an approval confirms its orders (D1) | **Built, merged** |
| 11.E | An order that a carrier has is locked; it is changed or cancelled by request (D2.4 to D2.6) | **Built, merged** |
| 11.F, part 2 | One more order for goods that come after the sending (T-11) | **Built, merged** |
| 11.I | How long buyer data stays, and how it goes: a design, no code | **Written** (PR #157). The founder has not reviewed it yet |

Two steps came on top, both by the founder's choice, both merged: the screen for the comments that wait (2026-12-29), and the screen to edit an order that no carrier has (2026-12-31).

### 1.2 The gate of the plan (its §5)

| # | Criterion | State |
|---|---|---|
| 1 | Every test row of 11.C to 11.F is ✅: SOD, CV, CNF, LCK, CHG, RVW, and the eight rows about the two new roles (X-1) | **138 of 146.** SOD 8 of 8, CV 21 of 22, CNF 30 of 30, LCK 14 of 21, CHG 42 of 42, RVW 15 of 15, the two roles 8 of 8. The other eight are about the erasure of a buyer and belong to step I2 of 11.I: LCK-13 to LCK-19, and the last part of CV-08 (orders that are still open). Q8 of the plan allows no code for that in this phase. **Question 3 of §8** |
| 2 | 11.G and 11.H have test rows, and they are ✅ | 11.G: SIMC, 9 of 9. 11.H: WRK, 40 of 40 |
| 3 | The older suites still pass on GitHub CI, with BKP-01 and the gate TRN-06 | **Met:** run #690 on `main` and run #700 of PR #154, each with all five jobs. TRN-06: 71 of 71. Run #698 on `main` was red in between, through a fault in the support code of the tests (§5.2) |
| 4 | Rules for new tables, audit and events, no SQL in controllers, money only in `OrderFinancialCalculator` | Met, with two exceptions (§2.7, points 4 and 5). The row-security tests, the architecture check and the lint rule for money watch over most of it |
| 5 | The documents follow the code | Each step changed them in the same PR. Places that are out of date: §7.6 |
| 6 | The 11.I design is delivered and the founder has reviewed it | Delivered. **The review is missing: question 4 of §8** |
| 7 | This report | Written. Its acceptance is §10 |

The rerun on `demo-b` is not part of the gate (Q10) and was not made.

---

## 2. What was built

Each step had a plan, a Task Record, a review by other agents that could only read, and green CI before its merge.

### 2.1 Payments, imports and waiting comments (11.C, 11.G, 11.F part 1)

| Step | What | Migration | PR |
|---|---|---|---|
| 11.C | The recorder cannot reject a payment, a refund or a reversal; the importer cannot reject a line whose payment the import made. The database refuses it as well | 0056 | #126 |
| 11.C, follow-up | A payment that a bank statement creates, or a rejected line rejects, is announced, so an approved version notices it | — | #136 |
| 11.G | An imported comment takes the simulated flag of its account | — | #130 |
| 11.F, part 1 | A waiting comment takes only goods that LSC read from it, or goods of the livestream when LSC read none (`409 REVIEW_VARIANT_NOT_ALLOWED`). One exception, accepted by the founder on 2026-12-22: a proposal of the AI | — | #132 |

### 2.2 The worker (11.H, ADR-022)

| Step | What | Migration | PR |
|---|---|---|---|
| 11.H.1 | Log lines and stored errors hold no personal data; a job that the queue gave up is marked dead; one database connection for each job | — | #137 |
| 11.H.2a | One trace id from the request to the event, the job, its log lines and the audit log | 0058 | #143 |
| 11.H.2b | A dead event is replayed from PostgreSQL by a named person; a list of dead events; a health line every minute | 0059 | #144 |
| 11.H.3 | Schedules through the outbox for five topics, **all switched off** | 0069 | #154 |
| 11.H.4 | A queue for each kind of work; the worker refuses to start when a route is missing or its jobs do not fit its database connections | — | #154 |

### 2.3 The content of an order, and its confirmation (11.D)

| Step | What | Migration | PR |
|---|---|---|---|
| Proof | The design of ADR-016 was tried on a throwaway database before any code. It ended in deadlocks; a changed design passed. The founder accepted the changes on 2026-12-24 | — | #149 |
| 0 | Preparation: entering the second-factor code no longer holds up a payment of the same person; an erasure counts as a change of the orders it touches, a change of the encryption key does not | 0061 | #160 |
| 1 | A policy that decides on the COD cannot change at the very moment when a version is being approved, an order is being sent or a File B is being started | 0062 | #161 |
| 2 | Audit entries are written last, so a long import no longer stops the other work of the shop (ADR-023) | — | #162 |
| 3 | The database counts every change of what an approver sees (`content_version`) | 0063 | #163 |
| 4 | An approval confirms its orders in the same moment. An order that changed meanwhile refuses the decision | — | #164 |
| 5 | Confirming by hand needs the new role `order_confirmer`, which nobody has at first | 0064 | #165 |

### 2.4 Orders that a carrier has (11.E, 11.F part 2)

| Step | What | Migration | PR |
|---|---|---|---|
| E1 | Somebody asks for a change, a second person with the role `order_change_approver` decides, and somebody records what came of it on the portal of the carrier | 0065 | #166 |
| E2 | The same for a cancellation, with a file as evidence unless the carrier itself reports the end. No refund before the parcel is cancelled or has come back | 0066 | #167 |
| E3 | Nobody changes, confirms or cancels such an order directly any more (`409 ORDER_LOCKED_AFTER_SUBMISSION`). One exception: cancelling it once the carrier itself has reported that the parcel was cancelled or came back | — | #168 |
| E4 | The screens for these requests | — | #169 |
| Refund rule | No refund while the order has an open hold or another of its parcels still moves (founder, 2026-12-29) | — | #169 |
| 11.F, part 2 | Goods that come after the sending go into one more order, with an approval, a parcel and a COD of its own | 0067 | #170 |

### 2.5 Two more screens

| Step | What | Migration | PR |
|---|---|---|---|
| Waiting comments | `/app/review-queue`: put the goods into an order, open one more, or close the comment; a button for the next version of a livestream | — | #171 |
| Editing an order | `/app/orders` finds an order by its buyer and lists the orders without an address; `/app/order-edit` changes address, goods, fee, discount and note | 0068 | #172 |

### 2.6 Faults and slow places that were repaired on the way
None of these was in the plan. Each has a Task Record, and most have a test that failed before the repair.

| What was wrong | PR |
|---|---|
| The same `Idempotency-Key` for a second order got the answer of the first one, and the second payment was lost | #131 |
| A search by phone number or name was written into the log of the API | #133 |
| An erasure left comments and stored answers of the buyer (0057) | #134 |
| The data export left out comments without an order; a wrong error code; the File B panel kept the state of an old version | #138 |
| Checking the versions of 300 orders took 1.2 s; now 0.02 s | #139 |
| Importing a bank statement of 300 lines took 20 s; now 0.3 s | #140 |
| The check of versions could end in a deadlock with edits, payments, imports and decisions | #141 |
| A consolidation could overrule a change that staff made at the same moment. It also took 12 s for 2,000 orders; now 0.3 s, or 1.4 s when 400 lines get or lose their goods | #142 |
| An erasure at the moment of a new order reported success, and the order kept name, phone number and address (0060) | #148 |
| Importing carrier results could end in a deadlock with a consolidation | #150 |
| A waybill that came late left its version open for good | #152 |
| A repeat after a lost database connection could record a payment twice | #153 |
| An order whose sending had failed in an old version could be neither sent nor approved again | #156 |
| A typed reason with a phone number was copied into the audit log, where nothing can be erased; an erasure left a version stuck | #158 |

All times come from one development machine.

### 2.7 Where the result differs from the plan
1. **Decisions in ADR-016 were changed, each time with the founder's yes:** §3.9 (2026-12-22); twenty-five points for 11.D and 11.E (2026-12-24, listed in its §3.10); the second order and the refund rule (2026-12-29). PR #172 also added a line to its list of code that writes orders (§3.1), which is a record and not a decision. Two new ADRs were accepted: ADR-022 (the worker) and ADR-023 (audit entries last).
2. **A second order after the sending** has a simple record of who, when and why. The plan wanted a change request that a second person approves. The founder chose the simple record on 2026-12-29. The order still needs its approval before it is sent.
3. **The migration of PR #154** was written as `0061` and is now `0069`, because other steps were merged first. Its content did not change.
4. **The table `policy_heads`** has no column `id`. Its key is the shop and the name of the policy. `CLAUDE.md` asks for `UNIQUE (tenant_id, id)`.
5. **The schedules of PR #154** write no audit entry when they create an event; the work itself is audited as before. `CLAUDE.md` asks for an entry from everything that changes data. The coordinating session decided this (D-11 of [STEP_11H3_PLAN.md](STEP_11H3_PLAN.md)). The founder may overrule it. Two small clean-ups by the system write none either ([Task Record of PR #134](../tasks/2026-12-22-phase-12-erasure-gaps.md)).

### 2.8 What a shop will notice
Before the first release shops have to be told. The full text for each step is in [DEPLOYMENT_AND_OPERATIONS.md](../DEPLOYMENT_AND_OPERATIONS.md) §3, points 8 to 15.
- **An approval confirms its orders.** Nobody confirms by hand until the owner gives somebody that role.
- **A sent order is locked.** A change or a cancellation needs a request and a second person. The owner gives the role for it first.
- **A shop with one person** can ask, but nobody there can decide. So it can neither change nor cancel a sent order, and nobody there can decide about a hold.
- **The operators of the operations centre** no longer confirm by hand, and they do not decide about requests.
- **No refund** while the parcel of a cancelled order can still arrive.
- **Every change of an order undoes the approval** of its livestream. So addresses are best entered before the approval.
- **A new version of a livestream shares the stock again,** the older comment first. An order that is not approved yet can lose goods that it held to somebody who wrote earlier.

---

## 3. PR list (#125 to #172)

48 numbers: 47 merged, #147 closed without a merge. Several PRs built on each other were merged through the last one; the table shows them on one line. The dates are days of December 2026; PR #154 followed on 1 January 2027.

| PR | Merge | Date | Content |
|---|---|---|---|
| #125 | `ae1ba6d` | 21 | HANDOFF |
| #126 | `863599f` | 22 | 11.C (0056) |
| #128 | `7033d2c` | 22 | HANDOFF |
| #127, #129 | `b32df41` | 22 | ADR texts of 11.G and 11.H: proposal, then acceptance |
| #130 | `0a17d50` | 22 | 11.G |
| #131, #132 | `dfbe980` | 22 | Idempotency keys; 11.F part 1 |
| #133 | `1572685` | 22 | Request logs |
| #134, #135 | `67670da` | 22 | Erasure gaps (0057); HANDOFF |
| #136 | `9842a54` | 22 | Events of a statement import |
| #138 to #141 | `ed885f7` | 23 | Small follow-ups; faster check of versions; faster statement import; no deadlock in the check |
| #137 | `c5d7ba7` | 23 | 11.H.1 |
| #142 to #144 | `acc8c60` | 23 | Consolidation; 11.H.2a (0058); 11.H.2b (0059) |
| #145 | `902a6a1` | 23 | Proposal for the order of locks |
| #146, #148 to #153, #155 to #158 | `0b226b6` | 24 | HANDOFF; erasure at the same moment (0060); proof and plan of 11.D; four repairs; plan of 11.E; design of 11.I; privacy |
| #159 to #167 | `9908398` | 26 | The nine decisions of 2026-12-24; 11.D, steps 0 to 5 (0061 to 0064); 11.E, steps E1 and E2 (0065, 0066) |
| #168 to #170 | `d7afd62` | 31 | 11.E, steps E3 and E4; the refund rule; 11.F part 2 (0067) |
| #171 | `0a0b65a` | 31 | Screen for the comments that wait |
| #172 | `7f1808c` | 31 | Screen to edit an order (0068) |
| #154 | with this report (PR #173) | 1 January | 11.H.3 and 11.H.4 (0069) |

From `5c048cc` to `7f1808c`, without PR #154 and without generated files: about 12,900 new lines of code in 275 files, and about 22,600 new lines of tests in 148 files.

---

## 4. Migrations

Fourteen files, all on `main`.

| File | PR | Purpose |
|---|---|---|
| `0056_payment_reject_sod.sql` | #126 | The recorder cannot reject |
| `0057_comment_redaction_final.sql` | #134 | Erased comments and their edits stay erased |
| `0058_outbox_trace_id.sql` | #143 | The trace id of an event |
| `0059_replay_and_worker_health.sql` | #144 | Replay, list of dead events, health counts |
| `0060_erased_customer_guard.sql` | #148 | An erased customer gets no new personal data |
| `0061_reseal_order_address.sql` | #160 | A way of its own for the key rotation |
| `0062_policy_heads.sql` | #161 | One row for each shop and policy, only for locks. **New table** |
| `0063_order_content_version.sql` | #163 | The database counts the content of an order |
| `0064_order_confirmer_role.sql` | #165 | Role and permission for confirming by hand |
| `0065_order_change_requests.sql` | #166 | Requests and their history. **Two new tables** |
| `0066_order_cancellations.sql` | #167 | What a cancellation needs on a parcel and on its outcome |
| `0067_later_orders.sql` | #170 | The record of a second order. **New table** |
| `0068_order_lists.sql` | #172 | Two indexes for the lists of orders |
| `0069_job_schedules.sql` | #154 | Schedules through the outbox. **New table** |

**Where they ran:** only on disposable PostgreSQL 16.16, on the development machine and on CI (Q3 of the plan). **No persistent database has any of them.** `lsc_dev` stays at 0039. The matching entry in ADR-021 is the founder's own edit and is still missing.

---

## 5. Tests actually executed

### 5.1 The last full runs

| Suite | `main`, as of PR #172 (2026-12-31) | With PR #154 on top (2026-12-31; committed as `e2c34af` after corrections in the documents) |
|---|---|---|
| API, with a database | **2,287 passed**, 16 skipped, 0 failed | 2,359 passed, 22 skipped, **1 failed: DOC-01,** because two settings were still missing in the example environment file |
| API, without a database | 606 passed | 623 passed |
| Database package | 286 passed | 286 passed |
| Web | 198 passed | not run again: PR #154 changes nothing there |
| Lint, types, architecture, OpenAPI | no errors | no errors |

These ran on the development machine, on disposable PostgreSQL 16.16. The skipped tests need Redis. CI has it and skips nothing: **2,303 API tests passed** on `main` (run #690), and **2,382 with PR #154** (run #700), DOC-01 among them: the founder added the two settings on 2027-01-01.

### 5.2 GitHub CI
- **`main`, run #690 at `7f1808c`: success** in all five jobs: `verify` 15 min, `e2e` 3 min, `images` 3 min, `load` 3 min, `mutation` 1 min.
- **PR #154, run #700 at `d6c6e90` (2027-01-01): success** in all five jobs: `verify` 15 min, `e2e` 3 min, `images` 3 min, `load` 3 min, `mutation` 1 min. In its runs #691 to #694 of the same day DOC-01 had been the only test that failed.
- **Every merge up to PR #172 had a run on `main`: 18 runs, 16 green.** Two were red, both on 2026-12-23: #613 (after PR #137) and #624 (after PR #144). In both all API tests had passed (1,061 and 1,103). While a test file removed its database, PostgreSQL cut off a connection that was just closing, and the test runner counts that as an error of the whole run. PR #166 found and repaired this fault in the clean-up ([Task Record](../tasks/2026-12-25-phase-12-11e-e1.md)); LSC itself was not at fault. Nobody noticed the two red runs at the time. All six runs on `main` from then to #690 are green. With them, QUE-05 has its three green runs in a row (D6 of the founder's list).
- **Run #698 on `main` was red on 2027-01-01,** after PR #174 (§7.7): 2,302 API tests passed and one failed, CHG-33. A helper of the tests can give the same order to two calls that come at the same moment, and then the test sends it twice. LSC let only one of the two through, as it should. PR #175 repairs the helper; until it is merged, this test can fail again by chance.
- **The end-to-end tests run only on CI** (ADR-018 D8.3). Three are new: E2E-07 (requests), E2E-08 (a waiting comment, up to the second order) and E2E-09 (editing an order).

### 5.3 How the suites grew
From 923 (PR #124) to 2,287 API tests (2,382 on CI with PR #154), and from 33 (2026-12-22) to 198 web tests. `verify` now takes 11 to 15 of its 25 minutes, so the limit needs a look in the next phase.

### 5.4 Errors put in on purpose
To see whether the tests notice a mistake, about 2,000 small errors were put into copies of the code, one at a time. Where the tests missed one, a test was added, or the code that made no difference was taken out. The Task Record of each step gives its numbers.

### 5.5 Not run
- `npm run db:verify-migrations`: the agent is not allowed to run it, and CI does not call it. There is no record of a run for any of the fourteen migrations.
- Nothing ran on staging, on real data, with a real carrier or a real bank.

---

## 6. Limits of the tests behind the gate
- **Simulated carriers only.** What a person does on the portal of a real carrier (change a parcel, cancel it) was never tried.
- **Made-up data on one machine.** The times in this report say nothing about the size of a real shop.
- **Actions at the same moment** were tried mostly in pairs, each side stopped on purpose where it could meet the other. For 11.D these were 5,134 runs without a deadlock ([Task Record](../tasks/2026-12-25-phase-12-11d-step4.md)). That full set ran once, by hand; its scripts are not in the repository. The test suite keeps the 23 most important pairs of 11.D. Rare cases that can still collide are in §7.3.
- **The database does not enforce the lock on sent orders.** It is a rule of the application, as ADR-016 says. Whoever writes to the database directly can pass it.
- **A File B that was uploaded by hand** is unknown to LSC until its results are imported, as long as R-13 is off. Its orders are not locked until then.

---

## 7. Open items

### 7.1 To finish this phase
1. **The founder's review of the 11.I design** ([STEP_11I_DESIGN.md](STEP_11I_DESIGN.md) §1).
2. **The founder's answer about the eight open rows of the gate** (question 3 of §8).

### 7.2 Decisions that nobody has made yet
None of them stops the acceptance of the phase. *(The first two were made later on 2027-01-01, §10.)*

| Point | Recommended |
|---|---|
| **LO-3:** one order for the locks of comments, orders and stock. It ends three kinds of rare deadlock; a few others stay (§7.3). Its price: while a batch of comments runs, a change of any product of that livestream waits for it ([proposal](ADR_LOCK_ORDER_PROPOSAL.md) §2) | yes |
| **ADR-016 still says what is no longer true:** that nothing of it is built; that proofs are due which have been made (NR-6, N-1, T-3); how confirming by hand was before (T-1 in its §6); which deadlocks are open; the states in its §8. Text only | correct it |
| May staff enter comments by hand after the end of a livestream? Today `409 LIVESTREAM_ENDED`, so a shop that types its comments in has no way to a second order | open |
| A comment that came during the livestream, gave no order then, and is edited into one after the end: should it go to a person? Today LSC makes the order line by itself | open |
| Should texts also be cleaned in a shop that is suspended? (FQ-1 of 11.H.3; nothing suspends a shop yet) | open |

### 7.3 Known faults and limits

| What | When it matters |
|---|---|
| **LSC misreads some comments and orders by itself:** "chốt 2 B7" gives one piece; a question ("B7 còn không ạ?") and "không mua B7 nữa" give an order; a size that does not exist ("A12 xanh XL") gives another one ([list](STEP_REVIEW_SCREEN_PLAN.md) §6) | before the first real livestream |
| **Buyer data:** LSC lets a shop erase a buyer too early, and refuses for good if a parcel has no tracking. Until 11.I is built, a shop has to wait with the whole erasure, which can take longer than 72 hours. Erased buyers stay readable in old versions, and a restore of an older backup brings them back | before the first real buyer: steps I1 and I2 of 11.I, and I4 for the restore. Until then `DEPLOYMENT_AND_OPERATIONS.md` §9, points 7 and 10 |
| **The COD of a changed parcel:** after somebody changed the COD on the portal of the carrier, LSC still compares the carrier's COD statement with the first COD and reports a difference | with the first change of a COD on a portal |
| **A parcel can still move after its order was cancelled and the money went back.** Before that stand a file, a second person, and the refusal once the carrier reported the pickup. After it LSC warns, and after 14 days without news nobody asks any more | with the first cancellation at a real carrier |
| **No screens** for payments and refunds, livestreams, goods and customers. All of it goes through the API | before a shop works without help |
| **An order made by hand cannot be sent through LSC,** because it has no livestream | when a shop sells outside a livestream |
| **A parcel sent with File B has no tracking.** LSC never learns that it arrived, and nobody can record it yet (step I3 of 11.I) | with the first shop that uses File B |
| **Rare deadlocks** when two actions meet at the same moment: (1) over two products in opposite order, (2) over one product and one new buyer, (3) over the same comment; (4) two new buyers in two livestreams, (5) a statement import while one of its payments changes, (6) comments while an account is being linked to a customer. PostgreSQL ends one of the two, nothing is stored by halves, and the same action can be done again | rarely. LO-3 ends (1) to (3) |
| **A kept deposit** blocks the cancellation of an order and keeps its goods reserved. There is no design for returns | with the first return |

### 7.4 Before a schedule of 11.H.3 is switched on
- Each topic needs its own yes of the founder, above all `privacy.retention`.
- Finished events are never removed. A rule for that is needed before more than ten shops.
- The poll of parcels asks the same 200 first. A shop with 200 silent parcels would never hear about the others.

### 7.5 Before a real carrier or a real message channel
- A limit for each carrier account, and the immediate retries of RT-1.
- A message goes out before its audit entry is stored (ADR-023 §5).
- Answers of an AI provider would be awaited while orders are locked. Today none is connected.

### 7.6 Documents that are out of date
- ADR-016, as in §7.2. *(Corrected after the answer to question 6, §10.)*
- `TEST_STRATEGY.md`: sixty rows of Phase 11 still say "GitHub CI not yet run", although their PRs were merged with green CI. Three row ids (RUN-00, RUN-07, RUN-10) stand twice.
- `AI_AGENT_BLUEPRINT.md` still says "four jobs"; CI has five.

### 7.7 Carried over from Phase 11
- **Done on 2027-01-01 (PR #174): both base images are on Debian 13,** because the Debian 12 image gets no updates any more. With that the exception in `.trivyignore` is gone. It would have ended on 2027-01-21, and the scan of the images would have failed on CI from then on.
- **R-13 is off.** ONE-06 on staging comes first (D1), then the founder decides.
- **AWS:** nothing is applied. When an agent last looked, on 2026-12-25, AWS was still verifying the account.
- The founder's list in [FOUNDER_DECISIONS_NON_CODE.md](../FOUNDER_DECISIONS_NON_CODE.md): hosting, counsel, penetration test, review of `0040`, first carrier and sandbox, sample bank statements.

The smaller follow-ups stand in the Task Record of each step.

---

## 8. Acceptance checklist

One line is enough, for example "1, 2, 3 đồng ý; 4 đồng ý hết, trừ câu 7 trong bảng của 11.I". None of these answers allows a deployment, touches AWS or a persistent database, switches on a schedule, or turns on R-13.

**To accept the phase.** A yes to 1, 2 and 3, and an answer to 4, whichever it is, accepts Phase 12.
1. **Accept what is built and merged,** apart from PR #154, which is question 2 (§2; migrations 0056 to 0068), with the limits of §6 and the differences of §2.7 (yes / no). *Recommended: yes.*
2. **Accept PR #154 as built** (11.H.3 and 11.H.4, migration 0069; merged on 2027-01-01), with point 5 of §2.7 (yes / no). *Recommended: yes.* No schedule is switched on. The new queues and the 14 database connections of the worker (today 10) apply from the first deployment on. A no does not take the code out of `main` by itself: say what should be different, and that becomes a step of its own.
3. **The eight open rows of the gate** (LCK-13 to LCK-19 and the last part of CV-08) move to step I2 of 11.I, which builds what they test (yes / no). *Recommended: yes.*
4. **The design of 11.I:** the ten questions of its §1 and the four text changes C-1 to C-4, all as recommended there (yes, or the numbers with another answer). *Recommended: yes.* It allows no code; each step gets its own plan. **Please read that table first. Above all, a yes means:**
   - the file for the carrier and the shop's own summary both keep name, phone and street for years (question 2);
   - the owner of the shop, accounting and audit can still read an erased buyer in old versions and files; everybody else sees a marker (question 3);
   - an order that nobody asks about keeps its data without an end, until counsel names a period (question 4);
   - six months after the last thing that happened to an order, the buyer's data in it goes, even if the shop still owes the buyer money. It stays longer only if a person confirms that, each time for at most six months. This goes further than decisions 2 and 3 of the founder's second round (question 7);
   - backups are kept for 30 days instead of 35 (question 8);
   - no real buyer before I1 and I2 are built, and no shop that sends parcels without tracking before I3 (question 9);
   - until there is a real SMS or Zalo channel, staff check who is asking. They can be deceived, and an erasure cannot be undone (question 10);
   - ADR-016 changes in four places (C-1 to C-4).

   Counsel still has to answer the seven points of its §11.

**Can wait**

5. **One order for the locks of comments, orders and stock** (LO-3, §7.2) (yes / no). *Recommended: yes.* It needs a plan of its own before any code.
6. **Correct ADR-016** where it is out of date (§7.2), text only (yes / no). *Recommended: yes.* The founder sees the text before it is merged.
7. **The next phase:** the agent writes a plan as a proposal (yes / no). *Recommended: yes,* with the first steps of 11.I (I1, I2), LO-3 and the list of §7.3. Reading comments better and the screens for payments, livestreams and goods were offered on 2026-12-31 and not chosen then; the plan would ask again.

The open items of §7 are carried forward unchanged, unless an answer says otherwise.

---

## 9. What this report did not do
- It changed no code of LSC. It ran only the tests that read documents, and one test file of PR #154 that was repaired on the way.
- Of the 18 runs on `main` it read the logs of three (#613, #624 and #690). For the others it says only whether they were green.
- The summaries of the steps come from the Task Records and `HANDOFF.md`. They were compared with the merges, the migration files and `TEST_STRATEGY.md`, not with every line of code.

---

## 10. Founder acceptance 2027-01-01

On 2027-01-01 the founder was asked about the first four questions of §8, which are those for the acceptance, and answered: **"1, 2, 3, 4 đồng ý"** (yes to 1, 2, 3 and 4). The founder had these four in Vietnamese as well, with the ten questions of the 11.I design as a table. That text says that the English one counts if the two differ.

| Question | Answer | Effect |
|---|---|---|
| 1 | **Yes** | What is built and merged is accepted as built (§2, migrations 0056 to 0068), with the limits of §6 and the differences of §2.7 |
| 2 | **Yes** | PR #154 is accepted as built (11.H.3 and 11.H.4, migration 0069). With it: scheduling writes no audit entry of its own (D-11 of [STEP_11H3_PLAN.md](STEP_11H3_PLAN.md)). Every schedule stays off |
| 3 | **Yes** | LCK-13 to LCK-19 and the last part of CV-08 leave the gate of this phase and belong to step I2 of 11.I. What is left of the gate, 138 rows, is ✅ |
| 4 | **Yes, all as recommended** | The [design of 11.I](STEP_11I_DESIGN.md) is accepted: its ten answers and C-1 to C-4. ADR-016 has the four text changes as `11.I-C1` to `11.I-C4` (its §3.11). No code follows from it: each step gets its own plan |
| 5, 6, 7 | Not answered at that time | See below |

**Phase 12 is accepted:** 11.C to 11.H as built, 11.I as a design. The open items of §7 are carried forward unchanged, apart from §7.1, which is done.

**What the answer to question 4 already changed in other documents:** backups are kept for at most 30 days (`DEPLOYMENT_AND_OPERATIONS.md` §5). Before the first production deployment the same document (§10) now asks for the steps I1 and I2, and for I3 before the first shop that sends parcels without tracking. The terms of service that the design needs (its question 6) are on the founder's list ([FOUNDER_DECISIONS_NON_CODE.md](../FOUNDER_DECISIONS_NON_CODE.md), A6).

This acceptance allows no deployment, touches neither AWS nor a persistent database, switches on no schedule and does not turn on R-13. The founder decides about each of them separately.

### The questions 5 to 7, answered later the same day
The founder was asked in Vietnamese whether they agree to all three, and answered: **"Đồng ý cả ba"** (yes to all three).

| Question | Answer | Effect |
|---|---|---|
| 5 | **Yes** | LO-3 is accepted and stands in [ADR-023](../ARCHITECTURE_DECISION_RECORDS/ADR-023-audit-entries-last.md) §2. Its step gets a [plan](../phase-13/STEP_LO3_PLAN.md) first; no code before the founder approves it |
| 6 | **Yes** | ADR-016 is corrected where it was out of date, text only: its new §3.12 says what is built, and Part 19 of its appendix keeps the old words. The founder sees the text before it is merged |
| 7 | **Yes** | An agent writes a [plan for the next phase](../phase-13/PHASE_13_PLAN_PROPOSAL.md) as a proposal. Nothing of it starts before the founder approves it |

**After the report was written (2027-01-01):**
- PR #173 was merged as `830c119` and brought PR #154 with it. Run #704 on `main` is green in all five jobs: 2,382 API tests, 286 of the database package and 198 web tests passed, none failed.
- PR #175 repairs the helper of the tests that made run #698 red (§5.2).
- **Staging runs on AWS** since the evening of 2027-01-01, and the restore drill ONE-06 ran there ([Task Record](../tasks/2027-01-01-staging-first-run.md)). So the lines of §5.5 and §7.7 about staging and AWS describe the time before. R-13 is still off.
