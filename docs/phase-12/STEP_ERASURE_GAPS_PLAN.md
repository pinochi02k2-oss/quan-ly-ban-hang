# Phase 12 — Fix: customer data that survives an erasure (step plan)

**Status: D-0 to D-9 approved as recommended by the coordinating session on 2026-12-22.** The founder started this task from the card that described the gaps. FQ-1 and FQ-2 go to the founder as input for counsel and block nothing. **Phase 12 Q8 ("no erasure code") still holds for 11.I:** this step repairs 10.5 only, with no new policy, period or partial erasure.

Code was read at `b32df41`; the branch is based on `0a17d50`. The gaps come from reading the code; the first commit is tests that must fail. A read-only Sonnet check of the first text of this plan found no HIGH, 7 MEDIUM and 8 LOW points; they are worked in, and the revised text was not checked again.

**What this is.** A repair of the erasure and retention built in step 10.5 (`SECURITY_AND_PRIVACY.md` §5). It is not step 11.I: there is no new policy, no partial erasure (O-05, O-16), no new period and no new route. The Phase 12 plan says "No erasure code in Phase 12" for 11.I (Q8), so this fix needs the coordinating session's explicit yes as separate work (D-0).

**Done means**
1. After an erasure, no table keeps the buyer's name, phone, address or comment text through live comments, their edits, their review items, their webhook payloads, or stored idempotent answers.
2. Expired idempotency rows are removed by a defined path.
3. Tests prove both. Money, payments and the audit chain are untouched.

---

## 1. Today's behaviour

Paths are under `apps/api/src/`. `privacy repo` is `modules/privacy/infrastructure/pg-privacy.repository.ts`.

### Live comments
| # | Gap | Code |
|---|---|---|
| G-1 | **Comments that never became an order line are missed completely.** The erasure selects `WHERE customer_id = $1`, and `customer_id` is only written together with status ORDERED. A buyer's "sđt em 09…", a question or an unresolved review item keeps name, text and phone | privacy repo `:173`; `modules/live/application/comment-processor.ts:95` (the only caller that passes a customer), `:124–126`, `:190–193` |
| G-2 | `parse_result` is not cleared. For NO_INTENT and review comments it holds `phone`, and it can hold an AI proposal with free words from the comment (`variantHint`) | privacy repo `:173`, `:192`; `modules/live/domain/comment-parser.ts:35–38`; `comment-processor.ts:164`, `:175`, `:180` |
| G-3 | `live_comment_edits.previous_text` and `new_text` are never touched, by erasure or by retention. The application may only read and insert there | privacy repo; `0017_live.sql:77–89`, `:122` |
| G-4 | **`author_platform_id` stays, and can be the buyer's name.** A comment entered without an author id gets `name:<name without accents>`. For other comments it stays the platform's user id, although the erasure replaces that same id in `customer_identities` | `modules/live/application/use-cases.ts:205`; privacy repo `:164–167` |
| G-5 | **A later delivery of the same comment puts the text back.** The marker differs from the delivered text, so `intake` treats it as an edit: it writes the text into `raw_text` and `live_comment_edits` again. The database allows it, because the `live_comments` trigger guards `redacted_at` only | `comment-processor.ts:44–61`; `0037_privacy.sql:39` |
| G-6 | Webhook payloads are found through the comment's `customer_id` and its first event only. Payloads of unordered comments, of edits, of repeated deliveries and of failed events stay | privacy repo `:168–172` |
| G-7 | A review item of an erased or expired comment stays OPEN. Resolving it creates a customer again. A dismissed item keeps the reviewer's free-text `note` in `resolution` | `use-cases.ts:334–349`; `comment-processor.ts:72–81` |

**A correction to the task's text.** For the comments the erasure reaches today, `parse_result` normally holds no phone: an ordered line stores only parser, route, variant and quantity (`comment-processor.ts:95`). The phone sits in the comments the erasure does not reach (G-1). Clearing `parse_result` without fixing G-1 would therefore change almost nothing for an erasure. Retention does reach every comment, so there the gap is as described.

**`redactCommentsBefore` (retention) has G-2, G-3, G-4 and G-7.** It selects by age, so G-1 does not apply.

### Stored idempotent answers
| # | Gap | Code |
|---|---|---|
| G-8 | The whole answer of an idempotent call is stored in clear text in `idempotency_keys.response_body`. `POST /orders` stores recipient, phone and address line, which are encrypted everywhere else | `shared/interface/idempotency.interceptor.ts`; `shared/infrastructure/pg-idempotency.store.ts:52–59`; `modules/orders/application/order-service.ts:310–323` |
| G-9 | Rows expire after 24 hours, but a row is deleted only when the same key is used again. No job removes them | `pg-idempotency.store.ts:39–42`; `shared/application/idempotency.ts`, `TTL_SECONDS` |
| G-10 | An erasure does not touch the table | privacy repo `:143–185` |

