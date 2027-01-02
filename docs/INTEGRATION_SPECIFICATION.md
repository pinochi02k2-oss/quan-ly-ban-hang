# Integration Specification

Version 1.0 · 2026-11-27 · ADR-009 (AI), ADR-010 (simulators, readiness). Evidence for each classification: [phase-0/INTEGRATION_VERIFICATION.md](phase-0/INTEGRATION_VERIFICATION.md).

> **Honesty rule (directive §2, §11):** no integration below is above `DOCUMENTED`. No real credentials have been used. Simulated data is always marked `isSimulated`.

## 1. Readiness register (current)
| Integration | Class | Readiness | Fallback | Founder action needed |
|---|---|---|---|---|
| GHN | Requires credentials | DOCUMENTED | File B Excel | Staging account + token |
| GHTK | Requires credentials | DOCUMENTED | File B Excel | Staging account + token |
| Viettel Post | Not verified (likely contract) | NOT_VERIFIED | File B Excel | Contact business team |
| J&T Express, SPX Express | Not verified | NOT_VERIFIED | File B Excel | Obtain docs/templates |
| Facebook Page live comments | Requires app review + business verification | DOCUMENTED | Manual / CSV | Meta Business Verification |
| Facebook profile/group lives | Not available | — | Manual | — |
| Messenger messaging | Not verified (policy windows) | NOT_VERIFIED | Copy-to-clipboard | — |
| TikTok Shop Open API | Requires partner approval; VN not verified | NOT_VERIFIED | Manual | Partner registration |
| TikTok LIVE comments | No official API found | NOT_VERIFIED | Manual / assisted | — |
| VietQR | Technically available (EMVCo); NAPAS spec version unverified | DOCUMENTED | — | Obtain NAPAS spec |
| Bank statement import (file) | Technically available (file upload) | — | — | Sample statements per bank |
| Bank / aggregator API | Not verified | NOT_VERIFIED | Manual verification | Commercial decision |
| AI provider (OpenAI or other) | Requires credentials | NOT_VERIFIED | Rules-only | API account + data review |
| Zalo ZNS / SMS / voice | Requires commercial agreement | NOT_VERIFIED | In-app + email | Commercial decision |
| Carrier shipper contact channel | Not verified per carrier | NOT_VERIFIED | Notify staff (manual call) | — |

## 2. Common adapter rules
1. **Layering:** ports live in `application/ports`; adapters live in `infrastructure/adapters/<provider>`; simulators live in `packages/adapters/<provider>/simulator`.
2. **Types:** vendor DTOs never leave the adapter. Responses are normalized and validated with Zod. Unknown fields are ignored, and unknown enum values are mapped to `UNKNOWN`, which goes to review.
3. **Timeouts:** every call has a timeout (default 10 s), a retry only for idempotent or explicitly safe operations, and a circuit breaker per (provider, tenant account).
4. **Recording:** request and response **references** and redacted bodies are stored for 90 days (for disputes). Credentials and PII are redacted.
5. **Credentials:** they come from `integration_credentials`, decrypted per call. They are never logged and never returned to clients.

## 3. Carrier port
```ts
interface CarrierAdapter {
  readonly carrier: CarrierCode;                       // 'GHN' | 'GHTK' | 'JNT' | 'SPX' | 'VTP' | …
  readonly capabilities: { quote: boolean; idempotencyKey: boolean; lookupByClientCode: boolean; cancel: boolean; label: boolean; webhook: boolean; codReadback: boolean };
  validate(order: CarrierOrderDraft): ValidationIssue[];
  quote(order: CarrierOrderDraft): Promise<Quote>;
  createOrder(order: CarrierOrderDraft, idempotencyKey: string): Promise<CarrierCreateResult>;   // ONLY called by SubmitApprovedItem
  findByClientCode(clientOrderCode: string): Promise<CarrierOrderRef | null>;
  cancel(ref: CarrierOrderRef): Promise<void>;
  getLabel(ref: CarrierOrderRef): Promise<FileRef>;
  parseWebhook(req: RawWebhook): Promise<NormalizedShipmentEvent[]>;   // verifies signature
  mapStatus(raw: string): ShipmentStatus | 'UNKNOWN';
}
type CarrierCreateResult =
  | { kind: 'SUCCEEDED'; ref: CarrierOrderRef; codAccepted: Money }
  | { kind: 'REJECTED'; code: string; message: string; retryable: false }
  | { kind: 'FAILED'; code: string; retryable: boolean }
  | { kind: 'UNKNOWN'; reason: 'TIMEOUT' | 'NETWORK' | 'MALFORMED' };     // never blindly retried
```

