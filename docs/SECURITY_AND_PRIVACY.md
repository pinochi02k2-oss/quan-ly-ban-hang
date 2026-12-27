# Security and Privacy

Version 1.0 · 2026-11-27 · Directive §4, §15 · **Not legal advice: professional Vietnamese legal review is required before commercial deployment.**

## 1. Security objectives
1. **Isolation:** no cross-tenant data access. A leak is a critical incident (Sev-1).
2. **Financial integrity:** money and COD cannot be altered without an authorized, audited action.
3. **Approval integrity:** no carrier order without valid approval.
4. **Credential safety:** social, banking and carrier credentials are never in plaintext, never in Git, never in logs.
5. **Accountability:** every sensitive action is attributable and tamper-evident.

## 2. Threat model (STRIDE: spoofing, tampering, repudiation, information disclosure, denial of service, elevation of privilege)
| Threat | Example | Controls |
|---|---|---|
| Spoofing | Stolen password; forged webhook | 2FA for privileged roles; refresh-token reuse detection; webhook signatures + replay window |
| Tampering | Edit COD after approval; edit the ledger | Append-only ledger/snapshots; DB-4/DB-6 triggers; content hashes; STALE/INVALIDATED |
| Repudiation | "I didn't approve that" | Hash-chained audit with actor, IP, session, hash seen |
| Information disclosure | Tenant A reads B; operator browses an unauthorized shop; PII in logs | RLS + composite FKs + generated suites; operator assignment ∩ authorization; log redaction tests |
| Denial of service | Login brute force; webhook flood | Redis rate limits; queue buffering; per-tenant quotas |
| Elevation of privilege | Staff grants self owner; AI approves a batch | Owner-only owner grants; permission reload per request; AI has no write ports (ADR-009) |

