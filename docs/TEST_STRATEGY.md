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
| SHP-01 | Timeout → UNKNOWN → lookup → no duplicate. **Asserts today's behaviour only:** an ABSENT lookup (simulator) always becomes FAILED_RETRYABLE and is resent; a lookup outage leaves UNKNOWN, with no threshold. It is not evidence that the Phase 11 design of ADR-016 (Y-1, Y-2) is implemented; that design is ONE-50 … ONE-52 (📝) | P8 |
| SHP-02 | 5xx retry only when retryable. **Asserts the old behaviour only:** a retryable 5xx is resent without a lookup. It is not evidence of the Phase 11 rule (W-1). When Phase 11 is implemented this test must be changed to match ONE-56 and ONE-57 (📝) | P8 |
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
| DSR-02 (10.5; changes in Phase 11) | **Today (code and test):** erase refused while an order is on its way (recorded). **Phase 11 target (O-16, X-7), not written:** the request is not refused for open orders; only their minimum data is kept, marked `OPEN_ORDER`. Both: owners/admins only; explicit confirmation | P10 (10.5) for today's behaviour; target 📝 |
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

### 2.6 Order confirmation, post-submission lock, payment rejection SoD ([ADR-016](ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md), Proposed)
Phase 11 ([plan](phase-11/PHASE_11_PLAN.md)). All rows are 📝: specified, not yet written. Rows that depend on an unresolved technical point of ADR-016 name it (T-n).

**D1 — content version and confirmation on approval**
| ID | Test | Status |
|---|---|---|
| CV-01 | Every content change bumps both `version` and `content_version` by one: ship address, shipping fee, order discount, `notes`, add, remove or change a line, ACTIVE/WAITLISTED reallocation, cancellation | 📝 |
| CV-02 | DRAFT → CONFIRMED (approval or manual) bumps `version` only; recording, verifying or rejecting a payment bumps neither | 📝 |
| CV-03 | The snapshot freezes `content_version` as `orderVersion`; `itemHash`/`content_hash` keep their shape (golden snapshot unchanged for an unchanged order) | 📝 |
| CV-04 | Migration backfill: every existing order gets `content_version = version`; every live export version stays fresh (`liveHash` = `content_hash`) right after the migration | 📝 |
| CV-05 | Database guard (R-02 option chosen by the founder): one content change raises `content_version` by exactly one, never two; `content_version` never decreases or jumps by more than one in one `UPDATE`; the content columns are those of T-6 | 📝 |
| CV-06 | An edit-and-revert (ABA) of an approved order is still caught by `stillFresh` (`STALE_ITEM`) | 📝 |
| CV-07 | Every write path of the R-01 inventory bumps `content_version` exactly as listed there; a path missing from the inventory fails the test (inventory kept as a table in the test) | 📝 |
| CV-08 | DSR erasure of a customer with a shipped order (R-03): the guard does not refuse the erasure, and the result matches the option the founder chose | 📝 |
| CV-09 | Rollback compatibility (R-06): with the migration applied, the previous API build still updates orders without a database error, and any snapshot it builds fails closed (`STALE_ITEM` / STALE), never passes stale content | 📝 |
| CV-10 | Migration on the restore-drill copy: duration of the `content_version` backfill recorded (T-5); migration failure leaves the schema unchanged (one transaction) | 📝 |
| CV-11 | One transaction that changes several lines and order fields of one order raises `content_version` by exactly 1; two transactions raise it by 2; a transaction that changes nothing in the content leaves it (R-02) | 📝 |
| CV-12 | Rollback simulation: statements of the previous build (`updateOrder`, `updateItem`, `addItem` SQL as `lsc_app`) still move `content_version` on every content change; none can change content without it (R-02) | 📝 |
| CV-13 | `lsc_app` cannot set `content_version` or `content_tx` (permission error), and a value supplied by a statement is overwritten by the trigger (R-02) | 📝 |
| CV-14 | The `order_items` trigger only touches the order of its own tenant (cross-tenant suite), refuses a change of `order_id`, and ignores changes of `updated_at` alone (O-01) | 📝 |
| CV-15 | A content change of `orders` without a `version` bump is refused by the database (R-02 point 3) | 📝 |
| CV-16 | No use case freezes a snapshot and changes the same order's content in one transaction (O-03); enforced by a test over the use-case list | 📝 |
| CV-17 | A transaction that changes a line without bumping `orders.version` cannot commit (deferred check); with `bumpVersion` it commits; the previous build's flow (line write, then `bumpVersion`) still commits (O-02) | 📝 |
| CV-18 | `version_tx` and `content_tx` cannot be written by `lsc_app`; `SET CONSTRAINTS ALL IMMEDIATE` before the bump fails closed (O-02) | 📝 |
| CV-19 | An `order_items` write in a transaction that holds the order lock succeeds without waiting; without the lock it acquires it; while another transaction holds it, it fails at once with `55P03`, never waits (O-04) | 📝 |
| CNF-01 | Approving one eligible order: CONFIRMED in the decision transaction; `version` +1; `content_version` unchanged; `order.confirmed` event and audit record carry the decision id; the recheck leaves the version alone | 📝 |
| CNF-02 | Approving several orders confirms each; the carrier submission that follows passes `stillFresh` (layer 2) and succeeds | 📝 |
| CNF-03 | A partial decision (`APPROVE_SELECTED`, or `APPROVE_ALL` with ineligible items) confirms only the approved orders | 📝 |
| CNF-04 | An ineligible order (e.g. `PAYMENT_REVIEW_REQUIRED`) is REJECTED in the decision and stays DRAFT | 📝 |
| CNF-05 | A repeated decision call: same Idempotency-Key → same answer; new key → `VERSION_NOT_CURRENT`; no second confirmation | 📝 |
| CNF-06 | A failure injected after `approval_items` are written rolls back everything: no decision, no item outcome, no CONFIRMED order | 📝 |
| CNF-07 | An order whose `content_version` moved after V-5 (concurrent edit committed under the decision) refuses the decision as `STALE_VERSION`; nothing is confirmed | 📝 |
| CNF-08 | A client holding the pre-approval ETag gets `412` on its next edit; after reloading it sees CONFIRMED | 📝 |
| CNF-09 | Manual confirmation needs `orders.confirm` (not privileged), bumps `version` only, makes no pending version STALE, and gives no carrier right (DB-4, layer 1) (T-1) | 📝 |
| CNF-10 | Concurrency: approvals racing order edits, payment verifications, consolidation and `MarkStaleVersions` never deadlock and never confirm stale content (T-3) | 📝 |
| CNF-11 | A CONFIRMED order is never set back to DRAFT: not by invalidation, a later REJECTED outcome or a new version, and no route or change-request kind does it; an unsubmitted CONFIRMED order can only be edited (new snapshot, re-approval) or cancelled; regression APR-01 … APR-10, CON-02, ORD-05, E2E-04/06 (X-5) | 📝 |
| CNF-12 | A payment verified on an approved order after V-5 and before the order lock (R-07): the outcome matches the option chosen (decision refused as `STALE_VERSION`, or decision kept and invalidated by the `payment.verified` recheck); in both cases no carrier call with the old COD | 📝 |
| CNF-13 | A statement import that auto-verifies a payment of an order under decision (R-08), run concurrently with `DecideApproval`: no deadlock; no carrier call with the old COD | 📝 |
| CNF-14 | `DecideApproval` and a MANUAL consolidation (`reallocate`) on the same livestream, with overlapping orders, run concurrently 50 times: no deadlock (R-05) | 📝 |
| CNF-15 | A policy activation that changes COD, concurrent with a decision (R-09): the version goes STALE and no carrier call uses the old COD | 📝 |
| CNF-16 | A payment verified between `stillFresh` and the carrier call (R-10): the outcome matches the option chosen; after submission a `POST_SUBMISSION_FINANCIAL_CHANGE` exception is opened | 📝 |
| CNF-17 | Every flow that locks several orders (decision, consolidation, statement import) locks them by ascending `order_id`; a concurrency run of decision × import × consolidation on overlapping orders, 50 times, has no deadlock (R-05, R-08) | 📝 |
| CNF-18 | M1: a change of money only (verified payment) or of content only, committed just before the decision takes the order locks, refuses the decision with `STALE_VERSION`; no decision, no item outcome, no CONFIRMED order (R-07) | 📝 |
| CNF-19 | PL1: an activation concurrent with a decision either waits for it or makes it wait; the decision never reads the default policy because the active row moved (O-06) | 📝 |
| CNF-20 | A COD-changing policy activation opens an exception for every carrier-locked order whose live COD differs from `cod_sent`, for every live carrier status, not only orders with a shipment (R-09, O-07) | 📝 |
| CNF-21 | Every application path that writes `order_items`, `stock_reservations` or `product_variants` stock locks the order first; a test enumerates the paths and fails on a new one (O-04) | 📝 |
| CNF-22 | Concurrency: item writers with and without the order lock, order edits and consolidation on the same orders, 50 runs: no deadlock; refused writes are `55P03` only (O-04) | 📝 |
| CNF-23 | `PolicyReader` under concurrent activation never returns the defaults for a key that has had an approved version; defaults only for a key never approved; a transient miss retries or errors (O-06) | 📝 |
| CNF-24 | Comment processing locks the existing orders it will write (consolidation: all of the livestream) by ascending `order_id` before any order or stock write; run concurrently with statement import, decision and consolidation 50 times: no deadlock (X-2, R-05, O-12) | 📝 |
| CNF-25 | In a shop with one person, manual confirmation is unavailable (no self-grant), and approving an export batch still confirms the approved orders under the existing approval separation of duties (W-3) | 📝 |