**What the 16 `@Idempotent()` routes store**
| Route | Buyer data in the stored answer |
|---|---|
| `POST /orders` | **Yes:** `shipTo` (name, phone, address line). Also `notes`, free text |
| `POST /orders/:id/payments`, the refund route | No structured data. Free text can hold some: `note`, `evidenceRef`, `providerRef`, event `reason` |
| Bank statement import | The bank's `description` per line, which can name the payer |
| Approval decision | None expected. Staff free text in `reason`; the staff member's IP address and browser |
| Carrier result import, COD remittance import | File name, waybills, order references, amounts, technical details. No recipient |
| Comment import | Counts and outcomes only |
| File B start, dispatch, retry, late-success report, hold resolution, keep late waybill, reconciliation request, carrier resolution | Ids, statuses, waybills, amounts. No buyer data |

The free text and the bank descriptions are copies of columns that an erasure keeps today by design (`payment_transactions.note`, `reconciliation_items.description`; the second is open for counsel). For these the copy goes with the removal of expired rows (§2.6; limit in R-8).

---

## 2. What will be built

1. **One definition of "the customer's comments"** (G-1): `customer_id` matches, **or** platform and author id match one of the customer's identities (`TIKTOK_SHOP` ↔ `TIKTOK`, as in `IDENTITY_PLATFORM`). The erasure reads the identities before it replaces them, so the order of its statements changes.
2. **One redaction of a set of comments**, used by both the erasure and retention:
   - `live_comments`: `raw_text` and `author_name` markers as today, `author_platform_id = 'erased:' || id`, `parse_result = NULL`. Status PENDING or NEEDS_REVIEW becomes DISMISSED; ORDERED and its line stay;
   - `live_comment_edits`: both texts become the marker, `redacted_at` is set;
   - `review_queue_items`: an open item is closed as DISMISSED with the reason `comment_redacted`; an existing `note` becomes the marker.
3. **Webhook payloads by author** (G-6): events whose payload names one of the customer's author ids **on the platform of the event's social account**, besides those found through comments. Only the payload's author-id field is compared, never its whole text.
4. **No way back** (G-5): `intake` answers `duplicate` for a redacted comment and writes nothing (it reads `redacted_at` separately, so the comment and review answers do not change); the payload of that new event is redacted in the same transaction. The database refuses a change of the redacted columns too (§3).
5. **Idempotent answers in an erasure** (G-8, G-10): in rows whose stored body is one of the orders the erasure redacts (the same list of order ids) and has a `shipTo`, `shipTo` gets the same marker the order gets. If 11.I later keeps some orders, their stored answers follow. The row stays, so a replay still answers and never runs the request again.
6. **Removal of expired rows** (G-9), three callers of one delete. All compare `expires_at` with the **database clock**, never with the `now` that a caller of `RunRetention` can pass; otherwise a date in the future would delete valid keys, and a retry could record a payment twice:
   - `RunRetention` deletes every expired row of the shop and logs it in `data_retention_records` as `IDEMPOTENCY_KEY`;
   - the store's `begin` removes a small batch (50) of the shop's expired rows as its last statement, skipping locked ones, so it never waits while holding them;
   - an erasure deletes every expired row of the shop.
7. **Counts** of the new steps go into the existing DSR summary, retention log and audit record. Counts only, never data.

**Not changed:** routes, permissions, answers and OpenAPI; the retention periods; the `OPEN_ORDERS` refusal; `idempotency.ts` and the interceptor, which belong to `fix/idempotency-path-params`. `pg-idempotency.store.ts` is changed; that branch does not touch it.

---

## 3. Migration (needed): next free number, 0057 today
| Part | Content | Why |
|---|---|---|
| Edits | `live_comment_edits.redacted_at`; `GRANT UPDATE (previous_text, new_text, redacted_at)` to `lsc_app`; trigger `redaction_once('previous_text', 'new_text')` | The table stays append-only except for one final redaction, the pattern of 0037 |
| Comments | A second trigger on `live_comments`, only for rows already redacted, calling `redaction_once('raw_text', 'author_name', 'author_platform_id', 'parse_result')` | G-5 at the database. Normal edits before a redaction stay possible |
| Log | `data_retention_records.category` also accepts `IDEMPOTENCY_KEY` | G-9 |

No new function, table or policy, so no new function privilege. `lsc_app` may already delete from `idempotency_keys` (`0008:29`). Disposable databases only.

---

## 4. Decisions for the coordinating session

