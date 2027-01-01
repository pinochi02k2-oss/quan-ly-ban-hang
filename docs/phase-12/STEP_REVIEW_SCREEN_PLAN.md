# Phase 12 — the screen for the comments that wait (step plan)

**Status:** decided as a step of Phase 12 by the founder on 2026-12-29 (third answer; [STEP_11F2_PLAN](STEP_11F2_PLAN.md) §1, Part 17 of the [appendix of ADR-016](../ARCHITECTURE_DECISION_RECORDS/appendix/ADR-016-history.md)). Written on 2026-12-31 and corrected on the same day, after two reviews of the plan, four of the code and one of the documents (§7). Built: [Task Record](../tasks/2026-12-31-phase-12-review-screen.md).

**In short.** LSC sends a comment to a person when it cannot turn it into an order line by itself, and since step E3 of 11.E also when the buyer's order is at the carrier already. These comments have no screen; everything goes through the API. This step gives staff a list, a page for each comment, and a button that makes a new version for orders that came after the sending.

---

## 1. How it is today

| Subject | Fact | Code |
|---|---|---|
| Who may decide about a comment | `orders.manage`: owner, administrator, shop manager, order staff, customer service, and the operators with these tasks. All of them may read orders and products, too | 0004, 0009, 0010 |
| The list | `GET /review-queue` gives the oldest items of one status, 100 or at most 200, with the comment. It has no title of the livestream and no next page, and reads each comment by itself | `ListReviewQueue` |
| One item | No route. Which goods are allowed, which orders the buyer has, and whether one of them takes the goods is known only by trying | `ResolveReviewItem` |
| An edited comment | It has its line already. While one of the buyer's orders takes goods, staff change that order by hand and dismiss the item. The routes for it exist (`POST /orders/{id}/items`, `PATCH /order-items/{id}`, `POST /order-items/{id}/remove`); the web has none of them | `REVIEW_NOT_ORDERABLE` |
| A comment with several goods | It gives one line at most (a hard rule: AUTOMATION_WORKFLOWS §1). Staff add the others by hand, with the same routes | `order_items_source_comment_uq` |
| A text that changes meanwhile | When a comment with a line is edited twice, the open item stays the same one. Nobody checks whether the person has read the second text | `openReview` |
| A proposal of the AI that a person accepts | It closes the item as "dismissed", though the goods are in an order | `closeOpenReviewsFor` |
| A new version after the sending | `POST /livestreams/{id}/consolidate` makes one, and needs `live.manage`: owner, administrator, live host assistant. The shop manager and the order staff do not have it, though they may make the next version of a batch (`batches.generate`). Each call makes one more batch with the same orders, and nothing says whether a livestream needs one | `ConsolidateLivestream`, `CreateBatchForRun` |

---

## 2. What people will see

1. **A new entry in the menu,** "Bình luận chờ xử lý", for whoever may change orders.
2. **The list:** who wrote what and when, in which livestream, and in plain words why it waits. Three tabs: waiting (the oldest first), goods in an order, closed without goods (both with the last decision first). After the end of a livestream every comment lands here, a "thank you" too, so an item can be closed from the list, with one question in between. Not one that the buyer changed after it had become an order line, and not one that sounds as if they want fewer goods, others or none: there the list leads to the page, because closing it would leave the order as it is.
3. **The page of one comment:**
   - the text; for an edited comment also what it said before
   - a warning when the buyer seems to cancel, names several goods, or has changed what they ordered
   - the buyer's orders in this livestream with their lines. An order that no carrier has can be changed right there: another quantity, a line less, a line more. For one that a carrier has there is the link to its page, where a change or a cancellation is asked for
   - the goods that are allowed, with price and stock. The button says what will happen: into this order, as the first order of the buyer, or as one more order with a reason
   - a second button to close the comment without goods, with a note if one likes
   - after the decision: which order got the goods, what is still missing before it can be sent, a way to add the other goods of the comment while that order still takes goods, and the next comment that waits
4. **Orders that wait for a version.** Above the list of comments and above the list of versions, for each livestream that has had a version and has none open: which orders could be sent, and which new ones cannot be sent yet and why. Whoever may make versions has a button there; the others read whom to ask. One button for the livestream and not one for each order.

---

## 3. What will be built

