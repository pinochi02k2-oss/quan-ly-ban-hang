# Task Record: 11.E, a refund waits for every parcel of the order (11.E-B16)

Date: 2026-12-29. Branch: `phase-12/11e-e4`, a commit of its own on top of step E4. No migration, no new route. Nothing is deployed, and no schedule is switched on.

Decision: the founder's answer of 2026-12-29, with its question in [Part 17 of the appendix of ADR-016](../ARCHITECTURE_DECISION_RECORDS/appendix/ADR-016-history.md). Rule: `11.E-B16` in [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md) §3.10.

## Why
While a sent order is being cancelled, the buyer gets no money back before the parcel is out of the way (step E2). That rule looked at the parcel that counts, and at no other. After a late waybill an order can have a second parcel. As long as a hold is open, nobody knows yet whether there is one. In both cases the money could go back while the goods could still reach the buyer.

The end of the order already waited for both. Only the money did not.

## What changed
1. **The rule.** While a cancellation is open, no refund or reversal of the order is recorded or verified as long as the order has an open hold, or another parcel of it is moving. It does not matter what state the parcel that counts has, or whether somebody has approved yet. The answer is the one of before: `409 REFUND_BLOCKED_BY_CANCELLATION`.
2. **What follows from it.** The money of an approved cancellation can go back exactly when the request says that it waits for the refund (`waitsFor: REFUND`). Before, the page could say "waits for a hold" while the refund was already possible.
3. **The text about a second order (T-11)** in ADR-016 is changed as the founder decided on the same day: a simple record takes the place of a `CHANGE` request that a second person approves, and the same is possible after a cancelled order. This is text only. The plan for the code is [STEP_11F2_PLAN](../phase-12/STEP_11F2_PLAN.md), which is part of this commit.

## Own choices (technical)

**"Moving" has the meaning that the end of the order already uses:** picked up and not returned. So a second parcel that reached the buyer counts as well. That is wider than the words of the question ("còn một kiện khác của đơn đang đi"), and it is on the safe side: the buyer has the goods.

**There is a way out.** A second parcel that was delivered never stops counting. Somebody then ends the request with `NOT_CARRIED_OUT`, and the usual rules of a refund are back. One person with the right to change orders can do that, as since step E2. The refund itself still needs a second person (L-4).

**Where the reason of a second order stands.** The founder's words are "ai tạo, lúc nào, vì sao" (who, when, why). The record names the review item, and the reason is the note of that item, because an erasure of the buyer has to be able to empty it.

**The order for later comments** (the newest one that takes them) is a technical choice as well. The question to the founder did not name it, and the ADR says so.

## Files changed
- Code: `order-changes/domain/cancellation.ts` (`blocksRefund`), `order-changes/application/refund-rule.ts` and `cancellation-standing.ts` (one helper says for both whether another parcel moves).
- Tests: `cancellation-rules-unit`, `cancellation-money`, `cancellation-races`, `support/interleave.ts`.
- Docs: ADR-016 and its appendix, `FINANCIAL_AND_COD_RULES.md` (L-8), `ORDER_APPROVAL_WORKFLOW.md` (§8e), `STEP_11E_PLAN.md`, `STEP_11F2_PLAN.md` (new), `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, `HANDOFF.md`, this record.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **With the code before the change** the first five new checks failed, as they should: two of the rules without a database, two about money, one forced pair.
- **Full API suite:** 1,779 passed, 16 skipped (they need Redis), 0 failed. Three more tests came afterwards, from the review. They pass with the other tests of their files (`cancellation-money` 24, `cancellation-races` 17).
- No-database suite 26 files / 351 passed, document tests 4; lint, types, architecture check and OpenAPI check without errors. The web and the database package did not change since step E4.
- **Forced pairs:** 17 pairs of flows about the same order, both ways round and stopped at each lock, 132 runs: no deadlock, and always the end of one after the other. In every pair each side was seen waiting for the other. New are the two pairs of a refund with a hold: one records it, one verifies it.
- **Deliberate faults:** 10 single faults in the rule and in the place that asks it, one after the other. The tests notice every one of them.
- **Not run:** end-to-end tests, the restore test BKP-01 and the mutation tests (CI only); `npm run db:verify-migrations` (not allowed for the agent, and nothing changed there).

## Review
Another agent read the change without changing anything. In the code it found no way around the rule and no missing lock. It named seven points in the documents, which were checked and corrected: two rows of the test catalogue, one sentence of the workflow, two sentences of T-11 that read as if the founder had decided them, the meaning of "moving", and the way out, which now also stands in L-8. Three of its four hints about tests became tests. The fourth, a race with the pickup of the second parcel, runs through the same code and the same lock as the pickup of the first one, which is already forced.

## Limits
- **LSC records money; it does not stop a transfer** that somebody makes at the bank.
- **A hold keeps the money until somebody decides about it.** In a shop with one person nobody can (11.E-B2). There nobody can approve a cancellation either, so the request is taken back, and then the usual rules apply.
- **A second parcel that was delivered** blocks the refund until somebody ends the request (above).

## Follow-ups
- **11.F part 2:** the second order itself.
- **After it:** a screen for the review queue, with a button for a new version (the founder's third answer).
