# Task Record: two gaps in privacy (typed reasons in the audit log, a version stuck after an erasure)

Date: 2026-12-24. Branch: `fix/privacy-gaps`, on top of PR #157. No migration, no route change, no OpenAPI difference. Nothing is deployed, and no schedule is switched on.

Both gaps were found on the same day while the design of 11.I was written and reviewed, and both were tried on a disposable database first.

## Gap 1: a phone number could reach the audit log
The audit log must hold no personal data, because nothing can ever be erased from it. A few notes were checked for contact data since the security review of Phase 10 (`CONTACT_DATA_IN_NOTE`). Twelve other routes copied what a person typed as it was: cancelling an order; rejecting a payment, a bank match, an order or a version; asking for a reconciliation; the four changes of roles; giving and taking back the authorization of the operating centre; proposing a policy.

**Now** these twelve refuse a text with a phone number, an e-mail address or a number of nine digits or more, with the same code as before (400 `CONTACT_DATA_IN_NOTE`), before they read or change anything. The person writes the text again. The same Idempotency-Key can be used.

A new test reads the description of the API and finds every route whose body has a field `reason`, `note`, `notes` or `resolution`. Each has to be on one of two lists: refused, or not in the audit log. A new route fails the test until somebody puts it on one of them. Both lists are proved: the routes of the first one get a phone number, an e-mail address and a long number, and the texts typed into the routes of the second one are looked for in the audit log.

## Gap 2: an erasure left a waiting version stuck
An export version lists all orders of a livestream, also those that were sent from an earlier version. When a buyer with a delivered order was erased, the version that waited for the other orders no longer matched. It could be neither approved nor rejected (`409 STALE_VERSION`). The page says that the system will make a new version, but none came: the erasure told nobody that it had changed the order. Only the call `POST /export-batches/:id/regenerate` helped, and no page has a button for it.

**Now** the erasure reports each order whose ship-to it replaced as changed (`order.changed`), in the same transaction. The worker makes the version again, as after any other change of an order, and the other orders can be approved there.

**What this also means:** a version that is approved but not sent yet, and that lists an order of the erased buyer, has to be approved again. That is the rule for every change of an order. Before, it happened as well, but only at the next change of any order in the livestream.

## Files changed
- Code: `CancelOrder`, `RejectPayment`, `RejectReconciliationItem`, `OpenReconciliationRequest`, `DecideApproval`, `SetMemberRoles`, the three use cases of the dedicated roles, `GrantServiceAuthorization`, `RevokeServiceAuthorization`, `ProposePolicy` (one check each); `EraseCustomer` and `privacy.module.ts` (the event).
- Web: a Vietnamese text for `CONTACT_DATA_IN_NOTE` on the three pages where such a reason is typed (approval of a version, dedicated roles, reconciliation request).
- Tests: `security-review.test.ts` (SR-07), `privacy.test.ts` (DSR-19), `support/typed-texts.ts` with one check each in `live`, `resolution`, `order-hold-resolution` and `late-waybill-keep`; two web tests extended.
- Docs: `SECURITY_AND_PRIVACY.md`, `API_SPECIFICATION.md`, `EVENT_CATALOG.md`, `TEST_STRATEGY.md`, `SECURITY_REVIEW.md` (SR-03), `STEP_11I_DESIGN.md` (both facts are marked as repaired), `PROJECT_STATUS.md`, `HANDOFF.md`, this record.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **Before the change:** 18 tests of `security-review.test.ts` and `privacy.test.ts` failed: all routes of the first list, the decision on a version, and DSR-19. Four of those routes already refused such a text; their tests failed only because the other twelve had written it into the same audit log.
- **With the repair:** both files pass, 29 of 29.
- **Deliberate faults:** 25 different ones in ten runs: each of the twelve checks taken out; only the first of several reasons looked at; the event left out, or sent for the first order only; the typed text copied into the audit log at ten other places (reviews, carrier outcomes, holds, a kept waybill, customers, orders, payments, refunds). Every one was found, and the sources were restored byte for byte.
- **Full API suite:** 1,165 passed, 16 skipped (they need Redis, which only CI has), 0 failed.
- `npm run lint`, `typecheck`, `arch`, `openapi:check`, the web tests (33 of 33) and the documentation tests (4 of 4): all passed.
- **Not run:** `npm run db:verify-migrations` (this change has no migration), end-to-end and load tests (CI only). The three web pages were not opened in a browser: their texts are covered by unit tests for two of them, and by reading for the page of a version.

## Review
One review by a second agent (Sonnet, read-only): "Ready with fixes", no blocker, five small findings. It found no other typed reason that reaches the audit log, and no harm in the new event. Worked in:
1. The id SR-06 was taken by a finding of the Phase 10 review. The new test is SR-07.
2. Two columns were named wrongly in the second list. The names are used in the queries now, so a wrong one fails.
3. The security document promised too much. It now names what is copied as it comes.
4. `PROJECT_STATUS.md` and `HANDOFF.md` were named here, but not written yet. They are now.
5. The second list was only a claim. It is proved now, by looking for the typed texts in the audit log.

The changes after the review (tests and documents only) were not reviewed again; the deliberate faults cover the tests.

## Limits
- The check finds numbers and e-mail addresses. It does not find a name, a street, or a number written in words.
- It is strict on purpose: a waybill or a bank reference with nine digits in a row is refused too. The waybill has a field of its own where it is needed, and the bank reference is on the payment.
- Typed texts that are not copied into the audit log are stored as before (order and payment notes, reasons of refunds, holds and resolutions). They are part of step I1 of 11.I.
- Codes, labels and references are copied into the audit log as they come, because long numbers are normal there: `sourceRef` of an order, the file name of an import, SKUs, waybills, the provider of a payment, the version labels of terms and notices, the values of a policy. The new test looks at four field names only, so it does not notice a new field of this kind.
- The reason for replaying a dead event is a command of the operating centre, no route. It is masked instead of refused, as before.
- Entries that are already in an audit log stay. No real shop uses LSC yet.

## Follow-ups
None of its own. The rest of what the design of 11.I found (an erasure that runs too early, old versions that stay readable) belongs to its steps I1 to I3 and waits for the founder's answers.
