# Task Record — the first shop and its owner on staging (`bootstrap-tenant`)

## Plan
`docs/STAGING_RUNBOOK.md` step 6 ended with "There is no user yet". Staging on AWS waits for account verification;
once it is verified, the coordinating session runs the runbook under the founder's standing grant, so this step must
run without prompts and never expose a secret. Nothing in this task touches AWS or a persistent database.

## What changed
- `apps/api/src/cli/bootstrap/bootstrap-tenant-core.ts`: the arguments (zod) and the work.
  - One transaction as the superuser, behind an advisory lock: refuse (`BootstrapRefused`, exit 3) when
    `deployment_environment` holds no single row or a label other than `staging`, `development`, `test` (an allow-list
    as the drill's, so `production` and any new label are refused: `ENVIRONMENT`), the slug exists (`SLUG_TAKEN`), or
    the e-mail is already a user, case ignored (`EMAIL_TAKEN`); then `createUser` and `provisionTenant` from
    `modules/tenancy/infrastructure/provisioning.ts`, the platform's own path, whose SQL function copies the system roles
    and their permissions, makes the owner `shop_owner` and writes `tenant.provisioned` and the Z-2 role record; plus one
    `tenant.bootstrapped` audit record (`via`, `principal: system:provisioning`, `ownerUserId`; no e-mail).
  - After the commit, the first data key through the application's `KeyRing.ensure`, which commits it in its own
    transaction (ADR-014), as the ONE-06 drill does.
- `apps/api/src/cli/bootstrap-tenant.ts` → `dist/cli/bootstrap-tenant.js`: `--slug`, `--name`, `--owner-email`,
  `--owner-name`. Output is one JSON line: `{"tenantId","slug"}` on success, else the usage, refusal or error line.
  Exit codes 0 done, 1 error, 2 usage, 3 refused. An unknown argument, the e-mail and the password are never printed;
  an unexpected error prints only a PostgreSQL message or the configuration message. The password leaves
  `process.env` before the application starts.
- `infra/staging`: a secret `lsc-staging/bootstrap-owner` (key `OWNER_PASSWORD`), a `bootstrap` task definition (the API
  image, the one-off execution role, the app secrets, `DATABASE_ADMIN_URL` but not `APP_DB_PASSWORD`, and the password
  as `BOOTSTRAP_OWNER_PASSWORD`), one more `GetSecretValue` statement on that secret only for the one-off execution role,
  and the outputs `bootstrap_task_definition` and `secret_bootstrap_owner_arn`. `tofu fmt` is not installed here; the
  layout follows the existing blocks and the CI step `tofu fmt -check` decides.
- `docs/STAGING_RUNBOOK.md` §6.1: generate the password in CloudShell straight into the secret, run the task, read
  the result, hand the password to the owner, first login with TOTP enrolment. "What is not covered yet" updated.
- `Dockerfile`: the new command in the header list. `docs/TEST_STRATEGY.md`: row STG-BOOT (BST-01..06).
- Not edited: migrations, ADRs, `HANDOFF.md`, `PROJECT_STATUS.md` (no gate changes), `.env.example` (the agent guard
  refuses `.env*` files; `BOOTSTRAP_OWNER_PASSWORD` is a variable of this one-off task only, not an application setting).

## Decision: how the owner's password gets in
The AWS SDK is not a dependency of the API (production dependencies: NestJS, pg, pino, OpenTelemetry, BullMQ, zod,
…). Writing the password into Secrets Manager from the task would need `@aws-sdk/client-secrets-manager` and its
transitive packages in the production image, plus a task-role permission `secretsmanager:PutSecretValue` for an
application whose task role has none today. Instead:
- the runbook generates the password in CloudShell (`openssl rand`) and puts it into its own secret;
- ECS injects it into the `bootstrap` task only (`secrets`, read by the execution role at start), as
  `BOOTSTRAP_OWNER_PASSWORD`;
- the founder reads it back from the secret to hand it to the owner.

The password never passes through an argument, the RunTask overrides, CloudTrail, the log, or the agent's chat. The
task role stays without any AWS permission. A dedicated task definition, rather than one more secret in `oneoff`,
keeps the password away from the other one-off tasks and lets them start while the secret is still empty (ECS refuses
to start a task whose secret has no value).

## Two-step verification
`shop_owner` holds privileged permissions, so `auth_find_membership` reports `requires_2fa` and the first login answers
`mfa_enrollment_required`. The login page already handles it: it shows the TOTP secret and an `otpauth://` link, the
owner adds it to an authenticator app and enters a code; from then on each login asks for a code (runbook §6.1).

## Interaction with the ONE-06 drill
The drill's generator (§8) refuses a database that holds a tenant it did not make, and a tenant cannot be removed. So
once the first shop exists, §8 can only run on a re-created database. The runbook says to run §8 first if it is still
to be run. Whether staging gets the drill or the first shop first is the coordinating session's call.

## Tests
- `apps/api/test/bootstrap-tenant.test.ts` (BST-01..05) on the disposable PostgreSQL, with the application's key ring
  and HTTP login (harness). BST-05 changes the label inside a transaction that is rolled back, so the shared test
  database never leaves `development`.
- `apps/api/test/bootstrap-tenant-args.test.ts` (BST-06), added to `vitest.nodb.config.ts`: it imports only the parser
  module, which opens no connection.

## Local CI
- The worktree has no disposable PostgreSQL tree, so `bootstrap-tenant.test.ts` did **not** run locally; it runs on
  GitHub CI only.
- Ran locally: `npm run lint` exit 0; `npm run arch` no violations (285 modules); `npm run typecheck` exit 0; API
  no-database configuration 14 files, 221 tests passed (BST-06: 6 of them).
- Not run: `tofu fmt` / `validate` (not installed here; CI runs them); the CLI itself on AWS.

## Reviews
- Sonnet, read-only: no HIGH finding. Fixed:
  - BST-03/04 compared global counts of `tenants`, `users` and `audit_logs`, which other test files change at the same
    time on the shared database: now counted on the test's own slug and e-mail.
  - Runbook: a second run of the password step replaces the secret with a password that matches nobody; the runbook
    now says to run it once, and how to read the previous version (`AWSPREVIOUS`). Exit code 1 after the commit
    (for example the data key): the shop exists, a re-run is refused, the application makes the key at first use.
  - The `bootstrap` task has 512 CPU / 1024 MB like `oneoff`: it starts the same full application context.
  - The flag lookup uses `Object.hasOwn` (`constructor`, `__proto__` no longer pass); the label check is an
    allow-list.
  - Kept as is: a value starting with `--` is taken as a value (the missing-flag check then refuses).
- CI (PR #122, run #547): Gitleaks `generic-api-key` on the literal fixture password of `bootstrap-tenant-args.test.ts`
  line 8 in commit 62e12c3. The test now makes its passwords and the connection string at run time; `.gitleaksignore`
  holds the fingerprint of that one finding only (the commit stays, force-push is not allowed); `.gitleaks.toml` is
  unchanged.