## 3. Controls
### 3.1 Identity and access
- **Passwords:** scrypt (N = 2^15, r = 8, p = 1), minimum 10 characters, breached-password check (k-anonymity API or offline list, Phase 5).
- **2FA:** TOTP is mandatory for roles holding privileged permissions; codes cannot be replayed. WebAuthn is later.
- **Operator block of the File B result import (Phase 11 step 11.B.5, ADR-016 §3.7 O-36, O-39, O-40, O-42, migration 0045):** the transition import refuses an operator and a member with an active operator assignment in the shop (`OPERATOR_NOT_ALLOWED`), and refuses everyone while the shop has an effective `shipments.dispatch` delegation (`IDENTITY_UNVERIFIED`); refusals are audited in their own transaction. Grants and revocations of service authorizations need a reason; a re-grant names the earlier authorization; a revoked authorization is never re-activated and an end date is never extended by an update. A per-shop lock serialises every authorization write (by trigger) with the import (shared), and a trigger on the import row re-checks. This ends the procedure pause PC-3 once deployed (TR-3); direct writes into `carrier_batch_results` remain an accepted residual risk (A1).
- **Step-up TOTP (Phase 11 step 11.B.3, ADR-016 §3.4 O-18, O-22, O-23, migration 0043):** the three protected actions (`file_b_start`, `carrier_outcome_resolve`, `shipment_hold_resolve`) will need a fresh TOTP code at the moment of the action, checked on the server. First request: `POST /step-up/challenges` issues a challenge bound to the actor, tenant, action, permission and target (5 minutes, one use, at most 5 attempts; at most 3 new challenges per actor, tenant and action per 15 minutes). Second request: the action itself, where `StepUpVerifier` checks the code in the action's own transaction (challenge row, then the user's row, locked), consumes the time step (the replay state is shared with login) and the challenge, and only then runs the mutation. A wrong or used code is recorded in `step_up_failed_verifications` with an audit event and committed before `401 STEP_UP_REQUIRED` is returned; at most 5 failures per actor per tenant per 15 minutes (per tenant, as designed: a user with several memberships has that many separate counts, while the TOTP secret and the replay state are per user). Refusals that never reach the code check (wrong binding, expired, consumed, attempts exhausted, locked out) write no failure row; a refusal over the challenge quota is audited at most once per window and, if a running verification holds the marker row, not at all. Step-up does not use the login MFA counter. The verifier checks the challenge and the code only: each protected action must re-check its permission, the dedicated role's eligibility (O-21, W-4) and the target. Codes and secrets are never stored or logged; the action's audit carries `stepUp: {method, step}`. **No protected action is built yet** (they come with R-13), so this is infrastructure only.
- **Dedicated carrier roles (Phase 11 step 11.B.2, ADR-016 §3.6, migration 0042):** `carrier_file_submitter`, `carrier_reconciliation_resolver` and `carrier_outcome_resolver` exist in every tenant with no member and hold the four privileged permissions `batches.submit_file_b`, `shipments.reconciliation.read_evidence`, `shipments.reconciliation.resolve` and `carrier.reconciliation.resolve`, each only in its own role. They are never assigned automatically or through `PUT /members/:id/roles`; only a `shop_owner` grants or revokes one at a time, never to themselves, only to an eligible member (`order_staff` or `shop_manager` for the File B role; `shop_owner` or `shop_manager` for the two resolver roles), and a member holds at most one of them. No operator receives or grants them; the permissions are not delegable. A member may give up their own dedicated role without step-up, also with the restricted token of a member who has not enrolled TOTP (`POST /me/dedicated-roles/revoke`, the only business route marked `MfaEnrollmentAllowed`). The database checks the same with triggers and a unique index. No route uses these permissions yet. Every role change, `PUT /members/:id/roles` included, requires a reason, kept in the audit record (Y-3).
- **Confirming an order by hand (Phase 12 step 5 of 11.D, ADR-016 §3.1 and §3.6, migration 0064):** needs the dedicated role `order_confirmer`, which holds the one permission `orders.confirm`. It exists in every tenant with no member, and the rules above hold for it too: only a `shop_owner` gives or takes it, one role at a time, never to themselves; a member may give it up, also with the restricted token. Eligible are the roles that hold `orders.manage`, and whoever confirms must have `orders.manage` at that moment as well (W-4). The permission is not privileged and forces no TOTP, because a confirmed order is still sent only with an approval. The role is in an exclusive group of its own, so it can be held next to a carrier role. No operator confirms by hand, whatever the shop has delegated; before this step `orders.manage` was enough for them. A refusal by these rules (`OPERATOR_NOT_ALLOWED`, `CONFIRMER_ROLE_MISSING`, `CONFIRMER_NOT_ELIGIBLE`) is audited as `order.confirm_refused`. An order that is not of the shop is `404` and leaves no entry. A shop with one person cannot confirm by hand (Z-5, W-3); the approval of a version confirms its orders.
- **Deciding about a change or a cancellation of an order that a carrier has (Phase 12 steps E1 and E2 of 11.E, ADR-016 §3.3 and §3.6, migrations 0065 and 0066):** needs the dedicated role `order_change_approver`, which holds the one permission `orders.change_request.approve`. It exists in every tenant with no member, and the rules of the dedicated roles hold for it too. Eligible are only `shop_owner` and `shop_manager`, and whoever decides must be one of them at that moment as well (W-4). The permission is privileged, so it needs TOTP. The role is in an exclusive group of its own. An operator may ask (`orders.manage`), but never gets the role and never decides; the database refuses the permission as a delegable scope. Nobody decides about their own request, neither yes nor no: `403 SEPARATION_OF_DUTIES` and a CHECK in the database. The checks are in the operation, not at the route, so a decision that they refuse is audited (`order.change_decision_refused`). A wrong body and a request that the shop does not have are refused without an entry. A shop with one person can ask but never decides (Z-5).
- **What came of a cancellation at the carrier (step E2 of 11.E):** one person with `orders.manage`, also an operator, records it after the approval, without a step-up. It may be the person who asked. What protects it instead: the second person before, the file, the refusal when the carrier has reported a pickup, the mark on the parcel until the carrier confirms, and the refund, which again needs two people.
  - **The file** follows the rule of H-6: PNG, JPEG or PDF by its first bytes, at most 2 MB, stored with its SHA-256 and checked again before it is handed out, as an attachment that no cache keeps. Whoever may read the order (`orders.read`) may read it, and every time is audited (`order.change_evidence_read`), never with the storage key.
  - **A picture of a portal can show the buyer.** LSC does not look into files. They are not in the data export, and an erasure leaves them (open for counsel, STEP_11I_DESIGN §11).
