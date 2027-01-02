# Phase 13, step 13.E1 — the screens for goods and livestreams (step plan)

**Status:** approved as proposed by the coordinating session on 2027-01-02 (a technical decision), with all five answers of §7 and the conditions of §8. 13.E1a is being built. Part 13.E1 of the [plan of Phase 13](PHASE_13_PLAN_PROPOSAL.md) §1.

**In short.** A shop cannot enter its goods or run a livestream without somebody who works with the API. This step gives it the pages: products with their variants, prices and stock; a livestream with its live codes, its start and its end; typing comments in; and the two accounts without which the rest leads nowhere, the channel of a livestream and the account at the carrier. At its end one path in the browser goes from a new product to a parcel of the simulated carrier.

No migration. The API changes in four small places (§3.1), because the pages would lose data or hide it without them.

---

## 1. How it is today

| Subject | Fact | Code |
|---|---|---|
| Goods | Routes for products and variants exist, with versions. There is no page | `catalog.controller.ts` |
| The list of products | At most 200, by name, without a search and without a next page. A shop with more cannot reach the rest | `listProducts` |
| **Stock** | A person sets the number that is left. Orders take from the same number, and that **does not raise the version** of the variant. Somebody sees 20, three are sold, they save 25: LSC now believes in 25 and not in 22. Nobody is told, and the shop sells three pieces that it does not have | `updateVariant`, `takeStock` |
| The channel | A livestream needs a social account. Only `integrations.manage` may list them, and the live operator, whose work this is, does not have it. They can create a livestream only if somebody tells them an id | `SocialAccountsController.list` |
| Live codes | Can be added, also while the livestream runs, and **never removed or changed**: the role of the application may not delete or update them | migration 0017 |
| Comments | The list gives the **oldest** first, 500 at most. In a longer livestream nobody sees the new ones | `listComments` |
| Typing in | Each call has a key, so a repeat after a lost answer orders nothing twice | `ImportComments`, `@Idempotent()` |
| Who a typed comment belongs to | Without an id of the platform the buyer is known by name only. Two buyers with the same name are one buyer for LSC | `name:` in `ImportComments` |
| Making a livestream | A repeat after a lost answer makes a second one. Nothing removes it | `CreateLivestream` |
| Making a product | The same, unless it has a variant: then the SKU is taken, and the repeat is refused | `SKU_ALREADY_EXISTS` |
| Channel by hand | `MANUAL` is real by definition and needs no connection. Accounts of a platform are only possible as simulated ones | `ConnectSocialAccount` |
| The carrier | A simulated account with a pick-up address can be created where simulators are allowed: on a developer's machine, in tests, and on staging after 13.I. There is no page | `ConnectShippingAccount` |

**Who may do it** (roles of a shop; an operator gets each permission from the shop, except `integrations.manage`, which cannot be given):

| | Owner, admin | Live operator | Order staff, customer service | Shop manager |
|---|---|---|---|---|
| see goods (`catalog.read`) | yes | yes | yes | yes |
| change goods (`catalog.manage`) | yes | no | no | no |
| livestreams (`live.manage`) | yes | yes | no | no |
| accounts (`integrations.manage`) | yes | no | no | no |

---

## 2. What people will see

1. **Hàng hoá** (`/app/goods`, for everybody with `catalog.read`): a list with a search by words (name, SKU, size, colour; accents ignored), pages, and a tab for goods that are no longer sold. Each row: name, variants, price, and what is left. "Hết hàng" stands out.
2. **One product** (`/app/goods/product?id=…`):
   - name, description, "Ngừng bán" and "Bán lại";
   - each variant with its size, colour and the like, its price and its weight;
   - **the stock as a change:** "Còn 17. Thêm hoặc bớt: +5". The page shows what will be left. So goods that are sold in the same minute are not lost. Whoever counted the shelf types the difference, and the page says so;
   - a further variant; the page offers the names of the attributes that the others have;
   - a change of the price says that it counts for new order lines only.
   Who may not change goods reads the same page without forms.
3. **A new product** (`/app/goods/new`): the name and at least one variant in one form. So a repeat after a lost answer is refused by the SKU, and the page says "SKU này đã có" with the way to the list.
4. **Livestream** (`/app/livestreams`, `live.manage`): the livestreams, the newest first, with state and channel; a form for a new one: title, channel, time. Without a channel the page says who can create one and where.
5. **One livestream** (`/app/livestreams/live?id=…`):
   - **before the start:** its live codes, a form "mã + hàng" with the search of point 1, and "Bắt đầu". A start without a live code asks first, because every comment would go to a person;
   - **before a code is saved** the page shows which goods it will stand for, with picture-free but full words (name, sizes, price), because a wrong one cannot be taken back (§6);
   - **while it runs:** the codes with what is left, the form for comments, and the comments, the newest first: who, what, and what came of it ("đã lên đơn", "chờ người xử lý" with a link for those who may, "không phải đặt hàng"). A button loads the new ones; nothing reloads by itself while somebody types;
   - **the end** asks first and says what follows: LSC shares the stock, makes the version and asks for approval, and no comments can be typed in after it (13.H will change the last point);
   - **after the end:** how far that is, and the links to the orders, to the comments that wait and to the version.
