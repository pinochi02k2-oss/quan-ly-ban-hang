# Phase 13 — Ready for the first shop: plan proposal

**Status: APPROVED by the founder on 2027-01-01 ("Đồng ý cả 14 câu"): Q1 to Q13 as proposed, and P-1 of [STEP_LO3_PLAN](STEP_LO3_PLAN.md).** Written the same day; the founder had asked for it with question 7 of the [report of Phase 12](../phase-12/PHASE_12_REPORT.md) §8. §6 says what the approval allows and what not. Every step gets a detailed plan of its own before its code, one pull request (or several), a Task Record, a review by a second agent and green CI, as in Phase 12. The coordinating session approves these technical plans (founder, 2026-12-21).

**Pending founder edit:** Q9 extends the standing G-SCHEMA grant to the migrations from `0070` on: on disposable databases, and on the staging database once their pull request is merged. Recording that in ADR-021 is the founder's own edit and has not been made. Until then the answer stands as recorded here.

**Why this phase exists.** Phase 12 ended with two kinds of gaps. Some things have to be there before LSC holds the data of a real buyer: an erasure that does what the accepted design says, and comments that are read correctly. And a shop cannot work without help yet: goods, livestreams, payments, refunds and customers have no screen at all, only the API. At the end of this phase a person can go through the whole day of a shop in the browser, on staging, with the simulated carrier.

**Staging runs since 2027-01-01.** Its first run showed two things that this plan takes up as part 13.I.

**What only the founder can bring,** besides this phase and next to it: where production runs (A1), the seven points for counsel ([STEP_11I_DESIGN](../phase-12/STEP_11I_DESIGN.md) §11), the first carrier with its sandbox, sample bank statements, a reviewer for migration `0040`. The list is [FOUNDER_DECISIONS_NON_CODE](../FOUNDER_DECISIONS_NON_CODE.md). Without them a real shop cannot start, even when this phase is done.

---

## 1. The parts

State of the code: `main` at `e237bdb`, 2027-01-01.

### 13.A — One order for the locks of comments, orders and stock (LO-3)
- **What:** ends three kinds of rare deadlock. The rules are accepted; the plan is written: [STEP_LO3_PLAN](STEP_LO3_PLAN.md), with one question of its own (P-1).
- **Today:** PostgreSQL ends one of two actions that meet in this way. Nothing is stored by halves, and the person has to press again.
- **Size:** small. No migration, no screen.
- **Tests:** LOR-12 to LOR-18.

### 13.B — Buyer data, step I1
- **What** ([STEP_11I_DESIGN](../phase-12/STEP_11I_DESIGN.md) §7 and §12): old versions and files show an erased buyer only to accounting, audit and the owner of the shop (new permission `exports.read_archived`), and each such reading is audited. The typed texts that stay on their record (payments, refunds, holds, resolutions) refuse a phone number, as other notes do. A test for bank lines.
- **Today:** whoever may read a version reads an erased buyer in it.
- **Size:** small to medium. One migration (the permission).
- **Tests:** new rows, as listed in §13 of the design.

### 13.C — Erasing a buyer, step I2
- **What** (the same design, §4 to §6): the request with its two clocks, the profile at once, the data of each order on its day and at the latest on its last day, the daily job `privacy.erasure_due` (built, switched off), the list of what a person has to tell each carrier, the answer to the buyer, and the screens for the shop.
- **Today:** a shop can erase a buyer too early, and is refused for good if a parcel has no tracking. Until this is built it has to wait with the whole erasure.
- **Size:** large, several pull requests and migrations. It removes data for good, so it has the strictest review of the phase.
- **Tests:** LCK-13 to LCK-19, the last part of CV-08, the new form of DSR-02, and the new rows of §13 of the design. First §3.8 of ADR-016 and the words of LCK-14, 18 and 19 are brought in line with the design: the rule of the last day is not in them yet. §3.8 is ADR text, so the founder sees it.

### 13.D — Reading comments better
- **What:** the mistakes that were found with the screen for waiting comments ([list](../phase-12/STEP_REVIEW_SCREEN_PLAN.md) §6):
  - too few pieces: "chốt 2 B7", "B7 2" and "B7 hai cái" give one;
  - an order that nobody meant: a question ("B7 còn không ạ?") gives one, and so does "không mua B7 nữa". "đổi ý" and "bớt" are not seen as a cancellation;
  - other goods: "A12 xanh XL" gives another size when there is no XL, "A12 cái đó" the red one, "m lấy B7" the size M;
  - needless work: "2 bộ" and "bơ" are read as "bỏ".
- **Rule for the change:** what is not clear goes to a person. LSC may order less by itself than today, never something that the words do not say.
- **Size:** medium. No migration.
- **Tests:** a list of real-looking comments with the right answer for each, run through the old and the new reading; every difference is looked at.
- It was offered on 2026-12-31 and not chosen then, so it is asked again (Q3).

### 13.E — The screens that a shop needs
- **What,** in this order, each a step of its own:
  1. goods and livestreams: products with variants, price and stock; a livestream with its live codes, its start and its end; typing comments in;
  2. payments and refunds: record, verify, reject, import a statement and go through its lines;
  3. customers: search, addresses, consent, data export, and the way to the erasure of 13.C.