- **Reporting a late carrier success (Phase 11 step 12c, ADR-016 amendment of 2026-12-12, migration 0053):** the privileged permission `shipments.reconciliation.report_late_success` is held by the ordinary roles `shop_owner` and `shop_manager`, in no dedicated role. It opens the durable order hold (`POST /orders/:id/hold-reports`), with no step-up. A hold is released only by the dedicated resolver, never by the person who opened it (H-3, built in 12d). The two routes are not for real users until the founder accepts Phase 11.
- **Releasing an order hold (Phase 11 step 12d, ADR-016 amendment of 2026-12-12, H-6):** `POST /orders/:id/hold-resolution` needs the dedicated role `carrier_reconciliation_resolver` (never an operator), a step-up TOTP bound to the order (`shipment_hold_resolve`), a reason and a stored evidence file (2 MB). The resolver may not be anyone who created, requested or dispatched a carrier row of the order, nor anyone with an event on the case (the reporter). `GET /orders/:id/hold` needs `shipments.reconciliation.read_evidence` and returns no file bytes or storage keys. The file itself is read through `GET /orders/:id/hold/events/:eventId/evidence` (same permission, re-hashed before it is served, every read audited with the actor, event and digest, never the storage key).
- **Tokens:** access 15 min; refresh 14 days, rotating, with family revocation on reuse.
- **Lockout and rate limits** (fixed 15-minute windows unless stated; `AUTH_LIMITS` in `apps/api/src/shared/application/rate-limiter.ts`): **login per account** (normalised e-mail): 10 failed attempts, then refused until the window ends; checked before the password, so the right password does not unlock it; a successful login resets the counter. **Login per client IP:** 50 attempts, successful or not. **MFA (TOTP) per user:** 5 wrong codes; a correct code resets the counter. **MFA enrolment routes** (begin, activate), per user and route: 30 calls per minute (STP-10). There are no progressive delays. Refusals return `RATE_LIMITED` with a retry-after.
- **Central Ops:** ADR-005. Break-glass grants are time-boxed (≤ 2 h), owner-approved, read-only by default, and the tenant is notified.

### 3.2 Tenant isolation
- RLS on every tenant table. The runtime role `lsc_app` is NOSUPERUSER and NOBYPASSRLS and owns nothing.
- The context is transaction-local and comes only from the signed token or the validated operator selection.
- Function EXECUTE (`0039`): PUBLIC executes no function in `public`. `lsc_app` executes only the functions listed in `apps/api/test/function-privileges.test.ts`, each granted directly; it is a member of no role and owns no function. `0039` does not change default privileges, so every migration that creates a function must revoke EXECUTE from PUBLIC and grant `lsc_app` only what it calls (including a function called by a `SECURITY INVOKER` trigger). `SECURITY DEFINER` trigger functions are never granted. Some granted `SECURITY DEFINER` functions are cross-tenant on purpose: the `outbox_*` functions, `auth_find_user_by_email`, `auth_find_membership`, `auth_rotate_refresh_token`, `webhook_resolve_social_account`, and `auth_operator_access`, which takes user and tenant ids from the caller (ADR-005). The `IN SCHEMA` default-privilege revoke in `0005` has no effect.
- CI suites: generated cross-tenant (with negative control), RLS classification, function privileges (RLS-11/12), operator scoping (OPS-*).

