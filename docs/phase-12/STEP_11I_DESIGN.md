# Phase 12 — 11.I: how long buyer data stays, and how it goes (design)

**Status: ACCEPTED by the founder on 2027-01-01** ("1, 2, 3, 4 đồng ý"; question 4 of the [Phase 12 report](PHASE_12_REPORT.md) §8 and §10): the ten answers of §1 and the four text changes C-1 to C-4, all as recommended. **It is still a design only:** no code, no migration, nothing switched on. Each step of §12 gets its own plan before any code. The points of law in §11 stay open; none is assumed.

Third draft of 2026-12-24, reviewed three times (§16). After the acceptance only the wording about the decision changed (this line, §1, §12, §13). §2 to §4 describe the code of 2026-12-24. They speak of 11.E as not built yet; it was built afterwards.

**Basis:**
- ADR-016 §3.8 (R-03, O-05, O-16) and D2.8;
- the founder's legal answers of 2026-12-04: [first round](../phase-11/COUNSEL_ANSWERS_T10_O26.md), [rounds 2 and 3](../phase-11/COUNSEL_DECISIONS_T10_O26_ROUND2.md). The engineering side did not check any law quoted there;
- the erasure as it is built (`SECURITY_AND_PRIVACY.md` §5; migrations 0037, 0057, 0060), read and tried at `b884491` (§2);
- the plans of 11.D and 11.E.

**In short.** Today an erasure is all or nothing. One open order stops it completely, and once the last parcel has arrived nothing stops it any more, even if the COD is not settled and the claim period has only begun. After 11.I the profile of the buyer goes as soon as the shop has said yes. Each order follows on its own day, when it is settled and the claim period is over. The shop and the buyer are told what stays, why, and until when.

---

## 1. What the founder decided

The table stands as it was put to the founder. **The column "Recommended, and its price" is the decision** (2027-01-01). The last column says what would have happened without an answer; it no longer applies.

| # | Question | Recommended, and its price | Without an answer |
|---|---|---|---|
| 1 | **From which day does the time count?** The rule of 2026-12-04 counts from "delivered" and "reconciled". LSC stores neither day, and some kinds of orders never reach one of them. Round 3 asked to report this and not to guess | The table in §4.2 | The part about orders cannot be built |
| 2 | **Which file keeps the buyer's columns?** Rounds 2 and 3 call the file for the carrier "File A". In LSC it is **File B**. File A is the shop's own order summary, and it holds name, phone and street too | File B keeps them, as decided. File A keeps them as well, because the people who approve check the address in it. The accounting file without them is a third file; there is none today. *Price:* File A keeps names in the archive for years, as File B does | The wrong file would lose its columns |
| 3 | **Who still reads an erased buyer in old versions and files?** Today everybody who may open a batch, the warehouse included, with the full phone number (tried, §2) | Accounting and audit, as decided (round 2, decision 5), **and the owner of the shop. The owner is an addition to that decision:** in a small shop the owner does the accounting, and can take that role at any time. Everybody else sees a marker. *Price:* staff who handle an old complaint have to ask one of these three | An "erased" buyer stays readable for the whole shop |
| 4 | **Orders that nobody asks about.** Round 1 says that name, phone and street are kept only for the delivery and the claim period. Round 2 erases only on request. Which one holds? | Build it as a period that each shop can set, switched off at first. Counsel names the period. *Price:* until then these orders keep the data without an end | The same as recommended |
| 5 | **What else does an erasure cover?** (FQ-2 of 2026-12-22) | The note and the cancel reason of an order go together with its address. Payments, approvals, holds, bank lines and evidence files stay as records. *Price:* a name in a picture of the carrier's page, or in a typed reason, stays | Free text about the buyer stays on the order |
| 6 | **The 48 hours.** LSC may erase for a shop that does not answer only if the shop has accepted terms that say so. The founder writes these terms | No erasure without the shop's yes until the shop has accepted them. *Price:* if a shop stays silent, the 72 hours are missed. LSC can only remind it | The same as recommended |
| 7 | **The last day.** Decisions 2 and 3 of round 2 wait for "reconciled" and for the end of a dispute, and name no last day. Some orders never get there: the shop never imports the COD statement, keeps a deposit, sent the parcel without tracking, or never sends and never cancels the order | Six months after the last thing that happened to the order, its data goes all the same (§4.5). A dispute, an open hold, an open change request or money that the shop still owes the buyer stops this only if a person confirms it, each time for at most six months. **This goes further than decisions 2 and 3,** and than question 3 of the 11.E plan. *Price:* if nobody confirms, the shop loses the name and phone of a buyer whom it may still owe money, or of a parcel whose end it never learned. Whatever is left has to be settled with the waybill and the order number alone | The data of these orders stays for ever |
| 8 | **Backups.** Round 1 allows 15 to 30 days for data in backups. The plan for production keeps daily snapshots for 35 | At most 30 days. *Price:* LSC can go back 30 days instead of 35 | The answer to the buyer would promise something that is not kept |
| 9 | **Until this is built,** a shop can erase a buyer only as a whole. Done early, the address is gone while a claim is still possible (against decision 3). Done late, the profile stays longer than 72 hours (against round 1, and against O-16: never refuse as a whole) | Build I1 and I2 (§12) before the first real buyer, and I3 before the first shop that sends parcels without tracking. *Price:* the first real shop waits for them. Until then the runbook tells shops to do it late, and to tell the buyer the day within the 72 hours | The first real requests are handled by hand, and each time one of the two rules is broken |
| 10 | **What people do until there is a channel.** Round 1 (§8) and decisions 6 to 8 want two things that LSC cannot do yet: the buyer proves who they are with a code by SMS or Zalo before the 72 hours start, and a program passes the request on to the carriers. LSC has no real SMS, Zalo or e-mail channel, and no carrier interface for this is known | Staff check who is asking and record how (§5). A person tells the carriers, from a list (§9). The code comes with I6, the program when a carrier offers an interface. *Price:* staff can be deceived, and an erasure cannot be undone. The 72 hours start when staff are sure, so the shop itself has a hand in when they start | No request can be taken before a channel exists |

