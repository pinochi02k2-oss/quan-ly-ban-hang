# Deployment and Operations

Version 1.0 · 2026-11-27 · **No production deployment without explicit founder authorization (directive §19 Phase 10, §20).** The hosting jurisdiction is still **undecided** and pending legal review (SECURITY_AND_PRIVACY §4).

## 1. Environments
| Env | Purpose | Data | Integrations |
|---|---|---|---|
| local | Development | Seeded fake data | Simulators only |
| ci | Automated tests | Ephemeral DB per run | Simulators + recorded contracts |
| staging | Pre-production, UAT, pilot rehearsal | Anonymised or synthetic | Provider **sandboxes** only |
| production | Live tenants | Real | Only integrations at `PRODUCTION_VERIFIED`; simulators refused |

## 2. Topology (cloud-portable)
```
CDN/WAF ─► web (Next.js, ≥2 instances) ─► api (NestJS, ≥2, autoscale) ─┬─► PostgreSQL (managed, HA, PITR, encrypted)
                                                                       ├─► Redis (managed, persistence on)
                                         worker (≥2, autoscale on queue depth) ┘─► Object storage (versioned, encrypted)
Secrets: secret manager + KMS · Observability: OTel collector → logs/metrics/traces backend · Alerts → on-call
```
- **Hosting options:** Vietnamese cloud (Viettel IDC / VNG / FPT / CMC) or AWS/GCP Singapore. The choice follows legal advice on localisation and cross-border transfer.
- **Infrastructure as code:** OpenTofu/Terraform modules per environment (to be written once hosting is decided).
- **Containers:** distroless Node images, non-root, read-only filesystem, SBOM and image scan in CI.

## 3. CI/CD (GitHub Actions)
1. **PR:** lint → typecheck → tests (unit, property, integration, security) → build images → scan → OpenAPI drift check.
2. **Merge to `main`:** deploy to staging automatically → migrations (expand phase) → smoke tests → E2E.
3. **Production:** manual approval in a GitHub Environment by an authorized person → blue-green/rolling deploy → post-deploy smoke → contract migrations later.
4. **Rollback:** redeploy the previous image. Migrations are backward-compatible (expand/contract), so the database rollback is "do nothing".

Current state: `.github/workflows/ci.yml` exists but has **never run**, because there is no remote repository.

## 4. Observability
- **Logs:** pino JSON with `requestId`, `tenantId`, `actorId`, `module`, `useCase`. PII is redacted. Retention 30 days hot, 1 year cold.
- **Metrics:**
  - request rate/latency/errors per route;
  - queue depth, age and DLQ size;
  - comment ingestion lag;
  - export generation time;
  - approval-to-submission time;
  - carrier error rate per carrier;
  - COD mismatch count (must be 0);
  - cross-tenant guard denials.
- **Traces:** OpenTelemetry across HTTP → use case → DB → queue → adapter.
- **Alerts (examples):**
  - DLQ > 0 for 10 min;
  - carrier error rate > 10 %;
  - COD mismatch > 0 (Sev-1);
  - audit chain verify failure (Sev-1);
  - webhook signature failures spike;
  - backup failure.

## 5. Backup and recovery
- PITR ≥ 14 days; daily snapshots kept 35 days; object storage versioning + 30-day deletion protection.
- Targets: **RPO ≤ 5 min, RTO ≤ 4 h** (pilot).
- **Quarterly restore drill** (BKP-01): restore to an isolated environment → run migrations check → run `audit:verify` for all tenants → sample financial summaries recomputed and compared to the stored ones. The drill is recorded in PROJECT_STATUS.md.
- Redis is rebuildable from the outbox (ADR-008), so it needs no backup beyond persistence.
- **Drill procedure (automated as BKP-01 in CI since 10.4):**
  1. `pg_dump -Fc -f drill.dump <db>` (or the provider's snapshot / PITR target);
  2. `createdb <db>_restored` and `pg_restore --exit-on-error -d <db>_restored drill.dump` on an isolated server, with the same roles (`lsc_app`);
  3. check the migrations, the row counts of every table, `audit_verify_chain` for every tenant, RLS (the app role sees nothing without a tenant);
  4. start the API on the restored copy with the **same encryption keys** and recompute a sample of order summaries. Without the keys the restored PII is unreadable: the keys are backed up separately (KMS, 10.6);
  5. record the times and the result in PROJECT_STATUS.md.
- **Not provable before hosting:** PITR and WAL archiving (RPO ≤ 5 min), cross-region copies, and the real RTO with production data volume.

## 6. Operations procedures
| Procedure | Summary |
|---|---|
| Tenant provisioning | Platform CLI/API (audited) creates tenant + owner + default policies |
| Managed-operations onboarding | Owner grants an authorization in-app → ops admin creates assignments → verified by OPS checks |
| Credential rotation | Per integration; KMS key rotation yearly; JWT secret rotation with a dual-key window |
| DLQ handling | Inspect → fix the cause → audited replay |
| Carrier outage | Circuit open → submissions pause → shop notified → File B fallback offered |
| Data-subject request | Via `/privacy/dsr-requests` within the legal deadline |
| Release | Weekly train; hotfix path with the same gates |

## 7. Failure modes and recovery (tested, Phase 10.3)
| Failure | Behaviour | Test |
|---|---|---|
| Worker or DB connection lost mid-transaction | The transaction rolls back; the outbox redelivers; effects are all-or-nothing and idempotent | FAIL-01 |
| DB restart / failover (idle connections dropped) | The process survives; broken connections are discarded; the next requests succeed | FAIL-02 |
| Redis unreachable | Rate limits fall back to per-instance memory; queued jobs are rebuilt from the outbox when Redis returns | FAIL-03, QUE-05 |
| Relay crash between publish and mark | One job, handled once | QUE-01 |
| Poison event | Dead-lettered after max attempts; audited manual replay | QUE-02 |
| Carrier timeout / 5xx / lost answer | Looked up, never resent; retried within limits; retry-failed resubmits only failed items | SHP-01..04, APR-05/06 |
| Client retries a request | Idempotency-Key replays the first answer | idempotency tests |
| Concurrent webhooks on one livestream | Serialized by the livestream lock (taken before the insert) | WHK-02 |

## 8. Incident runbooks (to be expanded in Phase 10)
1. **Suspected cross-tenant leak (Sev-1):** freeze the affected endpoints (feature flag) → preserve logs → identify scope via the audit → notify tenants and authorities as required by law → fix + regression test → post-mortem.
2. **COD mismatch with a carrier:** halt submissions for that carrier → reconcile the affected shipments → correct with the carrier → root cause.
3. **Audit chain verify failure** (`audit:verify` exit 2, including `anchor mismatch` / `anchored event missing`): treat as tampering → isolate DB access → compare against backups and the anchors (ADR-015) → forensic review.
4. **Audit anchoring** (10.7): schedule `audit.anchor` per shop (hourly proposed) or `npm run audit:anchor` from cron. Until a real write-once store is chosen with the hosting, production runs with `AUDIT_ANCHOR_STORE=disabled` (the default there).

## 8. Local development (current)
See README.md: `npm run db:local` (Docker-free PostgreSQL) or `docker compose up -d`; `npm run db:migrate`, `db:seed`, `dev`, `worker`, `ci`. Known local constraint: the session folder path is longer than Windows' 260-character limit, so `packages/db/src/embedded.ts` copies the PostgreSQL binaries to a short temp path. Moving the repository to a short path removes this.
