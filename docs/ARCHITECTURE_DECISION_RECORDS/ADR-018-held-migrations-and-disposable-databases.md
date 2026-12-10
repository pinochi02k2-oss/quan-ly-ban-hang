# ADR-018 — Held migrations, application role provisioning and disposable test databases

**Status:** Accepted by the founder on 2026-12-04 (the Decision part, as built in Phase 1, steps S1 to S10) · proposed 2026-12-01. **What the acceptance covers:** the Decision part and the "Differences from the text" below. **What it does not cover:** the "Proposals, not decided by the founder" and the open questions that are still open (O1, O5, O6, O7); they stay undecided. It does not approve Phase 11, the human review of `0040`, the application of `0040` to any persistent database, or a deployment. The paragraph below is the state of 2026-12-01 and the update of 2026-12-04. Design record of the Phase 10 design freeze review. The Docker probe of D9.1 is implemented and committed. **Update of 2026-12-04 (step S10):** steps S1 to S8 of Phase 1 are implemented and committed locally on `phase-10/readiness` (the held-migration registry and planner; the Windows and Docker providers of a disposable PostgreSQL 16.16; `migrate()` in one transaction with the planner, an advisory lock and the role policy, which **refuses while `0040` is pending**; `db:provision-role`; `db:verify-migrations` on the disposable provider; the test setup on the providers; the end-to-end script and its guard; the CI workflow without a database service). Step S9 ran on the side branch `phase-10/adr-018-ci` only: CI runs #129 and #130 passed there. `NO PUSH` still holds for every other branch. The founder accepted Phase 1 as work done the same day and then accepted this record on the terms stated in the Status line above; this record does not approve Phase 11, the human review of `0040`, or the application of `0040` to any persistent database. The differences between the text below and what was built are listed under "Differences from the text" before Verification; the text of D1 to D9 was not rewritten.