**D2 — one live submission per order, carrier lock, change requests, review items**
| ID | Test | Status |
|---|---|---|
| ONE-01 | MANUAL consolidation after submission → new batch: the shipped order carries `ALREADY_SUBMITTED`, is in File A but not in File B, and cannot be approved or submitted | 📝 |
| ONE-02 | The database refuses a second `carrier_batch_results` row for an order while another row of it is REQUESTING, SUCCEEDED, FAILED_RETRYABLE, UNKNOWN_NEEDS_RECONCILIATION or MANUAL_RECONCILIATION (both `source` values) | 📝 |
| ONE-03 | While the first row is UNKNOWN_NEEDS_RECONCILIATION, a dispatch of another export item of the same order is refused (`ORDER_ALREADY_SUBMITTED`) with zero carrier calls; the unknown row is only looked up | 📝 |
| ONE-04 | After a FAILED_FINAL row without a waybill, a new submission of the order is allowed (T-7) | 📝 |
| ONE-05 | A `carrier_batch_results` row whose `order_id` differs from its export item's `order_id` is refused (composite FK) | 📝 |
| ONE-06 | The migration applies on a populated copy (restore drill): existing rows satisfy the index and the FK; regression SHP-01/02/03, APR-05/06 | 📝 |
| ONE-07 | Preflight: on a copy seeded with each violation (two live rows for one order; `order_id` differing from the export item; FAILED_FINAL with a waybill), the migration stops with a message naming the check and the row count, and changes nothing | 📝 |
| ONE-08 | Two workers, two approval items of two current versions (two batches) of the same order, held at a barrier and released together: exactly one carrier `createOrder` call, one row; the other worker gets `ORDER_ALREADY_SUBMITTED`, its transaction rolls back and its refusal is audited; repeated 50 times | 📝 |
| ONE-09 | As ONE-08, but the first worker's transaction rolls back: the second worker then proceeds; still exactly one carrier call | 📝 |
| ONE-10 | A dispatch with one item refused as `ORDER_ALREADY_SUBMITTED` continues with the other items and reports the refusal | 📝 |
| ONE-11 | A final rejection on a retried row (attempts > 1 after a 5xx) is handled as the option chosen in R-12 (lookup first, or MANUAL_RECONCILIATION); it never frees the order while the first attempt may have created a carrier order | 📝 |
| ONE-12 | A MANUAL_IMPORT result for an order that already has a live API row is not recorded; the import lists it for review (R-13) | 📝 |
| ONE-13 | A payment verified after REQUESTING: row SUCCEEDED → exception; row FAILED_RETRYABLE → retry refused `STALE_ITEM`, then lookup, then SUCCEEDED, FAILED_FINAL (absence verified) or MANUAL_RECONCILIATION; never a second carrier order (R-10, O-08) | 📝 |
| ONE-14 | `uncertain_at` is set by every uncertain outcome and never cleared; FAILED_FINAL on a marked row without `absence_verified_at` is refused by the database; `attempts = 1` with an uncertain outcome is still marked (R-12) | 📝 |
| ONE-15 | `ResolveCarrierOutcome` needs the privileged permission and TOTP, evidence, reason and outcome; it writes the resolution row and audit; a move out of MANUAL_RECONCILIATION, or out of MANUAL_SUBMITTING other than by the result import, without a resolution row is refused by the database; an approved change request does not unlock the order (R-13 MR2, X-6) | 📝 |
| ONE-16 | Submission channel: the first API dispatch sets `API`; recording a manual File B start sets `FILE_B`; a FILE_B version refuses API dispatch and an API version refuses a result import; the channel never changes (R-13 MP2) | 📝 |
| ONE-17 | Downloading File B does not set the channel; the same order in a FILE_B version and in an API version is handled as decided in O-11 | 📝 |
| ONE-18 | S1: during the submission transaction, a payment verification, an order edit and a statement import on the same order wait until the REQUESTING row is committed; no deadlock with the carrier-result row lock (R-10, O-14) | 📝 |
| ONE-19 | `batches.submit_file_b` is privileged and held only by `carrier_file_submitter`; the `shop_owner`/`shop_manager` templates do not contain it or `carrier.reconciliation.resolve` (O-24); no existing member gains it through the migration (O-10, O-15) | 📝 |
| ONE-20 | Starting a manual File B submission needs `batches.submit_file_b`; it is audited with user and time; downloading File B alone changes nothing (O-10) | 📝 |
| ONE-21 | Starting File B writes one `MANUAL_SUBMITTING` row per approved item, counted by the per-order index: an API submission of the same order in any version is refused `ORDER_ALREADY_SUBMITTED`, and a File B start for an order with a live API row is refused (O-11) | 📝 |
| ONE-22 | The result import completes the `MANUAL_SUBMITTING` row to SUCCEEDED; a row missing from the result file stays `MANUAL_SUBMITTING`, and a later result file can still complete it; absence from a file is never ABSENT; `ResolveCarrierOutcome` records ABSENT only under E-1 … E-5 (O-11, R-12, W-2, V-1) | 📝 |
| ONE-23 | `carrier.reconciliation.resolve` is privileged (TOTP); not delegable to operators unless decided in O-19; roles as decided in O-17 (O-13) | 📝 |
| ONE-24 | The resolver is refused `SEPARATION_OF_DUTIES` when it is the result's `created_by`, any dispatch requester of the item, the File B starter or the request's `requested_by`, by the use case and by the database (O-13) | 📝 |
| ONE-25 | `CheckPostSubmissionChange` opens an exception for a COD change on an order whose live row is REQUESTING, SUCCEEDED without shipment, FAILED_RETRYABLE, UNKNOWN, MANUAL_RECONCILIATION or MANUAL_SUBMITTING (O-07) | 📝 |
| ONE-26 | `ResolveCarrierOutcome` with no eligible resolver (every `shop_owner`/`shop_manager` holder is a submitter, File B starter or requester) is refused (`NO_ELIGIBLE_RESOLVER` / `SEPARATION_OF_DUTIES`); the row stays live, the order stays locked; no bypass exists (O-17, O-25) | 📝 |
| ONE-27 | A resolver holding `carrier_reconciliation_resolver` but no longer `shop_owner`/`shop_manager` is refused at action time (O-17, O-21) | 📝 |
| ONE-28 | Role lost: a resolver who loses `shop_manager` (or the resolver role) between two calls is refused on the next `ResolveCarrierOutcome` with `RESOLVER_NOT_ELIGIBLE` / `RESOLVER_ROLE_MISSING`; the refusal is audited in its own transaction; the resolver role is not revoked (O-21) | 📝 |
| ONE-29 | A role change committed concurrently with `ResolveCarrierOutcome` either completes before the check (and is seen) or waits until the action ends; never a resolution by a member who was no longer eligible at commit (O-21) | 📝 |
| ONE-30 | No independent resolver: the row stays `MANUAL_RECONCILIATION`, nothing is retried, resent or unlocked, the case shows `AWAITING_INDEPENDENT_RESOLVER`; neither a submitter nor an operator can resolve it (O-25, O-19) | 📝 |
| ONE-31 | A member who started a File B submission, revoked the File B role and then received the resolver role is still refused `SEPARATION_OF_DUTIES` for that case (O-13, O-34) | 📝 |
| ONE-32 | Base role lost: a `carrier_file_submitter` who no longer holds `order_staff`/`shop_manager` is refused `FILE_B_NOT_ELIGIBLE` at the File B start; audited as `carrier.file_b_start_refused`; the dedicated role is not revoked; nothing is written (O-37) | 📝 |
| ONE-33 | Each other condition refuses the start on its own: no dedicated role, resolver role present, TOTP not enrolled, step-up missing or wrong; a refusal does not consume the TOTP step; separation-of-duties conditions follow O-41 (O-37) | 📝 |
| ONE-34 | A role change concurrent with a File B start either is seen by the check or waits until the start commits (O-37, O-21) | 📝 |
| ONE-35 | The File B start by the version's creator (`generated_by`) is refused `SEPARATION_OF_DUTIES`, by the use case and by the database (O-41) | 📝 |
| ONE-36 | The File B start by anyone who decided on any version of the batch is refused `SEPARATION_OF_DUTIES`, by the use case and by the database backstop, at the moment of the start; the approval SoD waiver does not change it (O-41, O-44, O-45) | 📝 |
| ONE-37 | A starter who also holds `carrier_reconciliation_resolver` (state forced in the fixture) is refused `ROLE_CONFLICT` at the start (O-41, O-34) | 📝 |
| ONE-38 | No eligible independent person: the start is refused `NO_ELIGIBLE_SUBMITTER`, no channel and no placeholder row is written, and there is no bypass for a shop with few staff (O-41) | 📝 |
| ONE-39 | A version with `generated_by` NULL is not refused for lacking a creator; the user who ran consolidation or caused the regeneration is not treated as creator; no creator is written and no regeneration is required; the decider rule still applies (O-43) | 📝 |
| ONE-40 | Someone who approved an earlier version of the batch, but not the current one, is refused (also when that decision was invalidated, superseded or revoked); predicate checked apart from the version-status refusal (O-44, O-45) | 📝 |
| ONE-41 | Someone who rejected an earlier version of the batch (whole version, or items in a partial approval) is refused (O-44, O-45) | 📝 |
| ONE-42 | A starter who decided on no version of the batch and is not the creator of the current version meets this separation-of-duties condition and proceeds when every other condition (O-37, O-40, O-42) is met (O-43, O-44, O-45) | 📝 |
| ONE-43 | A user who only listed, opened or downloaded any version, old ones included, or did anything that records no decision, is not counted as a decider (O-44, O-45) | 📝 |
| ONE-44 | Decision history survives: a decision on a new version leaves earlier decisions unchanged; `UPDATE` and `DELETE` on `approval_decisions`, `approval_items` and `approval_invalidations` are refused, for the application role and by trigger (O-44) | 📝 |
| ONE-45 | A batch with many versions (an early decider, several later regenerations) is read completely: the early decider is still refused, by the use case and by the database backstop (O-45) | 📝 |
| ONE-46 | When every candidate has decided on some version of the batch, the start is refused `NO_ELIGIBLE_SUBMITTER`; no channel or placeholder row is written; no small-shop exception (O-45, O-41) | 📝 |
| ONE-47 | The scope is exactly `export_batch_id`: a decision in another batch or another tenant does not count (RK-7 stays as recorded) (O-45) | 📝 |
| ONE-48 | A decision concurrent with a File B start on the same batch is serialised by the batch lock: either the start sees it or the decision waits; never a start by someone whose decision committed first; no deadlock (O-45, O-28) | 📝 |
| ONE-49 | `ResolveCarrierOutcome` is refused for a row in any status other than MANUAL_RECONCILIATION or MANUAL_SUBMITTING, UNKNOWN_NEEDS_RECONCILIATION included; no reconciliation request is opened for an UNKNOWN row (X-6, O-13) | 📝 |
| ONE-50 | A row in UNKNOWN_NEEDS_RECONCILIATION only ever causes a lookup, never `createOrder`. ABSENT becomes FAILED_RETRYABLE only with the evidence of ONE-51; otherwise the row moves to MANUAL_RECONCILIATION and is never resent automatically (X-6, Y-1) | 📝 |
| ONE-51 | Evidence for ABSENT, each case alone sends the row to MANUAL_RECONCILIATION with no `createOrder`: another carrier or shipping account, another or missing client code, an adapter that has not declared and verified that its ABSENT proves non-receipt, an ambiguous, empty, partial, malformed or error answer, an answer inside the carrier's stated visibility delay, a client code that could belong to another order or have been reused (Y-1, Z-1, O-09) | 📝 |
| ONE-52 | The first failed lookup keeps UNKNOWN and schedules another lookup; past the operational threshold the row moves to MANUAL_RECONCILIATION; exhausting attempts never produces FAILED_FINAL and never resends. Attempt count, interval, schedule and threshold are **not decided**: they are designed and tested before this is built (Y-2, Z-1) | 📝 |
| ONE-53 | The lookup before FAILED_FINAL follows the same rules: a lookup error keeps UNKNOWN and retries on the schedule; FAILED_FINAL only with an ABSENT that meets E-1 … E-5; otherwise MANUAL_RECONCILIATION. FAILED_FINAL never frees the order on attempt count, and a number of attempts is never evidence of ABSENT (Z-1, R-12) | 📝 |
| ONE-54 | Retry gate: every earlier send that the carrier may have accepted (5xx included) needs ABSENT evidence meeting E-1 … E-5 before a retry; with one earlier send unverified or UNKNOWN there is no `createOrder` call, also when the latest failure is itself eligible for immediate retry (Z-6, W-1) | 📝 |
| ONE-55 | A retry of the same shipping request keeps the same client order code and request identifier; a code that belongs to another row or order is never used (Z-6, E-5) | 📝 |
| ONE-56 | A 5xx answer makes the row UNKNOWN_NEEDS_RECONCILIATION, marks `uncertain_at`, and is followed by a lookup before any retry; no `createOrder` happens in between (W-1) | 📝 |
| ONE-57 | Immediate retry happens only for an error in the adapter's declared list: shown to occur before the request could reach the carrier, or an explicit rejection whose meaning has been verified. Each adapter declares the list and has a test per entry; an error that is only flagged `retryable`, or not listed, is not retried immediately (W-1) | 📝 |
| ONE-58 | A person resolving a case cannot record ABSENT without evidence meeting all of E-1 … E-5; TOTP, an independent resolver, reason and audit are required in addition and replace none of them; with insufficient evidence (portal screenshot or manual confirmation that lacks a criterion, a File B row without shipping account) the order stays locked and no retry or new submission is opened (W-2) | 📝 |
| ONE-59 | A `MANUAL_SUBMITTING` row with insufficient evidence keeps that status: no automatic transition by elapsed time, no retry and no new submission of the order; a result imported later is processed (V-1) | 📝 |
| ROL-01 | After the migration every tenant has `carrier_file_submitter` (only `batches.submit_file_b`) and `carrier_reconciliation_resolver` (only `carrier.reconciliation.resolve`) with zero members; no member's effective permissions changed (snapshot before/after over all memberships) (O-15) | 📝 |
| ROL-02 | Granting one restricted role keeps every other role of the member and their `granted_at`/`granted_by`; it is idempotent and audited (O-15, O-20) | 📝 |
| ROL-03 | Revoking one restricted role removes only that role; the last-owner rule still holds (O-20) | 📝 |
| ROL-04 | `SetMemberRoles` refuses to add or remove any dedicated role (`carrier_file_submitter`, `carrier_reconciliation_resolver`, and the two of X-1); for other roles it behaves as today except that a reason is required and the audit is that of ROL-35 (O-20, Y-3, Y-4) | 📝 |
| ROL-05 | Two concurrent grants to the same member, each of a different role, end with both roles and no lost role (O-20) | 📝 |
| ROL-06 | `carrier_reconciliation_resolver` cannot be given to a member without `shop_owner` or `shop_manager`, by the use case and by the database trigger (O-17) | 📝 |
| ROL-07 | New-tenant provisioning creates `carrier_file_submitter` and `carrier_reconciliation_resolver` with zero members, and the `shop_owner`/`shop_manager` templates contain neither new permission (O-15, O-24) | 📝 |
| ROL-08 | Granting or revoking `carrier_file_submitter` (by another member) succeeds only for a `shop_owner` caller; `shop_manager`, `shop_admin` (even with `members.manage`), any other role and an operator are refused (O-27, O-29) | 📝 |
| ROL-09 | Self-grant of `carrier_file_submitter` is refused by the use case and by the database trigger (`granted_by` = recipient) (O-27) | 📝 |
| ROL-10 | Every grant and revocation, self-revocation included, requires a reason; the audit event records affected member, actor, roles before and after, action (grant or revoke), reason and time (O-27, X-8, Y-3) | 📝 |
| ROL-11 | Granting `carrier_file_submitter` never adds `carrier_reconciliation_resolver` or any other role (O-27) | 📝 |
| ROL-12 | `shop_manager` cannot grant or revoke either dedicated role for another member, and the migration does not give `shop_manager` `members.manage` (O-29, O-31) | 📝 |
| ROL-13 | Granting or revoking `carrier_reconciliation_resolver` for another member succeeds only for a `shop_owner`; a `shop_owner` cannot grant it to themselves (use case and database trigger) (O-31) | 📝 |
| ROL-14 | Invalid resolver recipient: a member without `shop_owner`/`shop_manager` is refused `RECIPIENT_NOT_ELIGIBLE` (use case and trigger) (O-31, O-17) | 📝 |
| ROL-15 | Invalid File B recipient: a member without `order_staff`/`shop_manager` (e.g. `customer_service`, `finance_reviewer`, `shop_admin`, an owner holding only `shop_owner`) is refused `RECIPIENT_NOT_ELIGIBLE`; an operator is refused (O-32) | 📝 |
| ROL-16 | Granting one member of `order_staff` the File B role leaves every other `order_staff`/`shop_manager` member unchanged (no automatic grant) (O-32) | 📝 |
| ROL-17 | Mutual exclusion: holding `carrier_file_submitter` refuses granting `carrier_reconciliation_resolver` and the reverse (`ROLE_CONFLICT`), by the use case and by the database unique index on a direct insert; `exclusive_group` cannot be set by a statement (O-34) | 📝 |
| ROL-18 | Self-revocation of each dedicated role succeeds without a TOTP code and without `members.manage` or `shop_owner`, is audited with actor = member and a reason, and keeps every other role (O-33, O-35, X-8, X-9) | 📝 |
| ROL-19 | After self-revocation the member cannot re-grant the role to themselves or raise any right; previous audit records, `carrier_dispatches.requested_by` and `carrier_batch_results.created_by` are unchanged (O-33) | 📝 |
| ROL-20 | A self-revocation concurrent with a running `ResolveCarrierOutcome` or File B start waits until the action ends; the next call by that member is refused; if no eligible resolver remains, the row stays `MANUAL_RECONCILIATION` (O-33, O-21, O-25) | 📝 |
| ROL-21 | Two concurrent grants, one of each dedicated role to the same member, 50 runs: exactly one succeeds, the other gets `ROLE_CONFLICT`; the member never holds both (O-34) | 📝 |
| ROL-22 | Switching needs a revoke then a grant; the grant before the revoke is refused; no grant or migration converts one role into the other (O-34) | 📝 |
| ROL-23 | `SetMemberRoles` leaves the dedicated-role rows and their `granted_by`/`granted_at` untouched, whatever list it receives (O-20, O-34) | 📝 |
| ROL-24 | The database refuses `batches.submit_file_b` or `carrier.reconciliation.resolve` on any role other than its dedicated role (O-24, O-34) | 📝 |
| ROL-25 | Self-revocation takes no member id and cannot target another member; without a valid session it is `401`; no self-regrant afterwards (O-35) | 📝 |
| ROL-26 | With a restricted token (privileged, TOTP not enrolled) a member revokes their own dedicated role; it is audited; their other roles are unchanged; they cannot grant it back (O-38, Z-4) | 📝 |
| ROL-27 | The restricted token is refused `MFA_ENROLLMENT_REQUIRED` on every other business route, including granting, revoking others and `SetMemberRoles`; a test enumerates the routes marked `MfaEnrollmentAllowed` and fails on a new one (O-38, Z-4) | 📝 |
| ROL-28 | A restricted-token self-revocation while a resolution or File B start holds the role lock waits until it ends (O-38, O-33) | 📝 |
| ROL-29 | Assignment history is complete from the audit chain alone: after grants and revocations, the role rows being gone, every event is found with affected member, actor, roles before and after, action, reason and time; the chain verifies and refuses update and delete (X-8, Y-3) | 📝 |
| ROL-30 | The roles `order_confirmer` (`orders.confirm`) and `order_change_approver` (`orders.change_request.approve`) have zero members in existing and newly provisioned tenants; no member's effective permissions gain anything; no other role or template gets either permission (X-1, Y-4, T-1, U-2) | 📝 |
| ROL-31 | Granting or revoking either X-1 role for another member succeeds only for a `shop_owner`; self-grant is refused; nothing is granted automatically, `shop_owner`/`shop_manager` included. The manual-confirmation role needs a same-tenant member with `orders.manage`; the change-approval role needs a same-tenant `shop_owner` or `shop_manager` (Y-4, Z-3) | 📝 |
| ROL-32 | A member revokes their own X-1 role with a valid session, a restricted token without TOTP included, with a reason; it is audited and waits for the role lock; no self-regrant; the token reaches no grant, no other member's role and no privileged operation. An added scope: O-33/O-35/O-38 are unchanged for their roles (Y-4, Z-4) | 📝 |
| ROL-33 | Operators can neither receive nor use either X-1 role; neither permission is in `delegable_scopes`, and the database refuses adding it (Y-4) | 📝 |
| ROL-34 | Manual confirmation needs no separation between the creator or editor of the order and the confirmer; a change request needs requester ≠ approver. Export approval and carrier submission keep their own separation of duties unchanged (Y-4, Z-3, OPEN-5) | 📝 |
| ROL-35 | Every role change, ordinary roles through `SetMemberRoles` included, requires a reason; the audit records affected member, actor, roles before and after, action, reason and time (Y-3) | 📝 |
| ROL-36 | Every role change made by the system (tenant provisioning, seed, migration) writes an audit event with a fixed reason code and a distinct system principal, with no user id set or borrowed, and names the provisioning, seed run or migration it came from (Z-2) | 📝 |
| ROL-37 | In a shop with one person, no self-grant and no self-approval exists, for the manual-confirmation role as for change approval: the change request stays undecided and nothing bypasses it (Z-5, W-3) | 📝 |
| ROL-38 | The two X-1 roles: base condition and effective permission are checked at every operation; a member who lost the condition is refused and audited and keeps the role; once the condition is back the operation is allowed on the current check, without a new grant (W-4, Z-3) | 📝 |
| ROL-39 | `orders.confirm` is not privileged and alone forces no TOTP; `order_confirmer` gives no `shipments.dispatch`, no approval and no File B right; `orders.change_request.approve` stays privileged (T-1, OPEN-5) | 📝 |
| TRN-01 | Transition: the existing File B result import still works for an APPROVED version with the simulated carrier, and is not reported as step-up protected (O-30, TR-1) | 📝 |
| TRN-02 | Transition: no existing export version gets a channel, and no old row or state is converted by the migrations of 11.B (O-30, PC-5) | 📝 |
| TRN-03 | Transition: no member's effective permissions change through the 11.B migrations (snapshot before/after) (O-30) | 📝 |
| TRN-04 | Transition, after the per-order index: an import row for an order with a live API row in another version is refused and listed for review; an API submission of an order already imported is refused `ORDER_ALREADY_SUBMITTED` (O-30, PC-1, PC-2, TR-5) | 📝 |
| TRN-05 | Transition: once the block ships, an operator import is refused; shop users import only in shops with no effective `shipments.dispatch` authorization (O-36, O-40, TR-3) | 📝 |
| TRN-06 | Switch-on gate: R-13 cannot be enabled while O-20, O-22 or the anti-duplicate suites are missing (a CI check of the gate list); every transition test uses simulated carriers only (O-30, PC-4, PC-5) | 📝 |
| TRN-07 | The pause query lists exactly the tenants with an active, unexpired authorization including `shipments.dispatch`; revoked and expired ones are not listed (O-36, PC-3) | 📝 |
| STP-01 | Starting a manual File B submission and `ResolveCarrierOutcome` are refused `401 STEP_UP_REQUIRED` without a code, with a wrong code, and for a member with `totp_enabled = true` but no code; with a fresh valid code they proceed (O-18) | 📝 |
| STP-02 | The code is checked against the acting user's own secret, in the tenant transaction of that request; a code consumed by one action (or by login in the same step) is refused for another action or tenant (O-18, O-23) | 📝 |
| STP-03 | Wrong codes are rate-limited per user (RATE-02 limits); a rolled-back action does not consume the step (O-18) | 📝 |
| STP-04 | Neither the code nor the TOTP secret appears in logs, audit records, outbox payloads or error bodies; the audit record carries `stepUp.method` and the step number only (O-18) | 📝 |
| STP-05 | A replay with the same Idempotency-Key returns the first answer without a new code and performs nothing; a new key needs a new code (O-18) | 📝 |
| STP-06 | One code, two purposes: a code used for login is refused for File B start or `ResolveCarrierOutcome` in the same time step, and the reverse; a code of an older step is refused once a newer step was used (O-23) | 📝 |
| STP-07 | Two concurrent requests with the same code (step-up × step-up, login × step-up), 50 runs: exactly one succeeds; when the first rolls back, the second may succeed; never both (O-23) | 📝 |
| STP-08 | Step-up runs first in the action transaction; concurrent login, refresh and enrolment of the same user with privileged actions do not deadlock; only `users.totp_last_used_step` is stored for replay (O-23, O-28) | 📝 |
| OPR-01 | Adding `batches.submit_file_b` or `carrier.reconciliation.resolve` to an operator role or to a service authorization's scopes is refused by the database (not in `delegable_scopes`) (O-19) | 📝 |
| OPR-02 | An assigned operator acting in a shop is refused `403` on both actions, even with a full-scope authorization (O-19) | 📝 |
| OPR-03 | Cross-tenant suite: the two new roles and their assignments are tenant-isolated; a member of shop A cannot be assigned a role of shop B (O-15, O-19) | 📝 |
| OPR-04 | A direct API call to `carrier-results/import` by an operator holding `shipments.dispatch` through assignment, operator role and authorization is refused `403 OPERATOR_NOT_ALLOWED`; no import row, result or file is written (O-36) | 📝 |
| OPR-05 | Interface: no import control or BFF route reaches the import for an operator; a direct browser request through the BFF is refused too (there is no import UI today) (O-36) | 📝 |
| OPR-06 | Every refused operator import writes `carrier.import_refused` (operator, assignment, version, time) in the shop's audit chain, even though nothing else is committed (O-36) | 📝 |
| OPR-07 | The block depends on backend facts, not on the interface or account type: an operator with a full-scope authorization is refused; a shop user with `shipments.dispatch` imports only when the shop has no effective `shipments.dispatch` authorization (O-36, O-40, O-42) | 📝 |
| OPR-08 | One account that is both an effective delegated operator and a member of the shop is refused through the member login and through the operator path; the refusal is audited with its reason; adding or having the membership changes nothing (O-39) | 📝 |
| OPR-09 | Separate accounts: an operator account is refused `OPERATOR_NOT_ALLOWED`; a member using another account is refused `IDENTITY_UNVERIFIED` (audited) while the shop has an effective authorization, and imports when it has none (O-39, O-40) | 📝 |
| OPR-10 | Effective means status active and expiry not reached; operator assignment, operator role and operator account state do not change the answer for a shop member (O-42) | 📝 |
| OPR-11 | The person is matched by `users.id`; changing email or display name changes no outcome; two accounts are never treated as different persons because their emails differ (O-39) | 📝 |
| OPR-12 | A shop with no effective `shipments.dispatch` authorization (none ever, or only authorizations without that scope) imports when every other condition is met (O-40, O-42) | 📝 |
| OPR-13 | A revoked or expired authorization no longer counts; an active, unexpired one counts even when `valid_from` is in the future (O-42, X-4) | 📝 |
| OPR-14 | The block applies when no operator is assigned yet, and when the authorized operator is not an active member of the platform tenant (O-42, X-4) | 📝 |
| OPR-15 | Grant or re-grant concurrent with an import, both orders, 50 runs: either the import commits first or the grant does and the import is refused; never both; no deadlock; a direct SQL write of an authorization or of an import row is serialised by the database too (O-42) | 📝 |
| OPR-16 | Revoke the last authorization, then import: allowed at once, with no waiting period; grant again: refused again (O-42) | 📝 |
| OPR-17 | Grant, revoke and re-grant without a reason are refused; each writes actor, reason and audit, the re-grant naming the earlier authorization; a revoked row cannot be re-activated or extended by an update (O-42) | 📝 |
| OPR-18 | The authorization block changes only the File B result import: other separation-of-duties checks and API dispatch behave as before (O-40) | 📝 |
| LCK-01 | A carrier-locked order refuses an address change: `409 ORDER_LOCKED_AFTER_SUBMISSION`; order unchanged | 📝 |
| LCK-02 | … refuses adding, removing or changing a product line | 📝 |
| LCK-03 | … refuses a quantity change | 📝 |
| LCK-04 | … refuses shipping fee, order discount and line discount changes | 📝 |
| LCK-05 | … refuses direct cancellation; cancellation goes through `CANCEL_AFTER_SUBMISSION` | 📝 |
| LCK-06 | … refuses a `notes` change (exported as File B "Ghi chu") | 📝 |
| LCK-07 | A MANUAL consolidation after submission never reallocates a locked order's stock | 📝 |
| LCK-08 | A comment or a resolved review item never adds a line to a locked order | 📝 |
| LCK-09 | Manual confirm and the item routes are refused on a locked order | 📝 |
| LCK-10 | Payments are not locked: recording and verifying after submission succeed and open `POST_SUBMISSION_FINANCIAL_CHANGE` when the COD moves | 📝 |
| LCK-11 | Activating a policy that changes a shipped order's COD opens `POST_SUBMISSION_FINANCIAL_CHANGE` | 📝 |
| LCK-12 | The lock holds for every live status; only FAILED_FINAL without a waybill releases it (FAILED_RETRYABLE stays locked) | 📝 |
| LCK-13 | DSR erasure under the Phase 11 retention policy: data needed for reconciliation and proof of transaction is kept; DSR-03 still passes; DSR-02 changes as O-16 decides (T-10, X-7) | 📝 |
| LCK-14 | A DSR erasure never changes a carrier-locked order; an allowed anonymisation bumps `version` and `content_version` and is audited (R-03, O-05) | 📝 |
| LCK-15 | Partial DSR: unlocked data is erased; carrier-locked orders and retained data are kept with reason codes `CARRIER_LOCKED` / `RETENTION_REQUIRED`; the response and the DSR record list them; the audit record carries the counts (O-05) | 📝 |
| LCK-16 | The `OPEN_ORDERS` behaviour matches the O-16 decision; DSR-02/03 adjusted accordingly (O-05, O-16) | 📝 |
| LCK-17 | DSR with an open order is not refused: profile, identities, comments and unused addresses are erased; only the open order's delivery snapshot and money data are kept, marked `OPEN_ORDER` (O-16) | 📝 |
| LCK-18 | The DSR record and the response list, per kept field, the reason, purpose, legal basis (or `PENDING_COUNSEL`, O-26) and review condition; `OPEN_ORDER` never keeps the customer profile; carrier-locked orders are untouched (O-16) | 📝 |
| LCK-19 | When the open order is delivered or cancelled, the follow-up erasure of its kept fields is due, audited, and bumps `version` and `content_version` (O-16, R-03) | 📝 |
| CHG-01 | A `CHANGE` request approved by a second person is applied once: `version` and `content_version` bump; requester, approver, reason, before, after, times and result stored; frozen export item, `approval_items`, `carrier_batch_results` and `shipments` unchanged; still one waybill; `POST_SUBMISSION_FINANCIAL_CHANGE` when the COD moved; no carrier call | 📝 |
| CHG-02 | The requester cannot decide their own request: `403 SEPARATION_OF_DUTIES` and the database CHECK | 📝 |
| CHG-03 | Deciding needs `orders.change_request.approve` (privileged): without it `403`; without enrolled 2FA `MFA_ENROLLMENT_REQUIRED` | 📝 |
| CHG-04 | A request while the live row is REQUESTING or UNKNOWN_NEEDS_RECONCILIATION is refused: `409 CARRIER_OUTCOME_UNKNOWN` | 📝 |
| CHG-05 | A repeated request or decision is applied at most once (Idempotency-Key; one open request per order) | 📝 |
| CHG-06 | `CANCEL_AFTER_SUBMISSION` uses the same request, approval and audit; the order becomes CANCELLED only after the request is approved **and** the carrier's cancellation is recorded as successful (T-9, OPEN-7) | 📝 |
| CHG-07 | The carrier-portal outcome is recorded on the request (who, when, result); the carrier adapter is never called | 📝 |
| CHG-08 | Change requests are tenant-isolated (cross-tenant suite) and every step is in the audit chain | 📝 |
| CHG-09 | The recorded carrier cancellation has three outcomes: succeeded, refused or failed, UNKNOWN. UNKNOWN is never treated as success and is followed up; refused or unsupported ends the request as failed and leaves the order, shipment and result row unchanged (T-9) | 📝 |
| CHG-10 | The shipment becomes CANCELLED only on evidence of a successful cancellation before pickup; the carrier result row stays SUCCEEDED and the order stays carrier-locked (T-9, U-1, U-3) | 📝 |
| CHG-11 | While a cancel request of an order is pending or UNKNOWN, recording **any** refund of that order is refused, whatever its reason; once the request fails or the shipment is CANCELLED, refunds follow the normal rules. In a successful cancellation the refund is recorded and verified after the shipment is CANCELLED and the order becomes CANCELLED after it. A refund recorded before the request and still unverified cannot be verified while the request is pending or UNKNOWN; it can be rejected; verification is possible again once the shipment is CANCELLED or the request fails (T-9, U-1, U-4, U-5) | 📝 |
| CHG-12 | The cancellation is done by staff on the carrier portal with stored evidence; no adapter is called. An automated cancel is offered only for an adapter whose cancel capability has been verified (T-9, OPEN-6) | 📝 |
| CHG-13 | A review item handled after submission records a `CHANGE` exception; the shipped order is unchanged; the added goods form a new order linked to the original order, the livestream and the review item; it is neither approved nor submitted automatically and passes its own approval and dispatch (T-11, OPEN-10) | 📝 |
| CHG-14 | A carrier cancellation confirmed after pickup counts as not possible: the shipment does not become CANCELLED, no refund is recorded through this flow, the order does not become CANCELLED, the request ends as failed with the result and evidence stored (T-9, U-3) | 📝 |
| RVW-01 | Resolving a review item: a variant outside `candidateVariantIds` (or outside the lineup when there are none) is refused | 📝 |
| RVW-02 | Before submission, a resolution that changes an order produces a new snapshot and invalidates the previous decision | 📝 |
| RVW-03 | After submission, adding to the shipped order is refused with `409 REVIEW_AFTER_SUBMISSION`; the item is handled through the T-11 exception path (CHG-13) | 📝 |
| RVW-04 | The resolve route needs an Idempotency-Key; a repeated or concurrent resolution creates one line at most | 📝 |