The Phase 12 plan (Q8) named three points of counsel for this step. The carrier file and the claim period were answered in round 3; question 2 only puts the name of the file right. The terms of service are question 6.

**Text changes of ADR-016**, accepted with the answers. They stand in [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md) §3.8 under the names `11.I-C1` to `11.I-C4`, because the ADR already had other points called C-1 to C-4:

| # | Where | New text, in short | Why |
|---|---|---|---|
| C-1 | §3.8, O-16 | **All** addresses of the buyer go at once, not only those "not used by an open order" | The order has its own copy of the address. Since 0060 the database refuses any later change of an erased buyer's address, so one that was kept could never be erased |
| C-2 | §3.8, O-05 | `CARRIER_LOCKED` ends when nothing of the order can be at the carrier any more (§4.1). From then on the reason is `RETENTION_REQUIRED`, and that ends as §4 of this document says | For the ADR an order is carrier-locked as long as it has a live row at the carrier. That row stays for ever, also after the delivery. The end of the retention is left to 11.I |
| C-3 | §3.8, O-16 | The kept copy of an open order includes the delivery note | The carrier prints it on the parcel |
| C-4 | D2.8 | In an order the three fields are **emptied**, not replaced by a marker | Decision 4 of round 2. "Erasure pseudonymises" stays right for the profile, whose name column cannot be empty |

---

## 2. What is true today

Tried on 2026-12-24 on a disposable database, with today's code, unless "read" is written.

| Fact | Consequence |
|---|---|
| One order that was never sent and never cancelled refuses the whole request (`OPEN_ORDERS`) | O-16 says: never as a whole |
| Right after `DELIVERED` the erasure runs, with the COD of the same parcel still outstanding. Also while the shop holds money of the buyer (tried for 11.E) | This is earlier than decisions 2 and 3 of round 2 allow |
| An order without money can be cancelled while its parcel is at the carrier, or while nobody knows yet whether the carrier has made one. The erasure runs in both cases. In the first one the carrier then picked the parcel up | The parcel travels with a name that is gone from the order. The lock of 11.E ends such cancellations; the erasure needs its own rule (§4.1) |
| `orders.version` stays the same | R-03 wants it raised |
| An erasure tells the export versions nothing. If a version waits for approval and also lists a delivered order of this buyer, it can afterwards be neither approved nor rejected (`STALE_VERSION`), and no new one appears. That stops the other orders of the livestream | §6. Repaired on the same day (`fix/privacy-gaps`, DSR-19): the erasure reports each of its orders as changed |
| After the erasure `GET /export-versions/:id` still answers name, phone and street in full, and both files can be downloaded, with the role `order_staff` | Question 3 |
| A COD statement line for a parcel with COD 0 is refused if it carries a fee (`FEE_ABOVE_COLLECTED`), and matched if it carries none | "Reconciled" does not exist for most fully paid orders (§4.2) |
| A typed reason with a phone number is accepted and copied into the audit log, which can never be changed: cancelling an order, rejecting an order or a whole version (tried); rejecting a payment, rejecting a bank match, asking for a reconciliation (read). Reasons about staff, contracts and settings are not checked either: role changes, authorizations for the operating centre, policy proposals (read) | Against the rule that the audit log holds no personal data. Repaired on the same day for all of these (`fix/privacy-gaps`, SR-07): refused with `CONTACT_DATA_IN_NOTE`, as some other notes were before |
| Bank lines cannot be opened by `order_staff` (403). Only owner, admin, accountant and the platform's finance reviewer may (read) | Decision 5 for bank lines is met. A test has to hold it |
| A parcel without tracking (sent with File B or by hand) never gets a state, and LSC has no state for a lost parcel (read) | The buyer cannot be erased as long as such an order is not cancelled |
| Files are stored as they are, not sealed (`stored_files.content`; read) | Whoever can read the database reads them |
| A restore to an older point brings an erased buyer back, and the record of the erasure is gone as well (follows from how a restore works; not tried) | §8. The runbook did not say so until today |

