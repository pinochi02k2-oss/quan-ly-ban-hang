# Task Record — statement import: the amount-and-time line and the payment lock

## Plan
Founder (2026-12-18, "Sửa luôn"): the ONE-18 review (MEDIUM) said a line matched by amount and time takes its payment's foreign-key key share in `setMatch` before the order is locked, so it could deadlock with a writer that holds the order and then asks for the payment.

## Finding
- A fix was written (pre-locking the candidate orders of such lines with the others, in id order) and a test was written first: a writer holds the order FOR UPDATE, the import of a line without an order reference starts, waits, and then the writer asks for the payment FOR UPDATE (lock timeout 5 s).
- **The test passes against the code before the fix.** `reconciliation_items` has foreign keys to the order and to the payment, created in that order in migration 0018; PostgreSQL checks them in that order, so `setMatch` takes the order's key share first and waits there without touching the payment. The risk the review described does not occur.
- The fix was therefore **not kept** (it added locks and a new outcome, `CANDIDATE_NOT_LOCKED`, for no gain). Only the test is kept, as a guard of that order, with a comment saying why it holds.

## What changed
- `submission.test.ts`: one test (ONE-18, amount and time). TEST_STRATEGY ONE-18 row: the caveat replaced by the explanation.
- No source change.

## Local CI
- `npx vitest run test/submission.test.ts -t ONE-18`: 5 passed. Full `npm run ci` exit 0 (db 283, API 877 passed with 6 skipped, web 29).

## Reviews
No separate review: a test and a documentation line, no source change. The finding contradicts the earlier review's MEDIUM; the reason is stated above so it can be checked.

## Limits
- The guarantee rests on the foreign-key check order (trigger names follow constraint creation). A migration that recreated the order foreign key after the payment one would change it; the test would then show it.
- GitHub CI not yet run.