| # | Question | Options | Recommendation |
|---|---|---|---|
| D-0 | Is this fix allowed in Phase 12 beside Q8? | (a) yes, as a repair of 10.5; (b) wait for 11.I | **(a).** 11.I waits for counsel; these gaps contradict what `SECURITY_AND_PRIVACY.md` already says is built |
| D-1 | Unordered comments (G-1) | (a) match by identity too; (b) only `customer_id` | **(a).** With (b) the task's "done" cannot be met. Side effect: buyers entered by name only and sharing a name are already one customer here, so all their comments go |
| D-2 | `parse_result` | (a) set to NULL; (b) remove `phone` and the AI proposal only | **(a).** A list of things to remove misses the next field someone adds. Lost: the parser's reasons for old comments; the audit log keeps how an ordered line was made |
| D-3 | Author id under **retention**, where the customer is not erased | (a) replace it too; (b) only the `name:` form; (c) leave it | **(a).** Otherwise a later erasure skips the comment, because it is already redacted, and the id stays. The link to the customer of an ordered comment stays |
| D-4 | Open review items of redacted comments (G-7) | (a) close them, for erasure and retention; (b) leave them open | **(a).** Without the text nobody can decide, and resolving one creates a customer |
| D-5 | Erasure and stored answers | (a) replace `shipTo` in the row; (b) delete the row; (c) stop storing or answering `shipTo` | **(a).** (b) lets a retry create a second order. (c) changes the API or the interceptor the other branch is editing |
| D-6 | Who removes expired rows | (a) the retention run; (b) `begin`; (c) both. An erasure removes them in every case | **(c).** Nothing schedules `privacy.retention` today, and turning it on needs the founder's own go-ahead because it erases text (ADR-022), so (a) alone removes nothing for now. (b) alone leaves the last day's rows of a shop that stops working. Limit until the schedule is on: R-8 |
| D-7 | Clear text for up to 24 hours (G-8) | (a) accept and document; (b) encrypt the stored body in the store | **(a) now.** (b) needs a customer column for the erasure and a key-rotation rule. It is a fair follow-up |
| D-8 | Rows redacted before this migration | (a) no back-fill; (b) back-fill them | **(a).** No deployed database exists. Whoever migrates a database that already has redacted rows needs (b); the migration's header will say so, and that it must run before the new trigger is created |
| D-9 | Delivery | (a) one pull request, first commit = failing tests; (b) two pull requests | **(a).** This worktree has no PostgreSQL, so the coordinating session would run the first commit to confirm the failures |

### For the founder (legal; none blocks this fix)
- **FQ-1.** The platform's comment id stays after an erasure, because it is what stops the text from coming back (G-5). It can lead to the public comment on the platform. Is that acceptable? To add to the list for counsel.
- **FQ-2.** The places in §7 that keep buyer data today. Which must an erasure cover? Input for 11.I.

---

## 5. Tests (written first)

Database tests in `apps/api/test/`. Each new row must fail before the fix, except where noted.

| Row | File | What it proves |
|---|---|---|
| DSR-04 | `erasure.test.ts` (new) | A customer with an ordered comment, one with only a phone number (NO_INTENT) and one waiting for review; one entered without an author id. After the erasure none keeps name, text, phone or author id, `parse_result` is NULL, the open review is closed, and the ordered line stays. Another customer's comments are unchanged |
| DSR-05 | `erasure.test.ts` (new) | Edited comments, before and after the order: both texts of every edit are markers. Another customer's edits are unchanged |
| DSR-06 | `erasure.test.ts` (new) | Webhook comments: payloads of the first event, an edit, a repeated delivery and an event without a livestream are redacted. An author with the same id on another platform is unchanged |
| DSR-07 | `erasure.test.ts` (new) | The same comment arriving again after the erasure, by webhook **and by import**, with the old text and with a new one: nothing comes back, no edit row, no new customer, and the new payload is redacted |
| DSR-08 | `erasure.test.ts` (new) | `POST /orders` with a key, cancel, erase, same key again: `Idempotent-Replayed`, markers in `shipTo`, still one order. Control, passes today: a payment's stored answer still replays and no second payment appears |
| DSR-09 | `erasure.test.ts` (new) | **Sweep:** after an erasure, every column of every table in `public`, cast to text, is searched for the test buyer's unique name, phone, address line and comment words, with and without accents and in lower case (`name:` ids have none): nothing is found. The buyer's data enters only through the paths in scope. Not covered: encrypted values and stored files (`bytea`). A new table is covered only when the test's flow writes to it |
| DSR-10 | `erasure.test.ts` (new) | At the database: a redacted comment or edit cannot be changed back (`23000`); an edit row cannot be changed without a redaction; `lsc_app` cannot change its other columns or delete it |
| RET-03 | `erasure.test.ts` (new) | Retention treats old comments like DSR-04 and DSR-05, leaves newer ones alone, and does nothing the second time. ORDERED comments keep their line and customer |
| RET-04 | `erasure.test.ts` (new) | Retention deletes the expired keys of its own shop only, keeps valid and running ones **even when the run is given a date in the future**, and logs `IDEMPOTENCY_KEY` with the count |
| IDEM-11 | `idempotency.test.ts` | A new key removes expired rows of the same shop only, never a valid one; two calls at once do not fail. Control, passes today: an expired key can be used again |

