# Task Record — ONE-06 restore drill kit for staging

## Plan
Founder decision D1 (2026-12-18): the R-13 switch stays off until ONE-06 has also run on staging with a realistic
data set. On 2026-12-20 the work was split across agents; this task builds the kit so the drill can run as soon as
staging exists. Nothing in it touches AWS or a persistent database.

## What changed
- `apps/api/src/cli/drill/one06-data.ts`: the generator, the summary and the regression.
  - Writes at the **current** schema, with every trigger, foreign key and check on, as the superuser (a platform tool,
    like the seed). Per tenant: an owner and a staff user (`order_staff`), a simulated GHN account (pickup sealed), a
    livestream; a main version with every order approved and one carrier row per item by a 20-slot pattern
    (SUCCEEDED with shipments, FAILED_FINAL, FAILED_RETRYABLE `HTTP_503` / `ABSENT_AFTER_UNKNOWN` with the R-12
    marker, UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION with the system reconciliation request of O-13,
    REQUESTING, items not sent); a second version in which the finally failed orders succeed (the case of 0041); side
    versions waiting for approval, rejected, partly approved, superseded, stale and generated; loose DRAFT and
    CANCELLED orders; one audit record `drill.data_generated`. MANUAL_SUBMITTING is left out: a File B placeholder
    needs a FILE_B channel, which no version can have while R-13 is off.
  - Frozen rows and the pickup are sealed with the application's own key ring and cipher (`v2`, data keys).
  - Refuses (exit 3) before writing: `deployment_environment` labelled `production` or empty; a tenant it did not
    make (slug not starting with `one06-drill-`); generated tenants already there (a second run); volumes out of range
    (1–50 tenants, 20–200 000 orders per tenant). An advisory lock stops two runs at once.
  - The summary: row fingerprints of twelve tables, counts by status, counts of schema objects (tables, indexes,
    invalid indexes, constraints, unvalidated ones, triggers, disabled ones, policies, RLS tables, functions) and one
    sha256 digest, to compare the source and the restored copy.
  - The regression (R0–R8): row-level security per tenant as `lsc_app`, a frozen row opens with the restored data key,
    an already shipped item answers `alreadyDone` with an unchanged row, audit chains verify, the 0041 index refuses a
    second live row (rolled back), no invalid index, unvalidated constraint or disabled trigger.
- `apps/api/src/cli/drill/app-bindings.ts`, `apps/api/src/cli/one06-drill.ts`: the CLI (`generate`, `summary`,
  `regression`, `--database` to reach the copy with the task's own secrets). Prints JSON lines, never a connection
  string, password or key.
- `packages/db/src/database-override.ts`, `packages/db/src/cli/on-database.ts`: run `migrate-status`, `preflight-0041`
  or `preflight-o08` (only those) against another database of the same server.
- `docs/STAGING_RUNBOOK.md` §8: the founder's steps (fill, summary, `pg_dump` / `pg_restore` on the host through
  Session Manager, checks on the copy through the `oneoff` task, cleanup, report template). The point-in-time section
  and `infra/staging/data.tf` no longer call this drill the first use of the PITR procedure (it is not).
- `docs/TEST_STRATEGY.md`: row ONE-06-KIT (DRL-01..06). ONE-06 stays "✅ with limits (local)".
- `Dockerfile`: the two new commands listed in the header comment.
- Not edited: ADRs, migrations, `HANDOFF.md`, `PROJECT_STATUS.md` (no gate changes).

- Follow-up (parent session's request): runbook §8.4b times the two work lists of PR #117 (`GET /order-holds`,
  `GET /carrier-results/awaiting-reconciliation`) at drill volume with `infra/staging/one06-list-timing.sql`, their
  queries copied from #117 at `aaaacaa` and run as `lsc_app` in one tenant, read-only. Neither list has a supporting
  index; the result decides whether an index migration is needed. The generator now also writes an OPEN order hold
  (with its OPENED event) on one main-version order in a hundred whose row is FAILED_RETRYABLE, after the carrier rows
  (HD-3), so the hold list has rows to time.

## Tests
- `apps/api/test/one06-drill-kit.test.ts` (DRL-01..09) and `packages/db/src/database-override.test.ts` (3 tests).
- Results: see "Local CI" below.

## Local CI
- The worktree has no disposable PostgreSQL tree, so the DB-backed tests (`one06-drill-kit.test.ts`) did **not** run
  locally; they run on GitHub CI only.
- Ran locally: `npm run lint` exit 0; `npm run arch` no violations; API and web typecheck clean; `@lsc/db` tests 286
  passed (including `database-override.test.ts`, 3); API no-database configuration 215 passed.

## Reviews
- Sonnet, read-only: no HIGH finding; no trigger or constraint at the current schema refuses the generator's SQL, and
  the expected counts match. Fixed: an allow-list of environment labels (`staging`, `development`, `test`); runbook
  prerequisites (label `staging`, jobs host off and no traffic during 8.1–8.3, the `aws ecs wait` timeout, the way
  back after a half-finished run); orders per tenant capped at 50 000 (1 GB task); `migrate-status` exit code wording;
  unexpected errors print only a PostgreSQL message or the configuration message; the copy is created from
  `template0`; the audit scope is stated in the header.
- Cross-review with the sibling session (lists of open holds and reconciliation, branch `claude/jolly-bouman-293252`),
  both ways, read-only:
  - Their review of this branch, no blocker. Fixed: `regression` now needs `--database` and refuses the task's own
    database (DRL-07), and refuses a copy whose label is not allowed (DRL-08); R3 also compares the tenant's audit and
    outbox counts, since a refusal path would write one; `onDatabase` moved to the tested module (DRL-07). No clash
    with their branch (TEST_STRATEGY rows in different sections; no migration on either side).
  - My review of theirs: no clash; their carrier list will show the drill's UNKNOWN and MANUAL_RECONCILIATION rows on
    staging, the hold list stays empty.

## Limits
- Not run on staging; staging does not exist yet (AWS account verification pending).
- At the current schema every row is newer than 0048, so `db:preflight-o08` O1 is 0 here; the legacy case (rows from
  before 0048) is covered by the local drill `restore-drill-one06.test.ts`.
- Carrier rows are inserted in their final status (not through REQUESTING and a carrier call), like the local drill.
- Shipments stay in CREATED; payments, messages and customers' addresses are not generated.