- **Today:** the routes exist and are tested; the web has pages for orders, versions, comments that wait, change requests, holds, parcels, carrier reconciliation, members, notices, operations and audit.
- **Size:** large. Hardly any change of the API. No migration expected.
- **Tests:** web tests for each screen, and one end-to-end path on CI from a new product to a sent order.
- The first two were offered on 2026-12-31 and not chosen then, so they are asked again (Q4).

### 13.F — What is missing before File B can be switched on (R-13)
- **What** ([ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md) §3.12 and §9):
  - an UNKNOWN row whose carrier account or adapter cannot be used is put off by an hour for ever, and nobody can end it: it becomes a case for a person after the 24 hours, as the design says;
  - an exception about the COD can be closed with a reason and evidence, and comes back when a value changes again (ONE-60 to ONE-63);
  - the warning about File B rows that wait because the import is blocked (ONE-72);
  - the tests in the groups ONE, TRN and OPR of ADR-016 §9 that are not written (24 rows) or cover only a part (16 rows), and the four cases that OPR-15 leaves out. Most are about File B, the others about unknown results, lookups and the COD. ONE-60 to ONE-63 and ONE-72 above are among the 24, and so is ONE-69, which belongs to 13.G.
- **R-13 itself stays off.** Switching it on is decision D1 of the founder. The restore drill that it waited for ran on staging on 2027-01-01.
- **Size:** medium. One or two migrations.

### 13.G — The COD of a changed parcel
- **What:** staff write down the COD that the portal of the carrier shows, whenever they have changed it there. It stands beside the COD that was sent and the one that the carrier accepted, and replaces neither (NR-3). If it differs from the COD that the order needs now, an exception opens (OD-4, ONE-69). This much is decided.
- **Not decided:** with which COD LSC then compares the money that the carrier reports (Q13).
- **Today:** the number is kept only with a change request. When a payment alone has moved the COD, nobody can write it down. The statement of the carrier is always compared with the COD that was sent, so LSC reports a difference for a parcel that is right.
- **Size:** small to medium. One migration. **Money logic: tests first.**

### 13.H — Small things for daily running
- Comments typed in after the end of a livestream, and comments edited into an order after the end (Q5, Q6).
- Finished events are removed after a while, and the poll of parcels no longer asks the same 200 first. Both are needed before the schedules are switched on for more than a few shops.
- A parcel that moves after its order was cancelled stays on a list until somebody has dealt with it. Today nobody asks any more after 14 days without news.
- **Size:** small each. One or two migrations.
- **Tests:** new rows, named in the plan of each point.

### 13.I — What the first run of staging showed
- **Staging may use the simulators.** The software has one setting for two things, `NODE_ENV=production`: "run fast and strict" and "this is production, refuse everything simulated". Staging needs the first and not the second. Today no shop on staging can create a carrier account, so LSC can send no parcel there and follow none, and comments come in only when somebody types them in. ADR-010 already names a setting of its own for the second thing, `APP_ENV`. It will be built that way:
  - without the setting nothing changes: whatever runs with `NODE_ENV=production` refuses simulators;
  - only `APP_ENV=staging` allows them, and only if the label of the database says `staging` too. If the two do not agree, the program does not start;
  - everything simulated stays marked, as today.
- **The login limit counts people, not the whole site.** The web passes the address of the visitor on, and the API believes it only from the web. Today 50 logins in 15 minutes are all there is for everybody together, and a stranger can use them up. Needed before the first real shop.
- **Size:** small. No migration. Two settings, so two lines in the example environment file, which only the founder writes.
- **Tests first:** each wrong pair of setting and label refuses the start; production refuses as today (SIM-01, SIM-02); two visitors have two limits; a made-up address from outside changes nothing.
- The first point loosens a guard in one named environment, so it is asked (Q12).

### Not in this phase

| What | Why | When |
|---|---|---|
| A parcel without tracking: a person records what happened to it (step I3 of 11.I) | needed by a shop that sends with File B, which is switched off | before the first such shop |
| The list outside the database, and the command after a restore (I4) | needs a store that nobody can change, so the hosting (A1) | as soon as A1 is decided. Recommended before the first real buyer; the accepted design does not demand it then. Without it a restore brings erased buyers back, and somebody has to erase them again by hand (`DEPLOYMENT_AND_OPERATIONS.md` §9, point 7) |
| The other steps of 11.I (I5 to I8) | each waits for a decision (terms, channel, hosting, period) | as decided |
| Sending an order that was made outside a livestream | a product question; most shops of the target group sell in livestreams (Q8) | when a shop needs it |
| Returns with a kept deposit | there is no design | with the first return |
| A real carrier, real messages, a real AI, production | each needs the founder | |

---

## 2. Order of work

Three lines that touch different files can run side by side, each with one session that writes code:

