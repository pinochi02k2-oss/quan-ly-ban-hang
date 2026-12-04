# Phase 10 Report — Security, QA and production readiness

Date: 2026-11-28 · Branch `phase-10/readiness` (branched from `phase-9/automation`; none of phases 5–10 is merged into `main`) · Repository `github.com/pinochi02k2-oss/quan-ly-ban-hang` (private).

**Status: Part A accepted by the founder on 2026-11-28** ("Nghiệm thu GĐ 10"), with deviations 1–8, ADR-014 and ADR-015. Phase 10 itself stays open: Part B has not started, and decisions 2–5 in §8 were not answered. This is not an authorization to deploy to production.
- **Plan:** approved on 2026-11-28 ("Duyệt, làm GĐ 10"). It has two parts:
  - **Part A**, engineering steps 10.1–10.8: **complete**, every step green on CI;
  - **Part B**, external: pen test, staging rehearsal, legal sign-off, hosting. Part B needs the founder and has **not started**.
- **What acceptance means here:** the phase's acceptance criteria (pen test, counsel sign-off, RPO/RTO) cannot be met inside the repository (§2). So the acceptance asked for here is that **Part A is done**, plus decisions on Part B (§8).
- **Production:** no production deployment exists or is planned without your explicit authorization.

Acceptance criteria: [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §Phase 10.

## 1. Results per step
| Step | What was built | Result | Evidence (actually executed) |
|---|---|---|---|
| 10.1 Internal security review | Every control in SECURITY_AND_PRIVACY reviewed in code and tests ([SECURITY_REVIEW.md](SECURITY_REVIEW.md)). **0 critical/high.** 3 medium findings, all fixed:<br>• a 100 kB body limit would have refused real bank statements and carrier files (now 3 MB);<br>• the web app had no CSP (now a same-origin CSP, plus HSTS in production);<br>• free-text notes could carry a buyer's phone number into the audit (`CONTACT_DATA_IN_NOTE`).<br>Accepted: 7 moderate dev-dependency advisories | ✅ | SR-01..06, CI #93 |
| 10.2 Load tests | Own CI job, figures in the job summary. Open-loop signed webhooks for NFR-2; File A/B for 2,250 orders for NFR-3. **A real deadlock found and fixed:** concurrent webhooks of one livestream (the livestream is now locked before the comment insert). Webhook rate limit raised to match NFR-2 | ✅ on a 2-vCPU runner | LOAD-01/02, WHK-02, CI #96 |
| 10.3 Failure recovery | Real connection loss while events are processed: a chaos loop kills the app's DB connections every 150 ms. Idle connections are terminated by the server. Redis is unreachable. **Three crash/outage bugs found and fixed:**<br>• a connection dying while checked out crashed the process;<br>• a DB restart with idle connections crashed it;<br>• a Redis outage failed every rate-limited request, logins included.<br>Recovery matrix in DEPLOYMENT_AND_OPERATIONS §7 | ✅ | FAIL-01..03, CI #99 |
| 10.4 Restore drill | BKP-01 in CI: `pg_dump -Fc` → `pg_restore` with the server's own tools, then checks of the migrations, the row count of every table, every shop's audit chain and RLS. The app is started on the restored copy, recomputes every order's money and opens sealed PII | ✅ logical backup only | BKP-01, CI #101 |
| 10.5 DSR and retention | **DSR:** export as one decrypted JSON package; erase pseudonymises the customer once and for good (the DB refuses any way back), and is refused while an order is on its way; money, payments and audit stay. **Retention:** an owner-approved policy redacts comment text, raw webhook payloads and message bodies past their period, idempotent and logged | ✅ periods to confirm with counsel | DSR-01..03, RET-01/02, CI #105 |
| 10.6 Envelope encryption | Per-shop data keys, stored only wrapped by a KEK. `KeyProvider` port with a local provider (`DATA_KEKS`, required in production) and a KMS simulator. Ciphertext `v2.<keyId>…`, legacy `v1.` readable. CLI for KEK re-wrap, data-key rotation and re-encryption (ADR-014) | ✅ · no real KMS | KMS-01..04, CI #108 |
| 10.7 Audit head anchoring | The audit head (seq, hash) is copied to a write-once store outside the database. Verify compares the chain with its anchors, which detects a consistent rewrite and a cut tail by a superuser with triggers off. The store is simulated; production defaults to disabled until a real store exists (ADR-015) | ✅ · no real store | ANC-01..04, CI #110 |
| 10.8 Documentation review | Every operations statement checked against the code, stale entries fixed. Ten incident runbooks with exact commands. A scheduled-jobs table that says the schedules are not wired. A pre-production checklist. `queue:replay` CLI for the audited dead-letter replay. Doc-sync tests: env keys, ADR index, relative links, npm commands | ✅ | DOC-01..04, CI #112 |
| 10.9 Staging rehearsal | — | ❌ **Not started:** needs the hosting decision | — |
| 10.10 Legal sign-off | — | ❌ **Not started:** needs Vietnamese counsel | — |
| Pen test (part of 10.1) | — | ❌ **Not started:** needs a vendor. The open items for the tester are listed in SECURITY_REVIEW §4 | — |

## 2. Acceptance criteria
| Criterion (IMPLEMENTATION_PLAN) | Result |
|---|---|
| 0 open critical/high pen-test findings | ⚠️ **Internal review: 0 critical/high; all 3 medium fixed.** No third-party pen test has been run: it needs a vendor and a staging target |
| **NFR-2:** 50 comments/s per shop, p95 < 300 ms, zero loss | ✅ On a shared 2-vCPU CI runner: 3,000/3,000 accepted and processed, p95 13.8–26.2 ms across runs, backlog drained within 2 s. This is a regression baseline, not production capacity |
| **NFR-3:** File A/B for 2,000 orders < 60 s | ✅ 2,250 orders: files 0.9 s. Consolidation and version creation ≈ 35 s, also within 60 s |
| Restore drill within RPO/RTO (NFR-5: RPO ≤ 5 min, RTO ≤ 4 h) | ⚠️ **Logical restore proven** (latest #112: dump 0.7 s, restore 2.2 s, 93 tables, 43,354 rows, 4 audit chains, orders recomputed). **RPO needs PITR/WAL archiving and RTO needs production volume**, so both need the hosting |
| Counsel sign-off | ❌ Not started. The questions are in SECURITY_AND_PRIVACY §4; the retention periods and the DSR deadline are proposals |
| Gate: explicit founder authorization before any production deployment | ✅ Respected. Nothing is deployed; no real customer, payment, social, carrier or AI account is connected |

## 3. CI run history (Phase 10)
| Run | Commit | Result | Notes |
|---|---|---|---|
| #93 | `f97c67c` | ✅ 377 + 6, 6 E2E, mutation 94.78 % | 10.1, first try |
| #95 | `f8d3b8e` | ❌ load job | 10.2. **A real bug:** a deadlock between concurrent webhooks of one livestream (LOAD-01 found it) |
| #96 | `ae24208` | ✅ 378 + 6, 6 E2E, load green | 10.2 |
| #98 | `cae189f` | ❌ load job | 10.3. **A real bug:** 105 uncaught pg client errors. A connection dying while checked out crashed the process |
| #99 | `db253fd` | ✅ 379 + 6, 6 E2E, load + chaos green | 10.3 |
| #101 | `fc1678e` | ✅ 379 + 6, 6 E2E, restore drill green | 10.4, first try |
| #103 | `fdca468` | ❌ | 10.5. **A real bug** in my new migration 0037: the redaction trigger failed without arguments (`TG_ARGV` is NULL), which broke retention and erase. Fixed in the unreleased migration |
| #104 | `bd7f650` | ❌ E2E | A flaky E2E: a second login of the same user inside one 30-second TOTP step was refused by replay protection (correct behaviour; the test did not record the step) |
| #105 | `8ad2079` | ✅ 384 + 6, 6 E2E, load/chaos/restore green | 10.5 |
| #107 | `2a3e814` | ❌ | 10.6. A failed key unwrap threw synchronously instead of rejecting (port contract); no effect on the app's behaviour |
| #108 | `3cb26cf` | ✅ 388 + 6, 6 E2E, load/chaos/restore green | 10.6 |
| #110 | `22d81ac` | ✅ 392 + 6, 6 E2E, load/chaos/restore green | 10.7, first try |
| #112 | `456a2db` | ✅ **396 + 6, 6 E2E, load/chaos/restore green, mutation 94.78 % (418/441)** | 10.8, first try |

- **Status-only runs:** #102, #106 and #109 were green. #94, #97, #100 and #111 were cancelled by the next push (the workflow cancels in-progress runs of the same branch). #113 (status for 10.8) was still running when this report was written.
- **Test growth:** API tests grew from 373 (end of Phase 9) to 396, web unit tests from 5 to 6, plus 5 load/chaos/restore tests in their own job.

## 4. Migrations added in Phase 10
`0037_privacy` · `0038_tenant_data_keys`. All 38 migrations apply to a fresh database (CI creates one per run).
- **0037:**
  - the retention policy key;
  - `data_retention_records` and `dsr_requests` (counts only, no PII);
  - `erased_at` / `redacted_at` markers;
  - the `redaction_once()` trigger, so a redacted value can never come back;
  - the customer-erasure guard.
- **0038:**
  - `tenant_data_keys`: versioned, one ACTIVE, the identity immutable, RLS and grants;
  - the 8 sealed-column CHECKs widened to `v1.` or `v2.`. The migration verifies that exactly 8 were widened.
- **Audit anchoring (10.7)** needed no migration: the anchors live outside the database, by design.

## 5. Incidents and lessons (transparent record)
1. **Four real production bugs found by the new tests**, all fixed before acceptance:
   - the webhook deadlock (10.2);
   - the process crash on a connection dying mid-checkout (10.3);
   - the crash on a DB restart (10.3);
   - a Redis outage failing rate-limited requests, logins included (10.3).

   None was visible in the functional suite. This is the main return of Phase 10.
2. **A bug in my own new migration (#103):** the redaction trigger assumed arguments. The migration was fixed in place, which is acceptable only because it had never been released.
3. **E2E flake (#104):** the test helper did not record the TOTP step after each login. The replay protection was right; the helper now records the step.
4. **Port contract (#107):** a failed unwrap threw synchronously instead of returning a rejected promise. The behaviour was the same, but the contract is now under test.
5. **A process slip this session:** a shell command waited on standard input and was stopped after its timeout. It left one empty file outside the repository, which I removed. Nothing reached the repository.

## 6. Deviations from the plan (for acceptance)
1. **Part B not done:** the third-party pen test, the staging rehearsal (10.9) and the legal sign-off (10.10). Each needs you: a vendor, the hosting, counsel.
2. **RPO/RTO** are not provable without the hosting. Only the logical restore is proven.
3. **No real KMS** (ADR-014): the local provider (`DATA_KEKS`) is the production path until hosting. TOTP seeds and the credential vault keep their own static keys (a follow-up).
4. **No real write-once anchor store** (ADR-015). Production runs with anchoring **disabled** until one is chosen, so the production audit guarantee stays the Phase 0 one: triggers plus recomputation.
5. **Not wired:**
   - the job schedules (tracking, follow-up, retention, anchoring);
   - a tenant-provisioning CLI or API;
   - feature flags;
   - a real observability backend.

   All are listed as pre-production work in DEPLOYMENT_AND_OPERATIONS §10.
6. **Retention periods and DSR handling** are proposals until counsel confirms them.
7. **Load figures** come from a shared CI runner: a regression baseline, not a capacity statement.
8. **ADR-014 and ADR-015 (proposed):** envelope encryption with per-shop data keys, and audit head anchoring.

## 7. Known limitations and risks carried forward
- **Not proven against real services:** nothing carrier-, payment-, social-, AI- or messaging-related is proven against a real provider. Every integration is a simulator or `NOT_VERIFIED` (ADR-010).
- **Content-Security-Policy:** keeps `'unsafe-inline'` for Next.js bootstrap scripts until nonces are wired (SECURITY_REVIEW §3).
- **Anchoring window:** a change after the latest anchor is not detected; the window is one anchoring interval.
- **Carried from earlier phases:**
  - export files are stored in PostgreSQL;
  - notifications are in-app only;
  - the administrative dataset is NOT_VERIFIED;
  - there is no carrier sandbox;
  - the web session does not refresh;
  - local tests are blocked on this machine (CI runs them).

## 8. Decisions requested
1. **Accept Phase 10 Part A** (10.1–10.8) with deviations 1–8, and **accept ADR-014 and ADR-015**. Alternatively, ask for changes.
2. **Hosting:**
   - **options:** a Vietnamese cloud (Viettel IDC / VNG / FPT / CMC) or AWS/GCP Singapore, after legal advice on localisation and cross-border transfer;
   - **what it unlocks:** staging, PITR (RPO), the real KMS, the write-once anchor store and the pen-test target.
3. **Vietnamese counsel:** the questions in SECURITY_AND_PRIVACY §4, plus the retention periods, the DSR deadline, consent wording and the privacy notice.
4. **Pen-test vendor:** to be chosen once staging exists. The scope is in SECURITY_REVIEW §4.
5. **Still open:**
   - merge phases 5–10 into `main` via a pull request;
   - move the repository to a permanent folder;
   - a carrier sandbox (8.7);
   - bank-statement samples;
   - plans and prices; a soft or hard order limit;
   - the AI provider and the messaging channel.
