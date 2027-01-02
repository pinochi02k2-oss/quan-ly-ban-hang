# API Specification

Version 1.0 · 2026-11-27 · REST over HTTPS, JSON · OpenAPI **3.0** (what @nestjs/swagger 12 emits) is **generated from code** (ADR-007) at `docs/api/openapi.json` (from Phase 5). This document defines the conventions and the endpoint catalog.

## 1. Conventions
| Topic | Rule |
|---|---|
| Base path | `/api/v1`. Breaking changes → `/api/v2`, with the previous version kept ≥ 6 months |
| Auth | `Authorization: Bearer <access token>` (15 min). Refresh via `/auth/refresh`. The web app uses httpOnly cookies through its BFF |
| Tenant | **Implied by the token.** Operators select a shop with `X-Tenant-Id`, which is honored **only** if the operator has an active assignment (otherwise 404) |
| Money | **Decimal strings** of whole đồng, e.g. `"600000"`, plus a `currency` field. JSON numbers are rejected for money |
| Time | ISO 8601 UTC (`2026-11-27T03:15:00.000Z`). Platform timestamps in separate fields |
| IDs | UUID strings. Unknown or foreign IDs → **404** (never 403, to avoid leaking existence) |
| Pagination | Cursor-based: `?limit=50&cursor=…`, response `{ items, nextCursor }` |
| Idempotency | `Idempotency-Key` header **required** on POSTs that create orders, payments, refunds, batches, decisions or carrier jobs. Same key + same path + same body → same response. Same key on the same route with a different body, **or for another resource in the path** (another order, payment or version) → 409 `IDEMPOTENCY_CONFLICT`, and nothing is done. The query string and other headers are not covered; what such a route does never depends on them. Use a new key for each action. While the first request runs, a repeat gets 409 `IDEMPOTENCY_IN_PROGRESS`. It gets the same answer for up to 24 hours if the server lost its database during the first request: it then could not keep the response or free the key, or cannot tell whether the request was stored. Read the resource first, and send the request again, with a new key, only if nothing is there |
| Concurrency | Mutable resources return `ETag: "<version>"`. Updates require `If-Match`; a mismatch → 412 `VERSION_CONFLICT` |
| Rate limits | 429 with `Retry-After`. The login and MFA limits are stricter |
| Language | `Accept-Language: vi` (default) or `en` for messages; codes are language-neutral |

## 2. Simulation marking
Any resource produced through a simulator includes `"isSimulated": true`. Clients must display it.

## 3. Errors (RFC 9457 problem+json)
```json
{ "type": "https://errors.lsc.example/STALE_VERSION", "title": "Export version has changed",
  "status": 409, "code": "STALE_VERSION", "detail": "…", "requestId": "…", "errors": [ { "path": "items[3]", "code": "ITEM_NOT_ELIGIBLE" } ] }
```
Code catalog (excerpt):
- **Access:** `UNAUTHENTICATED`, `MFA_REQUIRED`, `MFA_ENROLLMENT_REQUIRED`, `FORBIDDEN`, `NOT_FOUND`.
- **Request:** `VALIDATION_FAILED` (400; also for a text with a zero byte, which PostgreSQL cannot store. An encrypted text, such as the street of an address, is not looked at), `IDEMPOTENCY_CONFLICT`, `VERSION_CONFLICT`, `RATE_LIMITED`; `CONTACT_DATA_IN_NOTE` (400): a reason or note that goes into the audit log holds a phone number, an e-mail address or a number of nine digits or more (`SECURITY_AND_PRIVACY.md` §3.5).
- **Payments:** `DUPLICATE_PROVIDER_REF`, `SOD_VIOLATION`.
- **Approval:** `STALE_VERSION` (`meta.reason`: `CONTENT_HASH_SEEN_MISMATCH`, `LIVE_DATA_CHANGED`, or `ORDER_CHANGED` with `orderId`: this order changed while the decision ran), `VERSION_NOT_CURRENT`, `ITEM_NOT_ELIGIBLE`, `FILES_MISSING`.
- **Integrations:** `CARRIER_NOT_READY`, `INTEGRATION_UNAVAILABLE`.

## 4. Endpoint catalog
`P` = required permission. `IK` = Idempotency-Key required. Phase in brackets.

