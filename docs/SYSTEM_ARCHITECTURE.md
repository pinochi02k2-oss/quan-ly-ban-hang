# System Architecture

Version 1.0 · 2026-11-27 · Decisions: [ADR index](ARCHITECTURE_DECISION_RECORDS/README.md)

## 1. Style
A **modular monolith** (ADR-001) built on **Clean Architecture** layers (ADR-002) and DDD bounded contexts. Workflows across modules are event-driven, through the transactional outbox and BullMQ (ADR-008).

## 2. Runtime components
| Component | Tech | Responsibility |
|---|---|---|
| `apps/web` | Next.js 16, React 19 | Tenant workspace + Central Ops console (ADR-006). No business logic |
| `apps/api` | NestJS 12, REST, OpenAPI 3.0 (generated) | HTTP interface, authentication, authorization, use cases |
| `apps/worker` | NestJS application context + BullMQ | Outbox relay, background jobs, schedules |
| PostgreSQL 16+ | RLS, numeric money, triggers | System of record |
| Redis 7+ | BullMQ, rate limits, short caches | Not a system of record |
| Object storage | S3-compatible (MinIO locally) | Exports, evidence files, labels |
| Observability | pino JSON logs, OpenTelemetry traces/metrics | Correlation ID per request/job, tenant ID in every log line (not PII) |

## 3. Layering and dependency rules
```
interface  ──►  application  ──►  domain
    ▲               ▲                ▲
    └────── infrastructure ──────────┘   (implements ports; vendors live here)
```
- **Domain:** pure TypeScript with no framework imports. It holds entities, value objects (`Money`, `PhoneVN`, `AddressVN`, `LiveCode`), domain services (`OrderFinancialCalculator`, `ApprovalPolicy`, `ShipmentStateMachine`, `FollowupPolicy`, `CommentParser`) and domain events.
- **Application:** one use case per class (e.g. `RecordPaymentTransaction`, `VerifyPaymentTransaction`, `GenerateExportVersion`, `DecideApproval`, `SubmitApprovedItem`). Each use case:
  - opens `Db.withTenant()`;
  - checks the policy;
  - calls repositories;
  - records audit + outbox in the same transaction (the audit entries are written just before the commit, ADR-023).
- **Infrastructure:** Drizzle repositories (ADR-011), adapters and simulators (ADR-010), the S3 client, the Excel writer and queue producers.
- **Interface:** controllers (one use case each), Zod DTOs, guards (Auth → Tenant → Permission → RateLimit) and job handlers.

These rules are enforced by dependency-cruiser + ESLint in CI.