### Submission algorithm (`SubmitApprovedItem`, one export item)
1. Guard checks (ORDER_APPROVAL_WORKFLOW §7, layers 1–2). Any failure → abort with no call.
2. Insert or lock `carrier_batch_results` (status REQUESTING, `idempotency_key = export_item_id`), and commit **before** the network call.
3. Use the client order code = `LSC-{tenantShort}-{exportItemShort}` (stable across retries).
4. Handle the result:
   - SUCCEEDED → save the waybill and set status SUCCEEDED (DB-5). If `codAccepted` ≠ `cod_sent` → exception `CARRIER_COD_MISMATCH` and alert;
   - REJECTED / FAILED (non-retryable) → FAILED_FINAL with the reason;
   - FAILED (retryable) → FAILED_RETRYABLE, then backoff;
   - UNKNOWN → `UNKNOWN_NEEDS_RECONCILIATION` → a job calls `findByClientCode`:
     - found → SUCCEEDED;
     - confirmed absent → retryable;
     - lookup unsupported → manual reconciliation task, **never an automatic resend**.
5. Retries touch only items in FAILED_RETRYABLE (APR-05/06).

### Built in 8.1
- **Shipping accounts** (`POST/GET /shipping-accounts`, `POST /shipping-accounts/{id}/disable`):
  - per shop, carrier GHN or GHTK;
  - the pickup contact is sealed (PII field `shipping.pickup`);
  - a **real account is refused** (`409 INTEGRATION_NOT_VERIFIED`) until that carrier is SANDBOX_VERIFIED and an adapter is bound. Today GHN and GHTK are DOCUMENTED, so only simulated accounts exist.
- **Port:** `CarrierAdapter` with `validate`, `createOrder` and `findByClientCode`. `quote`, `cancel`, `label` and webhooks are added with the step that needs them.
- **Simulator** (`SimulatedCarrier`, providers `ghn-sim` / `ghtk-sim`, never bound in production; on staging it is, §8):
  - it behaves like a carrier **without** an idempotency key: a second create with the same client order code is REJECTED `DUPLICATE_CLIENT_ORDER_CODE`, so our side must look it up;
  - its accepted orders live in `carrier_sim_orders`;
  - scripted faults (`POST /shipping-accounts/{id}/simulator/faults`, simulated accounts only) are consumed in order: `TIMEOUT_AFTER_CREATE` (created, answer lost), `TIMEOUT_BEFORE_CREATE`, `HTTP_5XX`, `REJECT`, `MALFORMED`, `COD_MISMATCH` (+1,000đ accepted), `LOOKUP_UNAVAILABLE`;
  - its COD limit (100,000,000đ) is the simulator's own, not a carrier rule.