### 3.1 The API
- **`GET /review-queue`:** two statements for a page (the items, then their comments), with the livestream (id, title, status) and `nextCursor`. What waits comes the oldest first, what is closed with the last decision first. `outcome` says what became of a closed item, and `cancels` whether an open one sounds as if the buyer wants fewer goods, others or none. What the answer holds today stays.
- **`GET /review-queue/{id}`** (new, reads only, takes no locks; `orders.manage`):
  - the item, the comment and what it said before, the livestream;
  - the buyer's orders there, the newest first, with their lines, and for each the reason why it takes nothing, or none;
  - the allowed goods with price and stock;
  - `now`: what `resolve` would do: `INTO` which order, `FIRST`, `NEW_ORDER`, or nothing (`BY_HAND` for an edited comment while an order of the buyer takes goods; it names the order that has the line of the comment, or, when a carrier has that one, the order that takes goods). It asks the functions that the use case asks, as `change-options` does, so the web repeats no rule. The use case decides again under its locks;
  - whether the text sounds like a cancellation or a question, and which live codes it names;
  - goods and quantity to fill in the form, only where that is safe (§4 point 5);
  - for a closed item what happened, by whom, and which order got the goods.
- **`POST /review-queue/{id}/resolve`** gets one more field, `editSeq`: which text of the comment the person has read. When the buyer has changed it since, the answer is `409 COMMENT_CHANGED`, also when closing without goods. (Only a comment with a line waits on with a new text. One without is read again, and its item is closed: `409 REVIEW_ALREADY_CLOSED`.) Without the field nothing is checked, as today. The stored decision also names the order and the line.
- **An accepted proposal of the AI** closes the item as resolved, by the person who accepted it, with the order and the line.
- **`GET /waiting-orders`** (new, reads only, `orders.read`): the livestreams that have ended, had a version, and have none now that is open. "Open" means that the current version of one of their batches is generated, waits for approval, is approved, was rejected (it renews itself with the next change), or is being sent.
  - `ready`: orders that are not cancelled, have goods and an address, are not blocked because of money, and hold their goods or can get them from the stock now (only a consolidation gives them those). The waiting lines of an order for the same goods are added up. An order counts too that was left out of the version that was sent, also when the approver took it out: it is open until somebody sends or cancels it.
  - `unfinished`: the other open orders that have never been in a version, each with what is missing. Those that were in one are known from there.
  - Neither counts an order that a carrier has or may have, or that has an open hold. An order with an open request to change or cancel it is one that a carrier has.
  - `inTheMaking`: a consolidation ran less than an hour ago and its version is not there yet.
  - Only orders of the last 60 days, so that the query reads an index and old left-overs do not fill the page. The page says so.
  - One statement, so that a version that appears at this moment cannot slip through between two reads.
- **`POST /livestreams/{id}/next-version`** (new, `batches.generate`): a consolidation as today, but only when at least one order is `ready`. `ConsolidateLivestream` asks that under its lock of the livestream, so two people who press at the same moment make one batch: `409 NO_ORDERS_WAITING`, `409 VERSION_IN_THE_MAKING`.

### 3.2 The web
- `/app/review-queue` (list) and `/app/review-queue/item?id=…` (one comment). No folder with `[ ]`: new files there cannot be staged by an agent.
- The decision, the lines by hand and the new version go through the forwarding route of step E4. The browser gets ids and refusals only.
- The words for all reasons and refusals.

### 3.3 No migration, no new permission

---

## 4. Own choices (technical, not for the founder)

1. **The button has a route of its own, with the right to make versions.** On the page of the comments most people have `orders.manage`. With `live.manage` only the owner and the administrator among them could press it. `consolidation.completed` already follows `batches.generate`, and the catalogue of permissions calls it "Generate export batch versions". `POST …/consolidate` stays as it is.
   - What the shop manager, the order staff and the operators with these tasks gain is more than a new version: a consolidation also works off comments that LSC has not processed yet, and shares the stock again among all drafts of the livestream, the older comment first. Comments that wait for a person stay as they are. So a draft can lose goods that it holds. The same happens at every end of a livestream. The page says it before the button, and the audit log names who pressed.
   - The version has no creator, as after every consolidation, so SoD-2 (which looks at `regenerate`) does not stop whoever pressed. They still need the right to approve, which order staff do not have. A shop with one person needs that.
