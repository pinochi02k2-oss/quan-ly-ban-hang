# Phase 9 Report — Automation and AI

Date: 2026-11-28 · Branch `phase-9/automation` (branched from `phase-8/shipping`; none of phases 5–9 is merged into `main`) · Repository `github.com/pinochi02k2-oss/quan-ly-ban-hang` (private).

Status: **accepted by the founder on 2026-11-28** ("Nghiệm thu GĐ 9"), with deviations 1–8 and ADR-013. Decisions 2–5 in §8 were not answered, so the defaults below stay in force. The plan was approved on 2026-11-28 ("Duyệt, làm GĐ 9") without choosing an AI provider or messaging channels, so the defaults apply:
- **AI:** rules-only. No real provider, and no customer text leaves the system.
- **Messaging:** clipboard plus a simulated channel only.

Acceptance criteria: [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) §Phase 9.

## 1. Results per step
| Step | What was built | Result | Evidence (actually executed) |
|---|---|---|---|
| 9.1 AI port, guardrails, review queue | `AiProvider` port; PII masked before anything leaves (phones, e-mails, account numbers, known names); strict Zod output schemas; owner-approved thresholds (auto-accept 0.9 / review 0.6); a request log that keeps hashes only; review queue (an invalid output can never be accepted, enforced by a DB CHECK); simulator armed only when scripted; architecture rule `ai-proposes-only` | ✅ · no real provider | AI-02..06, CI #71 |
| 9.2 AI-assisted comment extraction | Only comments the rule parser sends to review reach the AI. A confident proposal becomes canonical text, resolved again by the rule parser against the lineup; the line is priced from the catalogue and audited as `system:ai`. Low confidence goes to review, where a person accepts and the line is added as that person. No provider, an error or an unknown code fall back to the earlier review | ✅ | AI-01, AI-03/05 in the pipeline, CI #74 |
| 9.3 Messaging | Versioned templates (immutable; marketing is never low-risk); drafts rendered from the order (COD from the calculator) and sealed as PII; consent checked at the moment of sending (refusals recorded); CLIPBOARD / SIMULATED delivery; optional AI rewording that sees the template only; automatic send only for an owner-allowed LOW-risk template, never an AI draft (DB CHECK) | ✅ · no real channel | MSG-01..04, FR-MSG-1/3, CI #78 |
| 9.4 Explainable customer risk | Append-only risk events, from shipment outcomes (once per shipment and kind) plus manual "unreachable" entries. Weights come from the owner-approved policy at read time. HIGH needs ≥ 3 orders and ≥ 2 negative events; that floor is in both the schema and the code. Every contribution is listed. Only suggestions are made, with no label and no effect | ✅ | RSK-01..03, CI #81 |
| 9.5 Shipper follow-up | Stalled shipments (trigger status, idle 12 h) get up to 3 requests through the carrier's own channel, then go to staff with an in-app notice. Without a channel the shipment becomes a staff task at once. Stops on DELIVERED/CANCELLED/RETURNED, staff resolution or a withdrawn account; no restart without new carrier activity. Locked re-check, write-before-call, DB trigger (ADR-013) | ✅ · simulator channel only | FUP-01..04, CI #84 |
| 9.6 Dashboards | `GET /dashboard` covers live, orders, payment status, COD and outstanding (calculator outputs), approvals, carrier results, shipments, exceptions, remittances, follow-ups, AI reviews, messages and a risk watch list. Reading it is audited. The web home page shows it to analytics.read holders. The central ops dashboard now shows each shop's plan and orders this month | ✅ | DSH-01..03, E2E-02/03 additions, CI #87, #89 |
| 9.7 Plans and usage | Plans (only internal UNLIMITED seeded, no price), one active subscription per shop (new shops by trigger), usage metered by DB triggers (orders, sent messages, provider AI calls). Seats and channels are hard limits; orders/month is soft. `GET /subscription`. No invoicing | ✅ · no plans/prices defined | BIL-01..04, CI #89 |
| Gate | Demo + guardrail test report | ⚠️ **Guardrail report: §2 below. No live demo was given.** Every flow runs in CI against the real API, worker and PostgreSQL; a live walk-through needs the app running on your machine (see §8) | — |