**D3 — the recorder cannot reject**
| ID | Test | Status |
|---|---|---|
| SOD-R01 | User A records, A (holding `payments.verify`) rejects: `403 SEPARATION_OF_DUTIES`; the payment stays PENDING; no event | 📝 |
| SOD-R02 | A records, B rejects: REJECTED; the event's actor is B; the COD follows (PAY-07) | 📝 |
| SOD-R03 | A user without `payments.verify` rejects: `403 FORBIDDEN` (distinct from SOD-R01) | 📝 |
| SOD-R04 | The same refusal on a DISPUTED transaction recorded by the caller | 📝 |
| SOD-R05 | Rejecting twice: `409 PAYMENT_NOT_PENDING`; history unchanged | 📝 |
| SOD-R06 | Database backstop: a move to REJECTED by the recorder (`app.user_id` = `recorded_by`) is refused even outside the use case; system actors (no user) are not | 📝 |
| SOD-R07 | A refund transaction cannot be rejected or verified by its own recorder | 📝 |
| SOD-R08 | `RejectReconciliationItem`: the user whose import recorded the proposal's payment gets `403 SEPARATION_OF_DUTIES`; another reviewer can reject; REC-05 still passes (T-4) | 📝 |

## 3. Test data
- **Isolated worlds:** each test file builds its own (tenant A, tenant B, users per role) with random suffixes (existing `createWorld`), so files can run in parallel.
- **Fixtures:** builders for orders and ledgers. Golden COD tables are kept as JSON fixtures shared by unit and E2E tests.
- **No real PII:** test data uses `.example.test` emails and generated phone numbers from reserved ranges.

## 4. CI pipeline gates
lint (incl. type-aware no-unsafe rules) → typecheck → unit + property → integration → security suites → contract (recorded) → build → (nightly) mutation, sandbox contracts, load smoke.
Merge is blocked if any gate fails. The coverage thresholds above are enforced per package.

## 5. Reporting
After every phase, PROJECT_STATUS.md records: the commands run, pass/fail counts, the environment (OS, Node, PostgreSQL), failures and their resolution, and skipped tests with reasons.