### 3.3 Data protection
| Data | At rest | Access |
|---|---|---|
| Phone numbers | AES-256-GCM column encryption under the shop's data key (ADR-014, v2; legacy v1 under `PII_ENCRYPTION_KEY`), AAD = tenant + field + key id, so ciphertext moved to another shop or column fails to decrypt) + HMAC-SHA256 lookup column (`PII_HMAC_KEY`, a different key, input = tenant + normalized phone) | Decrypt only in the customer/order use cases that need it. Lists show `091****678`; clear-text detail reads are audited (`customer.viewed`). Audit records never contain PII values |
| Addresses (detail line) | Encrypted the same way; recipient name, province and ward codes clear (needed for routing and search) | Same |
| Integration credentials | Now: AES-256-GCM with `CREDENTIAL_ENCRYPTION_KEY` (AAD = tenant + credential id), write-only via the API. Target: envelope encryption (per-tenant data key wrapped by KMS / Vault) | Ciphertext not selectable by the runtime role; only `credential_reveal()`, logged per call (`credential_access_log`); decrypted per call inside adapters |
| TOTP seeds | AES-256-GCM (static key; moving to envelope keys is a follow-up of ADR-014) | Auth only |
| Customer PII columns | Envelope encryption (ADR-014, 10.6): per-tenant data keys wrapped by a KEK (local provider or KMS); v2 ciphertext; legacy v1 readable | Use cases that need the clear value |
| Files (evidence, exports) | Encrypted bucket; tenant-prefixed keys; presigned URLs ≤ 5 min | Download audited |
| Backups | Encrypted; access restricted to ops | Restore drills logged |

TLS 1.2+ everywhere. HSTS on the web app. Secure cookies (httpOnly, Secure, SameSite=Strict).

### 3.4 Application security
- **Input:** Zod at every boundary. Output encoding is React's default. CSP with nonces.
- **Uploads:** MIME sniffing, size limits, extension allow-list, malware-scan hook.
- **Secrets:** a secret manager in staging/production; `.env` only locally, with generated values (git-ignored). CI secret scanning (gitleaks). Target: a pre-commit hook (not set up). One exception: `.gitleaks.toml` allowlists a `generic-api-key` false positive (a test-generated `randomUUID()` idempotency key in the Phase 11 K5 log, commit `ebbdca4`); commit, path and match must all hold. It is attached to the rule because 8.24.3 ignores `condition` on the global `[allowlist]`.
- **Dependencies:** `npm audit` gate (high severity), Renovate, SBOM (software bill of materials) generation in CI.
- **Replay of a dead event (Phase 12 step 11.H.2b, ADR-022 WO-5, migration 0059):** a command, no route. The named actor needs the permission of the event's topic in that shop, by the rules of the API (membership, or ADR-005 for an operator, and two-factor login). `replay_operator_access` answers for the transaction's own user only. The command does not prove who runs it; access to the host does. `worker_health()` reads every shop but returns counts only.
- **Logging:** structured logs with PII redaction (phone, address, email, tokens). The redaction itself is tested. A request line holds the request id, method, path without its query, the query's parameter names (never a value; anything that is not `plain_name=…` prints as `[other]`), an allow-list of headers (no `Referer`, no cookies) and the client address. So a `?phone=` or `?q=` search leaves no customer data in the API's logs (LOG-02). This covers the API's logs only: traces, if an OpenTelemetry endpoint is configured, and an access log of a proxy or load balancer in front of it can hold the full URL and must be set up without the query string first. Worker lines hold a fixed list of ids, numbers, and an error's class and code (WRK-01, WRK-02; DEPLOYMENT_AND_OPERATIONS, "Worker logs"). Redis gets class and code only. `outbox_events.last_error` keeps the message with phones, e-mails and long digit runs masked; a name or an address in it is not recognised, and it stays under RLS (ADR-022 WO-1). The trace id that links a request, its jobs and its audit rows is always a UUID made by the server: the client's `X-Request-Id` may hold a phone number, so it stays in the request log and never reaches the outbox or the audit log, where nothing can be erased (WO-2; WRK-06).

### 3.5 Audit
Hash chain per tenant (Phase 0). Covered actions:
- auth events;
- role changes and authorization grants/revokes;
- operator access, including dashboard reads;
- payment record/verify/reject/refund/reversal;
- policy changes;
- export generation and downloads;
- approval decisions and invalidations;
- carrier submissions;
- DSR actions;
- break-glass.

**When an entry is written (step 2 of 11.D, ADR-023 LO-1):** the use case records its entries as it goes on, and all of them are written with one statement just before the commit of the same transaction.
- **An action and its entries are stored together, or neither is.** If the database refuses an entry, the action is undone.
- **Order in the chain:** the entries of one transaction stand together, in the order in which they were recorded. Between two transactions the order of their commits counts. `occurred_at` is the end of the transaction.
- **An entry cannot get lost:** recording one outside a transaction of `Db`, or after its end, is an error (LOR-05).
- **Not changed:** the table, its trigger and the check of the chain. Entries that SQL functions write themselves (opening a shop, role changes by a migration) are written at once, as before.

