# What is missing before File B can be switched on (13.F): step plan

**Status: APPROVED on 2027-01-02 by the coordinating session (technical approval), with the answers and additions in §8. Where §8 says something else than the text below, §8 holds.** The step is part 13.F of the [plan of Phase 13](PHASE_13_PLAN_PROPOSAL.md), which the founder approved the same day. This plan says how it is built. §3 has the questions that it cannot answer alone.

**In short.** Three things can go wrong today and nobody would be able to help: an order whose sending has an unknown result and whose carrier account is gone stays locked for good; a warning about the COD cannot be closed, and a second change back to an old value is not reported; rows of a File B can wait behind a blocked import without anybody being told. The step closes these three, and writes the tests of File B that are missing. File B itself stays switched off. So does every schedule.

---

## 1. How it is today

| Case | What the code does | What was decided |
|---|---|---|
| A row is UNKNOWN and its account is disabled, or has no adapter | `lookupDue` puts the lookup off by an hour, every time. No person can end an UNKNOWN row (X-6), so the order stays locked | After 24 hours the row goes to a person (N-3, NR-2) |
| The lookup of a row throws inside LSC, each time. Example: the carrier answers with a waybill that another row already has | `RunDueLookups` catches it, writes nothing down, and puts the row off by an hour. The same dead end | The same |
| The COD of a sent order changes | An exception on the parcel, or on the carrier row while there is no parcel. Once per set of values, **closed ones included** | It comes back when the values differ from those at the closing (OD-4) |
| Closing it | On a parcel: a short text. On a carrier row: impossible | Reason **and stored evidence**, by a person with the right (OD-4) |
| The event that should have led to the check was lost | Nothing | A regular sweep (N-2) |
| A payment of a sent order needs review, and the COD is the same | Nothing | An event is recorded for a separate look; it is no clearance to go on delivering (N-2) |
| File B rows wait because the shop has an effective authorization (O-40) | The import answers 403. Nobody is told that rows wait | One warning for each shop, to owners and managers (MT-1, OD-8) |

---

## 2. What will be built

Two pull requests, as proposed: `phase-13/file-b-gaps` with everything in 2.1 to 2.4 and its tests, then `phase-13/file-b-tests` with tests only. The second one starts from the first.

### 2.1 An UNKNOWN row that nobody can look up
1. **An impossible lookup leaves a mark.** When the account or the adapter cannot be used, the row is put off by an hour as today, and its last error becomes `LOOKUP_NOT_POSSIBLE`. It does not count as a lookup.
2. **The rule.** The row goes to MANUAL_RECONCILIATION when 24 hours have passed since the first uncertain result **and** this is at least the second attempt since the last sending that could not decide: either it was looked up before, or it carries the mark of 1. This is OD-1 for a lookup that cannot be made: after a long interruption the row still gets one more slot, so an account that was off for a moment has an hour to come back.
3. It ends through `finish`, as every other such row: with a reconciliation request, an audit entry, and error `LOOKUP_THRESHOLD_NO_ACCOUNT`.
4. **A lookup that throws** gets the same rule with its own mark `LOOKUP_ERROR` and its own error `LOOKUP_THRESHOLD_ERROR`. It is written in a new transaction that checks again that the row is UNKNOWN and still claimed by this run. If the database itself is down, the mark cannot be written either, so an outage moves no row. The error is logged; today it disappears.
5. **Never:** it is not sent again, it does not count as absent, the order stays locked until a person decides, and E-1 to E-5 apply to that decision as before.
6. **The account works again just before the move:** the next lookup is made as usual, and `record` overwrites the mark. **Just after it:** nothing looks the row up by itself any more. A person finds the parcel and records it.

No migration.

### 2.2 An exception about the COD can be closed, and comes back
**Where it lives: as today.** On the carrier row while there is no parcel, on the parcel afterwards (founder plan of 11.B.11). What is new: the check looks at both places of one parcel together, so an exception that is open on the row is not opened again on the parcel, and a closing on the row still counts after the parcel exists.

