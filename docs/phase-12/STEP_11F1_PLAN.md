# Phase 12 — 11.F part 1: review items accept only allowed variants (step plan)

**Status:** approved on 2026-12-22. The coordinating session approved D-1 to D-6 as recommended (a) and decided D-7 as (b), in a pull request of its own that comes first (`fix/idempotency-path-params`, `8ae6628`). The founder answered FQ-1 and FQ-2 the same day, relayed by the coordinating session: "Đồng ý cả hai", to both recommendations. Code was read at `156cf00`. No test was run for this plan.

**Governing text:** [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md) §3.3 "Change requests and review items", point 7 (OPEN-10), and [PHASE_12_PLAN_PROPOSAL.md](PHASE_12_PLAN_PROPOSAL.md) §1, 11.F part 1.

**In scope**
1. Resolving a review item with `CREATE_ITEM` accepts only one of the parser's `candidateVariantIds`, or, when there are none, a variant from the livestream's lineup.
2. The resolve route requires an `Idempotency-Key`.

**Out of scope:** the `content_version` bump (part 1b, with 11.D); `409 REVIEW_AFTER_SUBMISSION` and the second linked order (part 2, after 11.E).

---

## 1. Today's behaviour

| Subject | Fact | Code |
|---|---|---|
| Resolve | `ResolveReviewItem` locks the item, the comment and the livestream, then calls `orderLine` with whatever variant the caller sent. **Any active variant of the shop is accepted**, even one that was never in the livestream | `live/application/use-cases.ts:333–347` |
| Refusals | `404`; `409 REVIEW_ALREADY_CLOSED`; `409 REVIEW_NOT_ORDERABLE` (an edited comment that already has a line); from `orderLine`: `409 VARIANT_NOT_SELLABLE` (unknown or archived variant or product), `409 ORDER_NOT_DRAFT` | `use-cases.ts:336–345`; `comment-processor.ts:84–91` |
| Candidates | Stored in `live_comments.parse_result`. Filled for `VARIANT_AMBIGUOUS` and `QUANTITY_UNUSUAL`; empty for `UNKNOWN_CODE`, `MULTIPLE_ITEMS`, `CANCEL_REQUEST` and `NO_SELLABLE_VARIANT` | `comment-parser.ts:97–130` |
| No candidate list at all | `parse_result` is null for a comment that arrived when the livestream was not live. It has kind `ORDER` and no list when the parser was sure but the line was refused | `comment-processor.ts:120`, `:135–139` |
| AI | An AI attempt keeps the parser's candidate list (`...rules`) and only adds reasons | `comment-processor.ts:151–182` |
| Edited comment | An edit clears the parse result, closes the open item and parses again in the same transaction, so an open item always goes with the current candidates | `comment-processor.ts:50–58`; `pg-live.repository.ts`, `applyEdit` |
| Idempotency | None on this route. The row locks already stop a second line: the loser gets `REVIEW_ALREADY_CLOSED`, and `order_items` is unique per source comment | `live.controller.ts:161–168`; `0014_orders.sql:67` |

### Callers of the resolve path
| Caller | Effect of this step |
|---|---|
| `POST /review-queue/:id/resolve` | The only HTTP way in. It gets both rules |
| **Web** | **No screen uses it.** `/review-queue` appears in `apps/web` only in the generated `api-types.ts`. So nothing sends a key today, and no screen can offer a variant that the rule would refuse. A future screen must read `comment.parseResult.candidateVariantIds` from `GET /review-queue`, else the livestream's lineup |
| `ApplyAiReview` (`apply-ai-review.ts`) | Does not use `ResolveReviewItem`; it calls `orderLine` itself. See D-5 |
| `test/concurrency/k6.repro.ts`, `k6b2.repro.ts` | Call the use case directly with a variant that is a candidate. No change |
| Worker, command line, seed | None |

### What a seller loses, by the ADR's own text
- "A12 đỏ" with two red sizes: only the red sizes can be chosen, not blue, even if the buyer changed their mind on the phone.
- "A12 x50" with one variant: only that variant.
- A variant added to the product after the comment was parsed is not a candidate, so it is refused when the item has candidates.
- An item with an unknown code in a livestream that has ended: the missing code cannot be added any more (`AddLiveCode` refuses an ended livestream), so only the existing lineup can be chosen.

