# Phase 12 — the screen for editing an order that no carrier has (step plan)

**Status:** chosen by the founder on 2026-12-31 as the next step of Phase 12 (answer "Màn hình sửa đơn": address, notes, shipping fee, discount and goods of orders that were not sent). Written on the same day, corrected after two reviews of the plan, five of the code and one of the documents (§7). It says what was built; the evidence is in the [Task Record](../tasks/2026-12-31-phase-12-order-edit.md).

**In short.** An order without an address cannot be sent, and the web has no place to enter one. The shipping fee, the discounts, the notes and most changes of goods go through the API, too. This step gives staff a page to edit such an order, a list of the orders without an address that they can work through, and a search by the name or the phone number of the buyer.

It is the web part of FR-ORD-2 ("Edit items, recipient and address") for orders that no carrier has. For the others there are the requests of 11.E.

---

## 1. How it is today

| Subject | Fact | Code |
|---|---|---|
| Who gets an address by itself | An order takes the default address of the buyer when it is made. A buyer who comments for the first time has none, so their order has none | `ensureLiveDraft`, `defaultAddressId` |
| Entering one | Two calls: `POST /customers/{id}/addresses`, then `PATCH /orders/{id}` with the id of the address. When the second one fails, the buyer has the address and the order has none. When the answer to the first one gets lost and it is sent again, the buyer has the address twice | `AddCustomerAddress`, `UpdateOrder` |
| Whether the address is good | An invalid one blocks the approval. The API can check an order's address, but the web shows nothing of it before there is a version | `AddressValidator`, V-6 |
| Finding the order of a buyer | `GET /orders` shows the 50 newest (200 at most), without paging and without names. `GET /customers` compares accents, and finds a phone number only when it stands at the customer. Buyers from comments have none there: theirs is in the address | `ListOrders`, `ListCustomers` |
| Goods | The page of a comment can change the lines of an order of that buyer in that livestream. Without such a comment there is no page. The goods of the whole shop are a list by name, without a search | `order-lines.tsx`, `listProducts` |
| A line that waits for stock | It gets its goods at the next consolidation, and only in a draft. Sending the same quantity again does not try the stock | `UpdateOrderItem`, `ConsolidateLivestream` |
| Two people who save the first address of a buyer at the same moment | One of them gets an error 500: there can be one default address, and nothing makes them wait for each other | `customer_addresses_one_default` |
| What an edit does to a version | Each saved change makes the version of the livestream stale, also a change of an order that was left out of the approval. The approval ends for all its orders. The next version is made at once, with files and a request for approval, and every approver gets a message about it | `MarkStaleVersions`, `NotifyApprovalEvent` |
| Rights | Orders: `orders.manage`. Names, phones and addresses: `customers.manage`. In a shop everybody who has the second one has the first one, too; for an operator they are given one by one. The shop manager has only the first one | 0004, 0009, 0010 |

**Measured** with the statements of this step (disposable PostgreSQL 16.16 on the development machine, the role of the application with row-level security, one shop with 100,000 orders, 40,000 buyers with one address each and 12,000 variants; medians):

| | Without the indexes of §3.2 | With them |
|---|---|---|
| The 50 newest orders | 159 ms | 1.7 ms |
| A later page | 85 ms | 1.8 ms |
| The same list with buyers and goods | 223 ms | 3.6 ms |
| Orders without an address, 50 | 55 ms | 1.3 ms |
| The next one after an order | 56 ms | 1.7 ms |
| Orders of a buyer by phone | 163 ms | 60 ms |
| Orders of a buyer by name, accents ignored | 418–493 ms | 292–313 ms |
| Goods of the shop by words, accents ignored | 135 ms, by a frequent word 216 ms | the same |

With the first index alone, the orders without an address stay at 53 ms, because a shop has few of them and the list would read all orders to find them. That is what the second one is for.

One saved change of a livestream with 200 orders: 12 ms for the person, and 0.17 s for the worker that makes the next version with its files. A version takes 210 KB: 162 KB of frozen rows and 51 KB of files.

---

## 2. What people will see