1. **One open at a time** for each parcel. If the values change while it is open, the values shown are brought up to date, with an audit entry. If the COD becomes right again by itself, the exception stays open: only a person closes it.
2. **Closing** is a new action for the kinds about money: `POST_SUBMISSION_FINANCIAL_CHANGE`, `CARRIER_COD_MISMATCH` and `COD_REMITTANCE_DIFFERENCE`. It needs a reason (no contact data) and a file (PNG, JPEG or PDF, up to 2 MB), kept and read as the files of the carrier decisions are. Under the lock of the order it computes the live COD with `OrderFinancialCalculator` and stores it with `cod_sent`, `cod_accepted`, person and time. The person sends along the live COD that they saw. If it is another one now: `409 COD_CHANGED`, and nothing is closed.
3. **When it comes back.** `S` is the COD sent, `A` the accepted one, `L` the live one. There is a *problem* when `L` differs from `A`, or from `S` while `A` is not known; on a carrier row also when `L` differs from `S` (ONE-25).

   | The latest closing of this parcel | The check opens an exception when |
   |---|---|
   | none | there is a problem |
   | has the same `L`, `S`, `A` as now | never |
   | has other values | there is a problem, **or** `L` is another one than at the closing |

   Only the **latest** closing counts. So A, B, A with a closing at each gives three exceptions. The last half-sentence of the table is question F-1.
4. **The sweep.** A new topic `shipping.cod_sweep` runs the check for every order of a shop that a carrier has. It is inserted by the command `job-schedules`, once a day at 01:00 in Vietnam, in the queue `retention`. **No timer is installed and it is switched off,** as the other four. Orders whose parcels have all ended more than 30 days ago are left out, otherwise each run would recompute every order that was ever sent.
5. **The check also runs after every success** of a carrier row, not only after a late one (ONE-60: "a status change of a result row"). It takes the lock of the order `FOR SHARE`, so that a closing and a check cannot use two different states.
6. **Payment review with an unchanged COD** (ONE-63): a small record of its own, `payment_review_notes`, one open for each order. The check opens it when the COD is right and the payment state is PAYMENT_REVIEW_REQUIRED or REFUND_PENDING, and ends it when that is over. It is audited, shown on the same page and says there: "this is no clearance to go on delivering". It is not an exception, nobody closes it, and it holds nothing back (question F-3).
7. **The other kinds** of exceptions on parcels are about the way of the parcel, not about money. They keep the short text and their present rule (question F-4).
8. **Page** `/app/cod-exceptions`: the open ones with order, waybill, the three amounts and since when; the form to close one; the closed ones with their reason and file; the payment reviews of 6. Linked from the parcels page and the overview, whose number then counts those on carrier rows too.
9. **Room for 13.G:** the comparison is one pure function that takes the values by name. The number that staff wrote down on the portal becomes one more value there. Nothing of it is built now.

**Migration 0070:** the values and the file at the closing on both tables; one open exception for each parcel and kind (a partial unique index) in place of "once per set of values"; a trigger that keeps a closed exception unchanged and refuses to close one about money without the file and the values; `payment_review_notes` with its policy and grants; the new topic in the check of `job_schedules`. It stops with a clear message if a parcel already has two open ones of the same kind. Closed ones from before keep their state without a file.

### 2.3 The warning about File B rows that wait
1. **A warning opens** when an import is refused because of O-40, or an authorization with `shipments.dispatch` is granted, **and** at least one `MANUAL_SUBMITTING` row exists. At most one is open for each shop. Without a waiting row there is none, so nothing changes while File B is off.
2. **It shows** the number of waiting rows, their versions, the oldest start of a File B, the reason, when the blocking authorization ends, and how to lift the block (revoke it or wait, with a link to the page). These are read when somebody opens it, not stored. No customer data.
3. **It is told** to active members with the role `shop_owner` or `shop_manager`: a notification when it opens, and the warning on the overview and on the page of the batch. An operator gets neither; the route refuses them.
4. **It ends** when no such row is left or no authorization is effective. A revocation, an import and a decision about the last row end it in their own transaction. In the second case a notification says that the import is possible again. An authorization can also simply expire, and no code runs at that moment: the page then says at once that the import is possible, and the record is ended by the next of these events or by the sweep of 2.2.

**Migration 0071:** `import_block_warnings` (one open for each shop) and the two kinds of notification.

### 2.4 Nothing else changes
R-13 stays off. No row is cancelled, failed or sent again by any of this. `cod_sent` and `cod_accepted` are never written. No new setting.