6. **Typing comments in:** lines of "tên khách" and "bình luận", as many as needed, one button. Or pasting: one comment per line as "tên: bình luận", with a look at what LSC understood before it is sent. After it: how many became orders, how many wait, how many were nothing. The page says that two buyers with the same name are one for LSC, and to write the name as on the platform.
7. **Cài đặt shop** (`/app/shop-settings`, `integrations.manage`), two sections:
   - **Kênh bán:** the channels; "Thêm kênh nhập tay" with a name; "Ngừng dùng";
   - **Hãng vận chuyển:** the accounts; a new one with carrier, name and the pick-up address (the fields of the address form of the order page); "Ngừng dùng". Today only simulated ones are possible, and the page says so: "Hãng thật chưa kết nối được". Each is marked "Mô phỏng". Where simulators are refused, the page says that, too.
8. Everything simulated carries its mark on all these pages.

Every refusal has a Vietnamese sentence that says what to do. No code of an error is shown. All pages work at the width of a phone; the comment form is made for one.

---

## 3. What will be built

### 3.1 The API (no migration, no new permission)
- **`PATCH /variants/{id}`** also takes `stockChange`, a whole number other than 0, and not together with `sellableQty`. It adds to what is left at that moment. Below 0: `409 INSUFFICIENT_STOCK`, and nothing changes. The version rule stays, and the version goes up, so a repeat after a lost answer is refused with `412` and adds nothing twice. The audit record says before, after and the difference. `sellableQty` stays as it is for other callers.
- **`GET /products`** also takes `q` and `cursor`, as the lists of orders do. The words are compared as in `GET /orders/{id}/goods`, with the same SQL.
- **`GET /livestream-channels`** (new, `live.manage`): the active social accounts with id, name, platform and `isSimulated`, and nothing else: no external id and nothing about secrets.
- **`GET /livestreams/{id}/comments`** also takes `order=newest` and `cursor`. Without them it answers as today.

### 3.2 The web
- The pages of §2, and three entries of the navigation: "Hàng hoá" (`catalog.read`), "Livestream" (`live.manage`), "Cài đặt shop" (`integrations.manage`).
- No folder with `[ ]`; the id is in the query.
- The forms use `useWrite`, `KeepsTyped` and `useTyped`, as the order page does: what was typed survives a lost connection and a page that loads anew, one attempt at a time, the same key for a repeat. `useWrite` sends to `/bff/order-changes/<name>` today. The new writes get one route of their own, `/bff/goods-and-live`, with the name of the write in the body, because a folder for it may not have brackets. `useWrite` takes the place as a parameter; nothing changes for the pages that exist.
- The browser gets of a comment only name, text, time and state: not the id of the buyer on the platform and not the result of the parser.
- Prices go as strings of digits. The page computes no money. "What will be left" is a number of pieces, and the API decides.

### 3.3 Two pull requests

| | What | Why apart |
|---|---|---|
| **13.E1a** | goods, channels, livestreams, comments, the four API changes | this is the daily work, and is useful alone |
| **13.E1b** | the carrier account with its pick-up address, and the path of E2E-10 up to the parcel | it needs 13.I on staging, and nothing of E1a waits for it |

Both on `phase-13/goods-and-livestreams`, or the second on a branch on top of it.

---

## 4. What the gate walk needs that has no page

Point 2 of the gate (§5 of the plan of the phase), step by step. "Today" is what the web has.

| The walk needs | Today | Proposal |
|---|---|---|
| a shop with people: one who prepares and another who decides | only the command line adds members; the page for members shows them and gives two special roles | **not in this phase's pages.** The person who prepares staging makes the accounts with the command of the runbook. Inviting people by the web needs an API, mail and a rule about passwords: a step of its own. See question 3 |
| a channel for the livestream | no page | **13.E1a**, settings |
| a product | no page | **13.E1a** |
| a livestream, codes, start, end | no page | **13.E1a** |
| comments | no page | **13.E1a**, typed in. Comments from the simulated platform need signed calls; the walk does not need them |
| a question that gives no order | the comments that wait have a page | 13.D makes the question give no order; 13.E1a shows it |
| an order with an address | the order page | there |
| what the shop wants from buyers (deposit, who pays the shipping) | no page; the defaults apply (no deposit, the shop pays) | the walk can go with the defaults. **13.E2**: a section "Chính sách" in the settings for `shipping_fee` and `payment_rules`, because that is where a payment is recorded against them. The other policies (approval by the same person, AI, risk, follow-up, periods) later |
| a bank account for transfers and the QR code | no page | **13.E2**, settings |
| a payment | no page | **13.E2** |
| the approval and the files | pages | there |
| a carrier account with a pick-up address | no page; the version page says "Chưa có tài khoản vận chuyển" and no more | **13.E1b**, settings, and that sentence gets a link |
| a parcel that moves | the list of parcels only shows. The schedule that asks the carrier is off, nobody can press "ask now", and the simulator moves a parcel only when told by the API | **13.E1b**, on the page of parcels: "Hỏi hãng ngay" for each parcel (route exists), and for a simulated one "Cho kiện đi tiếp", which tells the simulator the next state (route exists, `integrations.manage`). See question 2 |
| a refund | no page | **13.E2** |
| a buyer who asks to be erased | no page | **13.C** and **13.E3** |

