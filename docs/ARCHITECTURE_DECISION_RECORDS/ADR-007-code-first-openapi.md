# ADR-007 — Code-first OpenAPI with contract tests

**Status:** Accepted · 2026-11-27 · Directive §3 (REST, OpenAPI/Swagger), §18

## Context
A hand-written OpenAPI file drifts from the code. The directive requires documentation that stays in sync with the implementation.

## Decision
- **Source of truth:** request/response schemas are Zod schemas. The OpenAPI 3.1 document is **generated** from controllers and Zod schemas (`@nestjs/swagger` + a Zod-to-OpenAPI bridge) and committed as `docs/api/openapi.json`.
- **CI drift check:** CI regenerates the document and fails if the committed file differs.
- **Narrative spec:** API_SPECIFICATION.md defines the conventions (errors, idempotency, pagination, money format, versioning) and the endpoint catalog. Field-level detail lives in the generated document.
- **Swagger UI:** served at `/docs` in development and staging only.

## Verification
- Contract tests validate real responses against the generated schema.
- `apps/web` compiles against the generated client.