**What the person can do instead**
| Situation | Way out | Limit |
|---|---|---|
| The livestream is still live | Import the corrected comment under the same comment id. It is parsed again, and buyer and order are linked as usual | Needs `live.manage`, which reviewers do not all hold |
| The buyer already has an order in this livestream | Add the line to it: `POST /orders/:id/items` (`orders.manage`), refused only for a cancelled order | The line has no link to the comment |
| **The livestream has ended and the buyer has no order in it** | `POST /customers` (`customers.manage`), then `POST /orders` (`orders.manage`) | **The new order has no livestream** (`orders/application/use-cases.ts:72`), and every export batch is built from one livestream. Read in the code: nothing puts such an order into a batch, so it does not reach a carrier through LSC |

A review item normally has no customer yet (`toReview` sets none), so the last case is a real one: reviewing often happens after the livestream. Today such an item can still become a proper livestream order with any variant. After this step it can only with a candidate, or with a lineup variant when there are none. **This follows from the accepted ADR text, but the founder should know it (§3, FQ-1).**

**Items that can only be dismissed, today and after this step:** when the parser was sure but the line was refused because the buyer's order was no longer a draft, resolving meets the same order again and gets `ORDER_NOT_DRAFT`. No route returns an order to DRAFT.

---

## 2. What will be built
1. **A pure function** in `live/domain`: from the stored parse result, it returns the candidate list, or "lineup" when the list is absent, empty or unreadable.
2. **`ResolveReviewItem`**, for `CREATE_ITEM` only, after the existing state checks and after the livestream lock, before `orderLine`:
   - with candidates: the variant must be one of them;
   - without: the variant's product must be in `livestream_items` of this livestream.
   - Otherwise `409 REVIEW_VARIANT_NOT_ALLOWED`, and nothing is written.
   - No new lock is taken, so the known lock cycle with an import (ADR-016 §6, CONS-1) is neither better nor worse.
3. **`@Idempotent()`** on the route, with an example header for the cross-tenant probe. It applies to `DISMISS` too, because the decorator covers the route. The key is tied to the item by the D-7 fix, which this step needs first.
4. **A smaller response** (D-6), so that the idempotency store keeps no buyer data.

**Error codes**
| Code | When |
|---|---|
| `409 REVIEW_VARIANT_NOT_ALLOWED` (new) | The variant is not allowed. `meta.allowed` in the answer is `CANDIDATES` or `LINEUP`, without ids. An unknown variant, or one of another shop, now gets this code too, where it got `VARIANT_NOT_SELLABLE` before |
| `400 IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_INVALID`; `409 IDEMPOTENCY_CONFLICT`, `IDEMPOTENCY_IN_PROGRESS` (existing) | As on every idempotent route |
| `409 VARIANT_NOT_SELLABLE` (now only for an allowed variant that is archived), `ORDER_NOT_DRAFT`, `REVIEW_ALREADY_CLOSED`, `REVIEW_NOT_ORDERABLE` | As today |

**Order of checks:** state of the item, then allowed variant, then sellable. A variant of another shop is never allowed, and the answer does not reveal that it exists.

### Candidates archived or removed since
- **Removed from the lineup:** cannot happen. The application may only read and insert `livestream_items` (`0017_live.sql:122`), and no route removes a code.
- **Archived candidate:** still refused with `409 VARIANT_NOT_SELLABLE`, as today. The other candidates stay available.
- **Every candidate archived:** nothing can be ordered from the item. Someone with `catalog.manage` restores the variant (order staff and customer service hold only `catalog.read`), or the item is dismissed (D-3; ways out in §1).
- **Added to the lineup later:** counts at once when the item has no candidates. This is the normal repair for `UNKNOWN_CODE` while the livestream is live.

### Migration, contract and web
- **No migration.**
- **OpenAPI:** no difference expected. The document lists neither the `Idempotency-Key` header nor response fields for such routes (compare the import route). `openapi:check` proves it; `api-types.ts` is regenerated only if it differs.
- **Breaking for API clients:** a call without the key now gets `400`. No client is known.

---

## 3. Decisions

