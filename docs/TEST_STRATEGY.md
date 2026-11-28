# Test Strategy

Version 1.0 · 2026-11-27 · Directive §17

> **Evidence rule:** a test counts as passed only when it was **executed** and its result is recorded in PROJECT_STATUS.md (date, command, counts, environment). A test that is planned but not written is listed as such. Never "assumed passing".

## 1. Levels and tools
| Level | Tool | Scope | Gate |
|---|---|---|---|
| Unit | Vitest 5 | Domain services, value objects, parsers, state machines | 100 % line + branch on `financial`, `approval`, `shipment-state`, `money` |
| Property-based | fast-check 4 | Financial invariants F-1..F-8, Money, parser robustness | ≥ 10,000 runs per property in CI |
| Mutation | Stryker 10 | `financial`, `approval` domain | score ≥ 90 % |
| Integration | Vitest + real PostgreSQL (embedded locally / service container in CI) + Redis | Repositories, RLS, triggers, use cases, queues | all green |
| Contract | Recorded and live sandbox (when credentials exist) per adapter; OpenAPI response validation | Adapters, API | all green; sandbox job nightly |
| Security | Generated cross-tenant suite, operator suite, RLS classification, authz matrix, secret scan, SAST (Semgrep), dependency audit | whole app | block merge |
| End-to-end | Playwright 1.65 | Golden path + refusal paths in the web app | all green on staging |
| Load / concurrency | k6 (binary) + Vitest concurrency tests | Comment ingestion, approval races, ledger races | NFR-2 met |
| Recovery | Scripted restore drill | Backups | quarterly + before go-live |

## 2. Test catalog
Status legend: ✅ exists and passed (date) · 📝 specified, not yet written · phase in brackets.

### 2.1 Financial / COD — mandatory (FINANCIAL_AND_COD_RULES §11)
COD-01 … COD-14 📝 [P6]. Plus F-1 … F-8 property tests 📝 [P6]. Plus MONEY-01..06 (allocation without loss, currency mismatch, overflow, string round-trip, algebra, DB numeric round-trip) ✅ CI #1–#4; no-float lint rule verified by negative control.

### 2.2 Approval — mandatory (ORDER_APPROVAL_WORKFLOW §9)
APR-01 … APR-10 📝 [P7/P8]. Carrier calls are counted by a spy adapter that asserts **zero requests** for the refusal cases.

### 2.3 Tenant isolation and access
| ID | Test | Status |
|---|---|---|
| XT-01 | Generated cross-tenant suite over every route (resource → 404, no leaks, no B-state change) | ✅ 2026-11-27 |
| XT-02 | Negative control: an injected RLS bypass and an undeclared route are detected | ✅ 2026-11-27 |
| RLS-01..10 | Role attributes, table classification, zero rows without context, WITH CHECK, secret columns, composite FKs, transaction-local context | ✅ 2026-11-27 |
| OPS-01 | Operator without an assignment → 404 for that shop | ✅ CI #4 2026-11-27 |
| OPS-02 | Revoked authorization → refused on the next request | ✅ CI #4 2026-11-27 |
| OPS-03 | Expired authorization → refused | ✅ CI #4 2026-11-27 |
| OPS-04 | Action outside the authorized scopes → 403 | ✅ CI #4 2026-11-27 |
| OPS-05 | Dashboard summary includes only authorized shops | ✅ CI #4 2026-11-27 |
| OPS-06 | `app.tenant_ids` ignored by base tables | ✅ CI #4 2026-11-27 |
| OPS-07 | Every operator action and dashboard read is audited in each affected tenant | ✅ CI #4 2026-11-27 |
| OPS-08 | System administrator has no tenant data access | ✅ CI #4 2026-11-27 |
| AUTH-01..09 | Login, 2FA enforcement, TOTP replay, refresh rotation/reuse, logout, immediate disable, privilege gain → enrollment, forged/alg-none tokens | ✅ 2026-11-27 |
| RBAC-01..08 | Catalog parity, system roles, owner-only owner grant, last owner, validation | ✅ 2026-11-27 |
| RATE-01..03 | Login lockout, MFA attempt limit, webhook rate limit | ✅ CI #4 2026-11-27 |

