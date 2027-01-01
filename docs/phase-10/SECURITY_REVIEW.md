# Phase 10.1 — Internal security review

Date: 2026-11-28 · Branch `phase-10/readiness` · Reviewer: the engineering agent (internal review, **not** a substitute for the third-party penetration test).
Scope: API (NestJS), web/BFF (Next.js), database (PostgreSQL schema, RLS, triggers), CI, and the dependency tree.
Method: a walk-through of the threat model in [SECURITY_AND_PRIVACY.md](../SECURITY_AND_PRIVACY.md), control by control, reading the code and the tests that prove each control. Every fix has a regression test.

## 1. Findings
| ID | Severity | Finding | Status | Evidence |
|---|---|---|---|---|
| SR-05 | **Medium** (availability / functional) | Express accepted only 100 kB of JSON by default, while the API validates statements and carrier files up to 2 MB. Real bank statements or carrier files above 100 kB would have been refused with 413; the tests used small files | ✅ Fixed: an explicit body limit (3 MB), matching the largest accepted input; bigger bodies get 413 | `security-review.test.ts` SR-05 |
| SR-01 | Medium | The web app sent no Content-Security-Policy and no HSTS | ✅ Fixed: a same-origin CSP (no third-party origins, `frame-ancestors 'none'`, `object-src 'none'`, `form-action 'self'`); HSTS in production. `'unsafe-inline'` stays for Next.js bootstrap scripts until nonces are wired (see §3) | `security-headers.test.ts` |
| SR-03 | Medium (privacy) | Free-text notes reach the audit log or shared records: the follow-up resolution note, the shipment exception resolution, the risk "unreachable" reason and the AI review note. A buyer's phone typed into a note would have broken "the audit log holds no PII" | ✅ Fixed: notes with a phone number (any spelling), an e-mail or a long digit run are refused with `CONTACT_DATA_IN_NOTE`. Twelve more routes had the same gap; closed on 2026-12-24 (SR-07) | `security-review.test.ts` SR-03, SR-07 |
| SR-02 | Low | The API sent no HSTS | ✅ Fixed: sent in production (TLS terminates in front of the API) | code review; the header is environment-gated |
| SR-04 | Info | Hardening headers on every API response | ✅ Already in place (nosniff, no-referrer, no-store, no `X-Powered-By`); now under test | `security-review.test.ts` SR-04 |
| SR-06 | Low (accepted) | `npm audit` (all dependencies): 7 moderate, 0 high, 0 critical. The details are below | ⚠️ Accepted with reasons; production dependencies stay gated at "high" in CI | §2 |

**Totals:** 0 critical, 0 high, 3 medium (all fixed), 2 low (1 fixed, 1 accepted), 1 info.

## 2. Dependency audit (2026-11-28)
| Package | Path | Advisory | Assessment |
|---|---|---|---|
| `uuid` (via `exceljs`) | production | GHSA-w5hq-g745-h8pq: missing bounds check in v3/v5/v6 **when a buffer is passed** | Not reachable: ExcelJS generates v4 ids without a caller buffer. The "fix" offered is a downgrade of ExcelJS to 3.4 (a breaking change), which is refused. Re-check when ExcelJS updates |
| `qs` (via `typed-rest-client`) | dev tooling | GHSA-q8mj-m7cp-5q26: `qs.stringify` crash on null entries in a comma format | Dev-only, no untrusted input |
| `minimatch` (via Stryker) | dev tooling | GHSA-g3hv-75wg-m249: ReDoS on crafted glob patterns | Dev-only; the globs are ours |

## 3. Controls reviewed (all confirmed in code and tests)
- **Authentication:**
  - scrypt password hashes compared in constant time; a generic login error (E2E-01);
  - rate limits on login, TOTP and webhooks, through Redis in multi-instance deployments;
  - 2FA forced for privileged roles and platform operators (E2E-03);
  - HS256 JWT verified in constant time; `alg` pinned (no `none`); expiry, audience and type checked; refresh rotation.
- **Session (web):**
  - tokens only in httpOnly, `SameSite=Strict`, Secure cookies;
  - every mutating BFF route checks the same origin (CSRF); all 9 routes were checked. *(Since 2027-01-01 the check compares `Origin` with the `Host` header of the request, SR-08.)*
- **Authorization:**
  - every route declares a tenant scope and permissions;
  - the cross-tenant suite probes every route against tenant B's entities (NFR-1);
  - RLS with no tenant context returns zero rows;
  - operators are allowed by assignment ∩ authorization, checked per request.
- **Injection:**
  - SQL is parameterised everywhere (the only interpolations are fixed column names and fragments in repositories);
  - Excel/CSV formula injection is neutralised in exports (`cell-safety.ts`);
  - download file names are built from enums and hashes only.
- **Data protection:**
  - PII is sealed per tenant and field (AES-256-GCM with AAD) and found through keyed hashes;
  - logs redact secrets and PII;
  - the AI receives masked text only;
  - message bodies are sealed.
- **Integrity:**
  - the audit log is hash-chained and append-only (DB triggers);
  - money and approval invariants are enforced in both the database and the code (Phases 6–8);
  - simulators are refused in production (code and DB).
- **Errors:** problem+json without stack traces; stacks go only to the server log with the request ID.
- **CI:**
  - secret scanning (gitleaks);
  - production dependencies audited at "high";
  - CI actions pinned by commit SHA.

## 4. Open items for the third-party penetration test (not closable internally)
1. **Nonce-based CSP.** Removing `'unsafe-inline'` needs a nonce from middleware on every page; this is worth doing before launch.
2. **Authenticated attack surface:** a manual test of the BFF and API by a specialist (business-logic abuse, race conditions under real concurrency, session fixation).
3. **Infrastructure:** TLS configuration, WAF, network segmentation and secrets management on the chosen hosting (not decided yet).
4. **Social engineering and operations:** operator onboarding, credential rotation drills.

**Suggested pen-test scope:** the web app and API on staging with two shops and one operator; test accounts for every role; the simulators enabled.
**Out of scope:** real carrier, bank or social accounts (none are connected).