### 2.5 The tests that are missing (second pull request)
- **Not written yet:** ONE-31, 40, 41, 43, 44, 47, 53, 55, 59, 70, 71, TRN-01, TRN-03, TRN-04, OPR-01, OPR-02, OPR-03, OPR-05, and the four cases of OPR-15. ONE-60 to 63 and ONE-72 come with the first pull request.
- **Covered in part:** ONE-33, 35, 36, 37, 39, 45, 46, 48, 51, 52, 54, 57, 67, 68, 73, 74.
- **Parts that cannot happen with the code of today get a sentence with the reason in their row, not a test:** ONE-37 (two carrier roles on one person: the index of 0042 refuses it), ONE-54 and ONE-57 (no adapter names an error that may be sent again at once), ONE-73 (a version that is being submitted cannot become STALE; the 0028 transitions refuse it). Each of these refusals is shown by a test where none exists yet.
- TRN-03 needs a database at the state before 11.B. It is run with the migration tests: the effective permissions of every role before 0041 and after 0055 are compared.

---

## 3. Questions

| | Question | Options | Recommended |
|---|---|---|---|
| **F-1** | The COD changes from 300 to 200 and a person closes the exception. Then it goes back to 300, which is what was sent | (a) open again; (b) no, because live and sent agree | **(a).** At the closing the person may have had the COD changed to 200 on the portal. Then the carrier collects 200 and the shop loses 100, and no number in LSC shows it until 13.G. The cost is one exception too many when nothing was changed on the portal |
| **F-2** | Who may close an exception about the COD? ADR-016 §2 leaves it open | (a) `shipments.dispatch`, as for exceptions on parcels today (owner, manager, and an operator to whom it is delegated); (b) the same without operators; (c) a role of its own with step-up | **(a).** It changes nobody's rights, and the file, the values and the audit entry make every closing checkable. (c) would add a fifth role for an action that moves no money |
| **F-3** | Where is a payment review after the sending recorded, and who looks? ADR-016 §3.2 leaves it open | (a) a record that opens and ends with the review, shown to everybody who sees parcels; (b) only an audit entry; (c) an exception that a person must close | **(a).** The payment itself already has its own review, so a second decision (c) would be work without content. (b) nobody sees. Whether the delivery is held back stays open and is said so |
| **F-4** | Do all exceptions on parcels need a file now? | (a) only the three about money; (b) all | **(a).** OD-4 was asked and answered for the COD. "Unknown carrier status" is usually closed after a look at the carrier's page |
| **F-5** | How often does the sweep run? Not decided in the ADR | (a) daily; (b) hourly | **(a).** It makes up for lost events, which are rare and already listed as dead. Hourly would recompute every order in delivery 24 times a day |

**The text of ADR-022 that has to change** (WO-4, shown to the founder before the merge):

| Place | Old | New |
|---|---|---|
| Table, second row | `tracking.poll`, `followup.tick`, `privacy.retention`, `audit.anchor` | the same, and `shipping.cod_sweep` (since 13.F) |
| Intervals | "… anchoring hourly, retention daily and off-peak." | "… anchoring hourly, retention daily and off-peak, the check of the COD daily and off-peak (since 13.F)." |
| Off by default | "The other four have one timer each on the D2 host." | "The other five have one timer each on the D2 host." |
| Growth | "The four schedules of the D2 host add 169 rows per shop per day (48 + 96 + 24 + 1)" | "The five schedules of the D2 host add 170 rows per shop per day (48 + 96 + 24 + 1 + 1)" |

The founder's recorded answer 3 ("the D2 host for the other four") keeps its words.

---

## 4. Tests

Tests first. The ones marked * must fail on the code of today; that run is part of the record.

| ID | Expectation |
|---|---|
| ONE-75* | An UNKNOWN row with a disabled account stays UNKNOWN before the 24 hours and at the first impossible slot after an interruption. It becomes MANUAL_RECONCILIATION at the next one, with one request and one audit entry. No call to the carrier, no sending, the order stays locked. If the account works again before, the lookup decides. One made lookup before the account went away counts |
| ONE-76* | A lookup that throws (a waybill that another row has) moves the row in the same way after the second time past the 24 hours. An error of a run whose claim has passed to another run changes nothing. Other rows of the run are handled |
| ONE-60* | The check after a payment, a policy and a success; with and without a parcel; an exception opened on the row is the same one after the parcel exists |
| ONE-61* | An event that was lost: the sweep opens the missing exception, once. The schedule exists, and nothing inserts the topic by itself. An order that ended long ago is left out, one that ended yesterday is not |
| ONE-62* | One open at a time, values brought up to date. Closing: without a file, without a reason, with contact data, by a member without the right, with another shop's id, twice, and with an old live COD is refused. Coming back: the table of 2.2 point 3, A, B, A with a closing at each; the same values skip, also in the sweep. The database refuses a change of a closed one, and a closing without a file |
| ONE-77* | A closing and a payment, and a closing and a check, at the same moment in both orders: no exception is lost and none is opened for values that were just closed |
| ONE-63* | Payment review with the same COD: no exception, one record, ended with the review. An order with a changed COD gets the exception |
| ONE-72* | Opens by a refused import and by a grant, one for each shop, none without a waiting row. Content without customer data. Owner and manager see it; staff and an operator do not. Ends by revocation, by the last row, and after expiry |
| Pure rules | The comparison of 2.2 point 3 as a table of cases, without a database |

