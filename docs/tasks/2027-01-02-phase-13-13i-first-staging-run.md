# Task Record: what the first run of staging showed (13.I)

Date: 2027-01-02. Branch: `phase-13/staging-first-shop`, on top of `main` (`e915256`). No migration, no new route, no new permission. Nothing was put on staging, and no schedule is switched on.

Decision: the founder approved Phase 13 on 2027-01-01, with Q12 (staging may use the simulators until there is a sandbox). Plan: [STEP_13I_PLAN](../phase-13/STEP_13I_PLAN.md).

## Why
The first run of staging ([Task Record](2027-01-01-staging-first-run.md)) showed two things that a real test of a shop needs first. Nobody could send a parcel there, because no simulator was bound. And the login limit counted the whole site as one person, so a stranger could lock everybody out.

## What changed
1. **Staging has a simulated carrier, comments, messages and AI.** It takes the setting `APP_ENV=staging` and the label `staging` of the database. If they differ, the API, the worker and every command that starts the application refuse to start. Three commands that only work on the database do not ask (`audit-verify`, `job-schedules`, the seed); they send nothing anywhere. A simulated key service and a simulated anchor store stay refused.
2. **One class decides what may be simulated** (`SimulatorRule`). Before, five modules asked `NODE_ENV`, each for itself.
3. **`APP_ENV=production`** allows nothing more. It refuses to start on a database that nobody has labelled `production`.
4. **The limits by address count visitors:** logins and MFA codes (and refreshes, which the web does not use yet). The web names the visitor, and the API believes it only with a secret that both have. Without the secret everything counts as before; a limit never goes away.
5. **`X-Forwarded-For` is no longer in the log of the API.**
6. **The limiter in memory forgets counters whose window is over.** Before, it kept them until the process ended. The simulated message channel keeps its last 100 texts.

Without the new settings nothing changes except points 5 and 6.

## Own choices (technical)
- **Two headers of our own and not `trust proxy`:** behind the proxy of ECS every caller of the API has the same address, so Express could not tell the web from anybody else.
- **The address of an approval stays that of the connection.** To store the one of the person would put personal data into a record that nobody can change. That is a question for the founder (plan §7, question 3).
- **The jobs host does not get `WEB_API_SECRET`,** although it reads the whole secret of the application.

## Files changed
- **API, new:** `shared/infrastructure/simulator-rule.ts`, `shared/interface/visitor-address.ts`, `shared/domain/network-address.ts`.
- **API, changed:** `config.ts`, `app.module.ts`, `adapter-registry.ts`, `rate-limiters.ts`, `logging.ts`, `rate-limit.guard.ts`, `auth.controller.ts`; the modules `ai`, `audit`, `integrations`, `messaging` and `shipping`, with what binds their adapters.
- **Web:** `lib/visitor.ts` (new), `lib/bff.ts`, `lib/session.ts`.
- **Infrastructure:** `infra/staging/ecs.tf`, `jobs_host.tf`, `registry_secrets.tf`.
- **Tests, new:** `simulator-rule-unit`, `staging-simulators`, `visitor-limits-unit`, `support/simulator-rule.ts`; `visitor` in the web. **Changed:** `rate-limit`, `anchors`, `integrations`, `shipping-accounts`, `simulation`, `support/harness.ts`.
- **Docs:** the plan, ADR-010 (point 3a), ADR-016 (one sentence of G-2), `STAGING_RUNBOOK.md`, `DEPLOYMENT_AND_OPERATIONS.md` (§1, §3 point 17, §8.1), `SECURITY_AND_PRIVACY.md` (§3.1), `INTEGRATION_SPECIFICATION.md`, `SYSTEM_ARCHITECTURE.md`, `API_SPECIFICATION.md`, `TEST_STRATEGY.md`, this record.

## Tests actually executed
- **Tests first** (commit `f8f8afa`): without the change the no-database tests and four tests of the web failed. On CI that commit stopped at the type check, because the settings and classes did not exist. **So the tests that need a database (SIM-06, SIM-07, RATE-05 with a login) were not seen failing.**
- **In the worktree, 2027-01-02:** API without a database 32 files / 759 passed; web 24 files / 233 passed; types, lint, architecture check and OpenAPI check without a finding. With as many workers as the machine allows, IDEM-10, a test that this step does not touch, ran into its limit of five seconds; with four workers it passes.
- **With a database, on CI** (run 715, commit `546e1da`): API 163 files, 2,524 passed, 1 failed; database package 286 passed; web 233 passed. The one that failed is DOC-01: the two lines of the founder are missing. The corrections after the review changed tests and documents only.
- **Not run yet, because DOC-01 stops CI before them:** the jobs for the end-to-end tests, the images, the load and the mutation tests.
- **Not run:** anything on staging, and `tofu` (it is not on this machine), so the three files of `infra/staging` were only read.

## Review
One read-only review by a second agent (Sonnet) of the whole change. It found no way to bind a simulator in production or with another label, and none for a visitor to choose the address. Every point was checked in the code. Worked in: the runbook described an output of the bootstrap task that does not exist; "every command" was too wide (above); the check of the proxies read a number that is too small as one that is too large; the test of the worker did not show that the label was the cause. The corrections were not reviewed again.

## Limits
- **`audit-verify` still decides by `NODE_ENV`** whether it reads the simulated anchor store when nothing is set. It only reads, and it was so before.
- **Whether the visitor is the second entry from the end** is documented by AWS, not yet seen on staging. The runbook (step 6) has the check, and it has to be done after the release.
- **Somebody with many addresses gets as many limits.** Then only the limit for each account protects. A limit in front of the web belongs to the plan for production.
- **The simulated platform cannot send its comments to staging,** because nobody outside reaches the webhook route. They are typed in.

## Before the release on staging
1. The founder puts the lines for the new settings into the example environment file (plan §7). Until then DOC-01 fails on CI.
2. `WEB_API_SECRET` goes into the secret of the application before the apply (runbook step 4).
3. After the release: the check of the limits (runbook step 6).
