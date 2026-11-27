# ADR-002 — Clean Architecture layering and module boundaries

**Status:** Accepted · 2026-11-27 · Directive §2

## Context
The Phase 0 code has SQL in controllers (`MeController`, `HealthController`) and in services, and its query rows are implicitly `any` (28 query sites). The directive forbids business logic in controllers, UI or vendor code, and forbids unjustified `any`.

## Decision
Layers per module, with dependencies pointing inward only:

| Layer | Contains | May import |
|---|---|---|
| `domain` | entities, value objects, domain services, domain events, repository **interfaces** | `packages/money`, other pure domain code only |
| `application` | use cases (one class per use case), transaction boundaries, authorization policies, ports for external services | `domain` |
| `infrastructure` | repository implementations (Drizzle/pg), vendor adapters, simulators, queue producers | `application`, `domain`, vendors |
| `interface` | controllers, request/response DTOs (Zod), guards, job handlers | `application` |

Rules:
1. A controller validates input, calls **one** use case and maps the result. It contains no SQL and no business decision.
2. Repository methods return typed domain objects. DB rows are parsed with Zod or typed mappers, never left as `any`.
3. Vendor SDK types never cross the infrastructure boundary.
4. `@typescript-eslint/no-explicit-any`, `no-unsafe-assignment`, `no-unsafe-member-access` and `no-unsafe-return` are errors. Any exception needs `// eslint-disable-next-line ... -- reason:` and is listed in PROJECT_STATUS.md.

## Consequences
The Phase 0 auth, members and audit code is refactored in Phase 5. Tests stay green throughout the refactor.

## Verification
dependency-cruiser rules, ESLint type-aware rules in CI, and a test asserting that no controller file imports from `infrastructure`.