| # | Question | Options | Recommendation |
|---|---|---|---|
| D-1 | Code for a refused variant | (a) new `409 REVIEW_VARIANT_NOT_ALLOWED`; (b) reuse `VARIANT_NOT_SELLABLE` | **(a)**. The variant may well be sellable, and the person needs a different next step |
| D-2 | What "in the lineup" means | (a) the product has a code in this livestream, and `orderLine` still checks that it is active; (b) only the active entries of `CommentProcessor.lineup` | **(a)**. An archived product then gets the accurate `VARIANT_NOT_SELLABLE` |
| D-3 | Every candidate is archived | (a) keep the rule, nothing can be ordered from the item; (b) fall back to the lineup | **(a)**. It is the ADR's text: the lineup applies when the parser gave no candidates. (b) would change what a seller can do beyond that text and would need the founder |
| D-4 | No candidate list, or an unreadable one | (a) treat as "none", so the lineup applies; (b) refuse | **(a)**. It covers late comments; the variant is still limited to this livestream |
| D-5 | Accepting an AI proposal (`ApplyAiReview`) | (a) leave it; (b) apply the candidate rule there too | **(a)**. The person accepts a proposal there and sends no variant; the rule parser picks it from the lineup. **But it closes the same review item, and the line can lie outside the original candidates.** The ADR says the chosen variant "must be one of" them, so exempting this path is a reading, not its text: see FQ-2 |
| D-6 | What the idempotency store keeps | (a) the route answers with the item's `id`, `kind`, `status`, `createdAt` and `resolvedAt`, and the comment's `id`, `parseStatus`, `customerId` and `orderItemId`. It drops `reasons`, `resolvedBy`, `resolution` (which holds the free-text note) and the rest of the comment; (b) keep the full answer | **(a)**. See the note below |
| D-7 | One key used for two different items | (a) document it only; (b) fix the shared interceptor for every route, in a pull request before this step; (c) an option of the decorator, used only on this route, that puts the path's id into the request hash | **Decided: (b)** (the plan had recommended (c)). See the note below |

**Note on D-6.** `@Idempotent()` stores the whole answer in `idempotency_keys.response_body`. Today's answer holds the buyer's name, the comment text and the parse result, which can contain a phone number. Rows are marked to expire after 24 hours, but **no job deletes expired rows** (one goes only when the same key is used again), and the erasure of a buyer's data does not touch this table. Keeping the full answer would therefore leave buyer data beyond an erasure. The response shape changes, but no client reads it.

**Note on D-7.** The key's scope and request hash use the route pattern (`/review-queue/:id/resolve`), not the item's id (`idempotency.interceptor.ts:35`; `idempotency.ts`, `begin`). If a client sends the same key and the same body for two items, for example two dismissals, the second gets the stored answer of the first and **its own item stays open**.
- **Every idempotent route with an id in its path has the fault now**, payments and refunds included: the same key and amount for two orders would record only the first. The coordinating session confirmed it in the code.
- **Why (b):** an option on one route would have to be removed again once the others are fixed, and payments and refunds need the fix more than this route does.
- **How:** the request hash also covers the path parameters, on every route. The second call then gets `409 IDEMPOTENCY_CONFLICT`. Branch `fix/idempotency-path-params`.

### Answered by the founder on 2026-12-22 ("Đồng ý cả hai")
These two concern what a seller can do. **Both recommendations were accepted.**
- **FQ-1. Keep the ADR's rule although it closes a way out after the livestream?** After the livestream has ended, a buyer without an order whose wanted variant is not a candidate can no longer be turned into a livestream order (§1). **Yes**, keep the accepted rule, also after a livestream has ended. Part 2 of 11.F builds separate orders from review items, and that is the place to add a proper route if sellers need one. Loosening the rule, for example "any lineup variant" or D-3 (b), would need a change of the ADR.
- **FQ-2. Accepting an AI proposal may still choose a variant outside the candidates (D-5)?** **Yes** for now, as a known limit, recorded in `PROJECT_STATUS.md`. No real AI provider is connected.

---

## 4. Tests