**No contact data (SR-03, SR-07):** nothing can be erased from the audit log. So a reason or a note that a person types beside an action, and that is copied into the log, is refused with `400 CONTACT_DATA_IN_NOTE` when it holds a phone number, an e-mail address or a number of nine digits or more.
- **Where:** cancelling an order; rejecting a payment, a bank match, an order or a version; asking for a reconciliation; role changes; authorizations of the operating centre; policy proposals; and, since 10.1, the notes on parcel exceptions, follow-ups, AI reviews and risks. The reason for replaying a dead event (a command, no route) is masked instead of refused.
- **Not refused, because it stays on its record and is not copied:** the notes on customers, orders and payments, and the reasons of refunds, holds, carrier outcomes and dismissed comments.
- **Refused although it stays on its record:** the reasons and notes of requests to change or to cancel an order (steps E1 and E2 of 11.E), because an erasure of the buyer leaves them. The new notes for the parcel are no such text: they are sealed in the request and emptied by an erasure.
- **Test SR-07** keeps both lists: a route with a new field `reason`, `note`, `notes` or `resolution` fails it until somebody puts the route on one of them. It types a phone number into every route of the first list, and looks for the typed texts of the second list in the audit log.
- **Not found by the check:** a name, an address, a number written in words.
- **Copied as they come:** codes, labels and references, where long numbers are normal: `sourceRef` of an order, the file name of an import, SKUs, waybills, the provider of a payment, the version labels of terms and notices, the values of a policy.

**Head anchoring (10.7, ADR-015):**
- The shop's audit head (seq, hash) is copied to a write-once store outside the database, by the job `audit.anchor` or `npm run audit:anchor`.
- `audit:verify` and `GET /audit-logs/verify` compare the chain with its anchors. This detects what a superuser with triggers off could otherwise hide: a consistent rewrite (`anchor mismatch`) or a cut tail (`anchored event missing`).
- Only the simulated store exists today. Production runs with anchoring disabled until a real store (retention-locked object storage in a separate account) is chosen with the hosting.

**Phase 10.1 internal review:** [SECURITY_REVIEW.md](phase-10/SECURITY_REVIEW.md) (0 critical/high; CSP and HSTS added; free-text notes with contact data refused; explicit body limit).

## 4. Vietnamese legal considerations (questions for counsel)
- **Law 91/2025/QH15 on Personal Data Protection + Decree 356/2025/NĐ-CP** (effective 2026-01-01):
  - who is controller and who is processor: shop = controller of buyer data; platform = processor, and controller for its own staff/operator data;
  - consent requirements for buyer data collected from comments and messages;
  - impact assessment dossiers (processing, and cross-border transfer if hosted abroad);
  - breach notification timelines;
  - data-subject rights handling;
  - any SME exemptions.
- **Cybersecurity Law 2018 + Decree 53/2022/NĐ-CP:** data localisation for in-scope data → drives the hosting decision.
- **E-commerce and tax rules:** whether the platform is classed as an e-commerce service; obligations if Central Ops acts on behalf of shops; platform tax-reporting duties (to be confirmed).
- **Messaging rules:** spam/advertising message rules for SMS/Zalo; platform messaging policies (Meta, TikTok).

## 5. Privacy workflows
- **Consent:** `consent_records` store purpose, channel, notice version and evidence. Messaging checks consent before sending.
- **Retention:** configurable per tenant, within legal minimums; defaults are proposed to counsel:
  - orders and financial records 10 years (accounting rule, to confirm);
  - live comments raw text 12 months;
  - chat logs 24 months;
  - audit 10 years.

  Retention jobs log each run in `data_retention_records`.
- **DSR (export / correct / erase):** export produces a JSON+XLSX package. Erase pseudonymises the customer while keeping financial and audit records with tokens, as the law allows (to confirm).
- **Cross-tenant:** customer history is never shared across unrelated tenants (directive §7).

