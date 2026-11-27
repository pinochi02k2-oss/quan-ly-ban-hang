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

## Verification
AI-01..06 in TEST_STRATEGY.md:
- a screenshot or message saying "paid" does not change the payment status;
- the AI cannot approve a batch;
- low confidence goes to review;
- a schema-invalid output is rejected;
- a missing provider falls back to rules;
- the PII masking test passes.