### Rows of TEST_STRATEGY §2.6
| Row | In part 1? | Expected result |
|---|---|---|
| RVW-01 | **Yes** | "A12 đỏ": a blue variant of the same product, and a variant of another product in the lineup, get `409 REVIEW_VARIANT_NOT_ALLOWED`; a red one is accepted. "A12 B7" (no candidates): a variant outside the lineup is refused, one inside is accepted. After a refusal the item is still OPEN, the comment still NEEDS_REVIEW, and there is no order line, stock change, customer, audit or outbox row |
| RVW-02 | No, part 1b | — |
| RVW-03 | No, part 2 | — |
| RVW-04 | **Yes** | Without a key: `400 IDEMPOTENCY_KEY_REQUIRED`. Same key and body again: the first answer, one line. Same key, other body, or same key and body for another item: `409 IDEMPOTENCY_CONFLICT`, and the other item stays usable. Concurrent calls with one key, and with different keys: one line, one `review.resolved` audit row, stock reserved once |
| RVW-05 (new) | **Yes** | An archived candidate: `409 VARIANT_NOT_SELLABLE`; all candidates archived: a lineup variant is still refused (D-3) |
| RVW-06 (new) | **Yes** | After a resolution, `idempotency_keys.response_body` holds neither the buyer's name nor the comment text nor a phone number (D-6) |
| RVW-07 (new) | **Yes** | No candidate list: the lineup applies (D-4). A comment that arrived before the livestream started (through the simulated webhook, because an import is refused then): a lineup variant is accepted, another is refused. A code added while live makes an `UNKNOWN_CODE` item resolvable |
| RVW-08 (new) | **Yes** | A sure parse whose line was refused because the buyer's order was cancelled: a variant outside the lineup gets `REVIEW_VARIANT_NOT_ALLOWED`, one inside gets `ORDER_NOT_DRAFT`; dismissing works |

LCK-08 (a resolved review item never adds a line to a locked order) belongs to the post-submission lock and is not claimed here.

### Tests that must change, and why
- **REV-01** (`apps/api/test/live.test.ts:145–160`): its three resolve calls need an `Idempotency-Key`. Its variant is a candidate already, and the fields it checks stay in the smaller answer, so no assertion is weakened.
- **RVW-01** needs a product with red and blue variants; the existing set-up has only red ones.
- **The cross-tenant probe:** no edit; it reads the example header from the route.
- No other test calls the route (searched).

### Where
- The rules in `apps/api/test/review-candidates.test.ts` (database, a file of its own); the pure function in a no-database file, added to `vitest.nodb.config.ts`.
- Tests are written first. In this worktree only the no-database part can be run; the coordinating session runs the rest.

---

## 5. Files expected to change
- `live/application/use-cases.ts`, a new file in `live/domain`, `live/interface/http/live.controller.ts`;
- the tests above;
- `API_SPECIFICATION.md` (route, new code), `AUTOMATION_WORKFLOWS.md` §1, `TEST_STRATEGY.md` (RVW rows), `PROJECT_STATUS.md`, a Task Record.

No permission, role, audit action, outbox topic or web change.

## 6. Risks
| Risk | Answer |
|---|---|
| Sellers lose a shortcut they use today through the API | Follows from the ADR; there is no web screen today. The ways out and their gap are in §1 and FQ-1 |
| A crash after the commit and before the answer is stored leaves the key "in progress" for up to 24 hours | Existing behaviour of all idempotent routes. A new key gets `REVIEW_ALREADY_CLOSED`, which shows that the work was done |
| Items opened before the deploy | They carry the same candidate list, which the parser has stored since its first version (`4287f00`). No conversion is needed |
| A person cannot tell which variants are allowed | `GET /review-queue` returns the parse result with the candidates; the error says which rule applied |
| This step is built before the D-7 fix is merged | It must not be: a second dismissal with a reused key would be lost silently. RVW-04 tests it |

**Rollback:** revert the code. No data changes shape, apart from stored idempotency answers, which no code reads by field.

**Acceptance:** RVW-01 and RVW-04 to RVW-08, REV-01 and the full API suite pass on PostgreSQL; `openapi:check` shows no difference.

## 7. Follow-ups found, not in this step
All were read in the code; none was reproduced.
1. **Idempotency keys are not tied to the resource in the path** (D-7). Being fixed first, in its own pull request.
2. **Expired idempotency answers are never cleaned up,** and an erasure does not touch them. `POST /orders` already stores the buyer's name, phone and address this way (`shipTo`), in clear text. The other routes were not surveyed.
3. **An erasure leaves comment data behind.** It replaces a comment's text and author name, but not `parse_result`, which can hold the phone number, nor the old and new texts in `live_comment_edits` (`pg-privacy.repository.ts:155–185`).

Points 2 and 3 already affect erasures done today. The coordinating session is putting them to the founder as a separate task.
