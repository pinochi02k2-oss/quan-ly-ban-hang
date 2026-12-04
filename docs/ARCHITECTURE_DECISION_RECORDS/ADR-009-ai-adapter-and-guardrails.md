# ADR-009 — Provider-independent AI adapter and guardrails

**Status:** Accepted · 2026-11-27 · Directive §3 (AI), §13

## Decision
- **Port:** `AiPort`, with tasks `extractOrderIntent`, `draftMessage`, `classifyException`, `detectAddressAnomaly` and `assistCustomerService`. Each task has:
  - a versioned prompt;
  - a **Zod output schema** (structured output) that the response is validated against; invalid output counts as a failure and goes to human review;
  - a **confidence score** in [0,1], with per-tenant thresholds per task: auto-accept ≥ `t_high`, review between `t_low` and `t_high`, reject below `t_low`.
- **Adapters:** implementations exist per provider (OpenAI first, as the directive suggests; others possible) plus a deterministic **rules-only** implementation, which is the fallback when no provider is configured.
- **Logging:** every call is recorded in `ai_requests` (provider, model, prompt version, token usage, latency, cost, output hash, is_simulated). Prompts sent to the provider are minimized: no customer phone or address unless the task needs it, and PII is masked otherwise.
- **Hard guardrails** (enforced by architecture, not by prompts):
  - AI services hold **no repository write access** to payments, ledger, approvals, carrier jobs or audit. They return proposals only.
  - Any proposal that changes money or order status goes through the same use case, permission check and audit as a human action, under the actor `system:ai` with a reviewer when required.
  - Architecture tests forbid the AI module from importing the Payments, Approval, Shipping or Audit write ports.

## Built in 9.1
- **Module:** `modules/ai`, with `AiProvider` / `AiProviders` ports, `ProposeWithAi` (task `extractOrderIntent`, prompt `order-intent-v1`, strict Zod schema) and the `AiReviewQueue`.
- **Providers:** no real provider is bound (no account, and no decision yet on sending customer text outside). `SimulatedAiProvider` answers scripted outputs in tests and is bound only outside production (registry port `ai`).
- **Pipeline:**
  1. the input is masked (phones in every form, e-mails, digit runs of 8 or more, known names);
  2. the provider is called;
  3. the output is validated against the schema;
  4. the shop's `ai` policy thresholds (owner-approved) decide AUTO_ACCEPTED, REVIEW or REJECTED.
- **When it goes wrong:** without a provider → NO_PROVIDER, and the caller uses its rules. A schema failure → INVALID_OUTPUT review; it can only be rejected (use case and DB CHECK).
- **Records:** `ai_requests` keeps hashes and metrics, never the text. `ai_review_items` holds proposals immutably; a decision is final and announced as `ai.review_decided` for the owning module to apply.
- **Guardrail:** dependency-cruiser rule `ai-proposes-only` forbids `modules/ai` from importing payments, orders, exports/approvals, shipping, audit, live or customers. A test also scans the sources.
- **Also fixed in 9.1:** the layer-4 dependency rule for carrier adapters pointed at paths that never existed (it matched nothing). It now targets the real adapter files, and a probe proved it fires.

## Built in 9.2 (comment extraction)
- **When the AI is asked:** only for comments the rule parser sends to review. Clear orders and chit-chat never reach the AI.
- **Outcomes:**
  - an AUTO_ACCEPTED intent is turned back into canonical text (`<code> <variant words> x<qty>`) and resolved by the same rule parser against the lineup. The line is then added by `orderLine` with `via: 'ai'` and audited with `actor: 'system:ai'` (prices, variants and stock come from the catalogue);
  - a confident "not an order" → NO_INTENT;
  - an unresolvable proposal → review (`AI_PROPOSAL_UNRESOLVED`);
  - a REVIEW proposal → live review with `AI_LOW_CONFIDENCE`, the proposal attached;
  - INVALID_OUTPUT → review (`AI_INVALID_OUTPUT`);
  - no provider or a provider error → the review as before (AI-05).
- **Accepting a proposal:** `ai.review_decided` → `ApplyAiReview` adds the line as the person who accepted it (`via: 'ai-review'`) and closes the live review. It is idempotent.
- **AI-01:** payments are out of reach. The AI module cannot import payments (rule), the output schema has no payment field (strict), and the only effect of a proposal is an order line.

## Verification
AI-01..06 in TEST_STRATEGY.md:
- a screenshot or message saying "paid" does not change the payment status;
- the AI cannot approve a batch;
- low confidence goes to review;
- a schema-invalid output is rejected;
- a missing provider falls back to rules;
- the PII masking test passes.
