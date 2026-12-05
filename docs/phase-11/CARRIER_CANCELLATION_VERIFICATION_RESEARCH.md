# Carrier research: can a cancellation be verified from an official source? (2026-12-04)

**Status.** Research for the founder (round 9, item 3: study each carrier, make a capability matrix, find the official source of verification). It answers one question per carrier: **which official, machine-readable source tells us that a waybill is cancelled**, so that `CARRIER_VERIFIED` (and so `shipping.external_cancellation_confirmed`) could one day rest on it. It builds nothing, calls nothing and uses no account.

**How this was read.** On 2026-12-04, in the built-in browser, from the public documentation pages of each carrier (listed in section 5). **No API was called, no account or token was used, and nothing was tested.** The carriers may change these pages. Statements quoted as "documented" are what the page says; they are not verified behaviour. I did not copy the pages: this is a summary.

**What stays in force.** Until a real adapter is built, **tested and reviewed**, production may record only `shipping.external_cancellation_reported` and `shipping.external_cancellation_reference_recorded`. `shipping.external_cancellation_confirmed` is **not** to be emitted by a simulator or from a statement. Any change to the way of verification is reviewed separately (founder, rounds 8 and 9).

## 1. What the carrier port has today (read in the code)
`ports.ts` (`CarrierAdapter`): `createOrder`, `findByClientCode`, `trackingEvents(ctx, waybill)` (polling), a shipper follow-up call, and a `capabilities` object (it includes `lookupByClientCode` and `followUp`). **It has no operation that cancels a waybill and none that reads the cancellation state.** The only adapter is the simulator (`isSimulated`; refused in production). `carrier_code` in the database accepts `GHN` and `GHTK` (a CHECK in `0027`).

## 2. Capability matrix (documented, not tested)
| Capability | GHN (developer.ghn.vn) | GHTK (api.ghtk.vn) |
|---|---|---|
| Create an order | documented (Create Order) | documented (the submit-order group) |
| Our own code on the order | `client_order_code` | the partner id (`order.id` at creation) |
| **Read the status of one order by our own code** | **documented**: `GET .../shipping-order/detail-by-client-code?client_order_code=...` (same data as Order Info; the status field is `status`, "see Order Status Codes") | **documented**: `GET /services/shipment/v2/{TRACKING_ORDER}`, where the tracking order may be the carrier's code or the partner code; returns `status` (a code) and `status_text` |
| Read the status by the carrier's own waybill | documented (Order Info) | documented (the same endpoint) |
| A "cancelled" state exists | documented: the status `cancel` appears in the cancel page (an already cancelled order returns success) | documented: the code `-1` "Hủy đơn hàng" appears in the code table on the webhook page |
| Push of status changes (webhook) | documented: a `switch_status` callback with a `Status` field; configured by the client; deliveries can repeat, so dedupe on order code, type and time | documented: a callback with `status_id`, `reason_code`, `reason`, `action_time`; GHTK retries once when it gets no `200` |
| **An API to cancel** | documented: `POST .../v2/switch-status/cancel`; a batch of order codes, **all-or-nothing** | documented: `POST /services/shipment/cancel/{TRACKING_ORDER}`, also by `partner_id:CODE` |
| When cancellation by API is allowed | documented: only before pickup: statuses `ready_to_pick`, `picking`, `money_collect_picking`; any status from "picked" on is refused (`result: false`) | documented: only the statuses "not received" (1), "received" (2), "picking up" (12); after pickup refused |
| A history of status changes in the read call | not seen in the Order Info page (no log field in the part I read) | not seen in the status page (a single `status`) |
| Who or what cancelled (reason) in the read call | not in the status read; the cancel request takes a reason code; the callback carries `ReasonCode` and `Reason` | the callback carries `reason_code` and `reason`; the code table lists cancel-related lines (see below) |
| Reason and status codes that mention a cancel | the cancel page lists reason codes `GHN-CO001`, `GHN-CO002`, `GHN-CO003`, `GHN-CANCEL-OTHER` | the webhook page's table shows `-1` "Hủy đơn hàng", `112` "NCC báo hủy", `115` and `135` "Đối tác hủy đơn qua API", `133` "Shop báo hủy đơn hàng". **I read these lines only; I did not read whether `112`, `115`, `133` and `135` are status ids or reason codes** |
| Staging or sandbox | documented: a separate staging host (`dev-online-gateway`) and a separate developer portal (`developer.ghn.dev`); accounts are separate | not found in the pages I read; unknown |
| Authentication | a token header and a shop id header | a token header and a partner source header |