| | Buyer data | What a shop works with | File B |
|---|---|---|---|
| 1 | **13.A** LO-3 (first, because 13.C changes the same flows) | **13.I** the two points of staging, then **13.E1** goods and livestreams | **13.F** the gaps before R-13 |
| 2 | **13.B** I1 | **13.D** reading comments | **13.G** the COD of a changed parcel |
| 3 | **13.C** I2 | **13.E2** payments and refunds | |
| 4 | **13.H** small things | **13.E3** customers, after 13.C | |

13.D comes after 13.A, because both change how comments are processed.

---

## 3. Questions for the founder

**Answered on 2027-01-01: yes to all of them, as proposed.**

| # | Question | Proposed answer |
|---|---|---|
| Q1 | The parts 13.A to 13.I as the scope of this phase | yes |
| Q2 | The order of §2 | yes |
| Q3 | 13.D, reading comments better | yes. Before the first real livestream: today LSC makes orders that nobody wanted |
| Q4 | 13.E, the screens | yes, all three, goods and livestreams first. Without them a shop needs somebody who works with the API |
| Q5 | May staff type in comments after the end of a livestream? Today LSC refuses it (`LIVESTREAM_ENDED`) | yes. Each of them goes to a person; none becomes an order by itself, as with late comments from the platform |
| Q6 | A comment came during the livestream and gave no order. After the end the buyer edits it into one. Should LSC order by itself, as today? | no, it goes to a person |
| Q7 | Should the clean-up by age also run for a shop that is suspended? (FQ-1 of 11.H.3) | yes. The period is a promise to the buyers, and it does not depend on the shop. This changes one sentence of ADR-022. Nothing suspends a shop yet |
| Q8 | Orders outside a livestream stay out of this phase | yes |
| Q9 | Migrations from `0070` on: on disposable databases as before, and on the staging database once their pull request is merged. Never on `lsc_dev`, never on a real database | yes. Writing it into ADR-021 is the founder's own edit, as with Q3 of Phase 12 |
| Q10 | After a merged step an agent puts the new version on staging by itself: build, migrate, start. Within the limit of 150 USD a month, and only with made-up data | yes |
| Q11 | The gate of §5 | yes |
| Q12 | May staging use the simulated carrier, comments, messages and AI (13.I)? | yes, until a sandbox exists, with the two conditions of 13.I. Without it LSC can send no parcel on staging, and point 2 of the gate cannot be done. Production refuses them as before. This changes the table of environments in `DEPLOYMENT_AND_OPERATIONS.md` §1, which names only sandboxes for staging |
| Q13 | Staff have changed the COD of a parcel on the portal (13.G). With which COD does LSC compare the money that the carrier reports for it? | with the number that staff wrote down last; without one, with the COD that was sent, as today. The result shows both numbers |

**P-1** of [STEP_LO3_PLAN](STEP_LO3_PLAN.md) §3 (lock only the products that the comments name) belongs to the plan of 13.A and was asked with it. Proposed: yes. **Answered on 2027-01-01: yes.**

---

## 4. Risks and assumptions

- **R1. 13.C removes data for good.** A mistake cannot be undone. So it has its own plan, two reviews, a job that is switched off, and a run on a copy of the staging database before its merge.
- **R2. 13.D changes what LSC orders by itself.** So every difference between the old and the new reading is looked at, and in doubt a person decides.
- **R3. Counsel may see something differently** than the ten answers on which 13.B and 13.C are built. The periods are settings, not code. A new answer about what has to go would mean work.
- **R4. CI gets long.** The job `verify` takes up to 16 of its 25 minutes today, and this phase adds tests. Splitting it changes the CI file, which is a separate decision of the founder (G-CI). It comes with numbers when it is needed.
- **R5. Staging is a database that stays.** A migration that fails there has to be repaired, not thrown away. So a backup is made before each one. The changes are still made on disposable databases first.
- **R6. Many new screens.** An agent cannot add new files in folders whose name has brackets, so new pages take their id as a parameter, as since December.
- **Assumptions:** R-13 stays off; carriers, messages and AI are simulated; no schedule is switched on without a yes for its topic; no production.

---

## 5. When the phase is done (gate)

1. Every test row of the parts is ✅, or ✅ with limits that are written down: LOR-12 to LOR-18, the rows of I1 and I2, those of 13.F and 13.G, and the new rows that the plans of 13.D, 13.E, 13.H and 13.I name.
2. **One walk through the day of a shop, on staging, in the browser only,** done by the founder or somebody they choose: a product, a livestream, comments, a question that gives no order, an order, a payment, the approval, the files, a parcel of the simulator, a refund, and a buyer who asks to be erased.
3. All earlier tests still pass on CI.
4. The rules of this repository hold for everything new: tenancy, audit, money, one use case for each action, documents in the same change.
5. A report like the one of Phase 12, for the founder's acceptance.

---

## 6. What an approval means

- **It would:** fix the parts, their order and the answers of §3, and let the agents write the detailed plans and build step by step on branches, with tests on disposable databases. With Q9 and Q10 also put merged steps on staging.
- **It would not:** allow a merge (asked for each, as today), a change of ADR text (shown to the founder first), R-13, a schedule, a real account, real data or production.
