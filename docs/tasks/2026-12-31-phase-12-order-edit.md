# Task Record: the screen to edit an order that no carrier has

Date: 2026-12-31. Branch: `phase-12/order-edit`, on top of `main` (`0a0b65a`). Migration `0068` (two indexes) and three new routes; no new permission. Nothing is deployed, and no schedule is switched on.

Decision: the founder chose this step on 2026-12-31 ("Màn hình sửa đơn"), after the screen for the comments that wait. Plan: [STEP_ORDER_EDIT_PLAN](../phase-12/STEP_ORDER_EDIT_PLAN.md). How it works: [ORDER_APPROVAL_WORKFLOW](../ORDER_APPROVAL_WORKFLOW.md) §8j.

## Why
An order from a livestream begins without an address, because nobody types one into a comment. An order without an address cannot be sent. Until now only the API could give it one, and the same holds for the shipping fee, a discount and the note for the carrier. So a shop could take orders with LSC and not send them.

## What changed
1. **The list of orders** comes in pages and says what each order still lacks. Whoever may see buyers also reads there who bought what. They get a tab with the orders without an address, and a search by the name or the phone number of the buyer.
2. **A page to edit an order,** `/app/order-edit`: the address, the goods, the shipping fee, the discounts and the note. After an address it leads on to the next order without one.
3. **A typed address is stored in one step,** with the buyer and in the order (`POST /orders/{id}/address`). With two calls the first could be carried out and the second not. The same route corrects an address that was wrong.
4. **What a change does to the approvals** is said before it: how many approved orders it undoes, or that the order drops out of the sending that runs. And how the order gets into the next version.
5. **The goods for an order** can be searched in the whole shop, not only in the livestream (`GET /orders/{id}/goods`). A line that waits can try the stock again.
6. **The table of a version** says in words why an order cannot be approved, how many have no usable address and who can enter one. Whoever decides about a version that was replaced meanwhile is refused, and the page loads the new one and says why.
7. **One message for each batch:** an approver who has not read the last one gets no second one. Every saved address makes a new version, so forty addresses would have been forty messages.

## Changed behaviour of the API
- `GET /orders` has pages (`nextCursor`).
- **A confirmed order takes no line by hand that the stock does not cover** (`409 INSUFFICIENT_STOCK`). Before, the line went in and waited; nothing would ever have given it its goods, and it held the whole order up.
- The quantity that a waiting line has tries the stock again. Before, the answer was 200 and nothing happened.
- **Two errors 500 are gone:** a zero byte in a text that PostgreSQL has to store (now `400 VALIDATION_FAILED`, on all routes; an encrypted text such as the street of an address is not looked at), and two first addresses of one buyer at the same moment.
- The message that an approval was undone no longer names the cause, which was an English note for the audit log.

## Corrected on the way
- **On a computer the amounts on the page of an order stood under the wrong name,** since that page was made on 17 December: a name and its amount were separate cells of a grid, so they shifted from the second row on.
- An order had two short codes: the first eight characters of its id on some pages, and ten characters in the files, on the parcel and in the bank transfer. Now it is the second one everywhere.
- After a lost connection the forms loaded the page anew, and the browser left it with everything that was typed. Now they keep it.

## Own choices (technical)
- **Which permission for what did not change.** The shop manager may edit orders but not see buyers, so they do everything but the address, and the page says who can enter one.
- **The two lists stay apart.** `GET /orders` says nothing about buyers, because the finance reviewer and the auditor read it. The one with names needs `customers.manage`.
- **The search ignores accents and does not depend on the language of the database.** By name it reads all buyers of the shop: 0.3 s with 40,000. An index for it would need an extension of PostgreSQL.
- **The edit page sends only what differs.** A higher version of an order alone ends the approvals of its livestream.
- **When somebody else has changed the order meanwhile,** the page shows the new state, and keeps what was typed only where the order still says what it said.
- **Every write of the page names the version of the order,** so pressing again after a lost answer is safe: it is refused. The form that adds goods then forgets the choice, because the next press would add it again.
- **No folder with `[ ]` in its name** for the new page, because the guard hook lets no agent stage a new file there.