1. **On the list of orders:** what each order lacks, further pages, and for those who may see buyers two more things:
   - a search: part of a name, with or without accents, or a whole phone number
   - a tab "Thiếu địa chỉ" with the open orders without an address, the newest first. Each row says who bought, what (with the live codes), for how much, when and in which livestream. A buyer who calls often has another name than on the platform; what they bought finds the order.
2. **A page to edit an order,** reached from the list with the buyers, from the page of the order and from the page of a comment. The table of a version and the list without buyers lead to it through the page of the order:
   - **who bought,** the livestream, the state, what is missing, and the other orders of this buyer;
   - **the address:** when the buyer has none, the form is open and the cursor stands in it. When they have some, one press sends the order to one of them. For an order that has an address there are two choices with plain names: "Giao đơn này tới nơi khác" and "Địa chỉ này bị sai, sửa lại". The page says at once when an address will block the approval, and why, and tells it apart from one that somebody should only look at;
   - **the goods:** quantity, discount, remove, add from the goods of the livestream or of the whole shop, and take the stock for a line that waits. For another colour: add the new one first, then remove the old one, so the buyer does not lose both. Whoever wants to remove the last line is shown the way to cancel the order;
   - **shipping fee, discount and the note for the delivery** in one form. The page says that the note is printed on the parcel;
   - **the money** as LSC computes it, after each change;
   - **what happens next:** after an address is saved, the link to the next order without one. Enter saves, and Enter goes on, unless the check has something to say about the address. When there is none left and the order lacks nothing else, the page says how it gets out: at the end of the livestream, with the version that LSC is making now, with a next version that somebody has to ask for, with a next one after the sending that runs, or not at all because the order has no livestream.
3. **When the livestream has approved orders that are not sent yet,** the page says before the first change how many of them would need a new approval, and that it is better to send them first. The forms open after one press on "Vẫn sửa".
4. **An order that a carrier has** cannot be edited here. The page says why and leads to the request of 11.E. A cancelled one shows only that it is cancelled.
5. **Whoever may not see buyers** (the shop manager) edits everything else, reads whether there is an address, and who can enter one.
6. **The approvers** get one message "Có lô đơn cần duyệt" for a livestream and not one for each saved address. Their table of a version says how many orders have no address, in words and not in codes. When theirs was replaced meanwhile, their decision is refused and the page loads the new one.

---

## 3. What will be built

### 3.1 The API
- **`GET /orders`:** `cursor` and `nextCursor`, as in the other lists. The list still holds no personal data.
- **`GET /order-worklist`** (new, `orders.read` and `customers.manage`): orders with the name of their buyer, the platforms, the title of the livestream, the lines with their live codes, and what they lack; the newest first, with `cursor`. Filters:
  - `missing=ADDRESS`: with a livestream (LSC cannot send the others), not cancelled, with at least one line that was not removed, and without an address;
  - `buyer=`: a phone number in any spelling, or words that all stand in the name of the buyer or in the name of a recipient of theirs. "Chị", "anh" and the like in front of a name do not count. A number is compared with the one of the customer, those of their addresses, and the ones frozen in orders;
  - `customerId=`: the orders of one buyer;
  - `after=<order>`: what comes after this order in the list. The edit page asks for one more with it.
- **`GET /orders/{id}`** also says `addressCheck`: what the check of a version would say about the address now (`VALID`, `NEEDS_REVIEW`, `INVALID`, with the reasons). It writes nothing.
- **`GET /orders/{id}/change-options`** also says `versions`:
  - `next`: how a change of the order gets into a version. `AT_THE_END` of the livestream; `BY_ITSELF`, because a version waits or is being made; `ON_REQUEST`, because the last one was sent; `BEING_SENT`: the order is approved and waits for its turn in a sending that runs; `NEVER`, because it has no livestream.
  - `approved`: how many orders of the livestream are approved and not on their way to the carrier. Any change ends that, so right after one the answer is 0, also before the worker has made the next version.
