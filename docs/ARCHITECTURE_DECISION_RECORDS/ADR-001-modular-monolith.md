# ADR-001 — Modular monolith on NestJS

**Status:** Accepted · 2026-11-27 · Directive §2, §3

## Context
There are 24 business modules and a small team. The workflows are strongly transactional: the payment ledger, COD, approval and carrier submission must be consistent with each other. The directive forbids premature microservices.

## Decision
- One deployable **NestJS** codebase with two entrypoints: `apps/api` (HTTP) and `apps/worker` (queue consumers).
- Each business module is a folder with its own domain, application, infrastructure and interface layers (ADR-002), and it owns its tables.
- Cross-module calls go only through application-layer ports or domain events.

## Alternatives
- **Microservices:** distributed transactions around money and approval, plus heavy operations cost. Rejected.
- **Unstructured monolith:** module boundaries erode. Rejected.

## Consequences
- A single PostgreSQL transaction can cover ledger + summary + audit + outbox.
- Modules can be extracted later along the boundaries, because no module reads another's tables.

## Verification
Architecture tests (dependency-cruiser) fail the build when a module imports another module's `domain`/`infrastructure` internals, or queries its tables.
