# Phase 0 Report — Foundations & Verification

Date: 2026-11-27 · Status: **engineering slice complete, gate not yet passed.** Founder actions are listed at the end.

## What was built
| Area | Delivered |
|---|---|
| Monorepo | npm workspaces: `packages/db` (migrations, migration runner, local Postgres), `apps/api` (NestJS API + outbox worker + platform CLIs). |
| Local environment | `docker-compose.yml` (Postgres 16, Redis, MinIO, Mailpit) **and** a Docker-free path, `npm run db:local` (real PostgreSQL from npm binaries). |
| CI | `.github/workflows/ci.yml`: `npm ci` → `npm audit` → lint → typecheck → tests against a Postgres service container. |
| Tenancy & RLS | 5 SQL migrations. Every tenant table has `tenant_id`, composite FKs, and an RLS policy for the runtime role `lsc_app` (NOSUPERUSER, NOBYPASSRLS, owns nothing). Transaction-local tenant context. Secret columns are not grantable. |
| Identity | scrypt passwords; HS256 access tokens (15 min); rotating refresh tokens with theft (reuse) detection; RFC 6238 TOTP with replay protection; TOTP seeds AES-256-GCM encrypted. |
| RBAC | 22-permission catalog (covers later phases), 8 system roles provisioned per tenant. Permissions are reloaded per request. 2FA is mandatory for any role holding a privileged permission. Only owners can grant the owner role; the last owner can't be removed. |
| Audit | Append-only (no grants plus a trigger that blocks even superuser UPDATE/DELETE/TRUNCATE), hash chain per tenant, gap-free seq under concurrency, `audit_verify_chain()` in SQL, `npm run audit:verify` CLI, `GET /audit-events/verify` API. |
| Outbox | Written in the domain transaction; `SKIP LOCKED` claim with lease, retry with backoff, dead-letter; handlers run inside the event's tenant context. |
| Guardrails | Every route must declare `@Public/@SelfScoped/@TenantCollection/@TenantResource`. An ESLint rule forbids importing `pg` outside `src/db`. |

## Acceptance criteria (roadmap §20, Phase 0)
| Criterion | Result | Evidence |
|---|---|---|
| Clean clone → running in ≤ 15 min on Windows and macOS | **Met on this Windows machine; macOS not verified** | `npm install` ≈ 1 min, `npm run ci` 15 s, migrate + seed + API smoke-tested over HTTP. Docker path untested here (no WSL2). |
| CI runs lint, typecheck, unit and integration tests in ≤ 10 min | **Workflow written; not yet run on GitHub** (no repository exists) | Local equivalent: `npm run ci` = 15 s. |
| Cross-tenant and RLS suites green; an injected bypass is caught | **Met** | `test/cross-tenant.test.ts` (generated from the route table, plus a negative control with a deliberately buggy RLS-bypassing controller and an undeclared route) and `test/rls.test.ts`. 52/52 tests pass. |
| Each integration has a written verification note | **Met (desk research only)** | [INTEGRATION_VERIFICATION.md](INTEGRATION_VERIFICATION.md). No sandbox exercised yet. |
| 2FA enforced for privileged roles; audit chain verifiable by CLI | **Met** | `test/auth.test.ts`; `npm run audit:verify` printed OK for both seed tenants. |
| Legal counsel engaged | **Not done — founder action** | — |
| IaC skeleton | **Deferred** until the hosting jurisdiction is decided (§17.2) | — |

## Deviations from the architecture document (for your approval)
1. **npm workspaces instead of pnpm + Turborepo.** Node 26 no longer bundles corepack, and I avoided global installs. This can be revisited when the repo grows.
2. **Raw SQL via `pg` in Phase 0; Drizzle arrives with the Phase 1 domain tables.** Migrations stay plain SQL either way.
3. **Redis / BullMQ not wired yet.** The outbox relay polls PostgreSQL directly, which is enough for Phase 0. The BullMQ fan-out comes in Phase 1, when the first real jobs (Excel) exist.
4. **WSL2 is not installed on this machine** (my discovery report was wrong about that). Docker Desktop therefore can't run here. I added the Docker-free local Postgres path.
5. The session folder's path exceeds Windows' 260-character limit for executables, so the local Postgres launcher copies the binaries to a short temp path. Moving the project to a short path such as `C:\dev\lsc` removes the need for this.

## Known security gaps (tracked, intentionally not in Phase 0)
- No login or MFA attempt rate limiting or lockout yet (Phase 1, needs Redis).
- The audit chain can't detect deletion of the *latest* events. Periodic external head-hash anchoring is planned for Phase 6.
- The TOTP encryption key is a static environment key. KMS envelope encryption is planned for Phase 6.
- The outbox relay can read all tenants' queues by design. Payloads must stay PII-free (convention, not yet lint-enforced).
- No platform-operator API or break-glass flow yet (Phase 6). Platform operations are admin-connection CLIs only.
- npm blocked install scripts for `embedded-postgres` (symlink hydration, not needed on Windows) and `@swc/core`. Both work without them.

## Founder actions to close the Phase 0 gate
1. Create a git repository (GitHub or other) so CI can run for real.
2. Decide hosting jurisdiction → unblocks IaC.
3. Engage Vietnamese counsel (PDP Law 91/2025 + Decree 356/2025, localisation, e-commerce classification).
4. Open **staging/sandbox** accounts for the first carrier (GHN or GHTK recommended: both publicly documented), Meta Business Verification, and TikTok Shop Partner registration.
5. Answer: shipping fee in COD (default: excluded), first carrier.