2. **Not `regenerate`.** It would make the next version of the batch that was sent, and "retry failed" would be refused there (STEP_11F2_PLAN §7 point 5). Somebody who does both at once gets two open versions with the same orders. No order can be sent twice then (DB-11).
3. **An edited comment changes no order by itself.** While an order of the buyer takes goods, `resolve` puts none into it for such a comment (`REVIEW_NOT_ORDERABLE`, as before). The person changes the lines by hand on the same page, first of all in the order that has the line of this comment, and then closes the comment. When no order takes goods, goods can go into one more order from here, and then the quantity is only what comes on top; the page says so. A new field that adds "the pieces on top" to an open order was planned first; it would add goods where the buyer wants others or fewer.
4. **The further goods of a comment are lines by hand,** through the route that exists. The hard rule stays: one comment gives one line. When the stock is short, such a line waits, and the whole order with it; the page says so before. To a confirmed order the page adds only what the stock covers: nobody gives a confirmed order its missing goods later. In the order of an edited comment, and once the first of several goods is in an order, the form for this stands open; elsewhere it stands behind one line of text.
5. **What the form fills in: only what LSC has understood word for word.** The parser of a livestream has to decide by itself and passes over what it does not know. Here somebody looks at the comment, so what is doubtful stays empty. An empty field makes a person read; a wrong one is accepted in a hurry. The rules stand in `careful-reading.ts` and `review-suggestion.ts`, apart from the parser, which did not change:
   - nothing at all when the text sounds as if the buyer wants fewer goods, others or none ("không mua nữa", "đổi ý", "bớt 1 cái"), asks a question or names several live codes, and nothing for an edited comment;
   - the goods, when every word of the text is known, exactly one variant has everything that it names, and no size or colour is left over ("A12 xanh XL" fills in nothing when there is no XL);
   - a word that can mean something else is a size or a colour only right after the live code, other goods, the quantity or a word like "size": "m" is "mình" as well, "s" is "shop", "vang" without its accents is "vâng". A size in digits counts after "size" or "số", and one with two digits right after the goods; "C3 2" can be size 2 or two pieces, so both stay empty. "2 XL" can be one 2XL or two XL and fills in nothing;
   - the quantity, when the text names one live code, every word of it is known, every number is understood and it is 1 to 10; without any number it is one. "-1" fills in nothing;
   - the stored proposal of the AI, marked as a guess, when words are unknown. It has to name one variant by itself, and together with the text the same one, so it may add to what the text says, but not contradict it. The quantity only when the text says the same;
   - "thôi" counts as "fewer goods, others or none" on purpose: "lấy 1 cái thôi" can mean one instead of two. The form stays empty then, and somebody reads it.
6. **Whether an order could be sent is a short check in SQL.** The version itself has the full rules, among them the judgement about the address. An order can be counted here and be refused there. When two orders wait for the same last piece, both count: the number is an upper bound.
7. **The number of waiting comments is not shown in the menu.** It would cost a query on every page.
8. **The list of closed items has no index of its own** (it sorts by the time of the decision). Fine for some ten thousand items; the index can come when a shop has more.

---

## 5. Tests

| ID | What |
|---|---|
| RVW-10 | The list: pages without a gap or a double also when several items have the same time, both orders, the livestream, what sounds like a cancellation, only this shop, only with the permission |
| RVW-11 | `GET /review-queue/{id}` against what `resolve` then really does, in every state of the buyer's orders and with a short stock (as CHG-34 for `change-options`); only this shop; it writes nothing |
| RVW-12 | A comment that is edited while somebody looks at it: `409 COMMENT_CHANGED` for both decisions, and the item stays open |
| RVW-13 | What the form fills in, without a database: every case of §4 point 5, about two hundred ways to write a comment, and that it never offers goods that are not allowed |
| RVW-14 | What a closed item says: goods into an order, one more order, closed by a person, an accepted proposal of the AI, a comment that was edited or erased meanwhile |
| EXP-23 | Which livestreams have orders that wait, and which not: before the end, before the first version, with every state of a version and with several batches; orders that are cancelled, without goods, address or money check, waiting for stock that is there again or not, at a carrier, held, kept late, with an open request, older than 60 days; only this shop |
| EXP-24 | The new version: with the right to make versions and without it; refused when nothing waits; a second press while the first is in the making, and an hour later; two at the same moment (one batch); then the whole way to a waybill of its own |
| RVW-W1 to W5, NAV-06 | What the forms send, and that the browser gets back an id or a refusal; a word for every reason and refusal; what the list, the page and their buttons say in each case, rendered from answers of the API; the warnings; the menu |
| E2E-08 | In a browser on CI: a comment after the sending, one more order with a reason, the new version, its approval |