### Built in 8.2
- **Use case:** `SubmitApprovedItem` follows the algorithm above.
  1. The record (`carrier_batch_results`, one per export item; the idempotency key is the export item) is written REQUESTING with a 2-minute lease and committed before the call.
  2. The client order code is `LSC-{tenant 8 hex}-{export item 12 hex}`.
  3. Outcomes:
     - SUCCEEDED, with `CARRIER_COD_MISMATCH` flagged and alerted (`carrier.cod_mismatch`) when the accepted COD differs;
     - REJECTED → FAILED_FINAL, except a duplicate-code rejection, which is reconciled by lookup;
     - FAILED → FAILED_RETRYABLE or FAILED_FINAL;
     - UNKNOWN (timeout, network, malformed) → UNKNOWN_NEEDS_RECONCILIATION → lookup:
       - FOUND → SUCCEEDED;
       - ABSENT → FAILED_RETRYABLE;
       - outage → still UNKNOWN;
       - no lookup capability → MANUAL_RECONCILIATION.
- **Guards:** a simulated version can only go to a simulated account. Every request, refusal and result is audited.
- **Not yet:** retries are explicit re-runs. Batch dispatch, backoff and "retry failed only" come in 8.3.
- **Changed in Phase 11 step 11.B.8a (ADR-016 R-12, W-1, Y-1, Z-1, Z-6; founder decisions 11.B.8 Q1–Q6):** the outcome rules above are replaced as follows, for every API submission, whether or not R-13 is on.
  - **Marker:** the first uncertain outcome of any attempt sets `uncertain_at`, which is never cleared. Uncertain outcomes are a timeout, a network error, a malformed answer, a duplicate-code rejection, a possibly accepted failure, or a lease that expired while REQUESTING.
  - **W-1:** a retryable FAILED (a 5xx) is possibly accepted. It goes to UNKNOWN_NEEDS_RECONCILIATION and is looked up, never resent at once. The exception is a code in the adapter's `preSendErrors`; that list is empty for every adapter. A non-retryable FAILED and an explicit rejection stay FAILED_FINAL.
  - **ABSENT:** it is evidence only when E-1 … E-5 all hold:
    - E-1, E-2: same account, carrier and client code;
    - E-3: an explicit answer, and the carrier never answered DUPLICATE_CLIENT_ORDER_CODE for this row (`duplicate_code_seen_at`, 0048);
    - E-4: the adapter's verified `absenceProof` with no visibility delay (a delay cannot be measured until 8b records the time of the last send);
    - E-5: a client code unique per shop and built from the export item.
    Then the row becomes FAILED_RETRYABLE with `absence_verified_at`, and the check is audited as `shipping.absence_checked` with its criteria. Otherwise it becomes MANUAL_RECONCILIATION (`ABSENT_NOT_VERIFIED`).
    - Only the simulator declares `absenceProof`; no real carrier has a verified declaration.
    - A row whose absence was verified once, then sent again and again uncertain, cannot record new evidence: its next ABSENT goes to MANUAL_RECONCILIATION (`ABSENCE_ALREADY_RECORDED`).
  - **Z-6:** a row with an uncertain send and no verified absence is only looked up, never resent.
  - **Unchanged:** a lookup error keeps UNKNOWN (also a lookup that throws, which earlier became MANUAL_RECONCILIATION); no lookup capability gives MANUAL_RECONCILIATION.
  - **Since 11.B.8b (ADR-016 N-3, NR-1, NR-2, NR-4, OD-1, OD-2, OD-5; migration 0049):**
    - **Schedule:** an UNKNOWN row is looked up on its own schedule by `RunDueLookups` (topic `carrier.lookups_due`, `npm run carrier:lookups`), which only looks up and never sends. The worker can insert that topic itself since 11.H.3, as a second path (off by default); both paths together make one lookup per due row (WRK-18). A replayed `carrier.submit_item` event also looks up first (WRK-19).
      - The first lookup of a send is 30 s after it (`last_sent_at`).
      - The slots are then 30 s, 2 min, 10 min, 30 min and 1 h from `uncertain_at`, then hourly.
      - After missed slots there is one catch-up lookup, then the next future slot.
      - Rows are claimed with SKIP LOCKED and a 2-minute lease.
    - **Threshold:** past 24 hours from `uncertain_at`, a failed lookup moves the row to MANUAL_RECONCILIATION (`LOOKUP_THRESHOLD`). The first lookup of the latest send keeps it UNKNOWN for one more slot.
    - **Dispatch round:** the round no longer waits for an UNKNOWN item, and "retry failed" no longer picks one (founder decision Q2).
    - **Version status:** a version with an unknown item is PARTIALLY_SUBMITTED. It becomes SUBMITTED when the lookup finds the last unknown item.
    - **Unknown count:** `unknownCount` is reported in `GET /export-versions/{id}/submissions` and in the round audit.
    - **E-4 visibility delay:** measured from `last_sent_at`.
    - **Not built:** the immediate resends of RT-1, because the W-1 list is empty (founder decision Q1).

