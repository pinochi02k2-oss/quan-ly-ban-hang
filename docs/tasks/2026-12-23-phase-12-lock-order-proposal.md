# Task Record — Phase 12: ADR proposal for the audit lock and the order of locks

## Plan
After the version check (PR #141) and consolidation (PR #142), two findings of ADR-016 §6 stay open (CONS-1b, CONS-1e). They cannot be closed inside one flow: they come from the audit lock and from a missing order between comments, orders and stock. The coordinating session wrote a proposal with measurements. Documentation only: no code, no migration, no edit to an accepted ADR. The founder decides.

## What changed
- New `docs/phase-12/ADR_LOCK_ORDER_PROPOSAL.md`: a proposed ADR-023 with three decisions (LO-1 … LO-3), what stays open, risks, steps, test rows LOR-01 … 12 and four founder decisions.
- This Task Record.
- The test rows are inside the proposal. `docs/TEST_STRATEGY.md`, `PROJECT_STATUS.md` and ADR-016 are unchanged.

## How it was measured
All on 2026-12-23 in the main checkout, disposable PostgreSQL 16.16, on `ffab0bb` (`main` at `c5d7ba7` with PRs #142, #143 and #144). The recorder, the prototype and the forced tests were temporary files. They are in no commit.
- **Lock map:** the full API suite with a recorder of the SQL, once on the code and once with the prototype of LO-1 and LO-2. Each run: 1087 passed, 0 failed, 16 skipped (no Redis). Pairs of locks taken in both orders: 65 and 33.
- **Reads after the first audit entry:** all statements of the full suite. 9,064 transactions of 90 use cases write an entry (9,016 of them from the application). 15 use cases still change something afterwards, 12 of these also read something in between. Each of these reads was checked by hand, and the triggers on the tables written afterwards as well.
- **Three forced cases,** the same test on both versions: a policy change during a batch, the same new buyer in two batches, a withdrawal of consent during an automatic message. The code of today is right in all three; the prototype is wrong in all three, as the proposal says.
- **Waiting time:** an edit of an unrelated order, started 0.8 s after a batch of 300 comments, three runs each: 1.9–2.3 s and 0.010–0.022 s.

## Local CI
Documentation only: the documentation tests passed (4). Nothing else was run on this branch.

## Reviews
Three independent read-only reviews (Sonnet, separate contexts).
- **Round 1, on the first draft:** it found that LO-1 alone loses the protection of a consent that is withdrawn while a message is being sent.
- **Round 2:** "Not ready". It found the policy case, that consolidation must also lock products outside the lineup, and that the price of LO-3 was understated. All worked in. One claim was not correct: order lists do not use the stored summaries, they calculate anew.
- **Round 3, on the rewritten text:** "Ready with small fixes", 3 MEDIUM and 4 LOW, all worked in: a policy approval has to lock its rows in the same order as the flows that read them; the first version of a policy is not covered; one more case that only LO-3 closes; one more test that loses part of its meaning; an order among comments. It found no fourth gap.
- The fixes of round 3 were not reviewed again.

## Limits
- The map and the search show only what the tests run.
- The prototype does not contain the three fixes, so nothing proves them yet. LOR-06 to LOR-08 are for that.
- The 13 pairs of locks without a decision were not examined one by one.

## Found on the way, not changed
- **An erasure misses an order or a comment of the same customer that is being created at that moment** (forced test). It reports success, and name, phone number and address stay in the new order. A customer who is already erased can also get a new address or order, which can never be erased, because a second erasure is refused (found by reading). Both need a fix of their own.
- The start of a File B and the approval of a policy can deadlock (found by reading). The step of LO-1 closes this.