### Auth & identity [P0 ✅ / P5]
| Method | Path | P | Notes |
|---|---|---|---|
| POST | /auth/login · /auth/login/mfa · /auth/refresh | public | ✅ |
| POST | /auth/mfa/enroll · /auth/mfa/activate · /auth/logout | self | ✅ |
| GET | /me | self | ✅ |
| GET/PUT | /members, /members/:id, /members/:id/roles | members.* | ✅ (since 11.B.2 the PUT body needs `reason`; it refuses the dedicated roles `DEDICATED_ROLE_NOT_SETTABLE` and keeps the member's dedicated rows) |
| POST | /members/:id/dedicated-roles/grant, /members/:id/dedicated-roles/revoke | members.manage + caller holds shop_owner | ✅ 11.B.2: `{role, reason}`, one dedicated role: the three for the carrier, `order_confirmer` since step 5 of 11.D, and `order_change_approver` since step E1 of 11.E; idempotent (`changed`); 403 `GRANTOR_NOT_OWNER`, `SELF_GRANT_NOT_ALLOWED`, `OPERATOR_NOT_ALLOWED`; 409 `RECIPIENT_NOT_ELIGIBLE`, `ROLE_CONFLICT`, `MEMBER_NOT_ACTIVE`; 400 `NOT_A_DEDICATED_ROLE` |
| POST | /step-up/challenges | the protected action's permission + TOTP enabled | ✅ 11.B.3: `{action, targetType, targetId}` → `{challengeId, action, targetType, targetId, expiresAt, reused}` (201); one challenge per binding while unexpired; 400 `UNKNOWN_STEP_UP_ACTION`, `STEP_UP_TARGET_TYPE`; 403; 409 `MFA_NOT_ENROLLED`; 429 `STEP_UP_QUOTA_EXCEEDED`. The second request is the protected action itself with `challengeId` and the code; a refusal there is `401 STEP_UP_REQUIRED`. No protected action exists yet (R-13) |
| POST | /me/dedicated-roles/revoke | self (also with the restricted token of a member without TOTP) | ✅ 11.B.2: `{role, reason}`, gives up one's own dedicated role (O-33, O-35, O-38) |
| GET | /roles, /roles/:id | members.read | ✅ |
| POST | /members/invitations | members.manage, IK | P5 |

### Tenant & Central Ops [P5]
| Method | Path | P |
|---|---|---|
| GET/POST | /service-authorizations | tenant.settings_manage (owner role for POST), IK |
| POST | /service-authorizations/:id/revoke | owner |

Since 11.B.5 (O-42): `POST /service-authorizations` and `.../revoke` require `reason` (3–500 characters); a grant made after an earlier authorization ended names it (`previousAuthorizationId`, audited as `REGRANT`). `POST /export-versions/:id/carrier-results/import` answers `403 OPERATOR_NOT_ALLOWED` for an operator or a member with an active operator assignment in the shop, and `403 IDENTITY_UNVERIFIED` for anyone while the shop has an effective `shipments.dispatch` authorization; both are audited as `carrier.import_refused`.
| GET | /ops/shops | operator — lists assigned, authorized shops only |
| GET | /ops/dashboard/summary | operator analytics.read — multi-tenant summary views |
| GET | /subscription | analytics.read — the shop's plan, limits and this month's metered usage (Vietnamese calendar month), atLimit / overLimit (9.7, FR-BIL-1); no invoicing |
| GET | /dashboard?from&to | analytics.read — the shop dashboard (FR-ANA-1, 9.6): live, orders and payment status, COD and outstanding totals (calculator outputs, decimal strings), export versions and approvals, carrier results, shipments, open exceptions, remittances, follow-ups, AI reviews, messages, risk watch list; default the last 30 days, at most 366; audited as analytics.dashboard_read |
| POST | /ops/assignments | platform operations admin, IK |

### Social, livestreams, comments [P6]
| Method | Path | P |
|---|---|---|
| GET/POST | /social-accounts (OAuth start/callback under /social-accounts/:platform/oauth/*) | integrations.manage |
| POST | /webhooks/:provider | public + signature (no auth token) |
| GET/POST | /livestreams · GET /livestreams/:id · POST /livestreams/:id/start · /end (409 INVALID_LIVESTREAM_TRANSITION) · POST /livestreams/:id/items (live code → product; 409 LIVE_CODE_TAKEN) | live.manage |
| GET | /livestream-channels — the active social accounts, for the form of a livestream: id, name, platform and isSimulated of each, nothing else | live.manage |
| GET | /livestreams/:id/comments?status&limit — the oldest first. With `order=newest` the newest first, in pages: `cursor` goes on, and the answer also has `nextCursor`. `cursor` without `order=newest`: 400 | live.manage |
| POST | /livestreams/:id/consolidate (MANUAL run; 409 LIVESTREAM_NOT_ENDED) · GET /livestreams/:id/consolidation-runs. The automatic run follows `livestream.ended` once | live.manage |
| POST | /livestreams/:id/comments/import — `{comments:[…]}` or `{csv}` (header: comment_id, author_id, author_name, text, created_at); returns outcomes (new/duplicate/edited/edited_after_order) and ordered/review/noIntent counts. Lines of `comments` without a `comment_id` and a time get one time, and ids that keep the order in which they stand: the first line comes first, also for the last piece. Comments take the social account's simulated flag; 409 SIMULATION_NOT_ALLOWED for a simulated account in a database labelled production | live.manage, IK |
| GET | /review-queue?status&cursor&limit (`OPEN` by default, the oldest first; `RESOLVED` and `DISMISSED` with the last decision first) · /review-queue/:id, one item with what a person needs to decide about it (both below) | orders.manage |
| POST | /review-queue/:id/resolve `{action: CREATE_ITEM, variantId, quantity, newOrder?, note?, editSeq?}` or `{action: DISMISS, note?, editSeq?}` (Idempotency-Key required). `editSeq` is that of the comment that was read: 409 COMMENT_CHANGED when the buyer has changed the text since; without it nothing is compared. (A comment without an order line is read again when it changes, and its item is closed: 409 REVIEW_ALREADY_CLOSED.) The variant must be one of the comment's `parseResult.candidateVariantIds`, or in the livestream's lineup when there are none: else 409 REVIEW_VARIANT_NOT_ALLOWED with `meta.allowed` `CANDIDATES` or `LINEUP`. Other refusals: 409 REVIEW_ALREADY_CLOSED, REVIEW_NOT_ORDERABLE, VARIANT_NOT_SELLABLE, ORDER_NOT_DRAFT (every order of the buyer in this livestream was cancelled), REVIEW_AFTER_SUBMISSION (there is or may be a parcel of the buyer's order), INSUFFICIENT_STOCK (for a confirmed order or a new one; in a draft the line goes on the waiting list). After `ORDER_NOT_DRAFT` and `REVIEW_AFTER_SUBMISSION`, `newOrder` puts the goods into one more order (below). After a refusal the item stays open. The answer holds ids and states only, among them `order: {id, isNew}`, the order that took the goods (`null` after a dismissal) | orders.manage, IK |

### Addresses [P7, step 7.2]
| Method | Path | P |
|---|---|---|
| GET | /admin-units/provinces · /admin-units/provinces/:code/wards — active dataset with version and readiness | orders.read |
| POST | /orders/:id/validate-address `{carrierCode?}` → VALID / NEEDS_REVIEW / INVALID with reasons (logged) · GET /orders/:id/address-validation (latest) | orders.manage / orders.read |

### Automation policies [P6, step 6.9]
| Method | Path | P |
|---|---|---|
| GET | /policies — effective value (default until approved), active version, history per key | tenant.settings_manage |
| POST | /policies/:key/versions `{value, reason}` (400 POLICY_VALUE_INVALID — strict schema; 409 POLICY_PROPOSAL_OPEN) | tenant.settings_manage |
| POST | /policy-versions/:id/approve · /reject — **shop owner only** (403 SHOP_OWNER_REQUIRED); approval emits `policy.activated`. `409 POLICY_BUSY` on /approve: decisions, submissions, File B starts or (payment policies) new orders and batches of comments kept using this policy for more than 3 s; nothing was changed, the same call can be made again | tenant.settings_manage |

### Integrations and webhooks [P6, step 6.3]
| Method | Path | P |
|---|---|---|
| GET/POST | /social-accounts (POST: 409 INTEGRATION_NOT_VERIFIED for a real platform below SANDBOX_VERIFIED; 409 SOCIAL_ACCOUNT_UNAVAILABLE; `webhookSecret` is write-only) · POST /social-accounts/:id/disconnect (revokes secrets) | integrations.manage |
| POST | /webhooks/:provider — public, signed, 12,000/min per source IP (that of the connection; raised in 10.2: 600/min refused NFR-2 load). 200 accepted / duplicate, 202 ignored (unknown or disconnected account), 401 WEBHOOK_SIGNATURE_INVALID / WEBHOOK_STALE (±5 min), 400 MALFORMED_WEBHOOK. Bound providers: `facebook_page_sim` (simulator, never in production; on staging it is bound, but the route cannot be reached from outside) | public |
| GET/POST | /customers/:id/consents (append-only; returns current state + history) | customers.manage |

### Catalog, customers, orders [P6]
| Method | Path | P |
|---|---|---|
| GET/POST | /products · GET/PATCH /products/:id (If-Match) · POST /products/:id/variants · PATCH /variants/:id (If-Match). `GET /products?q&status&cursor&limit`: by name, in pages (`nextCursor`); `q` finds words in the name, or in the name, SKU and attributes of one variant, without accents. `PATCH /variants/:id` takes the stock as a number (`sellableQty`) or as a change (`stockChange`, a whole number other than 0), not both. A change adds to what is left at that moment: 409 INSUFFICIENT_STOCK below 0, 400 STOCK_TOO_LARGE above 1,000,000, and nothing of the request happens | catalog.read / catalog.manage |
| GET/POST | /customers (list: masked phones; `?phone=` exact match in any spelling, `?q=` name) · GET /customers/:id (clear PII, audited) · PATCH /customers/:id (If-Match) | customers.manage |
| POST | /customers/:id/identities (409 IDENTITY_ALREADY_LINKED) · POST /customers/:id/addresses · PATCH /addresses/:id (If-Match) | customers.manage |
| POST | /customers/:id/dsr/export (customers.manage) · /customers/:id/dsr/erase `{confirm: true}` → COMPLETED, or REFUSED with OPEN_ORDERS / ALREADY_ERASED (both recorded); 409 CUSTOMER_BUSY: somebody is working on this customer's data right now, nothing changed or recorded, ask again | customers.manage / tenant.settings_manage |
| — | **An erased customer:** a change, an identity, an address, a consent, a risk event, an order or a message for them answers 409 CUSTOMER_ERASED. A draft message whose text was erased or has expired: 409 MESSAGE_REDACTED on send; it can be cancelled | — |
| GET | /customers/:id/history | orders.read |
| GET/POST | /orders (GET: `?status&customerId&cursor&limit`, the newest first, no personal data; POST: IK; 201 created, 200 = existing order for the same source + sourceRef; 400 for a sourceRef that begins with `live:` or `review:`, by which LSC finds its own orders) · GET /orders/:id (with `addressCheck`, `follows` and `followedBy`, below) · PATCH /orders/:id (If-Match; 409 ORDER_LOCKED_AFTER_SUBMISSION, below) | orders.read / orders.manage |
| GET | /order-worklist?missing&buyer&customerId&after&cursor&limit: the orders with buyers and goods, and a search by buyer (below) | orders.read and customers.manage |
| POST | /orders/:id/address: an address that somebody has typed, for the buyer and this order in one step (below) — If-Match | orders.manage and customers.manage |
| GET | /orders/:id/goods?q: the goods that can be added to the order (below) | orders.manage |
| POST/PATCH | POST /orders/:id/items · PATCH /order-items/:id · POST /order-items/:id/remove — If-Match = the **order** version; 409 INSUFFICIENT_STOCK, COMMENT_ALREADY_ORDERED, ORDER_LOCKED_AFTER_SUBMISSION | orders.manage |
| POST | /orders/:id/confirm, by hand (409 ORDER_NOT_CONFIRMABLE with reasons, ORDER_LOCKED_AFTER_SUBMISSION; the approval of a version confirms its orders by itself) — If-Match | the dedicated role `order_confirmer` (`orders.confirm`) and `orders.manage`. The operation checks them, not the route: 403 `CONFIRMER_ROLE_MISSING`, `CONFIRMER_NOT_ELIGIBLE`, `OPERATOR_NOT_ALLOWED`, each audited |
| POST | /orders/:id/cancel (releases stock; 409 CHANGE_REQUEST_OPEN, ORDER_LOCKED_AFTER_SUBMISSION, ORDER_HAS_PAYMENTS) — If-Match | orders.manage |
| POST | /orders/:id/change-requests (IK; 201): asks for a change of an order that a carrier has. Nothing changes yet. `{orderVersion, reason, address?, notes?, shippingFee?, orderDiscount?, lines?, undo?, noPickupOnPortal?}` | orders.manage, an operator too |
| POST | /orders/:id/cancellation-requests (IK; 201) `{orderVersion, reason}`: asks for the cancellation of an order that a carrier has. Nothing changes yet, but no refund of the order is possible from now on | orders.manage, an operator too |
| GET | /orders/:id/change-options: what staff can do with the order now, why not, and what a change does to the version (below) | orders.read |
| GET | /orders/:id/change-requests · /order-change-requests (`list=to_decide`, `on_portal` or `to_finish`, pages, the oldest first) · /order-change-requests/:id, the only one of the three with address, notes and typed texts. All three also hold the cancellations | orders.read |
| POST | /order-change-requests/:id/decision (IK) `{decision, note}` with `APPROVE` (changes the order at once) or `REJECT` (needs a note) | the dedicated role `order_change_approver` (`orders.change_request.approve`), as an owner or a manager, and not the person who asked. The operation checks it, not the route: 403 `OPERATOR_NOT_ALLOWED`, `APPROVER_ROLE_MISSING`, `APPROVER_NOT_ELIGIBLE`, `SEPARATION_OF_DUTIES`, each audited |
| POST | /order-change-requests/:id/withdraw `{reason}` before the decision · /order-change-requests/:id/outcomes `{part, outcome, reason?, codOnPortal?, note?}` after an approval: what the carrier did with one part on its portal | orders.manage, an operator too |
| POST | /order-change-requests/:id/cancellation-outcomes (IK) `{outcome, parcelEnd?, noPickupOnPortal?, reason?, note?, evidence?}` after an approval: what came of the cancellation at the carrier · /order-change-requests/:id/finish: cancels the order now if nothing stands in the way | orders.manage, an operator too |
| GET | /order-change-requests/:id/outcomes/:outcomeId/evidence: the file behind an outcome (every read audited) | orders.read |
| GET | /orders/:id/financial-summary | payments.read — the calculator output with reason codes, counted and ignored transactions |
| POST/GET | /orders/:id/payments (POST: IK; PENDING; 409 DUPLICATE_PROVIDER_REF) | payments.record / payments.read |
| POST | /payments/:id/verify (evidenceRef required → VERIFIED + MANUALLY_CONFIRMED; 403 SEPARATION_OF_DUTIES; 409 REFUND_BLOCKED_BY_CANCELLATION for a refund or a reversal) · /payments/:id/reject (403 SEPARATION_OF_DUTIES for the recorder, ADR-016 D3) | payments.verify |
| POST | /payments/:id/refunds (IK; REFUND or REVERSAL; 409 PAYMENT_NOT_COUNTED, REFUND_EXCEEDS_PAYMENT, REFUND_BLOCKED_BY_CANCELLATION) | payments.reverse |

### Payments & reconciliation [P6]
| Method | Path | P |
|---|---|---|
| — | Recording, verify/reject and refunds: see *Catalog, customers, orders* above (✅ 6.6). Reversals use /payments/:id/refunds with type REVERSAL; /payments/:id/dispute comes with reconciliation (6.8) | — |
| GET | /orders/:id/vietqr?amount — EMVCo payload with `LSC <orderRef>`; default amount = outstanding merchandise; 409 PAYEE_ACCOUNT_REQUIRED / NOTHING_TO_PAY | payments.read |
| GET/POST | /payee-accounts (POST: tenant.settings_manage) | payments.read |
| POST | /reconciliation/statements `{format: GENERIC_CSV, filename, content}` (409 STATEMENT_ALREADY_IMPORTED; 400 STATEMENT_FORMAT_INVALID with the line) · GET /reconciliation/runs/:id · GET /reconciliation/items?status | reconciliation.manage, IK |
| POST | /reconciliation/items/:id/confirm (VERIFIED + MATCHED; 403 SEPARATION_OF_DUTIES) | payments.verify |
| POST | /reconciliation/items/:id/reject (a PENDING import-created payment is rejected too: that also needs payments.verify, else 403 FORBIDDEN; 403 SEPARATION_OF_DUTIES for the user whose import recorded it, ADR-016 D3, OPEN-9) | reconciliation.manage |

### Export & approval [P7]
| Method | Path | P |
|---|---|---|
| GET | /livestreams/:id/export-batches · /export-batches/:id (with versions) · /export-versions/:id (items with decrypted rows, events) · /export-versions/:id/freshness (stored vs live hash) | batches.read |
| POST | /export-batches/:id/regenerate (next version from live data; the current one is SUPERSEDED) | batches.generate |
| GET | /waiting-orders — orders that wait for a next version, in livestreams that have had one and have none open (below) | orders.read |
| POST | /livestreams/:id/next-version — the next version for such a livestream (below); 409 LIVESTREAM_NOT_ENDED, NO_ORDERS_WAITING, VERSION_IN_THE_MAKING | batches.generate |
| POST | /export-batches/:id/regenerate | batches.generate, IK |
| GET | /export-versions/:id · /export-versions/:id/items?filter | batches.read |
| GET | /export-versions/:id/files/:fileId/download → 302 presigned | batches.read (audited) |
| POST | /export-versions/:id/approval-decisions body `{ decision, contentHashSeen, approveItemIds?, rejectItems?: [{itemId, reason}], reason? }` | batches.approve, IK |
| GET | /export-batches/:id/approval-history | batches.read |
| POST | /carrier-results:import (manual tracking import) | shipments.dispatch, IK |

Since step 3 of 11.D (`0063`): `orderVersion` in the items of `GET /export-versions/:id` says how often the content of the order had changed when the snapshot was made. It is not the `version` that `If-Match` takes; that one is only in the answer of the order.

Since step 4 of 11.D: `POST /export-versions/:id/approval-decisions` also confirms the orders that it approves (`DRAFT` → `CONFIRMED`). That raises their `version`, so a change with an `ETag` from before the approval answers `412 VERSION_CONFLICT`: load the order again. An order without a product carries `NO_ITEMS` and cannot be approved.

Since step 5 of 11.D (`0064`): `POST /orders/:id/confirm` needs the dedicated role `order_confirmer`, which a `shop_owner` gives to a member (`/members/:id/dedicated-roles/grant`). `orders.manage` alone answers `403 CONFIRMER_ROLE_MISSING`. With the role but without `orders.manage` at that moment the answer is `403 CONFIRMER_NOT_ELIGIBLE`, and an operator always gets `403 OPERATOR_NOT_ALLOWED`. An order that is not of the shop stays `404` for everybody.

Since step E1 of 11.E (`0065`), change requests (the seven routes `…change-requests…` above; what they are for: ORDER_APPROVAL_WORKFLOW §8d):
- **The version is in the body.** `orderVersion` is the `version` of the order that the person saw. A different one answers `412 VERSION_CONFLICT`. It is not in `If-Match`, because the key of an idempotent call does not cover a header.
- **Asking is refused, in this order:** `404`; `409 ORDER_CANCELLED`; `412 VERSION_CONFLICT`; `409 CUSTOMER_ERASED`, `ORDER_NOT_LOCKED` (no carrier has the order: change it directly), `ORDER_HOLD_OPEN`, `CARRIER_OUTCOME_UNKNOWN`, `CHANGE_REQUEST_OPEN`; `400 ADDRESS_NOT_USABLE` (not an active address of this buyer); then what the parcel allows: `409 CHANGE_NOT_POSSIBLE` with `part` and `parcelState`, `CHANGE_OUTCOME_MISSING` with the earlier request, `PICKUP_STATEMENT_NEEDED`; then the content, with one of `409 ITEM_NOT_ACTIVE`, `CHANGE_CANNOT_ADD_GOODS`, `CHANGE_REMOVES_LAST_PRODUCT`, `LINE_DISCOUNT_TOO_LARGE`, `CHANGE_WITHOUT_EFFECT`, `UNDO_NOT_NEEDED`, `INSUFFICIENT_STOCK`, or `400 PART_CHANGED_AND_UNDONE`, `UNKNOWN_ITEM`, `FINANCIAL_INPUT_INVALID`. A reason with a phone number, an e-mail address or a long number is refused before all of this (`400 CONTACT_DATA_IN_NOTE`).
- **An approval** looks at all of this again as it is now, except the address: the one that was asked for goes in, even if the buyer has changed or archived it since. It also answers `409 CHANGE_REQUEST_NOT_OPEN` with the `status`, or `CHANGE_REQUEST_OUTDATED` when another parcel counts or an earlier outcome was corrected. A refused decision leaves the request open and is audited; a `404` and a wrong body (a missing note, or one with a phone number, too) are not.
- **An outcome is refused** with `409 CHANGE_NOT_APPLIED`, `PART_NOT_CHANGED`, `NOTHING_ON_PORTAL`, `CHANGED_AGAIN` (a later request has the part) or `COD_ON_PORTAL_DIFFERS` with `codAfter` and `codNow`, and `400 COD_ON_PORTAL_MISSING`. Goods and money count as `SUCCEEDED` only with the COD that the portal shows.
- **What `GET /order-change-requests/:id` says:** `before` is what the parcel holds, `change` is what the approval changes in the order. After a part that the carrier refused these two differ by more than the steps in `change`: `before` still has what was refused. So whoever changes the parcel on the portal takes the whole part from the order, not only the steps. `toDo` of a part says whether anything is left to do there; since step E4 of 11.E nothing is once the buyer was erased, and the list `on_portal` leaves such a request out. `exact: false` says that the order was also changed in another way since it was sent (possible until step E3), so `before` can be wrong.
- **An open request also stops a submission.** A repeated sending by the API that would otherwise go out ends as `REFUSED` with the reason `CHANGE_REQUEST_OPEN`. The start of a File B and the import of results answer `409 CHANGE_REQUEST_OPEN`, unless they have another reason to refuse before it. Looking up an unknown result goes on.
- The answers of the writes and the lists hold no personal data and no typed text.

Since step E2 of 11.E (`0066`), cancellations of an order that a carrier has. They are requests of the kind `CANCEL_AFTER_SUBMISSION`: the lists, the opening of one request, the decision and the taking back are the routes above. New are `/cancellation-requests`, `/cancellation-outcomes`, `/finish` and the file of an outcome:
- **Asking is refused, in this order:** `400 CONTACT_DATA_IN_NOTE` for the reason; `404`; `409 ORDER_CANCELLED`; `412 VERSION_CONFLICT`; `409 ORDER_NOT_LOCKED` (no carrier has the order: cancel it directly), `ORDER_HOLD_OPEN`, `CARRIER_OUTCOME_UNKNOWN`, `CHANGE_REQUEST_OPEN`, `SHIPMENT_NOT_READY` (the parcel is not in LSC yet, some seconds after the sending: ask again), `CANCEL_NOT_POSSIBLE_AFTER_PICKUP` with `parcelState`. An erased buyer is no reason to refuse.
- **An approval** looks at all of this again as it is now. `409 CHANGE_REQUEST_OUTDATED` when another parcel counts, or when the parcel has come back only since somebody asked. If nothing is at the carrier any more, no other parcel of the order is moving and the shop holds no money, the order is cancelled in the same moment, and the answer has the status `APPLIED`.
- **`waitsFor`** in every answer says what has to happen next: `DECISION`, `PORTAL` (cancel the parcel there), `CARRIER` (nobody knows yet what came of it, or another parcel of the order is moving), `HOLD`, `REFUND`, or `null` when nothing is left. For a change it is `DECISION`, `PORTAL` or `null`.
- **An outcome** is `SUCCEEDED` with `parcelEnd` `CANCELLED` (then `noPickupOnPortal: true` as well) or `RETURNED` (only for a parcel that LSC does not track), `FAILED` with a `reason`, or `UNKNOWN`. `SUCCEEDED` and `FAILED` with `AFTER_PICKUP` need `evidence: {contentType, base64}` (PNG, JPEG or PDF, at most 2 MB); every other outcome may have it. A body that breaks these rules is `400 VALIDATION_FAILED`; a file that is empty or too large `400 EVIDENCE_SIZE`; one that is no such file `400 EVIDENCE_TYPE_MISMATCH`.
- **It is refused** with `409 NOT_A_CANCELLATION` (and `NOT_A_CHANGE` when `/outcomes` gets a cancellation), `CANCELLATION_NOT_APPROVED` with the `status`, `NOTHING_ON_PORTAL` (the parcel has ended already), `SHIPMENT_NOT_READY`, `PARCEL_IS_TRACKED` (its return is the carrier's to report), and for `MONEY_KEPT` `PARCEL_NOT_ENDED` or `NO_MONEY_HELD`. `CANCEL_NOT_POSSIBLE_AFTER_PICKUP` refuses `SUCCEEDED` when the carrier has ever reported a state from the pickup on, in whatever order: record `FAILED` with `AFTER_PICKUP` then. When the parcel has moved in LSC as well, only `NOT_CARRIED_OUT` can be recorded, because the request ends by itself a moment later.
- **`/finish`** can be called at any time and as often as somebody likes. LSC does the same by itself after every step that a cancellation waits for. It answers with `waitsFor`, not with a refusal, when something is still missing.
- **No refund while a cancellation is open:** `409 REFUND_BLOCKED_BY_CANCELLATION` with `changeRequestId`, for recording and for verifying a refund or a reversal. When it ends: FINANCIAL_AND_COD_RULES §3.
- **In the detail of a cancellation** `before`, `change` and `exact` are `null`. `events` has one row for each outcome, with `parcelEnd` and `hasEvidence`; `recordedBy: null` means that the carrier itself reported it. The file is read with the id of its row.

Since step E3 of 11.E, the lock on an order that a carrier has or may have (which orders, and why: ORDER_APPROVAL_WORKFLOW §8f). No route and no body changes:
- **`409 ORDER_LOCKED_AFTER_SUBMISSION`** from `PATCH /orders/:id`, the three routes of its lines, `/orders/:id/confirm` and `/orders/:id/cancel`. A change or a cancellation can be asked for instead (`/change-requests`, `/cancellation-requests`), once no hold is open and the result of the sending is known.
- **It is refused in this order:** `404`; `409 ORDER_CANCELLED`; `412 VERSION_CONFLICT`; the lock; then what each route looks at itself (`ORDER_NOT_DRAFT`, `INSUFFICIENT_STOCK`, `ORDER_HAS_PAYMENTS` and so on). `/confirm` looks at the role before all of this (`403`), `/cancel` at the words of the reason (`400 CONTACT_DATA_IN_NOTE`).
- **`/orders/:id/cancel`** answers `409 CHANGE_REQUEST_OPEN` with `changeRequestId` while a request about the order is open. It works again once the carrier itself has reported that the parcel was cancelled or came back, if no other parcel of the order is moving and no hold is open.
- **`409 REVIEW_AFTER_SUBMISSION`** from `POST /review-queue/:id/resolve` with `CREATE_ITEM`, and the same word among the `reasons` of an item that LSC put there because of it. `DISMISS` works as always.

Since part 2 of 11.F, one more order for goods that none of the buyer's orders in the livestream takes any more (ADR-016 T-11; ORDER_APPROVAL_WORKFLOW §8h):
- **`newOrder: true`** with `CREATE_ITEM` opens it. `note` says why: 1 to 500 characters, required with `newOrder` and refused without it (`400 VALIDATION_FAILED`), and without a phone number or an e-mail address (`400 CONTACT_DATA_IN_NOTE`).
- **`409 ORDER_TAKES_GOODS`:** one of the buyer's orders does take the goods, or they have none in this livestream yet. The same call without `newOrder` and `note` puts them there.
- **`409 INSUFFICIENT_STOCK`:** a new order never waits for stock.
- **An edited comment** (kind `COMMENT_EDITED`) has its line already, so `CREATE_ITEM` works only with `newOrder`, and `quantity` is what comes on top. Without it: `409 REVIEW_NOT_ORDERABLE`, as before. While one of the buyer's orders takes goods, staff change that order (`POST /orders/:id/items`, `PATCH /order-items/:id`) and dismiss the item.
- **`GET /orders/:id`** says how the orders of the buyer in a livestream belong together. `follows` `{orderId, no, reason, by, at}` stands at a later order: beside which one it was opened (always the first one of the buyer), why, by whom and when; `no` is 2 for the second order. After an erasure of the buyer, or the end of the retention period of the comment, `reason` is `[đã xoá]`. `followedBy` `[{orderId, no, status, at}]` stands at the first one. Otherwise they are `null` and `[]`.

Since step E4 of 11.E, `GET /orders/:id/change-options`, for the screens (ORDER_APPROVAL_WORKFLOW §8g). It runs the checks of the routes above without a lock, writes nothing, and says nothing about the buyer:
- **`locked`**, **`onHold`**, and **`openRequestId`**, the request that is open.
- **`parcel`:** `{state, carrierCode, waybill, codSent, tracked}` of the parcel that counts, or `null` when no carrier has the order. LSC hears nothing about a parcel that is not `tracked`. Beside the states of a parcel `state` can be `NO_SHIPMENT` (the carrier has the order, and the parcel is not in LSC yet), `SENDING_FAILED` (for certain), or `UNKNOWN` (nobody knows; `carrierCode`, `waybill` and `codSent` are `null` then).
- **`change`:** `obstacle` is why no change can be asked for now, or `null`. `parts` has all four parts, each with an `obstacle` of its own. `undoOf` is the request whose change of this part the carrier did not carry out, when the part can go back to what the parcel holds: some request with nothing but undos would be accepted with this part in it. It may need another part beside it, because an old discount can be more than what is left of the goods. `parts` is empty when the reason is not about the parts.
- **`cancel`:** `direct` says which route it takes, `/cancel` or `/cancellation-requests`; `obstacle` is why it is not possible now, or `null`.
- **An obstacle** is `{code, details}`: the `code` and the `meta` that the route would answer at this moment.
- **What it does not foresee:** whatever depends on what is asked for (the version, an address, the goods, the statement about the pickup, the stock for an undo), `CUSTOMER_ERASED`, and the permissions of the person who asks. An obstacle is about the order: somebody without `orders.manage` reads the same answer, and is refused all the same.

Since the screen for the comments that wait (ORDER_APPROVAL_WORKFLOW §8i):
- **`GET /review-queue`** answers `{items, nextCursor}`. An item has its `comment` and its `livestream` `{id, title, status}`.
  - `outcome` is `null` while it waits, else `{how, orderId, newOrder, note}`. `how` is `GOODS` (a person put goods into an order), `AI_PROPOSAL` (a person accepted a proposal of the AI; such an item is `RESOLVED` now, until this step it was `DISMISSED`), `CLOSED`, `EDITED` or `ERASED` (the text was changed or erased before anybody decided). `orderId` is `null` where nobody wrote it down: without goods, and for decisions from before this step. Items that were closed before this step stay as they are, so an accepted proposal of that time is still `DISMISSED`.
  - `cancels` says of an item that waits whether the buyer seems to want fewer goods, others or none. It is a guess about words.
- **`GET /review-queue/:id`** reads only, and locks nothing; `resolve` decides again.
  - `comment` has the text of today with its `editSeq`, `edits` (what it said before, the oldest first) and `erased`. `reading` `{liveCodes, cancels, asks}` is how LSC reads it.
  - `now` `{way, orderId, waitsForStock}` is where goods would go at this moment, or `null` for an item that is closed. `INTO`: the order that takes them. `FIRST`: the first order of the buyer, made for them. `NEW_ORDER`: one more order, which needs `newOrder` and `note`. `BY_HAND`: an edited comment while one of the buyer's orders takes goods; staff change `orderId`, which is the order that has the line of this comment, or, when that takes nothing any more, the one that does. With `waitsForStock` a line without stock waits, otherwise it is refused.
  - `orders` are those of the buyer in this livestream, the newest first, with `no`, `status`, `version`, `warnings`, `blocksSubmission`, `lines` and `refusal`: why the order takes no goods, or `null`.
  - `goods` are the goods of the livestream that can be sold, with price and stock. `allowed` says whether `resolve` accepts them for this comment.
  - Once the text is erased (`erased`: the buyer was erased, or the retention period is over), nothing is read from it, and `orders` and `goods` are empty.
  - `suggestion` `{by, variantId, quantity}` is what a form can be filled in with, or `null`; one of the two values can be `null` as well. `RULES` only for a text that LSC understands word for word, `AI` for a guess of the AI that does not contradict the text.
- **`GET /waiting-orders`** answers `{items}`, one for each livestream that has ended, had a version and has none that is open, with orders of the last 60 days. Open means: waiting for approval, approved, rejected or being sent. `ready` `{count, orderIds}` could be sent. `unfinished` `{count, orders: [{id, missing}]}` are new ones that cannot; `missing` holds `ADDRESS`, `GOODS`, `STOCK` or `MONEY`. An order that was in a version already and lacks something is in neither of the two. At most 20 orders are named, the count is of all. `inTheMaking`: the next version was asked for less than an hour ago and is not there yet. No names, addresses or amounts.
- **`POST /livestreams/:id/next-version`** starts a consolidation and answers `{runId}`; the worker makes the version a moment later. Two calls at the same moment make one version.

Since the screen to edit an order that no carrier has (ORDER_APPROVAL_WORKFLOW §8j):
- **`GET /orders`** has pages now: `{items, nextCursor}`.
- **`GET /order-worklist`** answers the same orders with `buyer` `{name, platforms}`, `livestream` `{id, title}` or `null`, and `lines` `[{productName, sku, liveCodes, quantity, status}]`. No phone number and no address is in it.
  - `missing=ADDRESS`: the orders without an address that have a livestream, are not cancelled, and have at least one line that was not removed (one that waits counts).
  - `buyer`: a phone number in any spelling, or words of a name, with or without accents. A text with digits and nothing but signs beside them counts as a phone number; one that is none answers `400 INVALID_PHONE`. All words have to stand in one name; a title ("chị", "anh" and the like) or a single letter in front of further words does not count. It looks at the buyer, at their stored addresses and, for a number, at the address of each order.
  - `after`: what comes after this order in the same list (`400 UNKNOWN_ORDER` for one that is not of the shop). Not together with `cursor`.
- **`POST /orders/:id/address`** `{recipientName, phone, provinceCode, wardCode, line, isDefault?, corrects?}`: the address is stored with the buyer and frozen into the order, both or none.
  - An address that the buyer has already is not stored again, so a repeat after a lost answer stores nothing twice. An order that has exactly this address keeps its version.
  - `corrects` `{addressId, version}` changes a stored address instead: the one that the order goes to, as `GET /customers/:id` shows it. `409 ADDRESS_CHANGED` when it was changed or archived since, or when the order goes elsewhere by now. Other orders keep the address that they have.
  - Also `400 INVALID_PHONE`, `409 CUSTOMER_ERASED`, `CUSTOMER_BUSY`, `ORDER_CANCELLED`, `ORDER_LOCKED_AFTER_SUBMISSION`, and `412 VERSION_CONFLICT`. Province and ward are not looked up here; `addressCheck` says what is wrong with them.
- **`addressCheck`** `{result, reasons}` of `GET /orders/:id` is what the next version will say about the address: `VALID`, `NEEDS_REVIEW` (the order can be approved), or `INVALID` (it cannot). Unlike `/validate-address` it writes nothing.
- **`GET /orders/:id/goods`** answers `{items, more}`: goods that can be sold, with live code, price and stock. Without `q` those of the livestream, with `q` those of the whole shop that have all its words in live code, name, SKU or attributes, with or without accents. At most 50; `more` says that there are others.
- **`versions`** of `/change-options` holds for an order that is not `locked`. `next` says how a change gets into an export version: `AT_THE_END` of the livestream, `BY_ITSELF`, `ON_REQUEST` (the last version was sent, so it takes `/next-version`), `BEING_SENT` (approved, and its turn in the sending that runs has not come; a change takes it out), or `NEVER` (no livestream). `approved` is the number of orders of the livestream that are approved and not on their way to the carrier. Any change ends that, so it is 0 right after one.
- **`PATCH /order-items/:id`** with the quantity that a waiting line has tries the stock again: the line gets its goods, or the answer is `409 INSUFFICIENT_STOCK` and nothing changes, also not a discount that came with it. A new discount alone tries nothing.
- **`POST /orders/:id/items`** for a confirmed order answers `409 INSUFFICIENT_STOCK` when the stock is short. In a draft the line waits, as before.

Since 11.B.4 (R-13 switch, off today): when R-13 is on, `POST /export-versions/:id/dispatch` and `.../dispatch/retry-failed` answer `409 VERSION_CHANNEL_FILE_B` for a FILE_B version or one holding portal-imported rows, and `POST /export-versions/:id/carrier-results/import` answers `409 VERSION_CHANNEL_API` for an API version. While it is off nothing changes.

Since 2026-12-24 (ADR-016 O-08): `.../dispatch/retry-failed` on a version that is no longer the current one is still refused (`409 VERSION_NOT_CURRENT`, or `409 APPROVAL_INVALIDATED`) and sends nothing, but it closes the failed submissions of that version that cannot be at the carrier (`FAILED_FINAL`, error `STALE_AFTER_FAILURE`). Their orders are then free for the next version. The current one is checked again at once and replaced if it has not been sent yet; otherwise staff regenerate the batch.

Since 11.B.6b: `POST /export-versions/:id/file-b-start` (`batches.submit_file_b`, Idempotency-Key) with `{challengeId, code, shippingAccountId}` records that a person starts a manual File B submission (ADR-016 §3.4).
- **Answer:** `201 {versionId, submissionChannel: "FILE_B", status: "SUBMITTING", carrierCode, placeholders}`.
- **While the R-13 switch is off:** `409 FILE_B_START_NOT_ENABLED` for a version of the shop, `404` for any other id; nothing is written.
- **Step-up:** the challenge is issued by `POST /step-up/challenges` for action `file_b_start` on the version; a wrong or used code answers `401 STEP_UP_REQUIRED`.
- **Refusals of the starter (403):** `FILE_B_NOT_ELIGIBLE`, `SEPARATION_OF_DUTIES`, `OPERATOR_NOT_ALLOWED`, `IDENTITY_UNVERIFIED` (an effective `shipments.dispatch` delegation exists).
- **Conflicts (409):** `ROLE_CONFLICT`, `NO_ELIGIBLE_SUBMITTER`, `STALE_VERSION`, `ORDER_ALREADY_SUBMITTED` (one live order refuses the whole start), `VERSION_NOT_CURRENT`, `NOT_APPROVED`, `APPROVAL_INVALIDATED`, `VERSION_CHANNEL_API`, `VERSION_NOT_DISPATCHABLE`, `SHIPPING_ACCOUNT_UNAVAILABLE`, `SIMULATED_DATA_TO_REAL_CARRIER`.
- The refusals of the starter are audited as `carrier.file_b_start_refused`; nothing else is written and the TOTP step is not consumed. Downloading File B never sets the channel.

Since 11.B.7, while R-13 is on, `POST /export-versions/:id/carrier-results/import` accepts only a FILE_B version:
- `409 VERSION_CHANNEL_NOT_FILE_B` for a version with no channel; `409 VERSION_CHANNEL_API` for an API version (checked before the version's status).
- For a FILE_B version, each line completes the `MANUAL_SUBMITTING` placeholder of its item, also when the version is no longer current (ADR-016 OD-7); other lines are listed for review.
- `409 CARRIER_CODE_MISMATCH` when `carrierCode` is not the carrier named at the File B start.
- While R-13 is off, the import is unchanged.

Since 11.B.8b, `GET /export-versions/:id/submissions` also returns `unknownCount`: the rows whose outcome is not known yet. They are looked up on their schedule, and are never counted as not sent (ADR-016 OD-5). Each result row also carries `uncertainAt`, `absenceVerifiedAt`, `duplicateCodeSeenAt`, `lastSentAt`, `lookupsSinceSend` and `nextLookupAt`. `POST /export-versions/:id/dispatch/retry-failed` no longer picks an UNKNOWN row (founder decision 11.B.8b Q2).

Since 11.B.9b (ADR-016 §3.5):

**`POST /orders/:id/hold-reports`** (`shipments.reconciliation.report_late_success`, Idempotency-Key; shop_owner and shop_manager; ADR-016 amendment of 2026-12-12, H-1) with `{carrierCode, waybill, reason}`. Reports a carrier waybill created for an order LSC had already submitted and opens the order hold: 201 `{holdId, caseNo, event, inFlight}`; a second report of an open hold is more evidence of the same case. While the hold is OPEN the order is refused `ORDER_HOLD_OPEN` (409) on dispatch, retry, File B start and import. 403 without the permission; 404 for another shop's order. The hold cannot be released until the resolution (12d).

**`POST /orders/:id/hold-resolution`** (`shipments.reconciliation.resolve`, Idempotency-Key, step-up `shipment_hold_resolve` with `targetType: "order"`; role `carrier_reconciliation_resolver`; ADR-016 amendment of 2026-12-12, H-6) with `{challengeId, code, decision: "EXTRA_WAYBILL_CANCELLED" | "NO_DUPLICATE", reason, evidence: {contentType, base64}}` (evidence PNG, JPEG or PDF up to 2 MB). Releases an OPEN hold: 201 `{orderId, holdId, caseNo, decision, state: "RESOLVED"}`. 401 `STEP_UP_REQUIRED`; 403 `RESOLVER_ROLE_MISSING` / `RESOLVER_NOT_ELIGIBLE` / `SEPARATION_OF_DUTIES` / `OPERATOR_NOT_ALLOWED`; 409 `ROLE_CONFLICT` / `NO_ELIGIBLE_RESOLVER` / `HOLD_NOT_OPEN`; 400 `EVIDENCE_SIZE` / `EVIDENCE_TYPE_MISMATCH`; 404 for another shop's order.

**`GET /orders/:id/hold`** (`shipments.reconciliation.read_evidence`): the hold (`state`, `caseNo`, `openedAt`, `resolvedAt`, `resolvedBy`) and its `events` (`kind`, `actorUserId`, `reason`, `detail`, `hasEvidence`, plus the event `id`); no file bytes. 404 without a hold.

**`GET /orders/:id/hold/events/:eventId/evidence`** (`shipments.reconciliation.read_evidence`): the stored evidence file of one event (PNG, JPEG or PDF) as an attachment with `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `X-Content-SHA256`. The bytes are re-hashed against the digest in the storage key and against their type before they are sent; a mismatch is a 500 and nothing is served. Every successful read is audited (`order.hold_evidence_read`). 404 for another shop's order, an order without a hold, an event of another order or an event without a file.

**`GET /carrier-results/:id/resolution-status`** (`shipments.dispatch`, checked after the row is found; ONE-30, O-25): `{resultId, status, openRequest: {id, requestedBy, reason, createdAt} | null, awaitingIndependentResolver}`. `awaitingIndependentResolver` is true for a row in MANUAL_RECONCILIATION or MANUAL_SUBMITTING when no active, TOTP-enrolled member with the resolver role and a base role is outside the persons the separation of duties excludes; the server then logs a warning. Read only; no evidence or storage key. 404 for another shop's row.

**Reconciliation work lists** (Phase 11 follow-up; RQL-01 … RQL-07). Both are tenant collections, read only, oldest first, keyset paginated: `limit` 1–100 (default 50), `cursor` = the `nextCursor` of the previous page (opaque; null on the last page; a malformed one is 400). An unknown query parameter is 400. Neither writes an audit record or a log line.

**`GET /order-holds`** (`shipments.reconciliation.read_evidence`, as `GET /orders/:id/hold`) with `state` = `OPEN` (default) or `RESOLVED`: `{items: [{holdId, orderId, state, caseNo, openedAt, resolvedAt, resolvedBy, eventsInCase, lastEventAt}], nextCursor}`, ordered by `openedAt` (the opening of the current case) then `holdId`. No reason, event detail, evidence or customer data: the order's hold route has the case.

**`GET /carrier-results/awaiting-reconciliation`** (`shipments.dispatch`, as `GET /carrier-results/:id/resolution-status`): the rows in `UNKNOWN_NEEDS_RECONCILIATION`, `MANUAL_RECONCILIATION` or `MANUAL_SUBMITTING`, ordered by `createdAt` then `resultId`; filters `status` (one of the three), `carrierCode` (`GHN`, `GHTK`), `hasOpenRequest` and `awaitingIndependentResolver` (`true` / `false`). `{items: [{resultId, orderId, batchId, versionId, carrierCode, source, status, clientOrderCode, isSimulated, createdAt, uncertainAt, openRequest: {id, requestedBy, reason, createdAt} | null, awaitingIndependentResolver}], nextCursor}`. `awaitingIndependentResolver` is computed by the same SQL expression as the single-row view (O-25) and is false for an UNKNOWN row. No money, waybill, evidence or customer data.

**`POST /carrier-results/:id/reconciliation-requests`** (`shipments.dispatch`, Idempotency-Key) with `{reason}`.
- Opens a reconciliation request for a row in MANUAL_RECONCILIATION or MANUAL_SUBMITTING. The requester never resolves it.
- Answer: `201 {requestId, resultId, status: "OPEN"}`.
- `409 RESULT_NOT_RESOLVABLE` / `REQUEST_ALREADY_OPEN`; `403 OPERATOR_NOT_ALLOWED`.

**`POST /carrier-results/:id/resolution`** (Idempotency-Key): ResolveCarrierOutcome.
- **Body:** `{requestId, challengeId, code, outcome, waybill?, codAccepted?, reason, evidence: {contentType, base64}}`.
  - The step-up challenge is issued for action `carrier_outcome_resolve` on the carrier result.
  - The evidence is PNG, JPEG or PDF, at most 2 MB, and its first bytes must match its type.
- **Permission:** `carrier.reconciliation.resolve`, checked after the row is found, so another shop's id is 404.
- **Outcomes:**
  - `FOUND` (waybill and COD accepted) → SUCCEEDED and a shipment.
  - `CONFIRMED_ABSENT` → FAILED_FINAL with `absence_verified_at`, only for an API row whose adapter carries a verified E-4 declaration (founder decision Q3).
- **Answer:** `201 {resultId, resolutionId, requestId, outcome, status}`.
- **Refusals:**
  - `401 STEP_UP_REQUIRED`;
  - `403 RESOLVER_ROLE_MISSING` / `RESOLVER_NOT_ELIGIBLE` / `SEPARATION_OF_DUTIES` / `OPERATOR_NOT_ALLOWED`;
  - `409 ROLE_CONFLICT` / `NO_ELIGIBLE_RESOLVER` / `RESULT_NOT_RESOLVABLE` / `REQUEST_NOT_OPEN` / `ABSENCE_EVIDENCE_INSUFFICIENT` / `WAYBILL_IN_USE`;
  - `400 EVIDENCE_SIZE` / `EVIDENCE_TYPE_MISMATCH` / `FOUND_NEEDS_WAYBILL_AND_COD` / `ABSENT_HAS_NO_WAYBILL`.
  The refusals of the resolver are audited as `carrier.resolution_refused`.

### Shipping & tracking [P8]
| Method | Path | P |
|---|---|---|
| CRUD | /shipping-accounts | carriers.manage |
| GET | /carrier-jobs/:id · /carrier-jobs/:id/results | shipments.read |
| POST | /carrier-jobs/:id/retry-failed | shipments.dispatch, IK — failed items only |
| GET | /shipments?status · /shipments/:id/events | shipments.read |

### Automation, messaging, analytics, billing, privacy [P9–P10]
`/policies` (versioned) · `/message-templates` · `/conversations` · `/followups` · `/notifications` · `/analytics/*` · `/subscription` · `/usage` · `/privacy/dsr-requests` · `/audit-logs` (✅ as `/audit-events`, renamed in P5) · `/audit-logs/verify` ✅.

## 5. Webhook intake rules
1. Verify the signature using the provider's documented method. Failure → 401, logged, nothing stored beyond a hash.
2. Store the event in `webhook_events` (deduplicated on the provider event ID) → respond 200 quickly.
3. Process asynchronously through the outbox. Handlers are idempotent.
4. Reject events outside the provider's timestamp tolerance (replay window).