### Built in 8.3
- **Dispatch:** `POST /export-versions/{id}/dispatch` (`shipments.dispatch`, Idempotency-Key, 202) works on the current version with an effective approving decision.
  - The version moves APPROVED / PARTIALLY_APPROVED → SUBMITTING.
  - A `carrier_dispatches` row lists exactly the approved items, and one `carrier.submit_item` job is queued per item.
- **Job:** `ProcessDispatchItem` runs `SubmitApprovedItem`.
  - An unsettled outcome (retryable failure, unknown answer, in progress) throws, so the outbox retries it with its backoff, up to 5 tries per item (our own counter).
  - When every item is done, the round ends: SUBMITTED if every approved item has a waybill, otherwise PARTIALLY_SUBMITTED.
  - **One event delivered twice at once (SHP-05):** the second delivery sends nothing, but it can use up the tries and close the item as `IN_PROGRESS` while the first still waits for the carrier. A settled answer that comes later still counts. While the round is open, it replaces `IN_PROGRESS`. After the round has ended, the version becomes SUBMITTED once every approved item has a waybill; the counts of the ended round stay as they were. A failure that may be sent again is not tried again by itself; "retry failed" picks it.
- **Retry failed only (APR-06):** `POST /export-versions/{id}/dispatch/retry-failed` takes a PARTIALLY_SUBMITTED version back to SUBMITTING and dispatches only items whose record is FAILED_RETRYABLE, UNKNOWN or an expired REQUESTING. It never touches SUCCEEDED, FAILED_FINAL or MANUAL_RECONCILIATION items, and it uses the same shipping account (409 `NOTHING_TO_DISPATCH` otherwise).
  - **On a version that was replaced (SHP-06):** the call is refused (409 `VERSION_NOT_CURRENT`) and sends nothing. The failed records that cannot be at the carrier are closed all the same (ADR-016 O-08), because nothing else could settle them: their orders could be neither sent nor approved again. The same holds while the round of the old version is still running; its job then finds the record closed. The web page shows only the current version, so this is an API call, like the regeneration (`POST /export-batches/{id}/regenerate`) that leads to it.
- **Read:** `GET /export-versions/{id}/submissions` returns the rounds and the per-item records.
- **Web:** the batch page has the dispatch panel (simulated accounts are labelled), a waybill column, and "Gửi lại đơn lỗi".
- **Not yet:**
  - a limit per carrier account: since 11.H.4 the jobs go through the queue `carrier-submit`, two at once in each worker, for all shops and carriers together;
  - an order changed while its version is SUBMITTING is refused before the call (`STALE_ITEM`) and stays unsubmitted. It goes into the next batch: a new version is not generated for a version that has started shipping, to avoid shipping its other orders twice.

### Built in 8.6 (COD remittance)
- **Import:** `POST /cod-remittances` (`reconciliation.manage`, Idempotency-Key) with `{carrierCode, filename, csv}`. The format is GENERIC_CSV: "Mã vận đơn" and "Tiền thu hộ" are required; "Phí" and "Thực nhận" are optional, one is derived from the other, and both given must add up.
- **Per line:** the waybill is matched to a shipment of that carrier.
  - MATCHED / SHORT / OVER (`difference = collected − expected`, exact). Only these settle the shipment, and a shipment is settled once (unique index).
  - UNKNOWN_WAYBILL, NOT_DELIVERED, ALREADY_REMITTED, DUPLICATE_IN_FILE, INVALID_ROW are listed for review.
  - SHORT and OVER open `COD_REMITTANCE_DIFFERENCE` on the shipment.
  - Fees are recorded per line and in totals (`total_net = total_collected − total_fees`); they never enter the comparison.