Also executed in Phase 5 (all ✅ CI #4): OPS-09 (assignment rules), OPS-10 (operator 2FA), RATE-04 (Redis limiter across instances), IDEM-01..07 (Idempotency-Key), LOG-01, ERR-01/02, API-01/02, SIM-03 (app role cannot change environment), INT-01 (readiness endpoint).

### 2.4 Audit, outbox, queues
| ID | Test | Status |
|---|---|---|
| AUD-01..07 | Chain, gap-free under concurrency, forged fields ignored, append-only (app and superuser), tamper (edit, delete) detection | ✅ 2026-11-27 |
| OBX-01..03 | Rollback discards; exactly-once with concurrent relays in the right tenant context; retry → dead letter | ✅ 2026-11-27 |
| ANC-01 (10.7) | Audit head anchored once per change; write-once store (same anchor = no-op, another hash refused, read-only files); per shop; verify endpoint reports the anchors | P10 (10.7) |
| ANC-02 (10.7) | A consistent rewrite (edit + every later hash recomputed by a superuser) passes `audit_verify_chain` but fails against the anchor | P10 (10.7) |
| ANC-03 (10.7) | A cut tail passes the recomputation, but the anchored event is missing | P10 (10.7) |
| ANC-04 (10.7) | Production refuses the simulated anchor store and defaults to disabled; the disabled path; anchor and tenant-path validation | P10 (10.7) |
| QUE-01 | Relay crash between publish and mark → no duplicate job (BullMQ jobId = event ID) | ✅ CI #4 2026-11-27 |
| QUE-02 | DLQ after max attempts; audited manual replay | ✅ CI #4 2026-11-27 |
| QUE-03 | Job re-establishes the tenant context; a payload for tenant B can't touch A | ✅ CI #4 2026-11-27 |
| QUE-04 | Scheduled job runs once per schedule under multiple workers | ✅ CI #4 2026-11-27 |
| QUE-05 | Redis loss → jobs rebuilt from the outbox | ✅ CI #4 2026-11-27 |

### 2.5 Ingestion, orders, export, shipping, automation
| ID | Test | Phase |
|---|---|---|
| PRD-01..07 | Catalog: decimal-string money, SKU unique per shop with rollback, If-Match 428/412, RBAC, status filter, sellable_qty ≥ 0 | P6 (6.1) |
| CUS-01 | Vietnamese phone normalization (all spellings) and masking | P6 (6.2) |
| CUS-02 | PII ciphertext bound to tenant and field; tampering detected | P6 (6.2) |
| CUS-03 | Phone lookup hash deterministic per shop, different across shops; keys must differ | P6 (6.2) |
| CUS-04 | No clear-text phone/address in DB rows or audit records | P6 (6.2) |
| CUS-05 | Invalid phones and province/ward/district codes → 400 | P6 (6.2) |
| CUS-06 | Find by phone in any spelling; masked lists; another shop never matches; LIKE wildcards escaped | P6 (6.2) |
| CUS-07 | Platform identity unique per shop (409), reusable across shops | P6 (6.2) |
| CUS-08 | One default address; archive clears it; If-Match; location change resets validation | P6 (6.2) |
| CUS-09 | Detail read audited; phone update re-encrypts; stale version 412; phone can be cleared | P6 (6.2) |
| CUS-10 | Ciphertext copied into another shop fails closed (no data returned) | P6 (6.2) |
| PAY-01 | Recorded payment is PENDING and never reduces COD; projection stored (COD-04) | P6 (6.6) |
| PAY-02 | Deposit → remaining balance; fully paid → 0; unpaid → full, through the API (COD-01..03) | P6 (6.6) |
| PAY-03 | Separation of duties in the use case and in the database (L-4) | P6 (6.6) |
| PAY-04 | Provider reference once per shop (L-2, COD-05) | P6 (6.6) |
| PAY-05 | Refund pending blocks; verified refund (COD-07); reversal to zero (COD-06); cap in use case and trigger (L-7) | P6 (6.6) |
| PAY-06 | Ledger append-only: immutable facts, forward-only status, events, no DELETE (L-1) | P6 (6.6) |
| PAY-07 | Rejected payment ignored; overpayment flagged (COD-08) | P6 (6.6) |
| PAY-08 | An order holding money cannot be cancelled (FR-ORD-4) | P6 (6.6) |
| PAY-09 | Idempotency-Key required and replayed (L-3); money input validation | P6 (6.6) |
| PAY-10 | Summary lists counted and ignored transactions with reasons | P6 (6.6) |
| QR-01..04 | CRC-16 check value; payload TLV/fields/CRC (property, 1k); order reference extraction; VietQR through the API (payee required, outstanding default, cap) | P6 (6.8) |
| REC-00 | GENERIC_CSV parsing: UTC+7 dates, separators, debits, row-numbered errors | P6 (6.8) |
| REC-01 | LSC ref → proposal; nothing counts until a different person confirms; COD drops after | P6 (6.8) |
| REC-02 | Amount + time proposal of an existing pending payment | P6 (6.8) |
| REC-03 | Same file once; overlapping lines skipped (D-3) | P6 (6.8) |
| REC-04 | Unknown ref → MISMATCH; several candidates → UNMATCHED; debits ignored | P6 (6.8) |
| REC-05 | Rejecting a proposal rejects the import-created payment | P6 (6.8) |
| REC-06 | Malformed statement refused with the line; nothing stored | P6 (6.8) |
| POL-01 | Safe defaults for every key | P6 (6.9) |
| POL-02 | Strict values: no unknown fields (no hard-rule override), no auto-verify without auto-match, unknown keys, permission | P6 (6.9) |
| POL-03 | Nothing changes until the shop owner approves; one open proposal; immutable versions; outbox event | P6 (6.9) |
| POL-04 | Calculator follows the shipping policy (COD-14 via API); fully paid stays 0 (COD-13); projections refreshed by the consumer; history | P6 (6.9) |
| POL-05 | Required deposit → DEPOSIT_PENDING and blocked | P6 (6.9) |
| POL-06 | Auto-match: MATCHED but still PENDING; COD unchanged | P6 (6.9) |
| POL-07 | Owner-approved auto-verify counts at once; never when the approving owner recorded the payment | P6 (6.9) |
| SPEC-01..51 | FIN-1 example-based specification: every output field, status branches, reason order, D-2 boundaries, validation, hash sensitivity | ✅ CI #28 |
| MUT-01 | Mutation score ≥ 90 % on the financial calculator (Stryker; build breaks below) | ✅ CI #28 (94.78 %) |
| DEMO-06 | Phase 6 gate: comment → order → VietQR → statement → confirmation → COD breakdown via the API | ✅ CI #28 |
| CMT-01 | Duplicate webhook/comment event → one record | P6 (6.3 webhook, 6.4 comment) |
| CMT-02 | Ordering uses the platform timestamp, not arrival | P6 (6.4) |
| CMT-03 | An edited comment does not create a second order | P6 (6.4) |
| CMT-04 | Webhook replay outside the window → rejected; bad signature → 401 | P6 (6.3) |
| INT-01 | Real platform refused below SANDBOX_VERIFIED; simulators never bound in production; SIM-02 guard on new tables | P6 (6.3) |
| INT-02 | Secrets write-only, sealed, unreadable by lsc_app, reveals logged | P6 (6.3) |
| INT-03 | A page is active in one shop only; generic refusal | P6 (6.3) |
| INT-04 | Unknown/disconnected pages ignored and nothing stored; secrets revoked | P6 (6.3) |
| INT-05 | Tenant B page events never reach tenant A | P6 (6.3) |
| CON-01 | Consent append-only; latest decision is current | P6 (6.3) |
| CMT-05 | Stock allocated by comment order under concurrency | P6 (6.4) |
| CMT-06 | CSV paste: quoting, timestamps, header validation | P6 (6.4) |
| LIVE-01 | Livestream lifecycle; comments need LIVE; `livestream.ended` emitted | P6 (6.4) |
| PRS-01..07 | Parser: orders, review reasons, chit-chat, phone extraction, never throws + deterministic (10k), ORDER always a lineup variant with sane quantity (10k), edit re-parse | P6 (6.4) |
| REV-01 | Review: create the line or dismiss; closed items final | P6 (6.4) |
| WHK-01 | Signed simulated webhook → comment → order line, exactly once | P6 (6.4) |
| ORD-01 | Idempotent order creation per comment | ✅ CI #15 |
| ORD-03 | One comment never becomes two items; the losing order rolls back | P6 (6.5) |
| ORD-04 | Delivery address is a frozen encrypted snapshot; no PII in rows or lists | P6 (6.5) |
| ORD-05 | Confirm needs If-Match, address, items; versions bump; outbox events | P6 (6.5) |
| ORD-06 | Money validation: no JSON numbers, discounts within the subtotal (calculator-enforced) | P6 (6.5) |
| ORD-07 | Another shop's variant/customer cannot be ordered | P6 (6.5) |
| STK-01 | Reservation at the server-side price; calculator money as strings | P6 (6.5) |
| STK-02 | Short stock → WAITLISTED (no partial), confirmation blocked, retry on quantity change | P6 (6.5) |
| STK-03 | 12 concurrent orders on 5 units → exactly 5 reserved, never negative | P6 (6.5) |
| STK-04 | Quantity change, removal, cancel return stock; short increase changes nothing | P6 (6.5) |
| ORD-02 | An order edit invalidates the affected export version | ✅ CI #38 (moved from P6 at acceptance) |
| EXP-01..03, EXP-08 (version level) | Every order exactly once; fully paid COD 0 (COD-09); deposit remaining (COD-10); change → STALE → v(n+1); payment, cancellation and policy re-checks; immutable, sealed rows | P7 (7.4) |
| CON-01..05 | Consolidation: late arrival wins stock back by platform time, once per livestream; CONFIRMED keeps stock; needs ENDED + manual runs; pending comments processed; summaries refreshed | ✅ CI #29 |
| EXP-05, EXP-06, EXP-09, EXP-11 | Writer level: formula injection stored as text; phone leading zero; 10k rows within time and heap budget; simulated banner; read back with an independent library | ✅ CI #35 (writer level) |
| EXP-01..04, EXP-07, EXP-10, EXP-11 (file level) | File A partition and Statistics reconcile; fully paid COD 0 and deposit remaining in the file; GENERIC_CARRIER v1 golden file cell by cell; stored checksum = downloaded bytes, audited download; invalid rows excluded and listed; simulated banner on every sheet; superseded versions get no new files | P7 (7.5) |
| APR-02, APR-07, APR-09, APR-10 (basis), V-1..V-9, SoD-2 | Approval gate without carriers: refusals (permission, stale hash, ineligible / unknown items, missing reason) record nothing; APPROVE_ALL record of §5 with audit and outbox; one decision per version; idempotent replay and conflict; an edit after approval invalidates the decision and v2 needs a new one; a payment verified before the stale check is caught by the live re-hash; DB trigger refuses a decision on a non-pending version; SoD-2 refusal and the owner-approved waiver; chain verifies. APR-04 by the cross-tenant suite. APR-01/03/05/06/08 need carrier submission (Phase 8) | P7 (7.6) |
| E2E-04, E2E-05, FMT-01/02, NAV-03 | Browser, against the real API, worker and PostgreSQL: livestream end → worker builds v1, files and the request → a shop manager reviews (COD 0 / remaining / full, total, ineligible order not selectable), downloads File A whose checksum header equals the shown SHA-256, approves → PARTIALLY_APPROVED with outcomes; order staff sees no controls. Money formatting is exact text beyond 2^53; the inbox needs batches.read | P7 (7.7) |
| APR-08 (gate) | An operator without the batches.approve scope gets 403 on a decision; E2E-04 runs on a simulated channel and shows the banner (the Phase 7 gate demo) | P7 (gate) |
| NTF-01, NTF-02 (7.8) | Approvers get one notification per approval.requested event (idempotent), staff and shop admins without batches.approve get none; staff get the decision, the decider does not; approvers get the invalidation; no buyer data in texts. A user reads only their own (404 otherwise), read-all, read_at set once, facts immutable. E2E-04 follows the notification from the badge to the batch | P7 (7.8) |
| EXP-01..12 | See EXCEL_EXPORT_SPECIFICATION §8 (file-level and batch-level cases with 7.4–7.5) | P7 |
| ADDR-01..04 | Valid / needs review / invalid / carrier mapping missing (pure rules) | ✅ CI #33 |
| ADDR-05..08 | Bundled dataset (34 / 3,321, NOT_VERIFIED); real orders validated and logged; per-carrier mapping; reference data read-only, logs append-only | ✅ CI #33 |
| SIM-04, CAR-01..03 (8.1) | No simulator in production and no real adapter bound; real account refused (INTEGRATION_NOT_VERIFIED); pickup sealed; simulator contract: one order per client code, duplicate refused, lookup FOUND/ABSENT, every scripted fault reproduces; another shop's account 404 | P8 (8.1) |
| APR-01/02/03/05, COD-11/12, DB-4/5/6, SHP-01..04 (8.2) | SubmitApprovedItem against the simulator, zero calls counted: not-approved / unknown items refused, forged inserts refused by the trigger (DB-4, DB-6); one waybill per item, a rerun calls nothing; a payment verified after approval is caught before the call and the decision invalidated; lost answers looked up, never resent; 5xx retried, rejections final; garbled answers resolved; COD mismatch flagged and alerted; audit chain verifies | P8 (8.2) |
| FR-SHP-2, APR-06, E2E-06 (8.3) | Dispatch queues one job per approved item and ends SUBMITTED with one waybill each (idempotent, one round at a time, shipments.dispatch only); a retryably failing item ends the round PARTIALLY_SUBMITTED and retry-failed resubmits only it; a final rejection is not retried; an invalidated version cannot be dispatched; E2E-06 dispatches through the real worker under a 5xx and a lost answer and finds exactly one simulator order per approved item | P8 (8.3) |
| TRK-01..03, SHP-04 (shipment), POST_SUBMISSION (8.4) | State machine (pure and in the database); one shipment per success, idempotent; polling applies events in time order and a re-poll stores nothing twice; a late event is history and never moves the status back; an impossible jump and an unknown status open exceptions, the status stays, a person with shipments.dispatch resolves them; a COD mismatch opens an exception; a payment verified after shipping opens POST_SUBMISSION_FINANCIAL_CHANGE once | P8 (8.4) |
| EXP-12 (8.5) | Portal result import: only approved, not yet submitted items match; rejected, unknown, duplicated, unreadable rows, already submitted orders and reused waybills are listed, never applied; partial imports leave PARTIALLY_SUBMITTED; a portal COD difference is flagged; same file refused; exact bytes stored; audited; an imported item is never sent again by the API path; invalidated versions accept nothing | P8 (8.5) |
| REM-01..04 (8.6) | Statement parsing (fee / net derived, must add up, whole đồng); exact comparison beyond 2^53; each line settled against a delivered shipment: matched, short (exception), not delivered, unknown, duplicate, unreadable; fees apart; totals; MISSING lists unpaid deliveries; settled once (DB) and file imported once; differences CHECKed in the database; the order ledger untouched | P8 (8.6) |
| SHP-01 | Timeout → UNKNOWN → lookup → no duplicate | P8 |
| SHP-02 | 5xx retry only when retryable | P8 |
| SHP-03 | Malformed response → UNKNOWN | P8 |
| SHP-04 | COD readback mismatch alert | P8 |
| TRK-01..03 | Valid transitions, invalid → review, out-of-order events | P8 |
| FUP-01 | Escalation 1 → 2 → 3 → staff: starts after idleHours at a trigger status; one carrier request per level with its wait; then handed to staff and managers notified in-app | P9 (9.5) |
| FUP-02 | Stop on delivered/cancelled/returned/resolved/account withdrawn; nothing sent afterwards; no restart without new carrier activity | P9 (9.5) |
| FUP-03 | No send after stop: the run re-checks under lock (a delivered shipment whose consumer has not run is not contacted); the DB refuses a late attempt; a concurrent resolve leaves no attempt newer than the stop | P9 (9.5) |
| FUP-04 | No authorized channel → staff task: a portal-recorded shipment gets a STAFF_TASK and is handed to staff, nothing automated is sent | P9 (9.5) |
| AI-02..06 (9.1) | The AI module cannot reach money/approval/shipping/audit (dependency rule + source scan); thresholds auto-accept / review / reject, nonsense confidence reviewed; strict output schema, an invalid output is reviewed and can only be rejected (use case + CHECK); no provider → rules; masking of phones, e-mails, account numbers and names, the provider sees only masked text, the log keeps hashes only; thresholds from the owner-approved policy | P9 (9.1) |
| AI-01, AI-03/05 in the pipeline (9.2) | A comment saying it was paid becomes at most an order line: payment status UNPAID, no ledger row; a proposal carrying payment fields is rejected by its schema; no provider → unchanged review; a confident proposal → line via the rule parser and catalogue, audited as system:ai, the commenter's name never sent; low confidence waits, a person accepts and the line is added as that person, idempotently; "not an order" → NO_INTENT; an unknown code → review, never guessed | P9 (9.2) |
| AI-01 | "Paid" message/screenshot doesn't change payment status | P9 |
| MSG-01 (9.3) | Templates use known variables only; rendering fills every one or refuses; COD text comes from the calculator's decimal string; versions are immutable; marketing is never low-risk | P9 (9.3) |
| MSG-02 (9.3) | Consent: the latest record per purpose and channel wins; none = no | P9 (9.3) |
| MSG-03 (9.3) | A send without consent (or after withdrawal, or on another channel) is REFUSED and recorded; with consent a person sends (clipboard text / simulated delivery, outbox event); a decided message is final; the text is stored sealed | P9 (9.3) |
| MSG-04 (9.3) | AI rewording sees the template only (no name, phone, amounts); a draft changing the variables falls back; an AI draft can never be sent automatically (DB CHECK) | P9 (9.3) |
| FR-MSG-3 (9.3) | Automatic send only for an owner-allowed LOW-risk template on an automatic channel, consent checked; audited as system:messaging | P9 (9.3) |
| AI-02 | AI cannot approve | P9 |
| AI-03 | Low confidence → review | P9 |
| AI-04 | Schema-invalid output rejected | P9 |
| AI-05 | Provider missing → rules fallback | P9 |
| AI-06 | PII masked in prompts | P9 |
| RSK-01 | One failed delivery ≠ high risk — whatever its weight; minNegativeEvents < 2 is refused by the policy schema and floored in code; too little history caps HIGH at MEDIUM | P9 (9.4) |
| RSK-02 | The score is the sum of the listed contributions (kind, weight, reason); the window and owner-approved weights apply; shipment outcomes become one event each, idempotently | P9 (9.4) |
| RSK-03 | No fraud label anywhere in the output; HIGH only suggests (call, deposit); customer, orders and payments untouched; events append-only | P9 (9.4) |
| DSH-01 (9.6) | Every dashboard figure equals an independent count of the shop's own source tables over the same period (tenant B never counted) | P9 (9.6) |
| DSH-02 (9.6) | Dashboard COD, outstanding and payment-status counts equal the sums of each open (not cancelled) order's live financial view (calculator); decimal strings | P9 (9.6) |
| BIL-01 (9.7) | Every shop (old and new) has an active plan; default UNLIMITED with no price set; only analytics.read reads it | P9 (9.7) |
| BIL-02 (9.7) | Orders, sent messages and provider AI calls are metered once each by the database; metered orders = orders created in the Vietnamese month; rules-only AI is not metered; usage is read-only for the app | P9 (9.7) |
| BIL-03 (9.7) | Channel and seat limits are hard: 409 PLAN_LIMIT_REACHED from the API, refused by the database too | P9 (9.7) |
| BIL-04 (9.7) | Orders per month is soft: an order over the limit is still created and reported as overLimit | P9 (9.7) |
| DSH-03 (9.6) | The risk watch lists customers scored by the risk rules, with suggestions only; reading is permissioned (analytics.read) and audited | P9 (9.6) |
| SIM-01 | Production boot refuses simulators | ✅ CI #4 |
| SIM-02 | DB rejects simulated rows in production | ✅ CI #4 |
| SIM-03 | Exports show the simulated banner | P7 |
| SR-01..05 (10.1) | Security review regressions: same-origin CSP (no eval in production); notes with contact data refused (never reach the audit); bodies up to the largest accepted input reach validation, larger ones get 413; hardening headers on every API response | P10 (10.1) |
| LOAD-01 (10.2) | NFR-2: 50 comments/s for 60 s through signed webhooks (open loop): all accepted, p95 < 300 ms, zero loss, every ordering comment an order line, backlog drained < 30 s; own CI job, figures in the job summary | P10 (10.2) |
| LOAD-02 (10.2) | NFR-3: File A and File B (2,000+ shippable rows each) in < 60 s | P10 (10.2) |
| WHK-02 (10.2) | Concurrent webhooks of one livestream never deadlock: the livestream is locked before the comment insert (deadlock found by LOAD-01) | P10 (10.2) |
| FAIL-01 (10.3) | DB connections killed every 150 ms while 400 comments are processed by 4 consumers; failed events redelivered: every event processed once, one order line per comment, stock = initial − reserved, audit chain verifies; and **no uncaught exception** (a connection dying while checked out must not crash the process) — vitest fails the job on any (load job, alone) | P10 (10.3) |
| FAIL-02 (10.3) | Every idle app connection terminated by the server: the process survives (pool error handler) and the next requests succeed (broken clients are discarded) | P10 (10.3) |
| FAIL-03 (10.3) | Redis unreachable: the shared rate limiter answers from its per-instance fallback, at once, and still limits | P10 (10.3) |
| DSR-01 (10.5) | Export: one decrypted JSON package (addresses, orders with ship-to, payments, comments, messages, consents); recorded with counts only; audited | P10 (10.5) |
| DSR-02 (10.5) | Erase refused while an order is on its way (recorded); owners/admins only; explicit confirmation | P10 (10.5) |
| DSR-03 (10.5) | Erase pseudonymises once and for good (DB refuses any way back); money, payments and the audit chain intact; a later export shows markers only | P10 (10.5) |
| RET-01 (10.5) | Retention redacts raw text past its period once (idempotent), logs every run per category, never touches money or orders; a redacted message body is final | P10 (10.5) |
| RET-02 (10.5) | The retention policy is bounded (1–120 months) | P10 (10.5) |
| KMS-01 (10.6) | New PII sealed with the shop's own data key (v2), stored only wrapped; legacy v1 still opens; no cross-shop or cross-field opening | P10 (10.6) |
| KMS-02 (10.6) | KEK rotation re-wraps data keys without rewriting data; the old master key can then be destroyed and data still opens after a restart | P10 (10.6) |
| KMS-03 (10.6) | Data-key rotation: new writes use the new key, retired keys still decrypt and never come back; re-encryption moves current data and legacy v1 (idempotent, audited) | P10 (10.6) |
| KMS-04 (10.6) | Production needs DATA_KEKS (no derived KEK) and refuses the KMS simulator; KEK rotation window (two KEKs) works; wraps are bound to the tenant | P10 (10.6) |
| DOC-01 (10.8) | `.env.example` documents every configuration key and every environment variable the API reads | P10 (10.8) |
| DOC-02 (10.8) | Every ADR is in the ADR index with a status; the index links no missing ADR | P10 (10.8) |
| DOC-03 (10.8) | Every relative link in README, PROJECT_STATUS, CLAUDE.md and docs/ resolves | P10 (10.8) |
| DOC-04 (10.8) | Every `npm run` command in the README and the runbooks exists | P10 (10.8) |
| BKP-01 (10.4) | Restore drill (logical backup, `pg_dump -Fc` → `pg_restore` with the server's own tools, CI): same migrations, same row count in every table, every shop's audit chain verifies, RLS holds, the app on the restored copy recomputes every order's money to its stored summary and opens sealed PII; dump/restore times recorded. PITR (RPO) needs the hosting | P10 (10.4) |

## 3. Test data
- **Isolated worlds:** each test file builds its own (tenant A, tenant B, users per role) with random suffixes (existing `createWorld`), so files can run in parallel.
- **Fixtures:** builders for orders and ledgers. Golden COD tables are kept as JSON fixtures shared by unit and E2E tests.
- **No real PII:** test data uses `.example.test` emails and generated phone numbers from reserved ranges.

## 4. CI pipeline gates
lint (incl. type-aware no-unsafe rules) → typecheck → unit + property → integration → security suites → contract (recorded) → build → (nightly) mutation, sandbox contracts, load smoke.
Merge is blocked if any gate fails. The coverage thresholds above are enforced per package.

## 5. Reporting
After every phase, PROJECT_STATUS.md records: the commands run, pass/fail counts, the environment (OS, Node, PostgreSQL), failures and their resolution, and skipped tests with reasons.