**Built in 10.5:**
- **Retention job:** `privacy.retention`, meant to run daily per shop, under the owner-approved `retention` policy. **Not scheduled today:** nothing runs it until the founder's go-ahead (ADR-022). Defaults, proposed to counsel: comment text 12 months, raw webhook payloads 12 months, message bodies 24 months.
  - A comment past its period loses its text, author name, author id and parse result, both texts of its edits and the reviewer's note; an open review of it is closed. An ordered one keeps its line and customer.
  - Expired idempotency keys are deleted, by the database clock (log category `IDEMPOTENCY_KEY`).
  - Data past its period is redacted once and each run is logged per category in `data_retention_records`.
  - Orders, payments, approvals, export snapshots and the audit log are never touched by jobs.
- **DSR export:** `POST /customers/:id/dsr/export` (customers.manage) returns one JSON package with the data decrypted. The request is recorded in `dsr_requests` (counts only) and audited.
  - Deviation: JSON only, no XLSX.
  - Comments: every one the buyer wrote, ordered or not, with both texts of each edit, which is the set an erasure reaches. After an erasure only the ordered ones are still linked to the customer, as markers.
  - A comment entered without an author id is marked `authorKnownByNameOnly`: it was matched by name, ignoring accents, capitals and extra spaces ("Lan" and "Lân" are the same), so another person may have written it. **Check these before the package leaves the shop.**
  - The package holds the customer's record, identities, addresses, consents, orders with ship-to and lines, payments, comments, messages and risk events, and since step E1 of 11.E the requests to change an order: what was asked for, with the address, goods and money before and after; of a request to cancel it only the kind, the status and the time. **Everything else stays out**, among it: shipments and tracking; export snapshots and Excel files; bank statement lines; notes and reasons written by staff (orders, change requests, payments, reviews, approvals, shipments); AI proposals; uploaded evidence; and raw webhook payloads. Most payloads repeat a comment, but one that could not be processed has no comment, so its text is nowhere in the package. Whether an answer to a buyer must hold any of these is open for counsel.