## 3. What this means for verification
1. **An official read source exists for both carriers**, from the documentation: the status of one order, by our own code, from the carrier's own API. If an adapter reads `cancel` (GHN) or `-1` (GHTK) for the waybill, that is a **carrier-sourced** statement that the order is cancelled. It is the kind of independent source the founder described (L7), and it needs **no cancel operation** in our adapter: our system would only **read**. That fits the decision that the system never cancels or chooses which waybill to cancel.
2. **A read confirms a state, not an act.** The read says the order is in a cancelled state; it does not say **who** cancelled or **why** (the reason arrives in the webhook, where documented). It also does not prove that the cancellation was the one staff reported. Whether the founder accepts "the carrier's own API shows the waybill cancelled" as `CARRIER_VERIFIED` is **his decision**; I do not set it.
3. **Cancellation by API is only possible before pickup** at both carriers (as documented). A duplicate waybill that has **already been picked up** cannot be cancelled by either API. It would need a return or another carrier process, which is outside this research and is a real operational limit for Q5: staff may be unable to cancel a duplicate that was already collected.
4. **A webhook is a second source**, with its own risks: it can repeat, it can be lost (GHTK retries once), and its authenticity and signature were **not found** in the pages I read. A webhook alone should not be the source of `CARRIER_VERIFIED` until its authentication is known. The polled read is simpler to trust.
5. **Mapping is per carrier and unverified:** GHN's `cancel` and GHTK's `-1` are the documented cancelled states; any other "return" or "lost" status is not a cancellation and must not map to it. The full status tables were not read in full.

## 4. What is missing before a verifying adapter can exist (reported)
| # | Missing | Why it matters |
|---|---|---|
| CR-1 | A real adapter for each carrier (Phase 8.7 has not started) | nothing in the repository calls a real carrier; the simulator is refused in production |
| CR-2 | An account and a sandbox for each carrier | GHN documents a staging host; for GHTK I found none. Without a sandbox the read cannot be tested without touching real orders |
| CR-3 | A port operation to **read the cancellation state** of a waybill (the existing `trackingEvents` may or may not carry it) | the port has none today; adding it is a design change that needs its own review |
| CR-4 | The full status tables of each carrier, read and mapped by a person | I read only the lines about cancellation; wrong mapping would produce a false "confirmed" |
| CR-5 | The authentication of a webhook, if a webhook is to be used | not found in the pages I read |
| CR-6 | The founder's decision on whether a read of the carrier's own API suffices as `CARRIER_VERIFIED` | a policy choice |
| CR-7 | A contract test per carrier against its sandbox, run once per release or on a schedule, and a review of the adapter | the rule "never claim a capability that isn't verified" (CLAUDE.md, ADR-010) |
| CR-8 | A rule for the duplicate that was already picked up | outside the API; operational |

## 5. Sources (public pages read on 2026-12-04)
- GHN developer portal: pages "Cancel Order", "Order Info", "Order Info by Client Order Code", "Order Status Callback (Webhook)" under `developer.ghn.vn/en/docs/...`.
- GHTK API portal: pages "API trạng thái đơn hàng" (tracking status), "API huỷ đơn hàng" (cancel order) and "Webhook" under `api.ghtk.vn/docs/submit-order/...`.
Not read: the Order Status Codes page of GHN, the order-creation pages, the list of status codes of GHTK outside the lines quoted, any authentication or signature page, any other carrier.

## 6. State
| Item | State |
|---|---|
| Research | done for the two carriers the database already names; documentation only |
| `CARRIER_VERIFIED` | no adapter exists; **not reachable today** |
| `shipping.external_cancellation_confirmed` | refused in production |
| Phase 8.7 | not started; needs sandbox accounts |
| R evidence | not cited |
