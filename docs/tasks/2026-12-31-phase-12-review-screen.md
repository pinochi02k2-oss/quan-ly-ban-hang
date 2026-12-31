# Task Record: the screen for the comments that wait, with a button for the next version

Date: 2026-12-31. Branch: `phase-12/review-screen`, on top of `main`. No migration and no new permission; three new routes. Nothing is deployed, and no schedule is switched on.

Decision: the founder's third answer of 2026-12-29 ([Part 17 of the appendix of ADR-016](../ARCHITECTURE_DECISION_RECORDS/appendix/ADR-016-history.md)). Plan: [STEP_REVIEW_SCREEN_PLAN](../phase-12/STEP_REVIEW_SCREEN_PLAN.md). How it works: [ORDER_APPROVAL_WORKFLOW](../ORDER_APPROVAL_WORKFLOW.md) §8i.

## Why
LSC sends a comment to a person when it cannot turn it into an order line by itself, and every comment that comes after the end of a livestream. These comments had no screen: a shop could neither see them nor decide about them, and the second order of 11.F part 2 could be opened through the API only. A version for orders that came after the sending could only be made there, too.

## What changed
1. **A list,** `/app/review-queue`, in the menu for whoever may change orders: waiting, goods in an order, closed. A comment can be closed there after one question, but not one that sounds as if the buyer wants fewer goods, others or none, and not one that the buyer changed after it had become an order line.
2. **A page for each comment:** the text, also what it said before; what a person should notice; the orders of the buyer in this livestream with their lines; the goods with price and stock; and a button that says what will happen. The page learns all of it from one new route, `GET /review-queue/{id}`, which asks the functions that the decision asks and writes nothing.
3. **The form is filled in only with what LSC has understood word for word,** or with a guess of the AI that does not contradict the text and is marked as one. Whatever is doubtful stays empty.
4. **Orders that no carrier has can be changed on that page:** another quantity, a line less, a line more. The routes existed; the web had none of them.
5. **Which text was read.** A decision can say which text of the comment the person has read (`editSeq`). When the buyer has changed it since, it is refused (`409 COMMENT_CHANGED`). Before, nobody noticed.
6. **Orders that wait for a version** (`GET /waiting-orders`), above the list of comments and above the list of versions: those that could be sent, and new ones that could not, with what they lack.
7. **A button for the next version** (`POST /livestreams/{id}/next-version`), for whoever may make versions. It is refused when nothing waits or while the last one is still being made, so two people who press at the same moment make one.
8. **An accepted proposal of the AI** closes its item as resolved, by the person who accepted it, with the order and the line. Until now it read as closed without goods. A decision of a person that puts goods into an order names the order and the line as well.

## Own choices (technical)
- **The button follows the right to make versions,** not the one to run a livestream. So the shop manager and the order staff can press it, who could not start a consolidation before. The page says before what else it does: comments that LSC has not processed yet are processed, and the stock is shared again among the drafts of the livestream.
- **The parser did not change.** The first version of this step repaired it, because the form took over what it understood. That would have changed what LSC orders by itself during a livestream, in a step about a screen. Now the form has rules of its own (`careful-reading.ts`), and the mistakes of the parser are written down for a step of their own.
- **One comment still gives one line.** The other goods of a comment are lines by hand.
- **Whether an order could be sent is a short check in SQL.** The version has the full rules, so an order can be counted here and be refused there. When two orders wait for the same last piece, both count.
- **No folder with `[ ]` in its name** for the new pages, because the guard hook lets no agent stage a new file there. The page takes the id from the query.