- **`POST /orders/{id}/address`** (new, `orders.manage` and `customers.manage`, If-Match with the version of the order): recipient, phone, province, ward, street. In one transaction it stores the address with the buyer and freezes it into the order.
  - An address that the buyer has already is not stored again, and an order that goes there already keeps its version: a higher one alone would end approvals for nothing. A repeat after a lost answer is refused with `412`, because the order has a new version by then; whoever then presses again with the new version stores nothing twice either.
  - With `corrects` (the address and its version) it corrects the stored one instead. Only the one that the order names, only while it is in use, and only in the version that the person saw: `409 ADDRESS_CHANGED` otherwise. It also takes out the old district.
- **`GET /orders/{id}/goods`** (new, `orders.manage`, in the module `live`, which knows the live codes): the goods that can be added, 50 at most, with live codes, price and stock. Without `q` those of the livestream. With `q` the active goods of the shop in which every word is found (live code, SKU, name, attributes; accents ignored): first those with the words standing alone ("A1" before "A12", size "M" before "mới"), then the livestream, then the rest.
- **`PATCH /order-items/{id}`** for a line that waits: when the quantity is named and is the same, the stock is tried again. When it is still short: `409 INSUFFICIENT_STOCK`, and nothing changes. Before this step the answer was 200 and nothing happened. A new discount alone tries nothing.
- **`POST /orders/{id}/items`** for a confirmed order: when the stock is short, `409 INSUFFICIENT_STOCK`, and nothing is written. Before this step the line went in and waited, and nothing would ever have given it its goods. In a draft it waits as before.
- **A zero byte in a text** is answered with `400 VALIDATION_FAILED` on every route. PostgreSQL cannot store one, and until now the answer was an error 500. An encrypted text, such as the street of an address, is stored as bytes, so nobody looks at it there.
- **The message to the approvers:** nobody gets another one about a batch as long as the last one is unread and nobody has decided about its version or a later one. There is none about a version that does not wait any more. The text does not name the version and the number of orders, because both would be out of date.

### 3.2 One migration, no new permission
`0068`: two indexes on `orders` for the lists, `(tenant_id, created_at DESC, id DESC)`, and the same for the few open orders without an address. No table, column or rule changes.

### 3.3 The web
- `/app/orders` with the tabs, the search and the pages. `/app/order-edit?id=…` for the edit page: no folder with `[ ]`, because new files there cannot be staged by an agent.
- The search goes from the browser to the web server as a POST, so that no name and no phone number stands in an address of the browser or in a log of a proxy before the web server. The browser keeps the text beside the entry of its history, for whoever comes back, until the search is closed.
- The fields of an address become one component that the form for a change of a sent order uses, too. New is a small box above the provinces and above the wards that filters while typing, without accents: every entry begins with "Phường" or "Xã", so typing the first letters into the list finds nothing. When one is left, it is chosen at once, and the page says so; as long as there are several or none, nothing is chosen, so nobody saves the ward that was there before. Enter in the box does not send the form. When nothing fits, the box says that the name may be an old one from before July 2025.
- The writes go through the forwarding route of step E4: the browser gets ids and refusals only.
- No raw code on the new page, and none in the table of a version. Only the error code of a carrier stays there, and is called one.
- An order has the same short code on all pages as in the files, on the parcel and in the text of a bank transfer: ten characters, and not the first eight of its id.

---

## 4. Own choices (technical, not for the founder)

1. **One route for the address and not two calls from the web.** Otherwise a lost connection leaves the address with the buyer only, and a repeat stores it twice. The parts of `AddCustomerAddress` and `UpdateCustomerAddress` move into a service that works inside a given transaction.
   - The order of the locks: customer, then order, as everywhere. Whoever writes an address takes the customer `FOR NO KEY UPDATE`, also in the two old routes. So two of them come one after the other, and the error 500 of §1 is gone. Comments and orders of this buyer do not wait for it.