- **DSR correction:** the ordinary customer and address updates.
- **DSR erase:** `POST /customers/:id/dsr/erase` (tenant.settings_manage, `confirm: true`) pseudonymises the customer.
  - Refused while an order is open (not cancelled and without a final shipment), with `OPEN_ORDERS`, and when the customer is already erased. Since step E1 of 11.E an order also counts as open while a request about it is open, whatever became of its parcel: a change until somebody has decided, a cancellation (step E2) until it has ended: with its order, after the money has gone back, or without it, because it failed, was turned down or was taken back. Apart from that a cancelled order never counts as open, not even while its parcel is at the carrier or while the result of its sending is unknown, and the COD, money that is held and the claim period are not looked at (tried 2026-12-24). Since step E3 an order can no longer be cancelled while LSC knows that a carrier has its parcel or may have it. What is left of this gap: orders that an older build cancelled, a parcel that moves after its cancellation was recorded, and a File B that was uploaded to the portal by hand and whose results are not imported yet. The step that closes this is 11.I; until then the runbook says when a shop may erase (`DEPLOYMENT_AND_OPERATIONS.md` §9, point 10).
  - Personal data becomes markers: name, phone and note; identities (`erased:<id>`); addresses (archived, with province and ward kept); ship-to snapshots on orders; comments, as under retention above; raw webhook payloads; message bodies; risk reasons; the ship-to in stored idempotent answers of the customer's orders. The sealed address and notes of change requests are emptied, for good (DB-22).
  - Orders, amounts, payments, consent records and the audit log stay with their ids.
  - **Export versions that are not sent yet:** if one lists an order of this customer, for example one that was delivered from an earlier version, it no longer matches the order. The erasure reports each of these orders as changed (`order.changed`), so the worker makes the version again, and it has to be approved again, as after every change of an order (DSR-19). Without the event it could be neither approved nor rejected.
  - The customer's comments are those linked to them **and** every other one written by one of their platform identities, ordered or not. Webhook payloads are found through those comments and through the author id in the payload, on the same platform.
  - The redaction of customers, identities, comments, edits, webhook payloads, messages and risk reasons is final at the database (`redaction_once`, `messages_guard`, `customers_erasure_final`). An erased address cannot be changed back either, but its two sealed columns can be written alone, for a key rotation (`customer_not_erased`). The ship-to of an order is replaced by an erasure together with a higher version of the order; a key rotation seals it again only through `orders_reseal_address` (0061), where the row still holds the text that was read, and leaves the version. Since `0063` the database refuses every other change of a ship-to that does not raise the version (DB-21). That catches mistakes; it does not stop code that sets the marker of this function by itself, which a test forbids. Order ship-to snapshots, stored answers and reviewers' notes have no such trigger.
  - An erased comment that arrives again, by webhook or import, is ignored and its new payload is redacted (an event that cannot be processed, for example for an unknown livestream, keeps its payload until its retention period). Events of the buyer still waiting when the erasure runs lose their payload and end as `failed`. The platform's comment id stays for this purpose (open for counsel).
  - A later, new comment from the same platform account creates a new customer.
  - **At the same moment as another action** (STEP_ERASURE_RACE_PLAN): the erasure first waits for whatever is storing something for this customer, for example a running comment import, and then looks at what that has left. From then on an action that stores something for this customer waits, and finds the customer erased. When somebody is working on one of the customer's orders, comments or messages, the erasure answers `409 CUSTOMER_BUSY`: nothing is changed or recorded, ask again.
  - **An erased customer gets no new data.** Orders, addresses, platform accounts, consents, risk notes, messages and changes of the customer are refused with `409 CUSTOMER_ERASED`; an automatic message is not sent. The database refuses the new orders, addresses, platform accounts, consents and messages as well (triggers of 0060), and a new name, phone number or note of the customer (`customers_erasure_final`). It lets a payment through, because a late refund must be recorded, and also a risk event and a comment. A message that was drafted before and has lost its text is not sent (`409 MESSAGE_REDACTED`).
  - **Kept:** `ai_review_items.proposal` can hold up to 60 characters of words from a comment (names and phones masked). It is immutable, and an accepted one is copied into the audit log; neither erasure nor retention changes it. No real AI provider is connected. Free text on orders, payments and approvals is also kept, and so are the goods, the money, the reasons and the notes about a decision or an outcome on change requests, and the files behind an outcome. Input for 11.I (STEP_ERASURE_GAPS_PLAN §7).
  - **Limits:** not found are other people's comments that mention the buyer; comments pasted without an author id when the buyer is known by a platform id, or the reverse; unordered comments of a customer entered by hand without an identity; payloads without an author id; and old comments pasted again without comment ids, which are new comments. Buyers entered by name only and sharing a name are one customer, so all their comments go. If `POST /orders` repeats a closed order at the very moment of the erasure, its stored answer can keep the ship-to for up to 24 hours.
- **Stored idempotent answers:** `idempotency_keys` keeps each answer in clear text for 24 hours, `POST /orders` with recipient, phone and address. Expired rows go with the shop's next idempotent calls, an erasure or a retention run; until the job is scheduled, a shop that stops working keeps its last ones. Free text in them (payment notes, bank descriptions) is removed only this way.
- **Open for counsel:**
  1. export snapshots and stored Excel files (approval and financial evidence) still contain names, phones and addresses. After an erasure everybody with `batches.read` still reads them in clear (tried 2026-12-24). Decided on 2026-12-04: they stay, for accounting and audit only. Not built: STEP_11I_DESIGN §7;
  2. bank-statement lines may contain payer names;
  3. the retention periods themselves;
  4. whether pseudonymisation is enough, or certain records must be deleted outright.

  The founder answered most of these on 2026-12-04 (`docs/phase-11/COUNSEL_DECISIONS_T10_O26_ROUND2.md`). What was decided, what is still missing and how it would be built: [STEP_11I_DESIGN](phase-12/STEP_11I_DESIGN.md), a design, not built.

## 6. Incident response
- **Severities:** Sev-1 (data leak, financial integrity) through Sev-4.
- **Process:** on-call → contain → assess → notify (tenant, and authorities per the PDP law timelines) → post-mortem.
- **Runbooks** live in DEPLOYMENT_AND_OPERATIONS.md §7.