## 4. Module map
The 24 modules (responsibilities, entities, use cases, events) are defined in [assessment v2 §5](DISCOVERY_AND_ARCHITECTURE_ASSESSMENT_v2.md#5-module-boundaries-24-modules-directive-5). Folder layout:
```
apps/api/src/modules/<module>/
  domain/            entities, value objects, services, events, repository interfaces
  application/       use-cases/*.ts, ports/*.ts, policies/*.ts
  infrastructure/    repositories/*.ts, adapters/*.ts
  interface/         http/*.controller.ts, dto/*.ts, jobs/*.handler.ts
  <module>.module.ts Nest wiring only
apps/api/src/shared/       shared kernel: domain (Money, AuthContext, permissions), application (TransactionRunner, errors, rate limiter, idempotency), infrastructure (Db, security, observability), interface (decorators, problem+json, guards)
```

## 5. Request lifecycle
1. **Request ID and trace ID:** the request ID is taken from `X-Request-Id` or generated, and appears in the request log and the response. The trace ID is always made by the server; it goes to the log, the outbox, the jobs and the audit log (ADR-022 WO-2).
2. **AuthGuard:** verifies the token, then loads (membership | operator assignment ∩ authorization) and permissions **fresh** (Phase 0 behaviour, extended for operators).
3. **RateLimitGuard:** per user, IP and tenant, using Redis.
4. **Controller:** validates the DTO, then calls the use case.
5. **Use case:** runs in `Db.withTenant({tenantId, userId, actorKind})`, i.e. one transaction with the RLS context set. In that transaction: domain logic → repositories → audit append → outbox append → commit.
6. **Errors:** responses use RFC 9457 problem+json with a stable `code` (API_SPECIFICATION.md §3).

## 6. Domain events (catalog excerpt)
| Event | Producer | Consumers |
|---|---|---|
| `livestream.ended` | Livestream | Consolidation job |
| `comment.received` | Comment Ingestion | Parser/AI job |
| `order.created` / `order.changed` / `order.cancelled` | Orders | Export (staleness), Analytics |
| `payment.recorded` / `payment.verified` / `payment.reversed` / `refund.*` | Payments | Financial summary projector, Export (staleness), Notifications |
| `export.version_generated` | Export | Approval (request), Notifications |
| `approval.decided` / `approval.invalidated` | Approval | Shipping (submit queue), Notifications |
| `carrier.item_succeeded` / `carrier.item_failed` | Shipping | Tracking, Notifications |
| `shipment.status_changed` | Tracking | Follow-up, Risk, Analytics |
| `followup.escalation_required` | Follow-up | Notifications |
| `authorization.granted` / `authorization.revoked` | Tenant | AuthZ cache bust, Audit |

Events carry IDs, never PII. Consumers re-read state under RLS.

## 7. Queues (BullMQ)
`events` · `carrier-submit` · `reconciliation` · `excel` · `tracking` · `followup` · `retention`, and without a topic yet `consolidation` · `ai` · `notifications`.
**Routes (ADR-022 WO-3, 11.H.4):** `worker-queues.ts` gives every topic its queue and every queue its number of jobs at once. The worker refuses to start when the table and its handlers differ, or when its jobs do not fit its database connections (DEPLOYMENT_AND_OPERATIONS §4). Every worker listens on every queue with all handlers. A limit per carrier account is not built.
Every queue has a dead-letter queue for inspection. A dead event is replayed from PostgreSQL, not from that queue: `queue:replay` sets the outbox row back to `pending` and writes the audit record in one transaction (module `worker-operations`, ADR-022 WO-5). The worker prints a health line once a minute; alerts on it are not built.

**Schedules** go through the outbox, not through BullMQ (ADR-022 WO-4): a due topic becomes an outbox event, at most one per shop and slot, decided by the unique row in `job_schedules`. The worker schedules `carrier.lookups_due` through a database function that returns a number only; the command `job-schedules` inserts the other four topics from the D2 host. All are off (DEPLOYMENT_AND_OPERATIONS §8.2).

## 8. Cross-cutting
- **Idempotency:**
  - HTTP: the `Idempotency-Key` header is required on every POST that creates money, orders, batches or decisions;
  - jobs: business keys;
  - both are stored in `idempotency_keys` (tenant, key, request hash, response, expiry). The hash covers the route pattern, the path parameters and the body.
- **Time:** stored in UTC and displayed in the tenant timezone. Platform timestamps are kept as `platform_created_at`, separate from `received_at`.
- **Configuration:** validated with Zod at boot. Production refuses simulators and the superuser DB URL. `APP_ENV` names a deployment and must match the label of the database, or nothing starts; only `staging` allows four simulators (ADR-010 point 3a).
- **Feature flags:** per tenant and per environment.

## 9. Technology versions (checked 2026-11-27, ADR-012)
| Component | Version | Note |
|---|---|---|
| Node.js | 24 LTS (target); 26 on dev machine | |
| TypeScript | 5.9 | TS 6 evaluated in Phase 5 |
| NestJS | 12.6.3 | upgraded in Phase 5.1 |
| @nestjs/swagger | 12.1.3 | requires NestJS 12 |
| Next.js / React | 16.4.6 / 19.3.1 (pinned) | |
| PostgreSQL | 16 (CI), 19 beta binaries locally | production target 16 or 17 managed |
| Drizzle ORM | 0.45.4 | 1.0 in RC |
| BullMQ / ioredis | 6.7.6 / 5.11.1 (pinned) | chosen ≥ 2 weeks old after the rolldown incident (PROJECT_STATUS) |
| zod | 4.6.7 | |
| pino / nestjs-pino | 10.4.0 / 5.3.2 | |
| OpenTelemetry SDK | 0.301.2 | |
| Vitest / fast-check / Playwright / Stryker | 5.1.2 / 4.11.0 / 1.65.1 / 10.1.1 | |
| Excel writer | exceljs 4.4.0 **under evaluation** | maintenance risk (ADR-012) |