## 2. Acceptance criteria and guardrail report
| Criterion | Result |
|---|---|
| **AI-01** "paid" text or screenshot never changes payment | ✅ A comment saying it was paid becomes at most an order line: payment status stays UNPAID and no ledger row is written. A proposal carrying payment fields is rejected by its strict schema. The AI module cannot import payments (architecture rule) |
| **AI-02** the AI cannot act | ✅ The `ai-proposes-only` dependency rule and a source-scan test block it from payments, orders, exports, shipping, audit, live and customers. Its only effect is a proposal applied by the owning module's use case |
| **AI-03** thresholds | ✅ Auto-accept / review / reject; a nonsense confidence is reviewed, never accepted; the thresholds are the owner-approved policy |
| **AI-04** schema | ✅ An invalid output is never applied; it can only be rejected (application check plus DB CHECK) |
| **AI-05** no provider | ✅ Nothing is sent and the rules decide; this is the production state today |
| **AI-06** PII | ✅ The provider receives masked text only (tested on its recorded prompts); the log keeps hashes, not text |
| **RSK-01..03** | ✅ One failed delivery is never HIGH, whatever its weight; every contribution is listed; no fraud label anywhere; customer, orders and payments untouched |
| **FUP-01..04** | ✅ 1 → 2 → 3 → staff; stops on every stop condition; **no send after a stop** under a concurrent resolve (no attempt is newer than the stop) and against a delivered shipment whose consumer had not run; no channel → staff task |
| **Dashboard reconciles with source tables** | ✅ DSH-01: every figure equals an independent count of the shop's own tables over the same period (tenant B never counted). DSH-02: money equals the sum of each order's live calculator view |
| Messaging guardrails (MSG) | ✅ Consent at send time, refusals recorded, no automatic send of AI drafts (DB), AI rewording sees no customer data |
| Metering (BIL) | ✅ Once per source, reconciles with orders created in the Vietnamese month; hard and soft limits as designed |
| Cross-tenant suite | ✅ New resources (message, shipment_followup) are seeded for tenant B and probed on every route; new POST routes declare `@TenantCreate` and have dedicated tests |

## 3. CI run history (Phase 9)
| Run | Commit | Result | Notes |
|---|---|---|---|
| #70 | `a0858af` | ❌ | 9.1. A test assumed order staff lack `orders.manage` |
| #71 | `87bf5ff` | ✅ 338 + 5, 6 E2E, mutation 94.78 % | 9.1 |
| #72 | `efd452e` | ⏹ cancelled | Status-only; superseded by the next push |
| #73 | `fd43048` | ❌ | 9.2. The comment's stored reasons lacked the AI reason |
| #74 | `05f2dc3` | ✅ 343 + 5, 6 E2E, mutation 94.78 % | 9.2 |
| #76 | `9b3d148` | ❌ | 9.3. I ran the formatter without the repository's settings and it rewrote unrelated files; lint failed |
| #77 | `9da1f16` | ❌ 350/351 (+ negative control) | Formatting restored. The new POST routes were not declared `@TenantCreate` (cross-tenant suite) |
| #78 | `7fb68cd` | ✅ 351 + 5, 6 E2E, mutation 94.78 % | 9.3 |
| #80 | `910c3c1` | ❌ 356/357 | 9.4. A test assumed order staff lack `customers.manage` |
| #81 | `da6092e` | ✅ 357 + 5, 6 E2E, mutation 94.78 % | 9.4 |
| #83 | `7f33699` | ❌ 364/365 | 9.5. **A real bug:** the notification reader accepted only the old kinds, so the inbox failed on a follow-up notice |
| #84 | `e6b08da` | ✅ 365 + 5, 6 E2E, mutation 94.78 % | 9.5 |
| #86 | `bff3cec` | ❌ 368/369 | 9.6. **A real bug:** money figures counted confirmed orders only, but live orders ship as drafts |
| #87 | `f35ff88` | ✅ 369 + 5, 6 E2E, mutation 95.01 % | 9.6 |
| #89 | `34ba3ef` | ✅ **373 + 5, 6 E2E, mutation 95.01 %** | 9.7, first try |