**Tests that change, and why**
- DSR-03: the summary has more counts; its existing assertions stay.
- RET-01: compares the exact result of a run and expects 9 log rows; both grow by the new category (12 rows).
- SHD-02 in `temp-shadowing-runtime.test.ts` lists the triggers added after 0040; the two new ones join it.
- Migration lists: `migration-plan.test.ts`, `migration-0042.test.ts`, `verify-migrations.ts` (last migration).
- `live.test.ts` CMT-03, PRS-07 and REV-01 must pass unchanged: they show that normal edits and reviews still work.

---

## 6. Risks
| # | Risk | Answer |
|---|---|---|
| R-1 | Too much is erased: people sharing a name-only identity | They are one customer in LSC today (D-1). Documented, not changed |
| R-2 | Deadlock: the erasure takes comments and review items, an import takes the livestream, comments and review items | A cycle already exists (ADR-016 §6, CONS-1). PostgreSQL ends one side and the whole erasure rolls back, so it is never half done. It can be repeated |
| R-3 | A comment is imported, or an order answer is stored, while the erasure runs | The window exists today and stays small. The stored answer would go with the removal of expired rows (R-8). The erasure does not lock the livestreams |
| R-4 | `begin` gets slower | At most 50 rows by the index on `expires_at`, locked rows skipped |
| R-5 | The payload search reads every webhook event of the shop | An erasure is rare. No index now |
| R-6 | **Comments no rule here can find:** other people's comments that mention the buyer; comments pasted without an author id when the buyer is known by a platform id (or the reverse); all unordered comments of a customer created by hand without an identity; a webhook event whose payload has no author id | Stated as limits in `SECURITY_AND_PRIVACY.md`. Retention reaches them at the end of the period, once it is scheduled. Matching by name or phone would erase other people's data |
| R-8 | An idle shop's last stored answers stay until its next idempotent call, an erasure or a retention run | Accepted until the schedule is on. An erasure in that shop clears them |
| R-9 | A staff member pastes the old comments again without comment ids after the erasure | They are new comments and make a new customer, as documented today. Only possible while the livestream is live |
| R-7 | Merge conflicts: `fix/idempotency-path-params`, 11.G and 11.F part 1 touch nearby files (`pg-live.repository.ts`, `live/application/use-cases.ts`, `TEST_STRATEGY.md`) | Rebase before the pull request. 11.F's rule "no candidate list means the lineup applies" is not reached for redacted comments, because their items are closed |

**Undoing it:** the code can be reverted; the migration only adds. A redaction cannot be undone, which is its purpose.

---

## 7. Found beside this fix, not changed
Buyer data that an erasure keeps today outside the paths above:
- free text: `orders.notes`, `orders.cancel_reason`, payment notes, reasons and references;
- more free text: `consent_records.evidence_ref`, `reconciliation_items.note`, reasons and details of approvals, order holds and shipment exceptions, and uploaded evidence files;
- `ai_review_items.proposal`: up to 60 characters of words from the comment, after masking of names and phones. Proposals are immutable by trigger, and an accepted one is also copied into the audit log. No real AI provider is connected;
- already listed for counsel: export snapshots and Excel files, bank-statement descriptions.

Also: the **data export** (DSR-01) has the same gap as G-1. It leaves out the buyer's comments that never became an order line. It is a small follow-up that can reuse the definition of §2.1.

**To check: phone numbers in request logs.** The customer list takes `?phone=` and `?q=` in the address, and the log's redaction list names fields, not the address (`logging.ts`, `REDACT_PATHS`). If the logger writes the full address, a searched phone or name is logged. Read in the code only; no log was looked at.

**Still open from ADR-016 (R-03):** an erasure should raise `orders.version`. Today's statement does not, and this fix leaves it to 11.I.

---

## 8. Steps
1. Go-ahead on §4: given.
2. Tests only, one commit; the coordinating session runs them and confirms they fail.
3. Migration and code; docs: `SECURITY_AND_PRIVACY.md` §5 (also corrected: the retention job is not scheduled today), `DATABASE_DESIGN.md`, `TEST_STRATEGY.md`; Task Record.
4. Checks without a database, read-only Sonnet review, push.
5. The coordinating session runs `erasure`, `privacy`, `idempotency`, `live`, `ai-comments`, `rls`, `function-privileges`, `temp-shadowing-runtime`, `migration-plan` and `migration-0042` tests, then opens the pull request.
