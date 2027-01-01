# Architecture Decision Records (ADR)

An ADR records one significant decision: its context, the decision itself, the alternatives considered and the consequences. ADRs are immutable once **Accepted**. To change a decision, write a new ADR that supersedes the old one.

| ADR | Title | Status | Date |
|---|---|---|---|
| [001](ADR-001-modular-monolith.md) | Modular monolith on NestJS | Accepted | 2026-11-27 |
| [002](ADR-002-clean-architecture-layering.md) | Clean Architecture layering and module boundaries | Accepted | 2026-11-27 |
| [003](ADR-003-money-representation.md) | Money: `numeric(19,0)` + bigint `Money` value object | Accepted | 2026-11-27 |
| [004](ADR-004-table-naming.md) | Table names aligned with the Master Directive | Accepted | 2026-11-27 |
| [005](ADR-005-central-operations-model.md) | Central Operations Mode: shop authorizations + operator assignments | Accepted | 2026-11-27 |
| [006](ADR-006-nextjs-frontend.md) | Next.js frontend | Accepted | 2026-11-27 |
| [007](ADR-007-code-first-openapi.md) | Code-first OpenAPI with contract tests | Accepted | 2026-11-27 |
| [008](ADR-008-outbox-and-bullmq.md) | Transactional outbox + Redis/BullMQ | Accepted | 2026-11-27 |
| [009](ADR-009-ai-adapter-and-guardrails.md) | Provider-independent AI adapter and guardrails | Accepted | 2026-11-27 |
| [010](ADR-010-simulators-and-readiness-levels.md) | Simulators and integration readiness levels | Accepted | 2026-11-27 |
| [011](ADR-011-data-access.md) | Data access: SQL migrations + Drizzle query builder behind repositories | Accepted | 2026-11-27 |
| [012](ADR-012-dependency-versions.md) | Dependency versions, upgrade to NestJS 12, Excel library evaluation | Accepted | 2026-11-27 |
| [014](ADR-014-envelope-encryption.md) | Envelope encryption with per-tenant data keys; key provider port (local, KMS simulator); rotation, re-wrap, re-encryption | Accepted | 2026-11-28 |
| [015](ADR-015-audit-head-anchoring.md) | Audit head anchoring in a write-once store (simulated; disabled in production until hosting); verify compares chain and anchors | Accepted | 2026-11-28 |
| [013](ADR-013-locked-followup-calls-and-db-metering.md) | Follow-up carrier calls under lock; usage metered and limits enforced by the database | Accepted | 2026-11-28 |
| [016](ADR-016-order-confirmation-post-submission-lock.md) | Order confirmed on approval (aggregate version bumped; snapshot on a separate content version); no direct edit after carrier submission, change requests instead; one live submission per order; SoD on payment and reconciliation rejection | Accepted (2026-12-07; mechanisms unproven until tested) | 2026-11-28 |
| [017](ADR-017-app-role-password.md) | The migration runner no longer rewrites the application role's password; rotation is a separate command | Accepted (mechanism superseded by ADR-018) | 2026-12-04 |
| [018](ADR-018-held-migrations-and-disposable-databases.md) | Held migrations, application role provisioning and disposable test databases | Accepted (Decision part as built in Phase 1; proposals and O1, O5, O6, O7 undecided) | 2026-12-04 |
| [019](ADR-019-non-transactional-migrations-and-concurrent-indexes.md) | Non-transactional migration steps and `CREATE INDEX CONCURRENTLY` (draft; nothing decided) | Proposed | 2026-12-04 |
| [020](ADR-020-postgresql-18-ci-leg.md) | PostgreSQL 18.7 as a CI qualification leg, with PostgreSQL 16 kept required (adjusts only the 16-only clause of ADR-018) | Accepted (2026-12-07; gates 2 to 8 open) | 2026-12-04 |
| [021](ADR-021-ai-agent-permission-policy.md) | AI agent permission policy: levels P0–P4, workspace, delivery and merge permissions, approval gates (no runtime permission granted; OP-2 and OP-3 implemented and verified 2026-12-10) | Accepted (2026-12-07) | 2026-12-07 |
| [022](ADR-022-worker-operations.md) | Worker: job logs without personal data, trace id, queue routing, schedules through the outbox, dead-letter replay from PostgreSQL (replaces ADR-008 decision 4, narrows decision 3; nothing built yet) | Accepted (2026-12-22) | 2026-12-22 |
| [023](ADR-023-audit-entries-last.md) | Audit entries written last in every transaction (LO-1), and a weaker lock of the step-up (LO-2, changes one term of ADR-016 §3.4); LO-3 not decided; built with steps 0 and 2 of 11.D | Accepted (2026-12-24, LO-1 and LO-2) | 2026-12-24 |

Template: Context → Decision → Alternatives → Consequences → Verification.