2. **The first address of a buyer becomes their default,** as today, so their next orders have it from the start. For a further one there is a tick box.
3. **Correcting an address changes the stored one and this order.** Other open orders of the buyer keep what was frozen into them. The page lists them, and on their pages it says that the address of the buyer has been corrected since, with one press to take it over.
4. **The names of buyers are in a list of their own** and not in `GET /orders`, because the finance reviewer and the auditor read that one.
5. **`buyer=` stands in the query of the call from the web server to the API,** as `phone=` and `q=` of `GET /customers` do. The request log of the API holds only names of parameters (LOG-02).
6. **Names without accents are compared in SQL,** the typed text and the stored one by the same expression. It also reads names in decorated letters ("𝑳𝒂𝒏"), which are frequent on Facebook. No extension of the database and no index for it: 0.3 s for 40,000 buyers is enough for a search that somebody starts by hand.
7. **Taking the stock for a line that waits is a decision of a person,** as adding goods by hand is: nobody looks whether somebody else has waited longer. In a draft the next consolidation shares the stock again, the older comment first, and can take it back. The page says so.
8. **A line can be added to an order in any state that can be edited.** In a draft it waits when the stock is short, as before. A confirmed order takes only what the stock covers, whoever asks: the API refuses the rest, because the list of goods on the page can be older than the stock.
9. **The page never computes money.** It shows what the API answers. By default the shop does not collect the shipping fee, so a fee does not change the COD; the page says that this depends on the policy of the shop.
10. **When somebody else has changed the order meanwhile,** the page loads the new state and keeps what was typed, except where the order says something else by now: there it shows the new value, so that nobody undoes the change of a colleague by pressing again.
    - A correction of a stored address begins anew when somebody else has corrected the same one, and closes when the order goes elsewhere.
    - If the order has got an address by then, the button of the form says that it replaces that one.
11. **When an answer gets lost,** the page does not load anew: without a connection the browser would leave it with everything that was typed. Every write of this page names the version of the order, so pressing again is safe: what was stored already is refused with `412`. After that the form that adds goods forgets what was chosen, because a third press would add it again.
12. **An order that is older than 60 days** does not count as one that waits (`waitingOrders`, 11.F part 2). As long as no other order of its livestream waits, nobody can ask for a version, though the page says that somebody has to. A version that is made for another order holds it, too. Left as it is.

---

## 5. Tests

| ID | What |
|---|---|
| ORD-08 | The list of orders: pages without a gap or a double, also for orders with the same time; still without personal data |
| ORD-09 | The worklist: which orders are in it and which not (cancelled, without lines, with an address, without a livestream); the next one after an order; by name with and without accents ("Đặng" by "dang"), in any order of the words, with "chị" in front, by recipient, in decorated letters; by phone from each of the three places; an erased buyer is not found any more; only this shop; only with both permissions |
| ORD-10 | The address in one step: a first one, a further one, the default, one that the buyer has already; corrected, also when it was changed or put away meanwhile, belongs to somebody else or is not the one of the order; both rights are needed; a wrong phone or a locked, cancelled or unknown order stores nothing, also not with the buyer; a repeat stores nothing; at the same moment as an erasure, as another address of the same buyer by each of the other routes, and as another edit |
| ORD-11 | `addressCheck` against what a version says about the same order, for each reason that can come up with the places that are loaded; it writes nothing |
| ORD-12 | A line that waits takes the stock when it is there again; still short; only a discount; the last piece for two orders at once. A line more than the stock has: it waits in a draft, a confirmed order does not take it |
| ORD-13 | The goods for an order: livestream, whole shop, without accents, the order of the results, archived goods, more than 50, an order without a livestream; only this shop |
| CHG-40 | `versions` of the options against what a change of the order then does, in every state of the version; no approval is counted twice, or after a change, or for an order that is on its way |
| NTF-03 | Many saved changes, one message; another one after it was read, and after a decision, also when the message came later than the decision; none about a version that is old already; each approver by themselves |
| PRD-02 | A zero byte in a text or in the attributes of goods: 400 and not 500 |
| ORD-W1 to W8 | What the forms send, and only what differs; the words for every refusal and reason; the page in each state (no address, some, locked, cancelled, approved version, without the right to see buyers); the box above provinces and wards; the two searches; what a form does with each answer; what stays and what goes while somebody works on the page and others change the same order |
| HLD-W5, W6 | The code of an order; what an order lacks, in words |
| E2E-09 | In a browser on CI: staff find the order without an address by its buyer and in its list, enter the address and one more piece, and the manager approves the version that has both |

Deliberate faults and a review by other agents as in the steps before.