Status-only runs #75, #79, #82, #85 and #88 were green. #90 (status for 9.7) was still running when this report was written. API tests grew from 329 (end of Phase 8) to 373.

## 4. Migrations added in Phase 9
`0032_ai` · `0033_messaging` · `0034_customer_risk` · `0035_shipment_followups` · `0036_plans_and_usage`. All 36 migrations apply to a fresh database (`npm run db:verify-migrations`, run locally before each push).
- **Tenant tables:** every new one has RLS, composite FKs and a classification in the RLS test. `subscription_plans` is the one new global table.
- **Append-only:** ai_requests, customer_risk_events, followup_attempts, usage_records.
- **Immutable after creation:** message templates (per version) and messages (except their decision).
- **Triggers:**
  - guards on AI reviews, messages, templates and follow-ups;
  - the late-attempt refusal (FUP-03);
  - usage meters;
  - seat and channel limits;
  - the default subscription for new shops.

## 5. Incidents and lessons (transparent record)
1. **Two real bugs were found by the tests before acceptance:**
   - the notification kinds now come from a single list shared by the code and the reader;
   - the dashboard money figures now cover every order that is not cancelled.
2. **A bug from 9.3 found in 9.5:** the `message.sent` topic had no worker handler, so the relay would fail when running for real. A test now checks that every enqueued topic has a handler.
3. **The formatter incident (#76):** a formatter run without the repository's settings rewrote unrelated files in a pushed commit. The next commit restored them, so the net diff contains only 9.3. Lesson applied: format only new files, with the repository's style.
4. **Wrong role assumptions in tests (#70, #80):** twice, a test assumed order staff lacked a permission. Lesson: read the role grants before writing a permission test.
5. **Caught before committing:** a stopped or resolved follow-up would have been restarted on the next tick. A new follow-up now needs new carrier activity.

## 6. Deviations from the plan (for acceptance)
1. **No real AI provider and no real messaging channel** (your defaults). AI is rules-only in every environment; the simulators exist for tests only.
2. **Follow-up channel:** only the carrier simulator has one. With a real carrier every stalled shipment goes to staff, until a carrier channel is verified (8.7).
3. **Schedules not wired:** the `followup.tick` and `tracking.poll` handlers exist, but their schedules are a deployment setting.
4. **Risk:** shown on the dashboard watch list only. There is no per-order badge on the order and approval screens.
5. **Dashboards:**
   - the shop dashboard is new;
   - the central ops dashboard only gained each shop's plan and orders this month. Operational costs (FR-ANA-2) are not measured.
6. **Plans:**
   - only an internal UNLIMITED plan exists; there is no way in the product to create plans or change a shop's plan (database only);
   - orders/month is a soft limit (my assumption);
   - there is no web page for the plan;
   - no invoicing or payment collection (FR-BIL-2).
7. **One duplicate reminder possible:** if a carrier follow-up request fails after it actually went out, the next tick may repeat it (ADR-013).
8. **ADR-013 (proposed):** the follow-up call is made inside its locked transaction, and usage is metered by database triggers.

## 7. Known limitations and risks carried forward
- **Not proven against real services:** nothing AI-, messaging- or carrier-related is proven against a real provider. Prompt quality for real Vietnamese comments is untested.
- **Notifications are in-app only.** No e-mail; it needs a verified sender.
- **Carried from Phases 7–8:** files are stored in PostgreSQL; the administrative dataset is NOT_VERIFIED; there is no carrier sandbox.

## 8. Decisions requested
1. **Accept Phase 9** with deviations 1–8, and accept ADR-013. Alternatively, ask for changes.
2. **Plans:** the plan list, limits and monthly prices. Should orders/month stay soft or become a hard block?
3. **AI provider:**
   - keep rules-only;
   - or choose a provider and agree to send **masked** comment text to it. This needs your decision on consent and data processing, and the account is entered by you.
4. **Messaging channel:** for example a Zalo OA or an SMS brand name. You would need to provide the account and the verified sender.
5. **Demo:** I can start the app locally and walk you through the flows in the in-app browser. Tell me when you want it.
6. **Still open:**
   - merge phases 5–9 into `main` via a pull request;
   - move the repository to a permanent folder;
   - a carrier sandbox (8.7);
   - bank-statement samples.