- **Missing money:** `GET /cod-remittances/outstanding` lists the delivered shipments with COD > 0 not remitted yet (MISSING).
- **Records:** the statement is stored with its SHA-256 and imported once, and the import is audited.
- **Not yet:** the order ledger is not changed by a remittance (COD settlement entries, and per-carrier statement formats, come when a carrier and its sample statements are known).

### Carrier-specific notes (from public docs, to be confirmed in sandbox)
- **GHN:** headers `Token`, `ShopId`; staging `dev-online-gateway.ghn.vn`, production `online-gateway.ghn.vn`; uses GHN's own district/ward IDs, so a mapping table is required.
- **GHTK:** headers `Token`, `X-Client-Source`; staging `services-staging.ghtklab.com`; the token has scopes and an expiry.

## 4. Social / comment ingestion port
```ts
interface CommentSource {
  readonly platform: 'FACEBOOK_PAGE' | 'TIKTOK' | 'MANUAL';
  readonly mode: 'WEBHOOK' | 'SSE' | 'POLL' | 'MANUAL';
  start(live: LivestreamRef): Promise<void>;
  stop(live: LivestreamRef): Promise<void>;
  // emits NormalizedComment { platformCommentId, platformCreatedAt?, authorPlatformId, authorName, text, editedAt? }
}
```
- **Facebook (once approved):**
  - read `/{live-video-id}/comments` for backfill, and SSE `live_comments` for real time (per the docs);
  - the permission set is to be confirmed in the Phase 6 spike;
  - webhook delivery of live comments is **not assumed**.
- **TikTok:** `MANUAL` only. Unofficial libraries are **prohibited**.
- **Manual / CSV:**
  - staff type or paste; the system assigns `ordering_source = ARRIVAL` unless the CSV supplies platform timestamps;
  - the UI shows that ordering is approximate.

## 5. Payment & reconciliation ports
- `BankStatementParser` (per bank file format) → normalized lines `{ bankRef, amount, occurredAt, description }`. Matching uses the VietQR order reference in the description first, then amount + time window. **Matches are proposals until a finance reviewer confirms them**, unless the tenant enables auto-match for exact reference + exact amount. In that case reconciliation_status = MATCHED, while VERIFIED still needs a verifier unless the policy `auto_verify_exact_bank_match` is approved by the owner (audited).
- `VietQrGenerator`: EMVCo payload with bank BIN, account and amount, and the add-info `LSC {orderRef}`. Verified against at least 3 banking apps before go-live.
- **Built in 6.8:**
  - **Statement format:** `GENERIC_CSV` only (`date,amount,description[,reference]`; dd/mm/yyyy in UTC+7 or ISO; "." or "," thousands separators; debits ignored). Bank-specific formats wait for real sample files (founder action).
  - **Matching:** proposals only. `LSC <ref>` matches the order's open payment of the same amount, or records a PENDING `BANK_STATEMENT` payment from the line. Without a reference, it takes exactly one open BANK_TRANSFER payment of the same amount within ±2 days. Each confirmation is a finance reviewer's (SoD); auto-match waits for an owner-approved policy (6.9).
  - **One import (since 2026-12-22):** the whole file is read, matched and written together, in one transaction. A default import takes the same few SQL statements for any number of lines; with auto-match, each matched line takes a few more. The orders that lines name or are matched to are locked by id before any payment, and the payments are read again after the locks (ADR-016 R-08, R-10). So a payment decided meanwhile is not proposed, and two imports never propose the same payment.
  - **Order reference:** the first 10 hex digits of the order id. A reference shared by two orders is a MISMATCH, never a guess.
  - **VietQR:** payload per public EMVCo MPM / NAPAS guides (GUID A000000727, service QRIBFTTA, CRC-16/CCITT-FALSE). Readiness stays **DOCUMENTED** until checked in ≥ 3 banking apps. The API returns the payload string; rendering the QR image is the web app's job.