## Files changed
- **API, new:** `live/application/review-queue.ts`, `live/domain/careful-reading.ts`, `live/domain/review-suggestion.ts`, `exports/application/waiting-orders.ts`.
- **API, changed:** in `live` the use cases, `comment-processor.ts` (`ordersOfAuthor`; the lineup also has name, price and stock), `apply-ai-review.ts`, `consolidation.ts` (`assertWanted`), `comment-parser.ts` (one constant is exported), ports, repository, controller and module; in `exports` ports, repository, controller and module; `customers` (`findByIdentity`) and `orders` (`ordersOfBuyer`); `docs/api/openapi.json` and the web's `api-types.ts`.
- **Web, new:** `lib/review-queue.ts` and the folder `app/app/review-queue`. **Changed:** `lib/change-form.ts` (the writes), `lib/reconciliation-lists.ts`, `lib/navigation.ts`, `lib/holds.ts`, the forwarding route `bff/order-changes`, `use-write.tsx`, the page of the versions, the page of an order, and `globals.css` (a button that waits looks like one that is switched off).
- **Tests, new:** `review-page`, `waiting-orders`, `review-suggestion-unit`, `support/buyers.ts`, and the web's two `review-queue` files. **Changed:** `later-orders` and `review-candidates-unit`; the web's `change-form` and `navigation`; `approval.spec.ts` (E2E-08).
- **Docs:** the plan, `ORDER_APPROVAL_WORKFLOW.md` (§8i), `API_SPECIFICATION.md`, `AUTOMATION_WORKFLOWS.md`, `DEPLOYMENT_AND_OPERATIONS.md` (§3, point 14), `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, `HANDOFF.md`, this record.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **Full API suite:** 2,159 passed, 16 skipped (they need Redis), 0 failed.
- No-database suite 27 files / 606 passed, database package 8 files / 286 passed, web 15 files / 103 passed, document tests 4; lint, types, architecture check and OpenAPI check without errors.
- **By hand:** the pages were looked at in a browser on a throwaway database, the last time after all corrections: the list, with a comment closed by the keyboard alone; the pages of five comments; one more order with its reason; and the button for the next version. No worker ran there, so the version itself was not made; E2E-08 does that on CI.
- **Deliberate faults:** 353 single faults in the code of the server and 159 in that of the web, put in one at a time: at least one test notices each. About eighty were not noticed at first, and tests were added for them. Five more change nothing that can happen and were taken out of the list.
- **Not run:** end-to-end tests (E2E-08 is new), the restore test BKP-01 and the mutation tests (CI only); `npm run db:verify-migrations` (not allowed for the agent; this step has no migration).

## Review
Two agents read the plan and three the code (the server, the web, the browser test); then one more read the corrected code, and one compared the documents with it. None of them changed anything. Every point was checked in the code. What it changed is in §7 of the plan. The most important ones:
- the form filled in one piece for "chốt 2 B7", and goods of the AI that the text did not name;
- the list offered to close a comment like "không mua nữa", which would have left the order as it is;
- the stock was compared with each waiting line of an order, and not with all of them together;
- a failure to read the orders that wait showed nothing at all;
- after the first corrections the form still took a size in digits for the number of pieces, and "m" (mình) for size M;
- for a comment that the buyer had changed, the page could lead to another order than the one that has its line.

## Limits
- **An order apart from its goods** (address, notes, fee, discount) cannot be changed on the web. An order without an address cannot be sent, and only the API can give it one.
- **What the parser gets wrong during a livestream** stays: "chốt 2 B7" gives one piece, a question gives an order, and a size that does not exist gives the only variant of that colour. The list is in §6 of the plan.
- **Words are guessed.** Whether a comment sounds like a cancellation follows a list of words. One that LSC does not know can still be closed in the list, after the question.
- **The next version shares the stock again,** so a draft can lose goods that it holds to somebody who wrote earlier.
- **A deadlock that is known stays** (CONS-1e; the order of the locks, LO-3, is not decided): when the platform sends an edit of a comment at the very moment in which somebody decides about it, PostgreSQL ends one of the two. Nothing of it is written then, and trying again helps.
- **An open proposal of the AI** stays in its own list when a person decides about its comment here.

## Follow-ups
- A screen to change an order that no carrier has, above all its address (proposed as the next step).
- Better reading of comments during a livestream (§6 of the plan).
- For the founder: whether comments can be entered by hand after the end of a livestream. Today they are refused (`409 LIVESTREAM_ENDED`), so a shop that types its comments in has no waiting comment for a buyer who writes afterwards.