**The path "new product to sent order" (E2E-10)** belongs to 13.E1 as a whole, without a payment: an order that is not paid is sent with its COD. 13.E2 puts the payment and the refund into it.

---

## 5. Tests

Tests first. Those that need a database run on CI.

| ID | What |
|---|---|
| PRD-08 | `stockChange`: adds to what is left now, also when an order has taken pieces since the page was loaded, and when both come at the same moment; never below 0; refused together with `sellableQty`; a repeat with the old version changes nothing; the audit record |
| PRD-09 | The list of products: pages without a gap or a double, also for the same names; words with and without accents, by SKU and by attribute; archived ones only in their tab; only this shop |
| LIVE-05 | Channels for a livestream: with `live.manage` alone; only active ones of this shop; the answer has exactly four fields |
| LIVE-06 | Comments, the newest first, in pages, also with the same time; the answer without the new parameters is as before |
| GDS-W1 | What the forms for goods send, and only what differs; amounts, pieces and SKUs as people type them; the words for every refusal |
| GDS-W2 | The pages for goods in each state: no goods, nothing found, sold out, archived, without the right to change; what stays typed when a colleague or an order has changed the same variant |
| LIV-W1 | The forms of a livestream: a code in small letters, a taken one, goods that are no longer sold; the questions before start and end |
| LIV-W2 | Pasted comments: names with a colon, empty lines, a line without a name, more than 500; the look before sending is what is sent |
| LIV-W3 | The page of a livestream in each state; what the browser gets of a comment |
| SET-W1 | The settings: channels and carriers, with and without simulators, without the right; the pick-up address |
| NAV | The three entries, each only with its permission |
| E2E-10 | In a browser on CI: the owner makes a channel, a product with two variants and a carrier account; the live operator makes a livestream with a code, starts it, types comments, one of them a question, and ends it; staff enter the address; the manager approves and sends; the parcel of the simulator is there |

`PRD-08`, `PRD-09`, `LIVE-05` and `LIVE-06` are free numbers when this is written; they are checked again when the rows are added.

E2E-10 needs somebody with the role live operator in the setup of the tests.

---

## 6. Not in this step

- **Taking back a wrong live code.** It needs a migration (the application may not delete or change one) and a decision: what happens to the orders that the wrong code has made. Until then the page asks before it saves; before the start one can make another livestream; while it runs, the right goods get a further code. Proposal: into **13.H**, which has a migration anyway.
- **A change of title, channel or time of a livestream.** There is no route. The same place.
- Pictures of goods; a file with many goods; a further price for a livestream. No design.
- Comments of a real platform, a real carrier.
- Typing comments in after the end (13.H), and reading comments better (13.D). Nothing of `comment-processor.ts` or the parser is touched.
- Members, policies, bank accounts, payments, customers: §4.

---

## 7. Questions for the coordinating session

| # | Question | Proposed answer |
|---|---|---|
| 1 | The plan says "web only". May the API change in the four places of §3.1? | yes. Without the first one the page would make a shop sell goods that it does not have. The others are reading only |
| 2 | May a page move a parcel of the simulator ("Cho kiện đi tiếp")? | yes, for simulated accounts only, marked, and with the right that the route demands. Without it point 2 of the gate ends with a parcel that never moves |
| 3 | Members by the web are in no part of the phase | leave them out, and name it in the report of the phase, so the founder can choose it. The walk works with accounts that the command line has made |
| 4 | A wrong live code cannot be taken back. Into 13.H? | yes |
| 5 | The shop's policies and bank accounts as a part of 13.E2 | yes |

---

## 8. Conditions of the approval (2027-01-02)

- `stockChange` is one statement that adds to the stored number and refuses a result below 0. It never reads first and writes then. It stays apart from `takeStock` and `returnStock`, which 13.A changes at the same time.
- `/bff/goods-and-live` has a fixed list of names, each with its method and its path. Only ids that were checked go from the browser into a path.
- A livestream that was made twice after a lost answer: before the page sends again, it loads the list and shows the one that is there.
- Names and comments of buyers stand in no address, in no log of the web and in no text of an error.
- Words on the pages are short Vietnamese sentences without codes, and each refusal says what to do next.
- Two pull requests, E1a and E1b. `comment-processor.ts` and the parser stay as they are (13.D).

## 9. What was built otherwise (13.E1a)

- **A fifth small change of the API:** comments that are typed in together keep their order (LIVE-07). They had the same time and random ids, so chance decided which buyer got the last piece. Only the ids that `ImportComments` makes up changed.
- **`useWrite` loads no page anew after `401` and after a fault (`5xx`),** also on the pages that existed: the page would become another one, and what was typed would be gone.
- E2E-10 comes with 13.E1b, because it goes up to the parcel.