## 6. AI port (ADR-009)
```ts
interface AiPort {
  extractOrderIntent(input: { text: string; liveCodes: LiveCodeInfo[]; locale: 'vi' }): Promise<AiResult<OrderIntent>>;
  draftMessage(input: { templateKey: string; context: MessageContext }): Promise<AiResult<{ text: string }>>;
  classifyException(input: ExceptionContext): Promise<AiResult<{ code: string }>>;
  detectAddressAnomaly(input: AddressInput): Promise<AiResult<{ anomalies: string[] }>>;
}
type AiResult<T> = { ok: true; value: T; confidence: number; provider: string; model: string; promptVersion: string } | { ok: false; reason: 'SCHEMA_INVALID' | 'PROVIDER_ERROR' | 'DISABLED' };
```

## 7. Messaging, voice and notification ports
`MessageChannel.send(to, templateKey, vars)` returns `{ status, providerRef }`. Channels must check consent (`consent_records`) and the platform's messaging policy before sending. `NotificationChannel` covers in-app and email first.

## 7a. Webhook intake and the credential vault (built in 6.3)
- **Endpoint:** `POST /api/v1/webhooks/:provider` (public).
- **Flow:**
  1. Parse the body; malformed → 400.
  2. Route by (platform, account external id) through the only cross-tenant lookup, `webhook_resolve_social_account()`. Unknown or disconnected → 202 *ignored*, nothing stored.
  3. Reveal the account's webhook secret through the vault (logged).
  4. Verify the HMAC over the **exact raw body** in constant time. Then enforce a ±5-minute window on the signed `sentAt`.
  5. Store once per (tenant, provider, provider event id), then emit the `webhook.received` outbox event. Step 6.4 turns events into comments.
- **Simulator `facebook_page_sim`:** our own Facebook-like format, not Meta's. It is documented in its adapter file. It is never bound in production (`webhookSourcesFor`). Staging binds it (§8), but nobody outside reaches the route there.
- **No real provider is bound.** Facebook webhook delivery of live comments is still **not assumed** (§4).
- **Credential vault:** secrets are write-only through the API, sealed with `CREDENTIAL_ENCRYPTION_KEY`, and readable only through `credential_reveal()`, which writes `credential_access_log`. Disconnecting an account revokes its secrets.

## 8. Simulators (ADR-010)
- **Where they are bound** (`SimulatorRule`, the one place that decides):
  - with `NODE_ENV` `development` or `test`: all of them;
  - with `NODE_ENV=production`: none;
  - with `NODE_ENV=production` and `APP_ENV=staging`, when the database has the label `staging` too: carrier, comments of a platform, messages and AI. Not the key service and not the anchor store. If setting and label differ, nothing starts.
- **Imported comments (11.G, ADR-016 §3.9):** a comment pasted as CSV or typed in takes the flag of its livestream's social account; the caller cannot choose it.
  - Comments imported before 11.G keep the value they were stored with, so no gate may rely on the comment's flag. The export version, the banner and the refusal `SIMULATED_DATA_TO_REAL_CARRIER` read the account.
  - In a database labelled `production`, importing into a simulated account is refused as a whole with `409 SIMULATION_NOT_ALLOWED`.
- **Per port:** every port has a simulator.
- **Failure injection:** simulators accept scenario headers or config: `timeout`, `5xx`, `malformed`, `duplicate_webhook`, `delayed_status`, `cod_mismatch`.
- **Carriers:** the carrier simulator keeps an in-memory waybill store so that `findByClientCode` works. This is required by APR-05.
