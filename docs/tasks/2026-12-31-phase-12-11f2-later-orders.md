# Task Record: 11.F part 2, one more order for goods that come after the sending (T-11)

Date: 2026-12-31. Branch: `phase-12/11f2`, on top of step E4 of 11.E and the refund rule 11.E-B16. Migration `0067_later_orders.sql`, no new route. Nothing is deployed, and no schedule is switched on.

Decision: the founder's answers of 2026-12-29 ([Part 17 of the appendix of ADR-016](../ARCHITECTURE_DECISION_RECORDS/appendix/ADR-016-history.md)). Plan: [STEP_11F2_PLAN](../phase-12/STEP_11F2_PLAN.md). How it works: [ORDER_APPROVAL_WORKFLOW](../ORDER_APPROVAL_WORKFLOW.md) §8h.

## Why
A buyer writes "one more A12" when their order is at the carrier already. Since step E3 such an order takes nothing any more, so the comment could only be dismissed. An order made by hand was no way out: it has no livestream, so it gets into no version, and LSC cannot send it.

## What changed
1. **A second order.** Whoever resolves a review item can say `newOrder` and why. LSC makes one more order for the same buyer in the same livestream, takes the goods from the stock at once, and writes down who opened it beside which order. It is a draft like any other, with an approval, a parcel and a COD of its own. The first order stays as it is.
2. **When.** Only when none of the buyer's orders in this livestream takes the goods: a carrier has them or may have them, a hold is open, or they were cancelled. Otherwise the answer is `409 ORDER_TAKES_GOODS`.
3. **Where a line goes.** Until now every comment looked at the buyer's first order only. Now it goes into the newest one that takes it: from the rules, from the AI and from a person. The rules for a single order did not change.
4. **An edited comment.** When none of the buyer's orders there takes goods any more, what the edit adds can go into a new order. Before, nobody could add it.
5. **`GET /orders/{id}`** says beside which order a later one was opened, and which later ones there are. The page of an order shows it.
6. **`POST /orders`** refuses a `sourceRef` that begins with `live:` or `review:`. LSC finds its own orders by these.

## Own choices (technical)
- **The number.** Each later order has one: 2 for the second, 3 for the third. "Newest" is the highest number, not the latest time, because the number is given under the lock of the livestream.
- **The record is checked by the database** when it is written: both orders and the review item are of one buyer and one livestream, the new order was made for this item, the first order is as the record says at this moment, and the acting user. That none of the orders took the goods is the rule of the code.
- **The reason stands in the review item,** not in the record. There an erasure of the buyer and the retention of the comment empty it. It may hold no phone number and no e-mail address, because the page of the order shows it.
- **No order without its goods.** When the stock is short, no order is made. A draft that only waits would help nobody.
- **All orders of the buyer in the livestream are locked** before one is chosen, by ascending id as everywhere (X-2).

## Files changed
- **Database:** `0067_later_orders.sql`, and its name in the list of `verify-migrations.ts`.
- **API:** `live/application/comment-processor.ts` (`orderLine`, `laterOrderLine`, `takerOf`), `live/application/use-cases.ts` (`ResolveReviewItem`), `live/interface/http/live.controller.ts`, `orders/application/order-service.ts` (`lockOrdersOfBuyer`, `openLater`), `ports.ts`, `use-cases.ts` (`GetOrder`), `orders/infrastructure/pg-order.repository.ts`, `orders/interface/http/orders.controller.ts`; `docs/api/openapi.json` and the web's `api-types.ts`.
- **Web:** `orders/order-links.tsx` (new) and the page of an order.
- **Tests:** `later-orders`, `later-order-races` and the web's `order-links` (new); `erasure-race`, `order-write-paths`, `review-candidates`, `review-candidates-unit`, `support/interleave.ts`; the lists of migrations and functions; `migration-0063` and `migration-0066`, whose application of today now reads a table that comes later.
- **Docs:** ADR-016 (§3.1 and §3.3), `ORDER_APPROVAL_WORKFLOW.md` (§8h), `AUTOMATION_WORKFLOWS.md`, `API_SPECIFICATION.md`, `DATABASE_DESIGN.md` (DB-24), `EVENT_CATALOG.md`, `SECURITY_AND_PRIVACY.md`, `DEPLOYMENT_AND_OPERATIONS.md`, `TEST_STRATEGY.md`, the plan, `PROJECT_STATUS.md`, `HANDOFF.md`, this record.

## Tests actually executed (main checkout, disposable PostgreSQL 16.16)
- **Full API suite:** 1,841 passed, 16 skipped (they need Redis), 0 failed.
- No-database suite 26 files / 352 passed, database package 8 files / 286 passed, web 13 files / 54 passed, document tests 4; lint, types, architecture check and OpenAPI check without errors.
- **Forced pairs:** 16 pairs of flows, both ways round and stopped at each lock, 223 runs: no deadlock, and always the end of one after the other. In every pair each side was seen waiting for the other. A person opens a second order while the first one is sent, held, freed, cancelled, changed or picked up, while the same buyer orders more, while the last piece goes to somebody else, and while a version is decided.
- **Deliberate faults:** 94 single faults in the code and in the migration, one after the other. Eight slipped through at first: goods that are not sold any more, the lock of the buyer, an order or an item of another buyer or livestream in the record (three), emptying the table, and two about the rights of the application. The tests became stricter, and now they notice every one of the 94.
- **Not run:** end-to-end tests, the restore test BKP-01 and the mutation tests (CI only); `npm run db:verify-migrations` (not allowed for the agent). The page of an order with its new links was not opened in a browser.

## Review
Two other agents read the change without changing anything. Every point was checked in the code.
- **The code and the migration.** No way was found in which goods get into the wrong order or are counted twice. One point became a rule of the database: the record did not compare the buyer of the review item. One is a deadlock that is known (CONS-1e) and can now also happen with an edited comment; the plan says so in §5.4. One was right in the code but badly explained: an edited comment while one of the buyer's orders is open. The last is meant that way: a `note` without `newOrder` is refused.
- **The documents.** Fifteen points, all corrected. Two of them became tests: a confirmed second order that is passed over for the first one, and an item of another shop.

## Limits
- **There is no screen for the waiting comments.** Until the next step this goes through the API.
- **After the end of the livestream LSC adds nothing by itself,** also not to an open second order: every comment that arrives then waits for a person. It can only come from the platform, because an import by hand is refused after the end.
- **Somebody has to start a consolidation** when the version of the livestream was sent already. The web has no button for it yet.
- **A deposit stays with the first order.** Moving it is not possible, and neither is putting two open orders of a buyer together.
- **An order made by hand** still has no livestream and cannot be sent through LSC.
- **A deadlock that is known stays** (CONS-1e; the order of the locks, LO-3, is not decided). When the platform sends an edit of a comment at the very moment in which somebody resolves it, PostgreSQL ends one of the two. Nothing of it is written then, and trying again helps. New is only that it can also happen with a comment that has its line already.
- **The consolidation shares the stock again,** the older comment first. The new order can lose its goods to somebody who wrote earlier and still waits.

## Follow-ups
- **The next step:** a screen for the waiting comments, with a button for a new version (the founder's third answer of 2026-12-29).