Also: the full suite, the RLS and function-privilege lists, `migration-0070` and `migration-0071` with data from before, and the page in the web tests.

---

## 5. Risks

1. **An account that is off for more than a day** now brings its UNKNOWN rows to people, all at once. That is the decision of N-3. They are not lost: the list of requests shows them.
2. **Two rules for one exception** (on the row, on the parcel) are where a mistake would hide. One function decides for both, and ONE-60 and ONE-62 run on both.
3. **The lock `FOR SHARE` in the check** lets a payment wait for the time of one calculation. The check holds no other lock before it, so it adds no new order of locks.
4. **More work after each success:** one calculation for each parcel that was sent. LOAD-01 does not measure it, because the check runs in the worker after the sending.
5. **Several behaviours in one pull request.** They touch the same files. Each has its own commit, so that the review can go one by one.

---

## 6. Order of work, and what changes in the documents

1. 2.1 with ONE-75 and ONE-76.
2. The pure rule, then migration 0070, the check, the closing, the sweep, the page.
3. Migration 0071 and the warning.
4. Documents, review by a second agent, first pull request.
5. The tests of 2.5, one commit for each group, second pull request. If one of them finds a fault, the coordinating session hears it before the code changes.

Documents: `ORDER_APPROVAL_WORKFLOW.md`, `DATABASE_DESIGN.md`, `API_SPECIFICATION.md`, `AUTOMATION_WORKFLOWS.md`, `EVENT_CATALOG.md`, `INTEGRATION_SPECIFICATION.md`, `DEPLOYMENT_AND_OPERATIONS.md` (the topic, not a timer), `TEST_STRATEGY.md`, two Task Records. ADR-016 (§3.2, §3.3, §3.7, §3.12, §9) and ADR-022 (§3 above) in commits of their own, with old and new wording listed for the founder.

---

## 7. What an approval means

It allows this step on branches, with the migrations 0070 and 0071 on disposable databases. It allows no merge, no change of a real database, no schedule, and it does not switch R-13 on.

---

## 8. The answers of the coordinating session (2027-01-02)

| | Answer |
|---|---|
| F-1 | (a), open again. OD-4 says it in these words: "differs from the values at closing" |
| F-2 | (a), `shipments.dispatch`. The founder is told of it together with the text of the ADRs |
| F-3 | (a) in substance, **without the table** `payment_review_notes`: the state already stands in `order_payment_summaries`, and a record that code opens and ends would be wrong after a lost event. The page reads the list at that moment: orders with a live parcel that is not secondary, or a live carrier row, whose payment state is PAYMENT_REVIEW_REQUIRED or REFUND_PENDING. "The event is recorded" (N-2) is one audit entry, written by the check when an order or payment event led to it and the COD is right. Not from the sweep and not after a new policy |
| F-4 | (a), only the three kinds about money |
| F-5 | (a), daily, built and switched off. Switching it on is a question of its own for the founder |

**Added:**
1. DEPLOYMENT_AND_OPERATIONS §3 says how to find out before migration 0070 whether it will stop, and what to do then.
2. The screens that show the last error of a row get words for the four new codes of 2.1.
3. ONE-61 also covers a sweep in which one order fails, and two sweeps of one shop at the same moment.
4. After `409 COD_CHANGED` the page shows the new amount and keeps the reason that was typed.
5. The text of ADR-016 and ADR-022 stays in commits of its own, with a table of old and new wording in the pull request.

**Found while building:** an exception on a carrier row can have several open copies, one for each set of values, and nobody can close one today. So the migration does not stop for these: it keeps the newest open and marks the older copies MERGED. It stops only for parcels, where a person can close the older one first.