## Files changed
- **API, new:** `orders/application/enter-address.ts` and `worklist.ts`, `customers/domain/buyer-search.ts`, `exports/application/version-outlook.ts`, `live/application/goods-for-order.ts`, `shared/infrastructure/db/unaccented.ts`.
- **API, changed:** in `customers` the use cases (`AddressBook`) with port and module; in `orders` the use cases, ports, repository, controller and module; in `exports` the port, repository and module; in `live` the ports, repository, controller, module and `review-queue.ts`; in `order-changes` the options; in `notifications` the messages, use case and repository; `problem-details.filter.ts`; `docs/api/openapi.json` and the web's `api-types.ts`.
- **Database:** migration `0068_order_lists.sql`; `verify-migrations.ts` knows it.
- **Web, new:** the folder `app/app/order-edit`; in `app/app/orders` the search, the table, the fields of an address, the form for one more line and the amounts; the forwarding routes `bff/order-search` and `bff/order-goods`; `lib/order-edit.ts`, `lib/address-form.ts`, `lib/approval-words.ts`; `testing/markup.ts` and `testing/stage.ts`, with which a test presses the buttons of a component without a browser.
- **Web, changed:** the pages of the orders, of an order, of its change request and of a version, the review queue; `use-write.tsx`; `lib/change-form.ts`, `holds.ts`, `review-queue.ts`, `order-changes.ts`, `reconciliation-lists.ts`; the short code of an order on every page that shows one; `globals.css`.
- **Tests, new:** `order-address`, `order-goods`, `order-lists` and `support/live-orders.ts` in the API; in the web `address-form`, `order-edit`, `approval-words`, `use-write`, `order-lists`, `order-edit` and `order-edit-steps`. **Changed:** `orders`, `waiting-orders`, `approvals`, `catalog`, `review-page`, `change-options`, `erasure-race`, `order-lock`, `order-write-paths`, `migration-plan`, `migration-0042`, `support/shop.ts`, `support/locks.ts` (a lock that a test holds is given back when the test ends); the web's `holds`, `review-queue`, `change-form` and `order-changes`; `approval.spec.ts` (E2E-04 for the new words, E2E-09).
- **Docs:** the plan, `ORDER_APPROVAL_WORKFLOW.md` (§8j), `API_SPECIFICATION.md`, `AUTOMATION_WORKFLOWS.md` (§8), `DATABASE_DESIGN.md` (§4), `DEPLOYMENT_AND_OPERATIONS.md` (§3, point 15), `SECURITY_AND_PRIVACY.md` (§3.3), `TEST_STRATEGY.md`, `PROJECT_STATUS.md`, `HANDOFF.md`, this record. **ADR-016 gets one row** in the table of the write paths (§3.1), for `EnterOrderAddress`; no rule of it changes. `PROJECT_STATUS.md`, `HANDOFF.md` and `TEST_STRATEGY.md` also say now that the screen for the comments that wait is merged (PR #171) and that E2E-08 passed.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **Full API suite:** 2,287 passed, 16 skipped (they need Redis), 0 failed.
- No-database suite 27 files / 606 passed, database package 8 files / 286 passed, web 22 files / 198 passed, document tests 4; lint, types, architecture check, OpenAPI check and the build of the web app without errors.
- **By hand:** every state of the pages was looked at in a browser on a throwaway database, on a computer and at the width of a phone. After the last corrections only what they changed was looked at again: goods after a lost answer, the addresses that are offered, the hint about more goods, and the data of the page for a shop manager.
- **Deliberate faults:** 191 single faults in the code of the server and 340 in that of the web, put in one at a time: at least one test notices each. Of these, 7 and 31 were not noticed at first, and tests were added for them. One more changes nothing that can happen and was taken out of the list.
- **Not run:** end-to-end tests (E2E-09 is new), the restore test BKP-01 and the mutation tests (CI only); `npm run db:verify-migrations` (not allowed for the agent, so it has not looked at `0068`; the tests build their databases with that file).

## Review
Eight agents read this step: two the plan, two the code of the server, three that of the web, and one compared the documents with the code. None of them changed anything. Every point was checked in the code. What it changed is in §7 of the plan. The most important ones:
- a correction could be written over another address of the buyer, when a colleague had sent the order there meanwhile;
- the amounts under the wrong names (above);
- `approved` counted an order twice when the livestream had two open batches;
- an order that waits for its turn in a running sending could be edited without a warning;
- the table of a version ticked an order again that the approver had left out, when the next version came;
- after a lost answer the same goods could be added twice;
- the address stood in the data of the page for a shop manager, who may not see buyers.

## Limits
- **Every saved change after the end of a livestream makes a new version** with its files: about 0.17 s of the worker and 210 KB with 200 orders. A hundred addresses make up to a hundred versions, of which only the last one can be approved.
- **An order made by hand** has no livestream and cannot be sent through LSC. It can be edited.
- **An order older than 60 days** does not count as one that waits. As long as no other order of its livestream waits, nobody can ask for a version, though the page says that somebody has to.
- **The search by name reads all buyers of the shop** (above). A buyer whose name stands only in an order, and not with them, is not found by it; by the phone number they are.
- **A line that waits can get goods that the shop has stopped selling meanwhile,** as with a consolidation.
- **A button that is switched off after a save loses the keyboard.** All forms of LSC do that.

## Follow-ups
- Waiting a moment before the next version is made while many orders are being edited.
- The page of a version still has English reasons on the web: in its history ("regenerated after: order changed"), and beside a decision that was undone.
- Better reading of comments, and screens for payments, livestreams and goods: offered on 2026-12-31 and not chosen.