Deliberate faults and a review by other agents as in the steps before.

---

## 6. Not in this step
- **The other fields of an order that no carrier has** on the web: its address, notes, fee and discount, and its lines without a waiting comment. An order without an address cannot be sent, and today only the API can give it one. It is the most useful step after this one. *Built as the next step: [STEP_ORDER_EDIT_PLAN](STEP_ORDER_EDIT_PLAN.md).*
- **Better reading of comments during a livestream.** While checking what the form may fill in, mistakes of the parser turned up. They were there before, and they concern what LSC orders by itself:
  - too few pieces: "chốt 2 B7", "B7 2" and "B7 hai cái" give one;
  - an order that nobody meant: a question ("B7 còn không ạ?") gives one, and so does "không mua B7 nữa". "đổi ý" and "bớt" are not seen as a cancellation either;
  - other goods: a size that does not exist ("A12 xanh XL") gives the only blue one, "A12 cái đó" the red one ("đỏ"), and "m lấy B7" is read as size M;
  - needless work: "2 bộ" and "bơ" are read as "bỏ" and go to a person as a cancellation.

  A step of its own, because it changes what LSC orders by itself. The careful reading of this step shows a way.
- **Recording payments and refunds** on the web.
- **Comments by hand after the end of a livestream** (`409 LIVESTREAM_ENDED`). A shop that types its comments in has no waiting comment for a buyer who writes afterwards, and so no second order. A question for the founder when this screen is there.
- **A screen for the proposals of the AI.** The page of a comment shows them as filled-in values. The proposal itself stays open in its own list when a person decides here, as today.

---

## 7. What the reviews changed
Two agents read the first version, one against the code and one from the side of the people in a shop. Taken over, after checking each point in the code:
- a text that sounds like a cancellation fills in nothing, whatever the stored reason says, and the same for changed or fewer goods;
- lines can be changed and removed on the page of the comment; the first version could only add;
- the check whether a text has changed;
- accepted proposals of the AI under the right tab;
- "no open version" is spelled out by states, the check is one statement, and a run without a version blocks the button for an hour at most;
- new orders that cannot be sent yet are listed with what is missing, and orders that wait for stock count when the stock is back;
- what else a consolidation does is said before the button.

Not taken over: leaving out orders that the approver took out of an earlier version. They are open, and somebody has to send or cancel them.

Three more agents read the code: the server, the web, and the browser test. Taken over, again after checking each point:
- **the form filled in too much.** It took over what the parser understood, so "chốt 2 B7" was filled in as one piece, and a proposal of the AI could name other goods than the text. The first version changed the parser for this and with it what LSC orders by itself during a livestream. Now the parser is as before, and the form has rules of its own (§4 point 5);
- more words for "fewer goods, others or none", and no quick "close" in the list for such a comment or for an edited one;
- the stock is compared with the waiting lines of an order together, not with each of them;
- "cannot be sent yet" stands only at orders that can still be changed; goods that the stock does not cover cannot be added to a confirmed order from the page; the field for a quantity follows when somebody else changes the line;
- the keyboard keeps its place when a question opens and closes, and each button says whose comment it closes;
- when the orders that wait cannot be read, the page says so instead of showing nothing;
- the browser test waits for the page and for the answer before it goes on.

Another one read the corrected code, and one compared the documents with it. Taken over, each point checked:
- the form still filled in goods that the text did not mean: a size in digits was taken for the number of pieces and the other way round, "m" (mình) for size M, "vang" (vâng) for yellow, and a proposal of the AI could count although it did not name the goods by itself. The rules above are the stricter ones;
- more ways to write "không", more words for a cancellation, and the signs for one (❌, 🚫);
- for an edited comment the page names the order that has the line of it. Before, it could lead to another order of the buyer, and with one more order it did not say that only goods on top belong there;
- when no goods can be chosen for a comment, the page says so instead of showing an empty list;
- the keyboard also keeps its place while something is sent;
- sixteen places in the documents were not exact, most of them about what happens when the buyer changes a comment and about which livestreams have orders that wait.

Not taken over: "thôi" stays a word for a cancellation, for the reason above.