**Founder decision on `0040` (2026-12-10).** The founder decided by replying "Theo đề xuất" to the agent's options Q1 to Q3; recorded by the agent under ADR-021 row 7 with the founder's separate permission to edit this record ("Cho phép sửa", 2026-12-10). It does not change the status of this record.
- **Q1 (a):** for disposable and development databases, the AI review of `0040` (a fresh agent of the same model, PASS WITH CONDITIONS) and the automated evidence are sufficient. An independent human review of `0040` remains **required before any database with real data and before any production use**; it stays deferred and is not waived.
- **Q2 (i):** `0040` is to be removed from the held-migration registry (`HELD_MIGRATIONS` in `packages/db/src/held.ts`), so that tests and CI run at schema 0040 and the runtime shadowing tests can return. The registry, the planner and the rest of D1 stay as the mechanism for any future held migration. Applying `0040` to any persistent database still needs the founder's separate approval (ADR-021 G-SCHEMA and G-DATA, with a backup).
- **Q3 (a):** `lsc_dev` stays at schema 0039 for now (its PostgreSQL 19 and the role policy, finding G5, are unchecked); Phase 11 development uses disposable databases.
- H1 (HIGH, the application's own unqualified queries) is not addressed by `0040` and stays open.
- **Implementation:** task `release-0040` (plan approved by the founder with "Duyệt kế hoạch" and the scope split "theo đề xuất của em đi", 2026-12-10; Task Record `docs/tasks/2026-12-10-release-0040.md`) empties the registry; it takes effect when its pull request is merged. Its differences from this record are listed under "Differences from the text". Before that merge:
- **Not yet implemented.** Until a separate, founder-approved code change removes the registry entry, `0040` stays held and the text below that describes the hold still describes the running code. Once that change is merged, this decision supersedes, for disposable and development databases: the Context bullet on `0040`, the sentence of D1.3 "Tests and development therefore run at schema 0039", D7's replacement of the runtime shadowing tests (they may return), and the difference "No application of `0040` anywhere (S7 point 1, option A)", including the deferral of D8.2 and D9.4; other text that the implementation makes stale (for example D6 on `db:verify-migrations`, the D9.5 gate wording, the Consequences and Verification lines on schema 0039) is to be listed in that task. Running CI or tests at schema 0040 also needs a founder decision on ADR-021 G-SCHEMA: the standing authorization XR-1 covers the migrations before `0040` only.

## How to read this record
| Part | Meaning |
|---|---|
| Decision | Design inputs the founder fixed in the P2 design directives and in the reviews of the open questions and of the Phase 1 plan, and after its first step, on 2026-12-01. They are recorded here; the ADR as a whole is still Proposed |
| Proposals | Engineering proposals the founder has **not** decided |
| Open questions | Matters that need a further founder decision |
| Consequences | Effects, findings G1–G7, technical limits and remaining risks |
| Verification | What was read, what is **not verified**, and what must be tested later |

## Context
- `migrate()` applies every pending migration. Each file has its own transaction, there is no lock, and role handling runs before any check.
- Migration `0040_function_relation_qualification.sql` (SHA-256 `018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98`) is **held**: not approved for any persistent database. It is the last of 40 files. Independent human review is deferred, neither completed nor waived. H1 remains HIGH / Open. *(Founder decision of 2026-12-10, above: to be released for disposable and development databases; persistent databases stay gated.)*
- `db:migrate:status` reports pending files; it does not stop an unwanted apply.
- Tests can use an external server through `TEST_DATABASE_ADMIN_URL`. CI uses `postgres:16-alpine` service containers; the local embedded default is PostgreSQL 19.0.
- The runner creates `lsc_app` without `NOINHERIT`.

## Decision

### D1. Migration guard
1. A held-migration registry is enforced inside `migrate()`.
2. By default, a pending held migration makes the run fail closed **before any write**.
3. A held migration is never skipped, and every later migration is blocked while it is held. Tests and development therefore run at schema 0039, except the end-to-end run of D8.2, which applies `0040` to its own disposable database. A database that records a migration which is still held is rejected, whether or not anything is pending. The only exception is the authorized disposable run of D8.2 (2026-12-01).
4. `--stop-before-held` applies only the files before the held one. It is chosen explicitly and is never a fallback. The harness may pass it in code, only for a disposable database that the harness created. It must print:
   > Only migrations before the held migration were applied. The held migration was neither applied nor approved. This does not certify that the database is safe to run the application.
5. Approval is never derived from `.env`, an environment variable, `CI`, `NODE_ENV` or an interactive prompt. Raw SQL or a test harness must not be used to make an exception for the real `0040`.
6. The runner hashes the exact bytes it executes, read once. It rejects a BOM, invalid UTF-8, duplicate sequence numbers, unknown or missing files, history anomalies and hash mismatches. Sequence numbers start at 0001 and have no gap (2026-12-01).
7. A target fingerprint (host, port, system identifier, database OID, database name) identifies the target, so that targets can be recognized and compared in the runner and end-to-end logs (2026-12-01), and so that a stale authorization can be detected. In Phase 1 it is only printed in the logs and a person compares it; no code checks it, and `--apply-held` takes only the name and the SHA-256 of D8.2 (2026-12-01). Detecting a stale authorization is not authorizing: the fingerprint authorizes nothing, does not prove that a database is disposable, and is not authentication or evidence of founder approval.
8. The guard is **not** a security boundary against a person who uses `psql`, a restore or edited code.

### D2. Transaction and connection semantics
1. One transaction per run, in this intended order: `BEGIN` → `SET LOCAL search_path` → `pg_try_advisory_xact_lock` → reject a standby → read-only checks → read and hash the files once → plan → writes if the plan is valid → lock check → `COMMIT`.
2. The advisory lock only coordinates runners that use the same mechanism. Losing the connection or the lock stops the run.
3. Only direct PostgreSQL connections are supported. No pooler or proxy; no claim that a backend PID check detects every pooler.
4. A connection lost before `COMMIT` is sent means not committed. A connection lost after `COMMIT` is sent and before the reply is `OUTCOME_UNKNOWN`: no retry; the operator checks with `db:migrate:status`.

### D3. Application role
1. Provisioning moves to `db:provision-role`. `migrate()` only checks the policy; it does not create, alter or repair roles. Provisioning is serialized across databases through the maintenance database `postgres`.
2. `lsc_app` is `NOINHERIT` and a member of no role. No role at all may be a member of `lsc_app`, except as D3.4 allows (2026-12-01; this widens the earlier wording, no **runtime** role). Both directions are checked. A check on `pg_auth_members` does not constrain a superuser, which needs no membership to act as another role.
3. An existing role with `INHERIT` or an unexpected membership is rejected. Attributes are changed only with an explicit `--repair-attributes`. Memberships are never removed automatically, and other roles are not altered.
4. The only membership exception is the grant PostgreSQL 16 makes to the provisioner when it creates the role: `ADMIN TRUE`, `SET FALSE`, `INHERIT FALSE`, for the right provisioner, with an audit record. If its origin cannot be shown, provisioning is refused. This grant carries strong administrative power and belongs in the threat model.
5. `COMMENT ON ROLE` is lookup metadata only. It is not audit evidence.
6. With a superuser provisioner there is no automatic grant: zero membership rows are expected, there is no exception and no audit record is needed (2026-12-01).
7. Every database target is treated as persistent unless the harness proves that it just created it (2026-12-01). "Harness" means the provider of D5 that creates disposable servers, including when `scripts/e2e-disposable.ts` or `db:verify-migrations` calls it (2026-12-01).

### D4. Audit protocol for the membership exception
**Not implemented and not tested.** Phase 1 only **rejects** the exception membership. The full protocol and reconciliation, including accepting the exception, belong to Phase 2 together with a real immutable store (2026-12-01). The ten points below are unchanged.
1. Write an intent record to the audit store before the transaction.
2. In one transaction, create the role, read the membership and check `ADMIN TRUE`, `SET FALSE`, `INHERIT FALSE`.
3. Write a pre-commit record to the audit store; if that write fails, roll back.
4. `COMMIT`.
5. Write a committed record.
6. A connection lost around `COMMIT` gives `OUTCOME_UNKNOWN`; no retry.
7. Provisioning and `migrate()` accept the membership only if the audit store is reachable, holds a matching record, and the current catalog matches completely.
8. A missing or wrong record fails closed.
9. Until a real immutable audit store exists, a persistent database that has the exception membership is rejected.
10. No additional role, privilege or `SECURITY DEFINER` function.

### D5. PostgreSQL for tests, and the disposable harness
1. Tests use PostgreSQL 16 only. No fallback to 19, no beta packages, no PGDG apt packages, no system-wide installation. The PostgreSQL 19 server of `lsc_dev` is not touched.
2. Windows: the official EDB PostgreSQL 16.16 x64 zip, SHA-256 verified against an official source, extracted under `.local/pg16/`. For local API and database tests at schema 0039 only. The existing npm beta package there must not be used. This decision does not yet permit the download.
3. Linux CI: Docker only, with the image pinned by digest.
4. The harness creates and destroys the server itself; a server counts as disposable only when the same process created it and destroys it. `TEST_DATABASE_ADMIN_URL` is refused before any connection. With the Docker provider, the harness accepts only a container it created in that run. If a validation fails, or Docker or the image digest is not available to that provider, there is no fallback to an external server or service container.
5. **Docker provider only** (the Windows server of D5.2 is not a container): before use, the harness checks the container id returned by its own create command, a per-run label nonce, the system identifier, `PGDATA`, `data_directory` and the tmpfs mount, with no unintended volume or bind mount.
6. `db:verify-migrations` uses a disposable PostgreSQL 16.16, stops before `0040`, never uses 19 or a persistent database, and logs the server version and the last applied migration. It verifies schema 0039, not `0040`.
7. Directions fixed on 2026-12-01; implementation details still pass review:
   - the Docker provider uses the probed image `postgres:16.16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d`;
   - the harness refuses environment variables and Docker contexts outside its policy: `PG*`, `DOCKER_HOST`, `DOCKER_CONTEXT` and a non-default context;
   - the Windows provider checks a hash manifest of the executables and `server_version_num = 160016`.
8. Before the PostgreSQL zip is downloaded, its exact file name, official source, size and expected SHA-256 are reported and the founder approves the download separately (2026-12-01). The zip is the first artifact step of Phase 1.

### D6. CLI test exception and environment allowlist
1. `DATABASE_ADMIN_URL` may be passed only to individually listed CLI tests.
2. The URL is built by the harness, never taken from the user's environment. A helper verifies the server identity before it spawns.
3. The child receives an allowlisted environment, and the variable only when the case needs it. `DATABASE_URL`, `TEST_DATABASE_ADMIN_URL`, `TEST_*`, `PG*` and `NODE_OPTIONS` are not passed. The exception does not extend to any other process.
4. CLI tests spawn through the helper `test/support/cli.ts` (2026-12-01). The listed tests of D6.1 are `migrate-status.test.ts`, `migrate-cli.test.ts` (new) and `provision-role-cli.test.ts` (new) (2026-12-01).

### D7. Shadowing evidence at source level
1. `temp-shadowing.test.ts` becomes a source-level test of `0040` and pins its SHA-256.
2. Exactly ten functions have `SET search_path`, with relations qualified as required:
   - eight rewritten: `forbid_simulated_in_production`, `payment_transactions_refund_cap`, `carrier_batch_results_guard`, `approval_decisions_guard`, `service_authorizations_check_scopes`, `followup_attempts_only_while_active`, `audit_events_chain`, `audit_verify_chain`;
   - two altered: `audit_event_hash`, `redaction_once`.
3. `app_current_tenant` and `app_current_user` deliberately have no `SET search_path`; their casts are qualified (`::pg_catalog.uuid`).
4. This replaces 65 runtime tests and is **not** equivalent to them. No fixture copy of `0040` and no bypass for a test or verify entry point.

### D8. Backup tests and end-to-end tests
1. `backup.load` receives the container identity from the harness (Vitest `provide`/`inject`), not from the environment. `PG_TOOLS_CONTAINER` is removed. The nonce and system identifier are checked before every `docker exec` that can write.
2. `scripts/e2e-disposable.ts` is the only importer of `real-hold.ts` and the only permitted way to apply the real `0040`: only on a new container the script created in that run, and only with `--apply-held <name> --sha256 <hex>`. Both must match the held file exactly. Without it the script fails; it does not switch to stop-before. No test, verify entry point or other script may import `real-hold.ts`. The script cannot authenticate the founder or tell CI from a manual run.
3. Playwright end-to-end tests run only on CI (Linux, Docker). There is no local Windows launcher.
4. The handshake file is create-new-only, and a missing or invalid handshake fails before the web server starts. The database marker is checked before `main.js` or `worker.js` is loaded and before any database write, including by the global setup and the specs. Child environments are allowlisted and do not receive `DATABASE_*`, `PG*`, `TEST_*` or `NODE_OPTIONS`.
5. A repository-wide source test checks for unauthorized paths that could authorize a held migration, including any import of `real-hold.ts` other than the one in D8.2.
6. The API and the worker take a configuration object. `DATABASE_URL` is not set into `process.env` to pass configuration. The configuration must reach the intended process and must not be overridden unintentionally by `.env` or environment variables (2026-12-01). This rule governs configuration passed by tests and end-to-end runs; a normal start that loads `.env` is unchanged (2026-12-01).

### D9. CI probe, conversion and gates
1. A Docker probe job runs on a real runner **first**. It leaves the existing jobs unchanged, reads logs only, reaches no persistent database, and its push needs founder approval. It is a separate workflow, `.github/workflows/docker-probe.yml`, is not part of Phase 1 implementation, and has run once and passed (see Verification).
2. Only after the probe passes are the Docker provider, `backup.load`, the end-to-end script, the Playwright isolation and the conversion of `verify`, `load` and `e2e` done, together, in an approved commit group. The sub-steps 1a–1c of the design discussion (1a: shadowing test, held registry, role provisioning; 1b: PostgreSQL 16 and the harness; 1c: runner and status) are not pushed on their own before `ci.yml` is converted, because the current CI could fail. The probe of D9.1 is its own earlier push.
3. The CI YAML holds no database URL for those jobs, and a source test keeps `DATABASE_*` from returning to it. Each job installs, builds and creates its own disposable database; nothing is shared between jobs.
4. Phase 1 includes at least: the migration guard and the transaction design with its implementation; the role policy; `db:migrate:status`; `--stop-before-held`; the source-level shadowing test; the PostgreSQL 16 test environment; the Docker provider; `backup.load`; `scripts/e2e-disposable.ts`, which the CI end-to-end job uses to apply `0040`, only with the pinned name and SHA-256; the minimum Playwright isolation; the conversion of `verify`, `load` and `e2e`; and the gate of D9.5. Nothing needed to make Phase 1 CI safe moves to Phase 2.
5. Gate: the **whole API suite passes at schema 0039 on harness PostgreSQL 16**, with the number of tests run, passed, failed and skipped reported.
6. Every push needs separate founder approval.
7. This record need not be Accepted before Phase 1 implementation. It stays Proposed during implementation and is considered for acceptance only after the open points are resolved. That is not acceptance of its proposals (2026-12-01).
8. The CI changes are verified on a side branch (2026-12-01). D9.2 still applies to it: pushing partial steps there early would need a further decision.

## Proposals, not decided by the founder

### Environment and harness
- Subfolder `.local/pg16/edb-16.16-2/` for the Windows binaries.
- Also pin the bodies from `0002` and `0037` used by the two altered functions.
- `backup.load` skips with a stated reason on Windows only and never skips on CI.

### Role and audit protocol
- Serialize password reset through the same lock as provisioning.
- In Phase 2, a simulated audit store would be accepted only on a target that the harness just created (D3.7).
- Set `createrole_self_grant` to empty inside the transaction, and still count all rows. Set `synchronous_commit` on. Use no savepoint or PL/pgSQL exception block in that transaction.
- **Minimum record:** record type (`intent`, `pre_commit`, `committed`, `reconciliation`), operation id, environment and system identifiers, hash of the previous record, time and writer identity assigned by the store, tool commit. The pre-commit record adds the full transaction id (`xid8`), the role OIDs and every related membership row (`oid`, `roleid`, `member`, `grantor`, the three options, `xmin`). No password, password hash or secret.
- **Acceptance:** exactly one row for `roleid = lsc_app`, bootstrap superuser as grantor, no row with `lsc_app` as member or grantor, provisioner not a superuser, OIDs and `xmin` equal to the record (`xmin` = recorded `xid8` cast to `xid`), a pre-commit record **plus** a committed or reconciled record, and no contradicting record.
- **Reconciliation:** an explicit run that only appends. An exact catalog match with `committed` (or an unavailable status) may be attested; no role and `aborted` is not committed; a mismatch is a conflict that needs a person; anything else stays unknown.

### Delivery
- Pure logic (registry, planning, policy evaluation) and the source-level test can be built first; they need a test configuration without the database global setup (G3).
- Order: probe → verified PostgreSQL artifact → harness → runner and role → migration verification → API suite at 0039 → backup and end-to-end → CI conversion → pre-push gates → push → read the job logs → documents.
- Phase 2 holds hardening that does not weaken Phase 1: applied-file checksums, lock and statement timeouts, automatic backup and post-checks, a CI identity, runtime shadowing tests after a decision on `0040`, and a review of libraries that load `.env` files. The audit protocol and reconciliation are also in Phase 2, by the decision recorded in D4.

## Open questions
| # | Question |
|---|---|
| O1 | ADR-017: an earlier directive asked to rewrite it (still Proposed); later directives keep it unchanged. D3.1 would change its decisions 1, 2 and 4 if accepted. Update it, supersede it, or leave it? |
| O2 | **Resolved 2026-12-01:** no role may be a member of `lsc_app` except as D3.4 allows (D3.2). The items still listed under "Role and audit protocol" remain undecided proposals |
| O3 | **Resolved 2026-12-01:** the API and the worker take a configuration object (D8.6) |
| O4 | **Resolved 2026-12-01:** the fingerprint is kept, to recognize and compare targets in logs and to detect a stale authorization, not to authorize (D1.7) |
| O5 | Who provides and holds write access to a real audit store, apart from the provisioner? Tied to the hosting decision |
| O6 | When and how may the role on `lsc_dev` be repaired? Needs its own approval and a backup |
| O7 | Approval of Phase 1 implementation, and separately of the artifact download, test runs, commits and pushes |
| O8 | **Resolved 2026-12-01:** no (D9.7) |

## Alternatives
- **A guard in the CLI only.** Rejected: other callers of `migrate()` would bypass it (founder chose enforcement inside `migrate()`).
- **Skip the held file and apply later ones.** Rejected by D1.3.
- **Treat a loopback address and a clean server as proof that it is disposable.** Rejected by the founder.
- **Keep the runtime shadowing tests with a copy of `0040`.** Rejected by D7.4.
- **Use `COMMENT ON ROLE` as the audit record.** Rejected by D3.5: the provisioner can change or delete it.

## Consequences

### Behaviour
- `db:migrate` refuses while `0040` is pending, including on `lsc_dev` and on a new local database.
- A new database needs `db:provision-role`, then `db:migrate --stop-before-held`.
- Windows database tests need the verified artifact; without it they fail.
- Evidence is lower in places: `0040` blocking shadowing and upgrades with data are no longer tested at runtime; `db:verify-migrations` no longer covers PostgreSQL 19 or applies `0040`. The end-to-end job shows only that `0040` applies to a new database.

### Findings G1–G7
| # | Finding (source at `40505a8`) |
|---|---|
| G1 | MIG-08 starts its own embedded server (`app-role-password.test.ts`). On Linux `embedded.ts` uses the npm 19.0.0-beta.20 binaries, so by source this test runs on PostgreSQL 19 in CI, contrary to D5.1 |
| G2 | The concurrency suite (`vitest.concurrency.config.ts`, `test/support/concurrency.ts`) shares the global setup. Earlier file maps missed it; changing the harness affects the Phase 11 evidence tooling |
| G3 | `vitest.config.ts` applies the database global setup to every test, so a test cannot run without a database under that configuration |
| G4 | `backup.load.ts` uses `describe.skipIf(!container)`: CI could pass without running the backup test |
| G5 | The role is created without `NOINHERIT`, so `lsc_dev` is likely `INHERIT` (inferred; not checked). The new policy would then refuse `db:migrate` there |
| G6 | `load-admin-units` reads `DATABASE_ADMIN_URL` and is not a listed CLI exception; the end-to-end script must call the function in process |
| G7 | The target fingerprint (D1.7) was decided in an earlier revision and is absent from the later consolidated design. Resolved 2026-12-01 (D1.7) |

### Technical limits and remaining risks
- **TOCTOU:** a manual `GRANT` can happen between the check and `COMMIT`; an advisory lock does not stop it.
- **Transient grants (inferred, not tested):** the provisioner holds `ADMIN`, so it could grant itself `SET`, use `lsc_app` and revoke, leaving the current catalog as before; a catalog check would not see it. It could also change the role's password and log in.
- **Audit store:** none exists that is immutable (the ADR-015 anchor store is simulated). Immutability prevents rewriting, not a false first record. A truncated or lost store needs an independent chain head; losing it makes every database with the exception rejected.
- **Trust:** if the provisioner, the audit writer and the operator are one person, the protocol only guards against mistakes. A superuser or the hosting provider can forge the catalog.
- **Hosting:** a non-superuser administrator would create the exception membership, so such a persistent database cannot be accepted until Phase 2 implements acceptance with a real store. Until then, provisioning and `migrate()` reject it (D4).
- **Clone and restore (inferred, not tested):** a physical clone or point-in-time restore is expected to keep the system identifier and `xmin`, so it could not be told apart. Dump/restore and `pg_upgrade` are expected to invalidate records. No re-attestation path is designed.
- **Failover (inferred, not tested):** an asynchronous replica can lose a commit that was recorded as committed.
- **Existing roles:** the protocol covers creation only; a role that already has the membership has no adoption path.
- **Outside the guard:** `psql`, restores, old checkouts, edited code or CI files, and whoever controls the Docker daemon.
- **Manual commands** such as `db:seed`, `keys`, `audit:anchor` and `db:reset-app-password` still write to whatever `.env` points at.
- **Pre-push evidence:** end-to-end and backup tests need Docker, so their first proof comes after a push, which may fail.

## Differences from the text (recorded at step S10, 2026-12-04)
What was built differs from the text above in these points; each was decided by the founder or recorded in HANDOFF.md when it was made. Nothing here accepts the ADR.
- **Docker provider (S7a):** the context `desktop-linux` is accepted on Windows only; the image is checked by its digest and pulled only when absent and allowed (`allowPull` off by default); the reference has no tag.
- **No application of `0040` anywhere (S7 point 1, option A, 2026-12-03):** no step of S7 applies it, not even to a disposable end-to-end database. D8.2 and D9.4 are deferred. There is no `real-hold.ts` and no `--apply-held`; `ci-hygiene.test.ts` (CIH-06, CIH-07) keeps both names out of the code. *(To be superseded for disposable databases by the founder decision of 2026-12-10, above, once implemented.)*
- **End-to-end script (S7c):** it is `packages/db/src/cli/e2e-disposable.ts`, not in `scripts/`. It uses allowlisted environments and a create-new-only handshake file instead of a configuration object, makes the API secrets itself, and marks the database with a comment that carries the nonce of the run.
- **Guard (S7c, fixed in `2d600d4`):** a wrapper entry (`apps/api/src/shared/infrastructure/e2e-guard.ts`), not a preload. It starts the API with no argument and the worker with the single argument `worker`; any other argument is refused. S7c wrongly said that the run starts no worker: the approval spec does, and CI run #128 failed because of it.
- **Environment contract (CI run #127):** the Playwright global setup sets `DATABASE_ADMIN_URL` from the handshake after the marker check (`bf89d98`); tests E2C-01..04 keep the specs and the setup in line.
- **CI (S8):** `verify`, `load` and `e2e` have no database service, URL, migration or seed; `verify` has 25 minutes; the step that installs Chromium has its own 8-minute timeout (CIH-10). Whether that timeout works when the step stalls was not shown.
- **Order and decisions of S2 to S4 (P2 decisions):** the order was S2a, S2b, S3, S2c; the migration runs in one transaction; the role is provisioned only by `db:provision-role` (superuser) and `migrate()` refuses a role that does not meet the policy (`ROLE_POLICY`); PID reuse of the disposable server is accepted as a stated limit. These are in `docs/TEST_STRATEGY.md` and HANDOFF.md.
- **Not integrated here:** the audit protocol, reconciliation and the immutable store remain Phase 2.
- **Release of `0040` (task `release-0040`, 2026-12-10; recorded with the founder's permission, D4 of that plan):** `HELD_MIGRATIONS` is empty, so `migrate()`, `db:migrate`, the test setup, `db:verify-migrations` and the end-to-end script apply `0040` to the databases they reach; the registry, the planner and `--stop-before-held` are unchanged. A new option `extraHeld` (planner, `migrate()`, `migrationStatus()`; not on the command line) can only add a hold; tests use it to show the guard on the real `0040`. The test-only execution barrier is no longer installed by the test setup or the default and Docker configurations; it stays for the manual harness suite, which is expected to fail until it is rewritten (Task B). `db:verify-migrations` now expects `0040` to be the last migration (stale here: D6 "stops before `0040`"). The runtime shadowing tests are restored as `temp-shadowing-runtime.test.ts` beside the source-level ones (stale here: D7.4 for the runtime part). Not changed, to keep the standing CI authorizations XR-1 and FQ-7 of ADR-021: `.github/workflows/ci.yml` and `packages/db/src/cli/e2e-disposable.ts`, whose comments and final log line still say that no held migration is applied (the end-to-end database now gets `0040`). Stale too: D1.3 "run at schema 0039", D9.5 "at schema 0039", Consequences "Behaviour", and the Verification lines on schema 0039.

## Verification

### Done
- **CI evidence of S9 (side branch only):** run #129 (`fdea7e3`) passed after one re-run of `e2e` (the first attempt stalled 20 minutes in `apt-get`); run #130 (`3e44296`) passed all four jobs: `verify` 630 tests in 67 files, `e2e` 6/6 on the first attempt, `load`, `mutation`. Each was one run; stability and the Redis tests one by one are not shown.
- Source and CI configuration were read at `40505a8`. `docs.test.ts` passed 4/4 on the version of this record with SHA-256 `d26a7ade7014f8191fa2206546de53c45de4c486f5b9590d94c43d7f543c42b0`. This test checks only the ADR index, relative links, documented configuration keys and `npm run` commands; it does not confirm the architecture described here. The only Docker and database run behind this record is the probe below; no migration was run.
- **Docker probe:** `docker-probe` run 1 on commit `3f21465` (2026-12-01) passed all nine checks and its final cleanup step. Observed on that runner (`ubuntu26` image `20261122.9.1`, Docker 29.4.2): the pinned digest pulls and serves `server_version_num` 160016; the image declares a volume at `PGDATA`, and a tmpfs there left no mount or volume; the published loopback port refused a wrong password; `pg_dump` piped into `pg_restore` restored the rows; no `PG*` or `DOCKER_*` variable was set and the Docker context was `default`. It ran once, and its failure paths were never executed.
- Read from the PostgreSQL 16 documentation or `REL_16_STABLE` source, **not run** (the branch may be newer than 16.16):
  - a (role, member) pair can have several rows with different grantors;
  - a re-grant by the same grantor updates the row in place (same `oid`, new row version);
  - a superuser's `GRANT` records the bootstrap superuser as grantor, so the grantor does not prove an automatic grant;
  - a superuser creator gets no automatic grant;
  - `createrole_self_grant` can be set by any session; when a non-superuser with `CREATEROLE` creates a role while it is non-empty, it adds a **second** membership row;
  - `xid8` carries the epoch and `xid` wraps; freezing keeps `xmin`; `pg_xact_status` can return NULL.

### Not verified
- The API suite at schema 0039; all 40 files in one transaction; lock capacity.
- The EDB zip, the content of its checksum file, and whether the binaries run on the development machine.
- The harness itself, `backup.load`, and repeated or failing Docker runs (the probe covers one successful run).
- Whether the development machine already sets `PG*` variables.
- Reading `pg_auth_members`, its `xmin` and `pg_control_system()` as a non-superuser.
- That a membership row's `xmin` equals the creating transaction, and whether subtransaction ids appear there.
- That identifiers are not reused after a server crash.
- The two `COMMIT` outcomes, the lock through `postgres`, the Playwright wrapper, and `.env*` loading by Next.js.
- The actual attributes and memberships of `lsc_app` on `lsc_dev`.
- The limits marked "inferred": transient grants, physical clone, point-in-time restore, dump/restore and `pg_upgrade`.

### To be done later, each only with approval
- Guard: no write when a held file is pending; negative controls that fail on the current code; one-transaction run; both `COMMIT` outcomes.
- Role: superuser and non-superuser provisioners; `createrole_self_grant`; `xmin` and `oid` after re-grant, revoke and freeze; an identical manual grant is rejected; a transient grant is shown to be undetected.
- Audit: process killed at each step; store unreachable, timed out after writing, altered, deleted or truncated; clone, restore and upgrade.
- Harness and CI: refusal of external URLs; identity checks; the API suite gate.