---

## 3. Where buyer data is, and what happens to it

| Place | Today, at an erasure | After 11.I | When |
|---|---|---|---|
| Profile: name, phone, note | marker or empty, final | the same | at once |
| Addresses | marker, archived, final | the same, all of them (C-1) | at once |
| Platform accounts | `erased:<id>`, final | the same | at once |
| Comments and their edits, author, parse result, webhook payloads, messages, risk reasons, notes of a review | markers, final (review notes: not final) | the same | at once |
| Words from a comment in an AI proposal (up to 60 characters) | stay. An accepted proposal is copied into the audit log | can be erased once; the audit log gets a hash instead of the words. To be done before a real AI provider is connected | at once |
| **Order: recipient, phone, street**, hash of the phone | sealed marker; hash empty | empty, final. Province and ward stay | §4 |
| Order: delivery note, cancel reason | stay | empty (question 5) | with the address |
| Change requests about an order (11.E, not built yet): sealed name, phone, street and note, before and after | — | empty. What was asked, decided and done stays | with the address |
| Stored answer of `POST /orders` (24 hours) | marker | the same, together with its order | with the address |
| Versions of an export (sealed), File A, File B | stay, readable as before | stay, readable for accounting and audit only (question 3) | with the address |
| Result files and COD statements of the carrier | stay. LSC reads waybill, reference and money from them; a column with names would be stored as it came | stay | — |
| Payments: note, references. Reasons of approvals, holds, exceptions, resolutions | stay | stay. A phone number or e-mail is refused when it is typed | — |
| Bank lines (can hold the payer's name) | stay | stay for 10 years, as decided | — |
| Evidence files (pictures, PDF) | stay | stay; the basis is open (§11) | — |
| Consent records | stay, as proof | stay; the basis is open (§11) | — |
| The platform's id of a comment | stays, so that an erased comment cannot come back | stays; open (§11) | — |
| Audit log | ids, typed reasons (without a phone number or an e-mail address since SR-07; a name is not found), and the words in an accepted AI proposal | ids and typed reasons | — |
| Events between the parts of LSC, and the notices for staff | ids, waybills and counts, no buyer data | the same | — |
| Backups | run out after 14 days (staging) | at most 30 days (question 8) | — |
| The carrier's own system | LSC tells nobody | a list of what to tell which carrier (§9) | with the address |

The random id of the customer stays on the orders. It has nothing to do with the phone number, so orders per customer can still be counted. The `anon_customer_token` of round 2 is not needed.

---

## 4. When the data of an order may go

### 4.1 The rule (decisions 2 and 3 of round 2)
All five must hold. The last day (§4.5) is the only way around 2 to 5.
1. There is an approved request (or the shop's own period is over, question 4).
2. **Nothing of the order can be at the carrier any more.** Every sending has failed for certain and is closed, or its parcel has arrived, come back, been cancelled or been recorded as lost. So a sending that still runs, has an unknown result, waits for a person or for the result file of the portal, or could be tried again keeps the data. It does not matter that the order itself is cancelled.
3. The order is settled (§4.2).
4. Nothing is in dispute (§4.3).
5. The day `pii_retention_until` has come: the later of "settled" and "ended + claim period".

The claim period becomes a part of the `retention` policy of the shop, which only the owner approves: 15 days by default, at most 6 months (round 3).

**An end that only a person has recorded** (a parcel cancelled on the portal, 11.E): the carrier can still report a movement, and LSC watches the parcel for 14 more days (B-4 of the 11.E plan). The order counts as ended when the carrier confirms the cancellation, or after these 14 days.

**A second parcel** exists only after a late waybill was kept. A person has then stated that it is cancelled at the carrier. LSC often still shows it as "created", and that may never change. So it does not keep the data, as it does not count anywhere else in LSC (K-7). It is still tracked: if it moves, an exception opens, and that is a dispute until a person closes it (risk 6).

### 4.2 From when the time counts (question 1)
"The parcel that counts" is the kept late waybill if there is one (ADR-016 K-7), otherwise the only parcel of the order.

| Kind of order | Ended | Settled | Claim period | In LSC today |
|---|---|---|---|---|
| Delivered, with COD | when the carrier says it delivered (`shipment_events.occurred_at`) | when a COD statement has matched it; if the amounts differ, when a person has closed the exception | yes | both days can be read |
| Delivered, COD 0 | the same | the same day: there is no money to collect. Decision 2 also names the carrier's fee. LSC never learns when that is settled, and it is settled by the waybill, not by the name | yes | can be read |
| Returned | when the carrier says it came back | when the shop holds no money of this order any more, or a person has recorded that it keeps the money | yes | "keeps the money" cannot be recorded yet (I3) |
| Cancelled, and nothing was ever sent, or every sending failed for certain | when it was cancelled | the same day (an order that holds money cannot be cancelled) | no, nothing was on its way | can be read |
| Cancelled after an approved request (11.E): the parcel was cancelled on the portal | when the order was cancelled, but see "an end that only a person has recorded" (§4.1) | the same day | no | with 11.E |
| Cancelled in LSC while a parcel is at the carrier (possible until step E3 of 11.E, which locks such an order) | like its parcel. If the carrier cancels the parcel: on that day | like its parcel | like its parcel; none if the carrier cancelled it | can be read |
| Lost | when a person records "lost and compensated", with a file | the same day | yes | **missing** (I3) |
| Parcel without tracking (File B, or sent by hand) | when a person records that it arrived or came back, with a file | as above | yes | **missing** (I3); the COD statement needs the same step |
| Neither sent nor cancelled | not yet. The request shows the order to the shop: send it or cancel it | — | — | the last day (§4.5) |

These days are not stored for every order. A daily job works them out for the orders of a request and writes them down with the version of the policy. If something changes before the data has gone, for example a new dispute, it works them out again.

### 4.3 What counts as a dispute
- an open exception of a parcel, or an open hold;
- an open change request (11.E, question 3 there);
- a payment that is disputed or under review, or a refund that is due;
- **new:** a complaint that a person has recorded on the order. LSC knows nothing today about a complaint that comes by phone.

### 4.4 The reasons (O-05, O-16)

| Code | Meaning | What the buyer is told about the end |
|---|---|---|
| `OPEN_ORDER` | not sent and not cancelled | "when the order has arrived or is cancelled" |
| `CARRIER_LOCKED` | point 2 of §4.1 is not met: something of it can be at the carrier (C-2) | "when the parcel has arrived or come back, and the claim period is over" |
| `RETENTION_REQUIRED` | ended, but not settled, in dispute, or inside the claim period | the day, or "when the complaint is closed" |

In every case the answer also names the last day.

### 4.5 The last day (question 7)
- **Six months after the last thing that happened to the order:** it was sent, the carrier reported something, it arrived, came back or was cancelled. If it was never sent, six months after the request. **Never earlier than 14 days after the yes:** for an old order the six months can be over before the buyer asks.
- On this day its data goes, even if it is not settled, or its parcel never got an end in LSC.
- **Fourteen days before,** the shop gets a notice with the order and the reason why it still waits. If the shop still owes the buyer money, the notice names the amount.
- **Everything of §4.3 stops this only if a person confirms it:** a dispute, an open hold, an open change request, a refund that is due. Each time for at most six months. Decision 3 gives a dispute at most six months, and a case in court can take longer. The buyer is told the new day.
- **Why an open hold or a refund does not stop it by itself:** some are never closed, for example a deposit that the shop keeps. Then the data would stay for ever again.
- An order that was never sent has no address after this day. LSC cannot send it any more, and the shop cancels it. That cancellation stores no typed reason (§6).

---

## 5. The request

1. **Who asks.** The buyer asks the shop. Staff (`customers.manage`) register the request and state how they checked who is asking: called the number of the order, wrote from the same platform account, or in person (question 10). From this moment 72 hours count for the answer. A page where the buyer asks with a code by SMS or Zalo comes last (I6): it needs a real channel, and none is verified.
2. **One person can be several customers in LSC,** for example one for each platform. Before the yes, LSC shows the other customers of this shop with the same phone number, and staff tick those who are the same person. Each gets a request of its own, with the same clocks, and one answer covers them all. An account without a phone number cannot be found like this; the buyer has to name it.
3. **Who says yes.** Owner or admin (`tenant.settings_manage`), as today. If they register it themselves, both happen in one step, also in a shop with one person. They can refuse with a reason, which the buyer is told. The refused request is closed. The buyer can ask again: that is a new request, with new clocks.
4. **No answer.** LSC reminds the shop after 24 hours and shows the time that is left. After 48 hours the system says yes for the shop, but only where the shop has accepted the terms (question 6). Everywhere else the request stays open after 72 hours and is shown as late.
5. **`data_role_mode`** (decision 1): `PROCESSOR` is the default and waits for the shop. `INDEPENDENT_CONTROLLER` does not wait. Only LSC changes it, with an audited command, not through a page. In both cases the system does the work, so no operator needs access to a shop that has not given it, and ADR-005 stays as it is.
6. **Yes** means one transaction: the profile goes, as today and with the same locks (`STEP_ERASURE_RACE_PLAN.md`), and every order gets a row with its state and reason. Orders that may go at once go at once. If somebody is working on this buyer's data at that moment, nothing happens and the call can be repeated (`409 CUSTOMER_BUSY`, as today).
7. **The rest** is done by a daily job, `privacy.erasure_due`: one order per transaction, the customer locked first, a busy order again the next day. Like every schedule it is switched on only after the founder's go-ahead. It also runs for a suspended shop: the buyer's right does not depend on the shop's subscription.
8. **While an order is still open after the profile has gone,** it keeps recipient, phone, street and delivery note. Its address cannot be changed any more (`409 CUSTOMER_ERASED`): if it is wrong, the order is cancelled. LSC sends this buyer no messages (the database refuses them since 0060); staff call the number on the order. A late refund can be recorded.
9. **Asked again** while a request is open, the shop sees that request and how far it is.
10. **Proposed, not decided:** somebody who is not the buyer but the recipient of a parcel (a present) can ask as well. The request then names the order instead of the customer, and only the part about the order applies. Whether they have this right is open (§11, point 7).

**What cannot be undone.** An erasure is final. The page shows before the yes what will go: the name, the number of comments and messages, every order with its state. Buyers who were entered by name only and share a name are one customer in LSC, so this look matters.

---

## 6. How the data of an order goes

- **One statement per order:** `ship_address_enc`, `ship_phone_hmac`, `notes` and `cancel_reason` become empty, `ship_redacted_at` is set, `version` goes up by one, and `content_version` follows through the trigger of 11.D (R-03). The sealed columns of its change requests (11.E) and its stored answers go in the same transaction.
- **Final in the database:** a trigger, as in 0037, lets the four columns change once and never back. An order that is cancelled after that gets no typed reason: the page does not ask for one, and the column stays empty.
- **Backstop:** the database refuses it unless the order has a row in `order_erasures` whose day has come. It also refuses it while a hold is open or while something can be at the carrier (point 2 of §4.1, with the 14 days, without second parcels), except when that row names the last day. The use case checks everything else.
- **The lock of 11.E** gets this one use case as a named exception. ADR-016 already provides for it ("a dedicated use case").
- **A check in the table has to change:** since 0014 address, province and ward are either all there or all empty. Province and ward stay here.
- **Readers** must not take an emptied address for a missing one: the order page, the counter of missing addresses, consolidation.
- **A version that still waits for approval** and lists the order is made again, as after any change of an order, and has to be approved again. This is rare: the order ended long ago. For this the same transaction sends `order.changed`. Without that event the version is stuck (§2).
- **Key rotation** has nothing left to seal again.

---

## 7. Old versions and files

1. **Versions.** `GET /export-versions/:id` answers a marker for name, phone, street and note of an order whose data has gone, unless the reader has the new permission `exports.read_archived`. It belongs to accountant and auditor, to the owner of the shop (question 3), and on the platform side to finance reviewer and auditor. Every such reading in clear is audited.
2. **Files.** A file cannot be changed (its checksum is part of the approval). The download of a file that lists such an order needs the same permission.
3. **Nothing about the approval changes:** content, hash and decisions stay as they were.
4. **The separate store** (write once, decision 5) comes with the hosting (A1). Until then no program of LSC can change or delete a stored file, but the administrator of the database can.
5. **A file that somebody has already downloaded** is out of reach. The audit log says who downloaded it.

---

## 8. After a restore

- **The problem:** a database restored to an older point holds everybody who was erased since then, and does not know it.
- **The list outside:** after every erasure one line goes to a store outside the database: shop, customer or order, time. No buyer data. It is the same kind of store as for the audit anchors (ADR-015), and it needs the same decision about hosting.
- **After a restore, before the API opens:** a command reads the list and erases again whatever the restored database still holds. Audited as "again after a restore".
- **Until the store and the command exist** there is only a makeshift (`DEPLOYMENT_AND_OPERATIONS.md` §9, point 7; written with this document). LSC may not erase for a shop, so every shop has to erase its buyers again itself, with the API open for everybody.

---

## 9. Carriers and platforms

- **Carriers** hold name, phone and address of every parcel. No carrier interface for an erasure is known or checked. When the data of an order goes, LSC adds its waybill to a list per carrier. A person tells the carrier and records when and how (question 10).
- **Platforms** (Facebook, TikTok): the public comment belongs to the buyer and the platform. The answer to the buyer says so.
- **Payment gateways:** none is connected.
- **The shop** gets a notice inside LSC. Decision 1 names a webhook or an e-mail; LSC has neither channel yet.

---

## 10. Records and the answer to the buyer

**Tables** (names from round 2 where possible; every one with row security, foreign keys within the shop, and a test classification):

| Table or column | Holds |
|---|---|
| `deletion_requests` | customer or order, how the person was checked, `otp_verified_at`, `sla_deadline_at` (48 h), `answer_due_at` (72 h), who said yes or that the system did (`seller_approved_at`, `auto_approved_at`) and under which terms, refusal with reason, the other requests of the same person, when the answer was given. One open request per customer |
| `order_erasures` | one row per order of a request: state, reason code, ended, settled, claim days with policy version, `pii_retention_until`, the last day, a complaint or a confirmed dispute (by whom, until when), `redacted_at` and whether it was the last day |
| `erasure_notices` | per request and carrier: waybills, when and how told, by whom |
| `orders.ship_redacted_at` | see §6 |
| `tenants.data_role_mode`, and the version of the terms a shop has accepted | see §5 |

**Where this differs from the sketch of round 2:**

| Sketch | Here | Why |
|---|---|---|
| `deletion_status` and `pii_retention_until` on `orders` | in `order_erasures` | ADR-016 says that an order at the carrier is not modified at all (O-16) |
| `suppression_list` in the database | the list outside (§8) | A restored database brings back its old list too |
| `redaction_once` as a column | `ship_redacted_at` and a trigger | This is how 0037 does it |
| The shop is told by webhook or e-mail | a notice inside LSC | There is no such channel yet |
| No last day | §4.5 | Question 7 |
| The buyer proves who they are with a code by SMS or Zalo | staff check, and record how; the code comes with I6 | Question 10: there is no real channel |
| A program passes the request on to carriers and payment gateways, by their interface or by e-mail | a list per carrier, worked off by a person; no payment gateway is connected | Question 10: no such interface is known, and there is no e-mail channel |

**Audit log:** request, order ids, names of the emptied columns, who, when, and counts per reason. Never a name, phone, address, e-mail or the IP address of the person who asked (round 1, §5).

**The answer** (round 1, §6) is a text that LSC makes from the request. It holds no buyer data, so it can be shown again at any time. It says:
- what is gone;
- what stays, for which purpose, on which basis, until when;
- which carriers hold data and when they were told;
- when backups have run out;
- that orders can no longer be found by phone or name;
- that a public comment stays on the platform.

A basis that counsel has not given is shown to staff as `PENDING_COUNSEL` and left out of the text for the buyer. Staff send the text on the way the buyer asked, and record that they did.

---

## 11. Open for counsel (listed, not assumed)

**Given by the founder on 2026-12-04:**

| Kept | Basis given | Period given |
|---|---|---|
| Order reference, amounts, COD | accounting and tax records; exception to erasure for a legal obligation | 5 or 10 years |
| Waybill | delivery record | 5 or 10 years |
| Province, ward | no longer identify a person once the rest is gone | — |
| Name, phone, street of an order until the day in §4 | needed for the delivery and for claims | §4 |
| Exported files and versions | accounting or delivery records | 5 to 10 years |
| Bank lines with a payer's name | legal obligation | 10 years |

**Still missing:**
1. Question 4: may name, phone and street stay on an old order if nobody asks?
2. Evidence files (pictures of the portal, PDF) and the typed reasons of approvals, holds, exceptions and payments: which basis, how long?
3. Consent records: how long is the proof of a consent kept after an erasure?
4. The platform's id of a comment: it can lead to the public comment (FQ-1 of 2026-12-22). May it stay?
5. Which of the kept things must the **data export** for a buyer hold? Today it leaves out parcels, files, bank lines and notes.
6. What happens at the end of the 5 or 10 years? No job deletes these records today, and none is planned here.
7. A recipient who is not the buyer (§5, point 2): the same rights?

---

## 12. The steps, when it is built

Phase 12 builds none of this (Q8). Each step gets its own plan, review and pull request.

| Step | Content | Needs first |
|---|---|---|
| I1 | What does not erase anything: old versions and files (§7); the typed texts that stay on their record (payments, refunds, holds, resolutions) refuse a phone number too; a test for bank lines | question 3 for the first part; nothing for the others |
| I2 | The request, the profile at once, orders on their day and on the last day, the daily job (switched off), the list per carrier, the answer, the screens for the shop | questions 1, 5, 7 and 10, and C-1 to C-4. Not 11.D and not 11.E: whichever comes later adds its part (the counter; the exception from the lock; the change requests). It sends `order.changed` itself, so it does not need the command of 11.D step 0 either |
| I3 | A person records what LSC cannot see: what happened to a parcel without tracking, that a parcel is lost, that the shop keeps the money of a returned order | its own plan. The COD statement needs the first part as well |
| I4 | The list outside the database and the command after a restore | a write-once store (hosting, A1) |
| I5 | The 48 hours and `data_role_mode` | question 6: the terms |
| I6 | The buyer's own page with a code | a real SMS or Zalo channel (founder) |
| I7 | The separate store for files; the accounting file; AI proposals (before an AI provider is connected) | hosting |
| I8 | Old orders without a request | question 4 |

**Decided (question 9, 2027-01-01):** I1 and I2 before the first real buyer, I3 before the first shop that sends parcels without tracking. Until then the runbook (`DEPLOYMENT_AND_OPERATIONS.md` §9, point 10) tells the shop when it may erase, what stays readable, and what to tell the buyer.

---

## 13. Tests

- **Planned rows of `TEST_STRATEGY.md`:** LCK-13 to LCK-19, the last part of CV-08 and the new form of DSR-02. All belong to I2. The first eight were rows of the Phase 12 gate until the founder moved them here on 2027-01-01 (question 3 of the Phase 12 report). The words of LCK-14, 18 and 19 are older than this design. The plan of I2 brings them in line with the last day (§4.5) and with the day on which the data of an order may go (§4.1).
- **New rows, to be written with each step:**
  - each line of the table in §4.2, on the day before and on the day itself;
  - a cancelled order whose parcel is at the carrier, or whose sending has an unknown result: nothing goes. The parcel is picked up later: the data is still there;
  - a cancellation that a person recorded: a movement on day 13 stops it, day 14 lets it go, a confirmation of the carrier lets it go at once;
  - a second parcel that stays "created" for ever does not keep the data; one that moves does;
  - the last day for every kind of order that never ends, the notice before it, and a dispute that is confirmed once, twice, or not again. The same with an open hold and with a refund that is due;
  - an order whose last event is a year old when the buyer asks: its last day is 14 days after the yes;
  - an order that is cancelled after its data has gone: no reason is stored, not in the column and not in the audit log;
  - a version that waits and lists such an order: a new one appears by itself, and it can be approved;
  - each kind of dispute stops the order, and its end lets it go;
  - the clocks (48 hours, 72 hours, the day of an order) by the time of the database;
  - no yes of the system for a shop that has not accepted the terms;
  - a refused request and a new one; two customers of one person;
  - the sweep of DSR-09 also over the sealed columns, with the exceptions of §3 by name;
  - old versions: a marker for every role without the permission, the clear text and an audit entry for the others; the files the same;
  - a restore to a point before an erasure, then the command: nothing of the buyer is left;
  - the order of the locks, forced, against an edit, a payment, a COD statement and a second run of the job.

---

## 14. Technical decisions of the coordinating session

| # | Decision | Why |
|---|---|---|
| T-1 | A row per order in a table of its own | §10 |
| T-2 | The days are worked out only for orders of a request | Nothing has to be added to tracking and COD statements, and the result is the same |
| T-3 | The route `POST /customers/:id/dsr/erase` stays; its answer gets the list of what is kept instead of the refusal | One way in, the same permission |
| T-4 | One order per transaction in the job | A busy order stops nobody else |
| T-5 | The marker in old versions is put in when they are read | The sealed snapshot is evidence and never changes (EXCEL_EXPORT_SPECIFICATION) |
| T-6 | A complaint is recorded on the row of the order's erasure, not on the order | The order may be locked |

---

## 15. Risks

| # | Risk | What is done |
|---|---|---|
| 1 | The wrong buyer is erased, or somebody else pretends to be the buyer. There is no way back | §5, "What cannot be undone", and question 10 |
| 2 | Until I2 exists, a shop erases too early, too late, or is refused as a whole | Question 9 and the runbook. No real buyer is in LSC yet |
| 3 | A shop never imports COD statements, or nobody records the end of a parcel | The last day (§4.5). The shop sees the waiting orders with their reason |
| 4 | The answer promises more than LSC does | The text is made from the records of the request, never typed |
| 5 | Files and snapshots keep the data for years | Decided (round 2, decision 5). Fewer people can read them (§7), and the buyer is told |
| 6 | A parcel moves after the data has gone: the carrier reports it later than the 14 days, a second parcel moves after a person has closed its exception, or the last day came first | An exception opens. The waybill and the reference are still there, the name and address only in the old version, for accounting and audit |
| 7 | Files are not sealed in the database today | A small step of its own: seal the bytes with the shop's key, or move them to the object store with A1. Not part of 11.I |

---

## 16. Reviews
A second agent read each draft against the founder's decisions, ADR-016 and the code. It ran nothing. Every finding was checked in the code or the documents.

**First draft: "Not ready",** one blocker, seven important findings and two minor ones:
- **The data could go while a parcel was still on its way:** an order can be cancelled with a parcel at the carrier (tried afterwards, §2), and a cancellation that a person recorded can turn out to be wrong. Point 2 of §4.1 and the 14 days are new.
- **Some orders would never have been erased:** a second parcel that nobody ends, orders that are never sent, parcels without tracking, a kept deposit. The second parcel no longer counts, the last day is new (§4.5), and "keeps the money" has a step (I3).
- **Three differences from the founder's decisions were not named:** the owner as a reader of old files, a dispute without an end, orders that are not settled. They are in questions 3 and 7 now, with their price.
- **The makeshift after a restore could not be done as written,** because LSC may not erase for a shop. The runbook now says who does it and what is missing.
- **More typed reasons reach the audit log** than the draft named (§2). One of those that the review named is a fixed text of the program (making a new version), not a typed one.
- **The change requests of 11.E were missing** in the inventory and in the statement.
- **The runbook delayed the whole erasure without saying that this is a choice of law:** question 9.
- **Several customers for one person, and a new request after a refusal,** had no rule: §5, points 2 and 3.
- Minor: "at once" without the shop's yes, the price of question 6, the meaning of `CARRIER_LOCKED` (C-2), and the right of a recipient who is not the buyer.

**Second draft: "Ready with fixes",** no blocker, six important findings and three minor ones. Eight of the ten old findings were closed.
- **The last day went further than question 7 said.** It also passes an open hold and a refund that is due. Question 7 names this now, the notice names the amount, and a person can stop the day (§4.5).
- **For an old order the last day was over before the buyer asked.** It is never earlier than 14 days after the yes.
- **The cancellation after the last day could not have been stored,** because every cancellation writes a reason. It stores none now (§6).
- **A version that lists the order would have been stuck.** Tried afterwards: this happens already today (§2). I2 sends the event itself, and today's erasure gets a repair of its own.
- **Two more differences from the founder's decisions were not named:** the code by SMS or Zalo, and the program that tells the carriers. They are question 10 now, and both are in the table of §10.
- **The runbook** forgot a sending with an unknown result (tried afterwards, §2), and did not say what to do with a parcel without tracking.
- Minor: the worker after a restore, and three sentences that promised too much about second parcels.

**Third draft:** only the changed places were read again. Every finding is closed, and no new mistake was found.