---

## 6. Not in this step
- **Another variant for a line in one step** ("đổi màu"). Two steps on the page, the new line first. The new line has the price of today.
- **Giving an address to all open orders of a buyer at once.** The page lists them.
- **Waiting a moment before a new version is made.** Whoever types 100 addresses after the end of a livestream makes up to 100 versions. With 200 orders that is 17 s of work for the worker and 21 MB; with 2,000 orders the same work is about ten times as much. Addresses that are entered before the end cost nothing. A rule like "make the next version when nobody has changed anything for a minute" changes when an approval can be given, so it needs a plan of its own.
- **Confirming an order by hand** on the web. An approval confirms it.
- **Orders without a livestream.** They can be edited here, but LSC cannot send them (no version holds them).
- **Reading a whole message of a buyer as an address, keeping half an address, and finding a new ward by its old name** from before July 2025. The last one needs an official table of old and new names, which LSC does not have.
- **Recording payments and refunds, livestreams, goods and customers** on the web: steps of their own.

---

## 7. What the reviews changed
**The plan.** Two agents read the first version, one against the code and one from the side of the people in a shop. Taken over, after checking each point in the code:
- the lock for writing addresses. The first version relied on one that does not keep two people apart;
- the list of buyers needs the right to read orders as well: an operator can have one without the other;
- the rules for correcting a stored address, and that a stored one is not stored twice;
- the message to the approvers is held back by versions and not by times: with times, a message that arrives late could have hidden a version that waits;
- the goods in the rows of the list, the other orders of the buyer, the warning about approved orders, what happens after the last address, the words for the two kinds of a new address, what the shop manager sees, Enter in the filter;
- a second index: with few orders without an address, a page would have read all orders of the shop.

Not taken over: marking an order as "somebody is typing this one", and a table that turns into cards on a phone. The other lists of LSC scroll sideways there, too.

**The code of the API.** Two agents, one for addresses and lists, one for versions, goods and messages. Taken over:
- `approved` counted an order twice when the livestream had two open batches, and orders that the carrier had already;
- while a sending runs, an approved order whose turn has not come can still be edited and then drops out of it. The page did not say so: that is `BEING_SENT`;
- of two stored addresses that are alike, the order now keeps the one that it has. The other one would have raised its version;
- the zero byte;
- more tests: two people who correct the same address at the same moment, one with the order and one with the buyer; the pages of each filter.

Not taken over: a line that waits can take the stock of goods that the shop has stopped selling meanwhile. The buyer ordered them before that, and a consolidation gives them, too.

**The web pages.** Two agents, one for correctness and one from the side of the people who use them; and I looked at every state in a browser, on a computer and at the width of a phone. Taken over, among others:
- **amounts stood under the wrong name** on a computer. The page of an order has had this defect since it was made (11.B, 17 December), so it is corrected there, too;
- a correction could be written over another address, when a colleague had sent the order there meanwhile; the choices 10 and 11 of §4 come from this;
- a table of a version that loads the next one ticked again what the approver had left out;
- a failed load looked like "nothing left to do" or like a missing right;
- the way to the next order without an address also for a buyer who does not answer;
- after a correction the page says that other orders of the buyer keep the old address;
- size and colour in the lines, and one word for the same thing everywhere ("Có món chờ hàng", "Chưa có món nào").

Not taken over: a button that is switched off after a save loses the keyboard. All forms of LSC do that; it needs one answer for all of them.

**Once more at the end.** One agent read the web pages with E2E-09 again, another one compared the documents with the code. Taken over:
- goods could get into the order twice: after a lost answer the second press is refused, the page loads the new version, and the third press added them again;
- the address stood in the data of the page, though not on the screen, for a shop manager, who may not see buyers;
- E2E-09 looked for a link by a name that it does not have;
- an address of the buyer that is written like that of the order is not offered any more. Taking it over would have ended approvals and changed nothing;
- the form that adds goods says when the livestream has more than it shows;
- about twenty sentences of the documents.

Not taken over: an address that somebody is typing stays when a colleague has given the order one meanwhile. That is choice 10 of §4: the page shows the other one, and the button says that it replaces it.
