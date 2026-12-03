# Test Strategy

Version 1.0 · 2026-11-27 · Directive §17

> **Evidence rule:** a test counts as passed only when it was **executed** and its result is recorded in PROJECT_STATUS.md (date, command, counts, environment). A test that is planned but not written is listed as such. Never "assumed passing".

## 1. Levels and tools
| Level | Tool | Scope | Gate |
|---|---|---|---|
| Unit | Vitest 5 | Domain services, value objects, parsers, state machines | 100 % line + branch on `financial`, `approval`, `shipment-state`, `money` |
| Property-based | fast-check 4 | Financial invariants F-1..F-8, Money, parser robustness | ≥ 10,000 runs per property in CI |
| Mutation | Stryker 10 | `financial`, `approval` domain | score ≥ 90 % |
| Integration | Vitest + real PostgreSQL (embedded locally / service container in CI) + Redis | Repositories, RLS, triggers, use cases, queues | all green |
| Contract | Recorded and live sandbox (when credentials exist) per adapter; OpenAPI response validation | Adapters, API | all green; sandbox job nightly |
| Security | Generated cross-tenant suite, operator suite, RLS classification, authz matrix, secret scan, SAST (Semgrep), dependency audit | whole app | block merge |
| End-to-end | Playwright 1.65 | Golden path + refusal paths in the web app | all green on staging |
| Load / concurrency | k6 (binary) + Vitest concurrency tests | Comment ingestion, approval races, ledger races | NFR-2 met |
| Recovery | Scripted restore drill | Backups | quarterly + before go-live |

## 2. Test catalog
Status legend: ✅ exists and passed (date) · 📝 specified, not yet written · "Written — not run": the test exists and has never been executed · "Executed — …": run on the named server; not a Founder acceptance · phase in brackets.

### 2.1 Financial / COD — mandatory (FINANCIAL_AND_COD_RULES §11)
COD-01 … COD-14 📝 [P6]. Plus F-1 … F-8 property tests 📝 [P6]. Plus MONEY-01..06 (allocation without loss, currency mismatch, overflow, string round-trip, algebra, DB numeric round-trip) ✅ CI #1–#4; no-float lint rule verified by negative control.

### 2.2 Approval — mandatory (ORDER_APPROVAL_WORKFLOW §9)
APR-01 … APR-10 📝 [P7/P8]. Carrier calls are counted by a spy adapter that asserts **zero requests** for the refusal cases.

### 2.3 Tenant isolation and access
| ID | Test | Status |
|---|---|---|
| XT-01 | Generated cross-tenant suite over every route (resource → 404, no leaks, no B-state change) | ✅ 2026-11-27 |
| XT-02 | Negative control: an injected RLS bypass and an undeclared route are detected | ✅ 2026-11-27 |
| RLS-01..10 | Role attributes, table classification, zero rows without context, WITH CHECK, secret columns, composite FKs, transaction-local context | ✅ 2026-11-27 |
| RLS-11 | Function privileges (`function-privileges.test.ts`): schema `public` holds exactly the inventoried function signatures; PUBLIC executes none; `lsc_app` executes exactly the listed ones by direct grant, nothing through membership or ownership, no grant option; negative control: a function created without a REVOKE is detected | ✅ local 2026-11-30 (PostgreSQL 19.0 and 16.16); CI #119 2026-11-30: the log shows `function-privileges.test.ts` passing with 14 tests; the mapping to RLS-11 is from the source, not printed in the log |
| RLS-12 | `lsc_app` cannot meter usage or read a plan limit for another tenant, by calling `usage_record` / `plan_limit` or by attaching a `SECURITY DEFINER` trigger function to a temporary table; each refusal is "permission denied for function" on that function | ✅ local 2026-11-30 (PostgreSQL 19.0 and 16.16); CI #119 2026-11-30: the log shows `function-privileges.test.ts` passing with 14 tests; the mapping to RLS-12 is from the source, not printed in the log |
| RLS-13 | Schema `public`: `lsc_app` has USAGE and not CREATE; PUBLIC has no CREATE | ✅ local 2026-11-30 (PostgreSQL 19.0 and 16.16); CI #119 2026-11-30: the log shows `rls.test.ts` passing with 12 tests; the mapping of RLS-13 to its `schema public:` test is from the source, not printed in the log |
| SHD-01 / SHD-02 | **Retired 2026-12-01** (ADR-018 D7, Proposed): the 65 runtime tests of `temp-shadowing.test.ts`, which applied `0040` to a PostgreSQL 16 database. SHD-01 held 40 shadowing scenarios (21 bypass, 3 audit integrity, 2 injection, 7 temp-object resolution, 7 positive controls; eleven of them took over a type name) and one reused-connection test. SHD-02 compared the catalog attributes, ACL and trigger bindings before and after `0040` and checked that RLS still inlined `app_current_tenant`. The text is in git history; the run notes below are about these tests | Executed — PostgreSQL 16.16; 40/40 scenarios and the reused-connection test, and 22/22 catalog tests, passed before retirement. Not run since |
| SHD-03 | Source level (`temp-shadowing.test.ts`, no database): `0040` is the reviewed file, by SHA-256 | ✅ local 2026-12-01, no database |
| SHD-04 | `0040` holds eight restated functions, two `ALTER FUNCTION` and the two session functions and no other statement; the ten pin `search_path = public, pg_temp` | ✅ local 2026-12-01, no database |
| SHD-05 | A previous definition of each of the twelve functions is found in the migrations below 0040 | ✅ local 2026-12-01, no database |
| SHD-06 | In each restated function the previously bare relation references are written `public.` (18 in total) | ✅ local 2026-12-01, no database |
| SHD-07 | The two altered functions name no relation in their current body and are not `SECURITY DEFINER` | ✅ local 2026-12-01, no database |
| SHD-08 | No later migration redefines or alters any of the twelve functions, as far as a `FUNCTION <name>` text match sees (not `ROUTINE`, not quoted names) | ✅ local 2026-12-01, no database |
| SHD-09 | Negative controls: 13 altered copies of the `0040` text are each reported | ✅ local 2026-12-01, no database |
| MIG-01 | A schema named after the admin role receives no object from a first migration; `public.schema_migrations` lists every migration before the held one (`stopBeforeHeld`) | ✅ local 2026-12-03 (PostgreSQL 16.16 disposable; this file alone through the default configuration, not the full suite) |
| MIG-02 | A schema created after migrating does not make `migrate()` start over | ✅ local 2026-12-03 (same run) |
| MIG-03 | A `search_path` given in the connection URL does not redirect the migrations | ✅ local 2026-12-03 (same run) |
| MIG-04..07 | `ensureAppRole`, statements recorded by a stand-in client: a missing role is created with the password; an existing role keeps it and gets its restrictions again; the reset sets it; a password under 12 characters is refused before any statement | ✅ local 2026-12-01 (PostgreSQL 16.16) |
| MIG-08 | (moved to `app-role-password.harness.ts` in S2c) On a disposable PostgreSQL 16.16 server of its own, with `stopBeforeHeld` and the execution barrier: a second `migrate()` with another password leaves the old one working and restores `NOBYPASSRLS`; `resetAppPassword` changes it; the barrier saw begin, lock, history and commit and stopped nothing; `0040` is not in the history | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| LFT-01..04 | The read-only report of what an earlier disposable server left behind (`support/leftovers.ts`): directories of the provider are found and told apart (no server file, unreadable pid file, a pid that is a PostgreSQL process, a pid that is not, a system that cannot say); a file or link is reported and not followed; the directory tree is identical before and after; the report names every directory and says that nothing was removed or stopped; the prefix is the one of `disposable.ts`; the module has no call that removes, writes, renames, signals or connects (`leftovers.test.ts`) | ✅ local 2026-12-03, no server |
| MIG-09..11 | `db:verify-migrations` stale-name check: each old table name is reported; longer names containing one are not; the migrated schema has none | ✅ local 2026-12-01 (PostgreSQL 16.16) |
| MIG-12..16 | `db:migrate:status` (`migrate-status.test.ts`; MIG-17, the command itself, moved to `migrate-cli.harness.ts` in S3c; run on 2026-12-01 before the held migration; MIG-13 and MIG-14 were rewritten on 2026-12-03 to use `stopBeforeHeld` and the planner, and **ran again and passed in the full suite of S2c on 2026-12-03** (MIG-12..16, PostgreSQL 16.16 disposable, 0040 barred). STA-01..09 below test the same on a real server): an empty database, a migrated one and one a file behind are reported without anything being created or applied; a schema ahead of `public` and a `search_path` in the URL do not change what is read; a recorded name with no file is reported | ✅ local 2026-12-01 (PostgreSQL 16.16) |
| MIG-18 | Migration planner (`migration-plan.test.ts`, pure function, **not yet used by `migrate()`**): a pending held migration refuses the whole run by default, including the files before it | ✅ local 2026-12-01, no database |
| MIG-19 | An empty database and databases at 0012 and 0039 are refused because `0040` is held | ✅ local 2026-12-01, no database |
| MIG-20 | Stop-before plans only the files before the held one, 0001 to 0039 from empty and nothing at 0039; only the boolean `true` asks for it; no later file is planned | ✅ local 2026-12-01, no database |
| MIG-23 | Environment variables do not change the plan | ✅ local 2026-12-01, no database |
| MIG-24 | Rejected before planning: byte order mark, invalid UTF-8, a bad name (including number 0000), a duplicate file or number, a gap in the numbers (they start at 0001), no file, a held file that is missing, changed or renamed | ✅ local 2026-12-01, no database |
| MIG-25 | A database that records a held migration is rejected, with or without files pending, in both modes, also when the caller passes an empty held list. The exception of ADR-018 D8.2 is not built | ✅ local 2026-12-01, no database |
| MIG-26 | Rejected history: a recorded name without a file, a name recorded twice, a gap, and objects without any recorded migration | ✅ local 2026-12-01, no database |
| MIG-34 | The plan returns the SHA-256 and the text of exactly the bytes given | ✅ local 2026-12-01, no database |
| — | Held registry (`migration-held.test.ts`): holds exactly `0040` at its reviewed SHA-256, matching the repository file; cannot be changed at run time; imports nothing and reads no environment; the stop-before message is fixed | ✅ local 2026-12-01, no database |
| DSP-01 | Disposable PostgreSQL, refusals before any start (`disposable-policy.test.ts`; called by the provider of DSP-08..17, which no API or shared test harness integrates yet): `TEST_DATABASE_ADMIN_URL`, `PG*`, `DOCKER_HOST`, `DOCKER_CONTEXT` and `LSC_EMBEDDED_PG_BIN_DIR` are refused, also when empty and in any case; the message holds names, never values | ✅ local 2026-12-01, no database |
| DSP-02 | A platform other than Windows is refused | ✅ local 2026-12-01, no database |
| DSP-03 | The manifest SHA-256 of the whole PostgreSQL 16.16 tree is pinned; a manifest with another hash, also one that matches a changed tree, or no manifest is refused | ✅ local 2026-12-01, no database |
| DSP-04 | A missing, extra or changed file anywhere in the tree, or no tree, is refused | ✅ local 2026-12-01, no database |
| DSP-05 | A junction (a directory symlink outside Windows) inside the tree, as the tree or above it (parent and further up) is refused. File symlinks and other reparse points are not tested | ✅ local 2026-12-01, no database |
| DSP-06 | A pinned but malformed manifest is refused: paths leaving the tree, duplicates, paths differing only in case, wrong order, wrong line form | ✅ local 2026-12-01, no database |
| DSP-07 | Environment and platform are refused before the manifest is read. A source scan finds only the imports `node:crypto`, `node:fs/promises`, `node:path` (single-quoted form) and no `process.` or `import.meta`; that the module starts nothing and connects to nothing was read from the source, not proven by a test | ✅ local 2026-12-01, no database |
| DSP-08 | Windows provider (`disposable.ts`, `disposable-identity.test.ts`): tree, manifest and pinned SHA-256 come from fixed places; a source scan finds no import of the migration runner and no `TEST_DATABASE_ADMIN_URL` | ✅ local 2026-12-01, no database |
| DSP-09 | Each identity difference is refused: version, data directory, system identifier, listen address, a Unix socket directory, ports, postmaster pid, recovery, an extra database, an existing `lsc_app` | ✅ local 2026-12-01, no database |
| DSP-10 | Only `lsc_test_*` database names are accepted | ✅ local 2026-12-01, no database |
| DSP-11 | With `PGHOST` or `TEST_DATABASE_ADMIN_URL` set the provider refuses and creates no directory (`disposable-server.harness.ts`, as DSP-12..16) | ✅ local 2026-12-01, Windows, PostgreSQL 16.16 disposable, no migration |
| DSP-12 | A started server is 16.16, in its own new directory, listening on TCP `127.0.0.1` with no Unix socket directory, with the default databases and no `lsc_app` | ✅ local 2026-12-01, Windows, PostgreSQL 16.16 disposable, no migration |
| DSP-13 | Two servers differ in system identifier, port, directory and random password; a wrong password is refused | ✅ local 2026-12-01, Windows, PostgreSQL 16.16 disposable, no migration |
| DSP-14 | URLs are given only for databases the handle created; no `schema_migrations` and no table in `public` | ✅ local 2026-12-01, Windows, PostgreSQL 16.16 disposable, no migration |
| DSP-15 | `stop()` ends the process, closes the port and removes the directory; a second `stop()` is harmless and the handle is then refused | ✅ local 2026-12-01, Windows, PostgreSQL 16.16 disposable, no migration |
| DSP-16 | A failure after the server was verified stops it and removes its directory. A server that fails the identity checks is not verified and is kept (DSP-21) | ✅ local 2026-12-01, Windows, PostgreSQL 16.16 disposable, no migration |
| DSP-17 | The PostgreSQL programs are passed `SystemRoot`, `TEMP`, `TMP`, `PATH` (its `bin` and System32) and `LC_ALL`. A real child also sees what Node on Windows adds from the parent (`HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `SYSTEMDRIVE`, `USERDOMAIN`, `USERNAME`, `USERPROFILE`, `WINDIR`) and none of the test's `PG*`, `DATABASE*`, `TEST_*` or `NODE_OPTIONS`. The child in the test is `node`, not a PostgreSQL program | ✅ local 2026-12-01, no database |
| DSP-18 | `postmaster.pid` is "no file" only when there is none; a file that cannot be read or whose first line is not a positive number is an error. Reads only | ✅ local 2026-12-01, no database |
| DSP-19 | With a running verified server whose `postmaster.pid` is damaged or missing, `stop()` fails, and the process and the directory stay | ✅ local 2026-12-01, Windows, PostgreSQL 16.16 disposable, no migration |
| DSP-20 | Cleanup (file system and processes replaced by stand-ins): a directory outside the ownership registry is not read, signalled or removed; a cluster never started is removed | ✅ local 2026-12-01, no database |
| DSP-21 | After an attempted start with no verified server, nothing is removed or signalled and the result is `CLEANUP_FAILED`, whether `postmaster.pid` is absent, unreadable or names a live or a dead process | ✅ local 2026-12-01, no database |
| DSP-22 | The directory of a verified server is removed only once its postmaster is shown gone; a dead one is not signalled | ✅ local 2026-12-01, no database |
| DSP-23 | `CLEANUP_FAILED`, nothing removed: verified postmaster alive without `postmaster.pid`, unreadable file, a file naming another process (not signalled), a failed `fast` stop with no second attempt, still alive after a stop, no verified pid; a failed removal is reported as possibly partial. A source scan finds no other stop mode | ✅ local 2026-12-01, no database |
| DSP-24 | A real `pg_ctl start` that fails and leaves no `postmaster.pid` keeps the directory | ✅ local 2026-12-01, Windows, PostgreSQL 16.16 disposable, no migration |
| DSP-25 | A failure after a successful `pg_ctl start` and before verification keeps the directory and does not signal the running server | ✅ local 2026-12-01, Windows, PostgreSQL 16.16 disposable, no migration |
| RUN-00 | Execution barrier for `0040` (`migrate-guard.harness.ts`, `support/held-barrier.ts`; test-only, not exported): stops the whole file, each of its 12 statements alone, and its name, as a string or a config object, before the original function and so before any network I/O; lets the 39 other migrations through; shown to be installed on the `pg` client the runner uses | ✅ local 2026-12-02, no server |
| RUN-00 | A login that is not a superuser, no membership, can read `pg_catalog.pg_control_system()` on 16.16 and gets the identifier of its cluster (`migrate-run.harness.ts`, as RUN-01..07). No grant was needed | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-01 | Migration runner, one transaction (`migrate()`): with `0040` pending and no `stopBeforeHeld`, the run is refused (`HELD_PENDING`) before any write: no role, no history table, no relation. Also on a database where the old runner would have written 0001 first | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-02 | With `stopBeforeHeld`: exactly the 39 migrations before `0040`, in one transaction (one start time and one transaction id for all 39 history rows), history ends at 0039, `0040` is not there, the role exists; a second run applies none; the stop-before message is printed | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-03 | A failure in the middle (an event trigger blocks the first `CREATE TRIGGER` of 0002, installed outside the run and removed afterwards) commits nothing: not 0001, not the history, not the role | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-04 | A session holding the two-integer advisory lock `(1280525056, 1)` makes the run refuse at once with no write, the role flag untouched; once it lets go a run goes through and `ensureAppRole` runs only then | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-05 | A database whose history records `0040` (a synthetic row; the file is not run) is refused with and without `stopBeforeHeld`, with nothing pending, before any write (history rows, relations and a flag on `lsc_app` unchanged) | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-06 | Through a TCP proxy: COMMIT not passed on (A) and COMMIT answered by the backend but the answer dropped (B) both give `OUTCOME_UNKNOWN`, one connection and one COMMIT, no retry; an independent observer finds A rolled back and B committed (`pg_xact_status` aborted, committed), and the migration lock held by the runner's backend at that moment; a connection lost before COMMIT is sent (C) is a failure with nothing committed. No password in the error or the trace | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-07 | Refused before any write: an object of the application in `public` with nothing recorded (table, view, materialized view, sequence, function, procedure, enum, composite, domain, range), a history table that is not this runner's, a history naming an unknown file, `session_replication_role` not `origin` from the URL, the role or the database. Not refused: objects in another schema, what an extension installed in `public`, an empty history table of this runner | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-07 | Names resolve in `public` whatever a `search_path` in the URL, on the role in that database, or on the database says, and although a temporary table of the runner's own session has the name of a public table: same tables and triggers as a run without it. The resolution check, the standby and replication-role judgements and the reading of the COMMIT answer are also tested alone | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-08 | A logger that throws after the server has confirmed COMMIT (on an `applied` line, or on the stop-before notice) changes nothing: `migrate()` returns the 39 names, the history has 39 rows, one connection and one COMMIT passed the proxy, and the proxy had already seen the backend answer when the logger threw. A logger that throws is also not heard of again in a unit test. By the code, an error that is not an answer of the server after COMMIT was sent is `OUTCOME_UNKNOWN`, never "nothing was committed"; no test reaches that branch | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-09 | A database at 0039, the state of a developer's: without `stopBeforeHeld` the run is `HELD_PENDING` and sends no statement that writes, history, relations and the role flag unchanged, ending with ROLLBACK; with it the run returns `[]`, prints the stop-before notice, writes no history row, and does the one thing it still does, ensureAppRole() (the role flag is reset), plus a `CREATE TABLE IF NOT EXISTS` that creates nothing | ✅ local 2026-12-02, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| RUN-10 | Test support of RUN-00..09 (`migrate-guard.harness.ts`): `stopAll()` tries every server although an earlier one fails to stop, and reports each failure; the barrier can forget what it saw. In `migrate-run.harness.ts` the barrier must, after every test but RUN-00, have seen that test's runner open its transaction and take its lock, and have stopped nothing; both servers are removed even if the final check fails | ✅ local 2026-12-02, no server |
| STA-01 | Status (`migrate-status.harness.ts`) reads only: nothing is created (history, relations, `lsc_app`), no advisory lock or open transaction is left, the one transaction the connection opens starts with the statement `BEGIN TRANSACTION READ ONLY`, compared as received by the connection (a plain `BEGIN` fails the assertion), and it sends only reads, SAVEPOINTs and ROLLBACK, no write statement. The test does **not** try a write inside that transaction, so it does not show that the server rejects one | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| STA-02 | An empty database: 40 files unrecorded, the held file pending; without the option the run is refused (`HELD_PENDING`); with it, the 39 files before the held one and then a stop. The fingerprint (system identifier, database oid) and the session (not a standby, `origin`, no lock held) are reported | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| STA-03 | A database at 0039: only the held file is unrecorded; refused without the option, nothing to apply with it | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| STA-04 | A database that records `0040` (a synthetic row): reported as recorded, and refused with and without the option (`REJECTED`, `HELD_RECORDED`) | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| STA-05 | Status says what `migrate()` really does, for both options, on nine states: empty; empty with a `search_path` in the URL; at 0039; recording `0040`; a table of the application with nothing recorded; a history table that is a view; a history naming an unknown file; `session_replication_role = replica`; another session holding the lock. Same code and same files each time, and the stop-before notice exactly where status predicted a stop | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| STA-06 | The target it reports is the line `migrate()` logs, character for character | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| STA-08 | A login that is not a superuser can run it | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| STA-09 | The older fields keep their meaning: a schema ahead of `public` and a `search_path` in the URL change nothing; a recorded name with no file is `unknown`, and the run would be refused | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, 0040 barred |
| HYG-01 | A test that reads migration files and also runs SQL goes through the planner (which never lists a held migration) or is named with its reason; the scan sees a test that applies files by hand. It reads the syntax tree (TypeScript compiler): "through the planner" needs a real value `import` of `planRepositoryMigrations` from `packages/db/src/plan` and a real call of the imported name (alias and namespace allowed). The name in a comment, a string or a template, an import never called, a type-only import, or another module do not count; regression fixtures cover each, and a helper that runs `client.query()` on migration SQL without the planner. The allowlist is two concrete paths (`migrate-guard.harness.ts`, `migration-hygiene.test.ts` itself, which holds the fixtures as strings and masks nothing today), each with a reason, and a test checks that each exists and still masks what it says. A heuristic about what a file does, not a proof of the whole runtime call graph: a file that calls the planner could still run other SQL by another path, and the barrier is what stops `0040` at run time. It found `migrate-status.test.ts` before MIG-13 and MIG-14 were rewritten | ✅ local 2026-12-03, no server |
| ARG-01..05 | `db:migrate` takes nothing, or `--stop-before-held` once; any other flag, value, repeat, other spelling or a held name is a usage error; the parser reads no environment (`STOP_BEFORE_HELD`, `CI`, `NODE_ENV` change nothing); `db:migrate:status` takes no argument; a usage error names the position of the argument and never its value, so a connection string given by mistake is not echoed (`migrate-cli-args.test.ts`) | ✅ local 2026-12-03, no server |
| EXIT-01..04 | Exit codes as a pure mapping: 0 ok, 1 ordinary error (a failed migration, anything else), 2 usage, 3 every `MigrationRefused` code, 4 `OutcomeUnknown`; the failure line is the message only (not the cause or a connection string); only `HELD_PENDING` gets a hint, and it names the flag; the command shows `--stop-before-held`, never the name of the option in code (`stopBeforeHeld`), and prints a refusal code once (the wording is changed in the command only: the refusal and its message are the library's) | ✅ local 2026-12-03, no server |
| CLI-A1..A3 | A wrong argument ends with 2 before any setting is read and before a connection (a loopback port counted 0 connections, 0 bytes); a missing `DATABASE_ADMIN_URL` or `APP_DB_PASSWORD` ends with 1 and says which; a connection string given as an argument, to either command, ends with 2 and appears neither in stdout nor in stderr. The child ran behind the barrier: armed, 0 queries, 0 trips | ✅ local 2026-12-03, no server |
| BAR-C1 | Negative control (`held-barrier-child.test.ts`, kept apart from the normal tests: here a trip is the expected result): a child with the same preload hands the name of `0040`, in the text and in a parameter, to a client that was never connected. Both are thrown as `BarrierTripped`; the report says armed, 2 observed, 2 tripped; a loopback listener saw 0 connections and 0 bytes. Only the name is used; no SQL of `0040` exists in the test | ✅ local 2026-12-03, no server |
| CLI-01 | `db:migrate` on an empty database, no flag: exit 3, `migration refused: HELD_PENDING`, a hint naming `--stop-before-held`, never "up to date", the database exactly as found (history, relations, `lsc_app`); `db:migrate:status` had predicted the refusal. The child's barrier: begin and lock seen, no history insert, no commit, 0 trips | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, child barrier |
| CLI-02, CLI-03 | With `--stop-before-held`: an empty database gets the 39 files before the held one, the notice of ADR D1.4 exactly once, exit 0, and "NOT up to date" (never "Database is up to date"); at 0039 nothing is applied and the notice and the "NOT up to date" line are still printed | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, child barrier |
| CLI-04 | A database that records `0040` (a synthetic row): refused with 3, with the flag or without, `REJECTED` and `HELD_RECORDED`, nothing changed | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, child barrier |
| CLI-05 | `STOP_BEFORE_HELD`, `LSC_STOP_BEFORE_HELD`, `CI`, `NODE_ENV` set in the environment of the command do not turn the flag on: refused with 3, nothing written | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, child barrier |
| MIG-17 | (moved from `migrate-status.test.ts`) The status command prints the target, the system identifier, the files with no record, the held files, the session and what a run would do with and without the flag, never the connection string or a password; it changes nothing and its transaction is the read-only one (barrier: `readonly` seen; no begin, lock, history or commit). A wrong password and an unparseable URL exit 1 without the password; an unset URL exits 1 | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, child barrier |
| CLI-06 | A database that records `0040`: status exits 0 and says a run would be refused, both ways; `db:migrate` then exits 3 | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, child barrier |
| CLI-07 | `db:migrate` only (the status command is in MIG-17): a wrong password or an unparseable URL, with and without the flag, exits 1 with a line that names the failure and never contains the password | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, child barrier |
| RP-01..40 | The pure policy of the application role (`packages/db/src/role-policy.test.ts`, ADR-018 D3, Proposed): LOGIN and NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT, and no membership in either direction (every membership, the PostgreSQL 16 automatic grant included, is rejected). Role missing, each attribute wrong on its own, INHERIT, both directions, 54 combinations of the options; **data that cannot be assessed is never compliant** (29 malformed inputs, holes in an array including length 2^32-1, found without visiting the positions, non-enumerable numeric properties, getters, prototypes, class instances, Proxies); **more than 1,000 rows are all judged**; the text is bounded (names at 64 code points, 50 listed memberships, an exact `summary` of counts); the input is not changed and the result does not depend on the order of the rows or on a clock | ✅ local 2026-12-03, no server |
| CT-01..40 | The reader of the role catalog against a fake client (`packages/db/src/role-catalog.test.ts`): the role as the policy has it, role missing (only from a read that worked), every attribute, both directions, every combination of the options, the automatic-grant shape, 1,500 rows; PostgreSQL before 16 refused; ADMIN, INHERIT or SET missing or null on 16 or later refused; no row, two rows, malformed rows, a name or oid that a LEFT JOIN did not find, the error 42501, 42703, 25P02, 57014, 08006, 57P01 or none; the savepoint that cannot be made (the SELECT is not sent), the rollback or release that fails; no exception escapes; no statement begins, commits or rolls back the caller's transaction. The statement: one, the role only as `$1`, no `pg_authid`, no password, no LIMIT, no column of version 16 named as a column, only LEFT JOINs, everything under `pg_catalog` | ✅ local 2026-12-03, no server |
| RC-01..13 | The reader against a disposable PostgreSQL 16.16 (`apps/api/test/role-catalog.harness.ts`, with `support/roles.ts`): **the superuser, a non-superuser with CREATEROLE and `lsc_app` itself read exactly the same 1,109 membership rows and are judged the same**; no role, the role as the policy has it, each attribute wrong, INHERIT, a membership in each direction with the options as granted, all eight combinations of the options, 1,100 memberships all read and counted, a READ ONLY transaction, a statement that failed and was rolled back by the caller, a transaction already in error (not assessable, and the caller can still end it), outside a transaction block (25P01, not assessable); **`REVOKE SELECT ON pg_auth_members FROM PUBLIC`: the non-superuser and `lsc_app` get 42501, the reader says not assessable, the savepoint leaves the transaction usable, and the ACL was restored exactly (`{postgres=arwdDxt/postgres,=r/postgres}` before and after)**. **RC-11 (the real automatic grant) was NOT RUN**: `createrole_self_grant` is empty on that server and was not changed | ✅ local 2026-12-03, Windows, PostgreSQL 16.16 disposable, execution barrier installed (not asserted to have seen traffic); no migration SQL is sent by this harness (17 passed, 1 skipped) |
| OPS-01 | Operator without an assignment → 404 for that shop | ✅ CI #4 2026-11-27 |
| OPS-02 | Revoked authorization → refused on the next request | ✅ CI #4 2026-11-27 |
| OPS-03 | Expired authorization → refused | ✅ CI #4 2026-11-27 |
| OPS-04 | Action outside the authorized scopes → 403 | ✅ CI #4 2026-11-27 |
| OPS-05 | Dashboard summary includes only authorized shops | ✅ CI #4 2026-11-27 |
| OPS-06 | `app.tenant_ids` ignored by base tables | ✅ CI #4 2026-11-27 |
| OPS-07 | Every operator action and dashboard read is audited in each affected tenant | ✅ CI #4 2026-11-27 |
| OPS-08 | System administrator has no tenant data access | ✅ CI #4 2026-11-27 |
| AUTH-01..09 | Login, 2FA enforcement, TOTP replay, refresh rotation/reuse, logout, immediate disable, privilege gain → enrollment, forged/alg-none tokens | ✅ 2026-11-27 |
| RBAC-01..08 | Catalog parity, system roles, owner-only owner grant, last owner, validation | ✅ 2026-11-27 |
| RATE-01..03 | Login lockout, MFA attempt limit, webhook rate limit | ✅ CI #4 2026-11-27 |

Also executed in Phase 5 (all ✅ CI #4): OPS-09 (assignment rules), OPS-10 (operator 2FA), RATE-04 (Redis limiter across instances), IDEM-01..07 (Idempotency-Key), LOG-01, ERR-01/02, API-01/02, SIM-03 (app role cannot change environment), INT-01 (readiness endpoint).

**SHD-01 / SHD-02 run, 2026-11-30 (first revision of `0040`: relation names only).** One invocation, run once with no retry, on an embedded PostgreSQL **16.16** (`server_version_num = 160016`, selected with `LSC_EMBEDDED_PG_BIN_DIR`), Windows 11, working tree on `16ba255` with migration `0040`, the test and the lock helper uncommitted: `npm run test -w @lsc/api -- test/temp-shadowing.test.ts test/outbox.test.ts --reporter=verbose`.
- SHD-01: **29/29 PASS** (16 bypass, 2 audit-integrity, 5 name-resolution, 6 positive controls). One scenario is `poc`; the 28 previously `predicted` were observed in this run.
- SHD-02: **17/17 PASS**.
- Related regression, not SHD evidence: `outbox.test.ts` **3/3 PASS** in the same invocation.
- Invocation total: **51/51 PASS**, no failure, no skip, no retry. Besides SHD-01, SHD-02 and the outbox tests it holds 2 checks of the shadowing file itself (scenario classification; server version and `0040` applied first).
- Limits: PostgreSQL 16.16 only, one run. Not verified: cached plans, connection pooling, `COMMIT`, DB-6 on the UPDATE path, the other 10 simulation tables, the application's own queries. The error paths of the advisory lock around `migrate()` were not tested, and the run does not show that its two callers actually contended for the lock.
- This is not Phase 11 evidence and not a Founder acceptance.

**Later full-suite run, 2026-11-30.** Same machine, PostgreSQL 16.16 and uncommitted working tree on `16ba255`, with the current shadowing file; run once: `npm run test -w @lsc/api -- --reporter=verbose` **453 passed, 0 failed, 6 skipped** (459; the skips are QUE-01..05 and RATE-04, which need `TEST_REDIS_URL`), including `temp-shadowing.test.ts` 48/48; web 6/6. CI, PostgreSQL 19.0 and the concurrency tests were not run. The limits above on what SHD-01/02 verify are unchanged. This run was on the first revision of `0040`.

**Type shadowing, 2026-11-30.** The first revision of `0040` qualified relation names only. A review and then a proof of concept (outside the repository) showed that a temp type named `record` or `text` still got past DB-4, DB-6 and the approval hash check, and broke the audit chain. Same machine and PostgreSQL 16.16:
- With the new tests against the first revision: **13 failed, 40 passed** (53): the four type scenarios on their "after `0040`" assertion, and the nine SHD-02 attribute tests on the missing `search_path`.
- With `0040` setting `search_path = public, pg_temp`: `temp-shadowing.test.ts` **53/53**; full API suite **458 passed, 0 failed, 6 skipped** (464; the same Redis tests); web 6/6; `lint`, `arch`, `typecheck`, `openapi:check` passed, each run once, not as one `npm run ci`.
- Audit events written before `0040` still verify after it (the intact-chain scenario, with events longer than 64 characters).
- CI, PostgreSQL 19.0, `db:verify-migrations` and the concurrency tests were not run. Other `public` functions without a pinned `search_path` were listed, not analysed or tested at that point (see the next note).

**Session and redaction functions, 2026-11-30.** The 21 other functions without a pinned `search_path` were then read from the source; `redaction_once`, `app_current_tenant` and `app_current_user` were reproduced as affected by a proof of concept (outside the repository). Same machine and PostgreSQL 16.16:
- With the new tests against the previous revision of `0040`: **11 failed, 54 passed** (65). One of the 11 was a wrong expected count in the test itself, corrected afterwards.
- With the three functions fixed: `temp-shadowing.test.ts` **65/65**; full API suite **470 passed, 0 failed, 6 skipped** (476; the same Redis tests); web 6/6; `lint`, `arch`, `typecheck`, `openapi:check` passed, each run once. The proof of concept, rerun, was refused or captured nothing.
- The other 18 functions were judged not affected through `lsc_app` from the source only; not tested. CI, PostgreSQL 19.0, `db:verify-migrations` and the concurrency tests were not run.

**Migration runner and role password (MIG-01..11), 2026-12-01.** Local, Windows 11, throwaway servers only, working tree on `580a810`, uncommitted. PostgreSQL **16.16**: the new tests before the fixes **6 failed, 5 passed** (11; MIG-01..03 failed with `Migration 0002_audit_outbox_functions.sql failed`, MIG-05, MIG-08, MIG-09); after the fixes **11/11**; `npm run ci` passed once (API **481 passed, 6 skipped** for lack of Redis; web 6/6). `db:verify-migrations` passed on 16.16 and on 19.0 (40 migrations on an empty database; no upgrade path and no shadowing test on 19.0). Not run: CI, e2e, load, mutation, concurrency tests; MIG-08 has not run on Linux. `reset-app-password.ts` was exercised once by a script outside the repository, not by a repository test.

**Migration status command (MIG-12..17), 2026-12-01.** Local, Windows 11, throwaway servers only, PostgreSQL **16.16**, working tree on `eefd1ee`, uncommitted. The new tests before the implementation: **6 failed** (the function and the command did not exist); after: **6/6**. `npm run ci` passed once (API **487 passed, 6 skipped** for lack of Redis; web 6/6). Not run: CI, e2e, load, mutation, concurrency tests, PostgreSQL 19.0; the command has not been run against any long-lived database.

**Held registry, planner and source-level shadowing test (ADR-018, Proposed; first step of its Phase 1), 2026-12-01.** Local, Windows 11, no database and no PostgreSQL process, working tree on `7ce7393`, uncommitted. Run from `apps/api` with `node ../../node_modules/vitest/vitest.mjs run --config vitest.nodb.config.ts`, a configuration without the database global setup: **56/56** (3 files). `typecheck` of `@lsc/db` and `@lsc/api` and `eslint` on the six files passed; the `typecheck` script does not include `vitest.nodb.config.ts`, which was checked once on its own.
- Before the matching change, the new tests for a recorded held migration failed 2 (54 passed), and the one for number 0000 failed 1 (55 passed).
- **No protection yet:** `migrate()` does not use the planner, so `db:migrate` still applies `0040`. MIG-21, MIG-22 and MIG-27..33 of the P2 design (not kept in the repository) are not written.
- **Lower evidence than SHD-01 / SHD-02, not equivalent:** nothing here runs `0040`. Not checked any more: that PostgreSQL accepts it, any shadowing scenario before or after it, the reused connection, the plan under RLS, and owner, ACL, `proconfig` and trigger bindings in the catalog (only that the `0040` text holds no other statement). Bodies and headers are compared as source text, and the relation check knows only relations created or renamed by earlier migrations.
- Not run: any database test, the default Vitest configuration, the full suite, CI.

**Disposable-target checks (ADR-018, Proposed; step S2a of its Phase 1), 2026-12-01.** Local, Windows 11, Node 24.22.3, no PostgreSQL process, working tree on `7d51215`, uncommitted. The new tests against a stub that refuses nothing: **36 failed**; with the checks (and one test for the pinned hash added after): the no-database configuration **94/94** (4 files). A review then found that a junction above the tree was followed: the new test **failed 1** (94 passed) before the fix, **95/95** after. On the development machine `preflight()` accepted the real tree (20416 files) in about 2 s twice, with a warm file cache; a cold cache was not measured.
- The full manifest is not in git: `.local/pg16/edb-16.16-2/MANIFEST-FULL.sha256`. It was compared once with the bytes of every entry of the verified ZIP (20416 of each, none missing, extra or different), by a script outside the repository.
- Not covered: files changed after the check, libraries Windows loads from elsewhere, empty directories, reparse points other than junctions (not tested), and the earlier `MANIFEST.sha256` (executables and libraries only), which is not used.

**Windows provider of a disposable PostgreSQL (ADR-018, Proposed; step S2b of its Phase 1), 2026-12-01.** Local, Windows 11, Node 24.22.3, binaries under `.local/pg16/edb-16.16-2/`, working tree on `234b015`, uncommitted. Against a stub: the new no-database tests **21 failed**; of the server tests **3 failed and 4 were skipped** because their setup failed, so DSP-12..15 were never seen to fail on their own. With the provider: no-database configuration **121/121** (5 files); `vitest run --config vitest.harness.config.ts` **7/7**, run twice, about 18 s each; no `postgres` process and no `lsc-disposable-*` directory left afterwards. DSP-17 was written after the provider. A review then found that a child sees more than the five variables passed, and that Unix sockets were not checked: DSP-17 was rewritten to look at a real child, and the new socket check **failed 1** (122 passed) before it was added; after: **123/123** and **7/7** once, with `unix_socket_directories` empty on this build.
- A later review found that the directory was removed whenever `postmaster.pid` could not be read or named no process. The new no-database tests **failed 8** (125 passed) before the fix; after it **133/133** and the harness configuration **9/9** once. DSP-19 was not run against the old code, because it would have removed the directory of a running server.
- A further decision: after an attempted start, a missing `postmaster.pid` or an ended `pg_ctl` proves nothing, so the directory is kept. Against a stand-in with the earlier behaviour the new lifecycle tests **failed 16** (132 passed); with the lifecycle states, **148/148**, and the harness configuration **11/11** once. DSP-24 and DSP-25 were not run against the earlier code. In that run 7 clusters were initialised and 6 servers came up; the provider removed 3, and the tests removed by hand the 4 that it rightly kept.
- A preflight then found that a failed `fast` stop was followed by `pg_ctl stop -m immediate`. That fallback is removed: the directory is kept instead. The changed tests **failed 4** (145 passed) before the removal; after it **149/149** and the harness configuration **11/11** once.
- `embedded.ts` is unchanged. No migration was run. No API or shared test harness integrates the provider (only its own tests use it): the default, load and concurrency configurations still start PostgreSQL as before.
- Not covered: a killed process leaves its server and directory behind; a failure inside `initdb`; every failed or unverified start now leaves a directory, and possibly a running server, for a person to remove; the verified pid is the one in `postmaster.pid`, not proven to be the process that answered; child processes of a gone postmaster; a removal that fails part-way; retrying a failed cleanup; CI (the provider refuses Linux and the harness configuration is not run there).

**Single-transaction runner (ADR-018, Proposed; step S3a of its Phase 1), 2026-12-02.** Local, Windows 11, Node 24.22.3, PostgreSQL 16.16 disposable servers of the provider of DSP-08..25, working tree on `1432675`, uncommitted. Every test runs under the execution barrier of RUN-00: no query carrying the SQL of `0040` was sent, and a test fails if the barrier has to stop one.
- Before the change, only what cannot reach `0040` was run against the old runner: the guard tests against an empty stub **failed 23**, 9 passed (7 of them the barrier's, which does not depend on the runner), and RUN-01 against the old `migrate()`, with the first `CREATE TRIGGER` of 0002 blocked, **failed**: the old runner wrote the role and migration 0001 before it stopped at 0002 (the cluster-wide role was left on a server that must not have it). The other server tests were not run against the old runner, because it would have tried to apply `0040`; the barrier would have stopped it, but that path was not taken.
- After: `migrate-guard.harness.ts` **32/32** (no server), `migrate-run.harness.ts` **36/36**, about 60 s. 39 migrations in one transaction took about 1.3 to 1.8 s. The first run of the new server tests failed 17, all by mistakes of the tests (upper-case database names, a comparison with zero where the fixture itself was in the database, a guessed table name after 0006); a second run failed 1 (the guessed trigger name), replaced by a comparison with the database of RUN-02.
- A review of S3a found that the success messages were logged inside the same `try` as the transaction, so a logger that threw after COMMIT turned a committed run into "failed before COMMIT was sent; nothing was committed". RUN-08 **failed 2** against that code and passes after the fix; RUN-09 passed against the code before the fix too, because the behaviour was already there and was only untested at the level of a real server. After the fix: `migrate-guard.harness.ts` **33/33** and `migrate-run.harness.ts` **40/40**.
- A second review asked for three corrections: the RUN-08 row above (it claimed a branch no test reaches), a server left running when the first of two failed to stop in the final cleanup (the unit test of `stopAll()` **failed** against the one-after-the-other version), and an assertion after every test that the barrier saw that test's runner (it was made only in RUN-01, RUN-02 and RUN-08). After them: `migrate-guard.harness.ts` **36/36**, `migrate-run.harness.ts` **40/40**. `disposable-server.harness.ts` (step S2b, committed) stops its two servers one after the other too; it was not changed.
- **A way to run the SQL of a migration that does not go through `migrate()`:** MIG-14 in `migrate-status.test.ts` used to apply `all.slice(0, -1)` of the migration files by hand, which would have included `0040` once a `0041` existed. **Fixed in S3b (2026-12-03):** MIG-14 now takes its list from the planner with `stopBeforeHeld`, has no `slice(0, -1)`, and never executes `0040` or anything after the held migration. MIG-13 and MIG-14 have not run since the rewrite (see MIG-12..17); HYG-01 guards against the pattern coming back.
- The advisory lock is per database; the role `lsc_app` is per cluster, so two runs on two databases of one cluster are not kept apart until S4.
- **Not covered:** a real standby (the judgement is tested alone); a pooler or proxy such as PgBouncer; objects other than relations, routines and types in `public`; a negative path of the check that the session still holds the lock before COMMIT; the barrier works inside this process only (a child process needs it preloaded, which S3c has to do); the barrier recognises `0040` by content, because the runner writes the name after the SQL.
- **Expected to fail until S2c, from the source and not run (S2c changed `global-setup`, `isolated-database`, MIG-01..03 and MIG-08; see the S2c note below). Still failing by design:** `db:verify-migrations` (S5) and the CI jobs that call `migrate()` or `npm run db:migrate` (S8), which call `migrate()` without `stopBeforeHeld`.

**Status of a migration run (ADR-018, Proposed; step S3b of its Phase 1), 2026-12-02 and 03.** Local, Windows 11, Node 24.22.3, PostgreSQL 16.16 disposable servers, working tree on `1432675`, uncommitted. Under the execution barrier throughout: no query carrying the SQL of `0040` was sent.
- `migrate()` and status now share one private module (`migrate-inspect.ts`) for the reads and refusals before the plan, in one order, and the planner of S1; status only observes the lock. The reviewed runner was changed to use it: RUN-00..10 are run again below.
- Before the change: STA-01 and one STA-09 case passed against the old status, and **15 failed** (it had no prediction, no held, no fingerprint, no session). HYG-01 **failed** on `migrate-status.test.ts`. After: `migrate-status.harness.ts` **17/17**, `migrate-run.harness.ts` and `migrate-guard.harness.ts` again **76/76**, the no-database configuration **159/159**.
- Status mistakes found by the tests while writing: `pg_catalog.current_user` (a keyword, not a function), which failed all 17 once.
- **Not run when S3b was written (they ran in the S2c suite below, and passed):** `migrate-status.test.ts`, which MIG-13 and MIG-14 changed in: the default configuration could not start until S2c. (The CLI test MIG-17 moved to `migrate-cli.harness.ts` in S3c, and the new fields are printed by the CLI since then.)
- **Not exercised by a real database state (STA-05):** the `would_apply` outcome of status, where no held migration is pending. Every state STA-05 builds has the held file pending, recorded or refused first, so that branch is covered by typecheck and the pure logic only, not by a runtime PASS. No fixture or test was added for it.
- **Not covered:** status on a real standby or through a pooler; a database whose history cannot be read by the role that runs status (reported as `SCHEMA_STATE`, not tested with a restricted role); the prediction is as of the moment it reads, and a session that takes the lock a moment later is not seen.

**The migration commands (ADR-018, Proposed; step S3c of its Phase 1), 2026-12-03.** Local, Windows 11, Node 24.22.3, PostgreSQL 16.16 disposable server, working tree on `1432675`, uncommitted. Every command ran as a child process behind the execution barrier (`support/held-barrier-preload.ts`, which sets `__dirname` and then imports the unchanged `held-barrier.ts`); each child wrote a report that every test reads: armed, saw this run's traffic, 0 trips. No query carrying the SQL of `0040` was sent. The default API suite and the migration of the development database were not run.
- Result: `migrate-cli.harness.ts` **8/8**; the no-database configuration **169/169** (the 159 before, plus `migrate-cli-args.test.ts` 9 and `held-barrier-child.test.ts` 1); `docs.test` 4/4; typecheck and lint clean. The other harnesses were not run again: nothing they test was changed.
- **Repair after review (same day):** a usage error no longer echoes the value of the argument (it could be a connection string); the status and the refusal lines of the commands print the refusal code once and name `--stop-before-held` instead of the option of the code; the title of CLI-07 says it tests `db:migrate`. After it: the no-database configuration **172/172** (ARG-05, EXIT-04, CLI-A3 added), typecheck and lint clean. `migrate-cli.harness.ts` was changed too (new assertions in CLI-01 and MIG-17 for the wording, the title of CLI-07) and was run again on a new PostgreSQL 16.16 disposable server after the repair: **8/8**, 0 trips, 0 postgres processes and 0 temporary barrier directories left.
- Exit codes are a contract with whoever runs the command: 0, 1, 2, 3, 4 as in EXIT-01. Stopping before the held migration, when the operator asked for it, is 0, so a caller must read the notice (or call status) to learn that the database is not complete.
- **Not covered:** exit code 4 (`OUTCOME_UNKNOWN`) and a `MigrationFailed` from a migration that fails halfway were not produced through the command: they are covered only as the mapping of EXIT-01 (the runner itself is covered in RUN-xx). The `npm run` wrapper, its `--env-file-if-exists=../../.env` and the forwarding of `-- --stop-before-held` on Windows were not run: the tests start `node` on the file, as MIG-17 always did. The library still words its refusal with "Use stopBeforeHeld" (the option of the code); the commands show the flag instead, by replacing that text where they print it, so a different wording in the library would show up unchanged until EXIT-04 is updated. The CI workflow and the local development flow still call `db:migrate` without the flag and are refused while `0040` is pending (S8, S10).
- The barrier in the child patches `pg.Client.prototype.query`, like the one in the parent; it does not see SQL sent by anything that does not go through it (`psql`, a restore).

**The default API configuration on a disposable server (ADR-018, Proposed; step S2c of its Phase 1), 2026-12-03.** Local, Windows 11, Node 24.22.3, PostgreSQL 16.16 disposable servers, working tree on `8c609f5`, uncommitted. No SQL of `0040` was sent: the execution barrier is installed in the process of the global setup and in every worker (`held-barrier-setup.ts`), and every `migrate()` of the setup helpers runs with `stopBeforeHeld`.
- **Changed:** `global-setup.ts` starts the disposable provider (S2b) instead of the embedded PostgreSQL 19 or `TEST_DATABASE_ADMIN_URL`, migrates to the file before the held one, prints the server version number, system identifier, port and data directory, and reports the directories of earlier servers (read only). `isolated-database.ts` and MIG-01..03 pass `stopBeforeHeld` (MIG-01 and MIG-03 now expect the files before the held one). MIG-08 moved to `app-role-password.harness.ts` on the provider. `vitest.config.ts` has the barrier as a setup file.
- **Run:** no-database configuration **176/176** (172 and the four `leftovers.test.ts` tests); `docs.test` 4/4; typecheck and lint clean; `app-role-password.harness.ts` (MIG-08) **1/1**, 18 s (its first run failed on my mistake: the database name `role` is refused by the provider, which requires `lsc_test_*`; fixed, run again). **One run beyond the list of checks, disclosed:** the two default-configuration files `app-role-password.test.ts` (MIG-04..07) and `migrate-runner.test.ts` (MIG-01..03), **7/7**, 35 s, which is the first time the new global setup, the setup file and `isolated-database` paths ran: server_version_num `160016`, system identifier `7714778374366377524` in that run, the stop notice of `stopBeforeHeld` printed, 0 trips. No migration history was recorded for it. After each run: 0 postgres processes and 0 provider directories.
- **The full API suite, run once on founder order (01:47–01:49, 141 s of test time, default configuration, working tree on `8c609f5` plus the uncommitted S2c files):** **596 passed, 0 failed, 6 skipped** (602 tests in 65 files: 64 passed, 1 skipped). **The 6 skipped are not passed:** `queue.test.ts` QUE-01..05 (5) and `rate-limit.test.ts` RATE-04 (1), all of which need Redis, which was not available. The server was provider-proven: `server_version_num` 160016, system identifier `7714780184838307224`, 127.0.0.1:56516, data directory `lsc-disposable-9nEaNl\data` (printed by the setup). Migration history of the shared database, read by the setup: **before** the setup, no history table; **after** the setup, **39 recorded** (`0001_foundation.sql` to `0039_function_execute_privileges.sql`), `0040` not recorded; **after the run**, the same 39, `0040` not recorded. The barrier stopped nothing in any worker or in the setup. This includes MIG-12..16, so **MIG-13 and MIG-14 ran for the first time since they were rewritten, and passed**, and `outbox.test.ts`, `stale-functions.test.ts`, which use `isolated-database`. MIG-17 and the other harness tests are not part of this configuration. After the run: 0 postgres processes, 0 provider directories. It is **not the gate of S6**, ran no Phase 11 reproduction and no load test, and was run once and not repeated.
- **Not run:** the Phase 11 concurrency and the load configurations, which share the global setup (the comment of the concurrency configuration still says "embedded PostgreSQL"); the six skipped tests above, so queues and the Redis rate limiter have no evidence from this run. A full run with Redis, and the Linux/CI run, are for later steps.
- **Limits:** Linux and CI cannot start this configuration (the provider is Windows only and refuses `TEST_DATABASE_ADMIN_URL`) until S8. The teardown path of a server that cannot be stopped (`CLEANUP_FAILED`) is written (it reports and removes nothing) and was not made to happen. `leftovers.ts` can tell a PostgreSQL process from another one only on Windows (`tasklist`; elsewhere it says unknown), signals nothing, and cannot tell a leftover from a run in progress. Databases made by `isolated-database` are made by SQL and are not in the registry of the provider; they go with the server.

**The pure role policy and the reader of the role catalog (ADR-018, Proposed; step S4.1 and S4.2A of its Phase 1), 2026-12-03.** Local, Windows 11, Node 24.22.3, PostgreSQL 16.16 disposable server, working tree on `874fd13`, uncommitted. No migration and no SQL of one was sent; the execution barrier was installed for the harness; it stopped nothing, and whether it saw traffic was not asserted (the harness checks only that nothing was stopped). `migrate()`, `status()` and the CLI are **not changed**: they still create the role and still use administrative URLs. Nothing here is S4.2B or S4.3.
- **Run:** `npm run test -w @lsc/db` **166/166** (94 role-policy, 72 role-catalog; this configuration is new: `packages/db/vitest.config.ts` and the `test` script, no global setup and no database); `role-catalog.harness.ts` **17 passed, 1 skipped (RC-11)**, 31 s; typecheck of `@lsc/db` and `@lsc/api` and ESLint on every file of S4.2A clean. After the runs: 0 postgres processes and 0 provider directories. The first two harness runs failed on **my own test mistakes**: the reader was called outside a transaction block (so it answered "not assessable", as it must, and my guard stopped the rest), and one check after a `ROLLBACK` had the same fault; the reader was right both times, and its documentation now says that the caller opens the transaction.
- **Root `npm test` and CI:** the root script is `npm run test --workspaces --if-present`, so the new script of `@lsc/db` is picked up and so is the CI step `Tests (api + web unit)` (`npm test`). The same command also runs the whole API suite and the web tests, so it was **not run** here. The harness is not part of any script or of CI.
- **What was shown about visibility:** with the same statement, the superuser, a non-superuser with CREATEROLE and `lsc_app` get the same answer to the character, including 1,109 membership rows and all three options. That is for PostgreSQL 16.16 on one disposable cluster, on the state that the test built. It does not show what a hosted server with its own restrictions shows, and it does not change that `migrate()` and `status()` use an administrative URL.
- **Fail closed, by construction and by test:** a query that fails, an answer that is not one row, a name or option that did not come back, a server before 16, a savepoint that cannot be made or released: all "not assessable", never an empty list and never "role missing" (that comes only from a read that worked and found no role). The error text of the server is not kept, only its SQLSTATE. The reader never begins, commits or rolls back the caller's transaction; a transaction that was already in error cannot be recovered by it and it says so.
- **Not run / not verified:** RC-11, the automatic grant made by a real `CREATE ROLE` by a non-superuser (the server's `createrole_self_grant` is empty and was not changed, as instructed); the grant that PostgreSQL 16 makes by default to such a creator was therefore **not observed**, only a grant of the same shape made by hand. Any server other than 16.16, and a server before 16 (refused by a fake answer only). A concurrent grant while the reader runs: one statement has one snapshot by the semantics of SQL, and no test of a race was written. The full API suite, the Phase 11 configurations and the load tests were not run. `migrate()` and `status()` do not call the reader yet (S4.2B), so nothing in the runner refuses a bad role yet.

### 2.4 Audit, outbox, queues
| ID | Test | Status |
|---|---|---|
| AUD-01..07 | Chain, gap-free under concurrency, forged fields ignored, append-only (app and superuser), tamper (edit, delete) detection | ✅ 2026-11-27 |
| OBX-01..03 | Rollback discards; exactly-once with concurrent relays in the right tenant context; retry → dead letter | ✅ 2026-11-27; CI #119 2026-11-30: the log shows `outbox.test.ts` passing with 3 tests (mapping to OBX-01..03 from the source). Own database since 2026-11-30: confirmed from the source and test setup, not shown by the log |
| ANC-01 (10.7) | Audit head anchored once per change; write-once store (same anchor = no-op, another hash refused, read-only files); per shop; verify endpoint reports the anchors | P10 (10.7) |
| ANC-02 (10.7) | A consistent rewrite (edit + every later hash recomputed by a superuser) passes `audit_verify_chain` but fails against the anchor | P10 (10.7) |
| ANC-03 (10.7) | A cut tail passes the recomputation, but the anchored event is missing | P10 (10.7) |
| ANC-04 (10.7) | Production refuses the simulated anchor store and defaults to disabled; the disabled path; anchor and tenant-path validation | P10 (10.7) |
| QUE-01 | Relay crash between publish and mark → no duplicate job (BullMQ jobId = event ID) | ✅ CI #4 2026-11-27 |
| QUE-02 | DLQ after max attempts; audited manual replay | ✅ CI #4 2026-11-27 |
| QUE-03 | Job re-establishes the tenant context; a payload for tenant B can't touch A | ✅ CI #4 2026-11-27 |
| QUE-04 | Scheduled job runs once per schedule under multiple workers | ✅ CI #4 2026-11-27 |
| QUE-05 | Redis loss → jobs rebuilt from the outbox | ✅ CI #4 2026-11-27 |

### 2.5 Ingestion, orders, export, shipping, automation
| ID | Test | Phase |
|---|---|---|
| PRD-01..07 | Catalog: decimal-string money, SKU unique per shop with rollback, If-Match 428/412, RBAC, status filter, sellable_qty ≥ 0 | P6 (6.1) |
| CUS-01 | Vietnamese phone normalization (all spellings) and masking | P6 (6.2) |
| CUS-02 | PII ciphertext bound to tenant and field; tampering detected | P6 (6.2) |
| CUS-03 | Phone lookup hash deterministic per shop, different across shops; keys must differ | P6 (6.2) |
| CUS-04 | No clear-text phone/address in DB rows or audit records | P6 (6.2) |
| CUS-05 | Invalid phones and province/ward/district codes → 400 | P6 (6.2) |
| CUS-06 | Find by phone in any spelling; masked lists; another shop never matches; LIKE wildcards escaped | P6 (6.2) |
| CUS-07 | Platform identity unique per shop (409), reusable across shops | P6 (6.2) |
| CUS-08 | One default address; archive clears it; If-Match; location change resets validation | P6 (6.2) |
| CUS-09 | Detail read audited; phone update re-encrypts; stale version 412; phone can be cleared | P6 (6.2) |
| CUS-10 | Ciphertext copied into another shop fails closed (no data returned) | P6 (6.2) |
| PAY-01 | Recorded payment is PENDING and never reduces COD; projection stored (COD-04) | P6 (6.6) |
| PAY-02 | Deposit → remaining balance; fully paid → 0; unpaid → full, through the API (COD-01..03) | P6 (6.6) |
| PAY-03 | Separation of duties in the use case and in the database (L-4) | P6 (6.6) |
| PAY-04 | Provider reference once per shop (L-2, COD-05) | P6 (6.6) |
| PAY-05 | Refund pending blocks; verified refund (COD-07); reversal to zero (COD-06); cap in use case and trigger (L-7) | P6 (6.6) |
| PAY-06 | Ledger append-only: immutable facts, forward-only status, events, no DELETE (L-1) | P6 (6.6) |
| PAY-07 | Rejected payment ignored; overpayment flagged (COD-08) | P6 (6.6) |
| PAY-08 | An order holding money cannot be cancelled (FR-ORD-4) | P6 (6.6) |
| PAY-09 | Idempotency-Key required and replayed (L-3); money input validation | P6 (6.6) |
| PAY-10 | Summary lists counted and ignored transactions with reasons | P6 (6.6) |
| QR-01..04 | CRC-16 check value; payload TLV/fields/CRC (property, 10k, under the §1 property gate; a round trip with valid inputs only, it does not show that a parser withstands invalid input); order reference extraction; VietQR through the API (payee required, outstanding default, cap) | P6 (6.8) |
| REC-00 | GENERIC_CSV parsing: UTC+7 dates, separators, debits, row-numbered errors | P6 (6.8) |
| REC-01 | LSC ref → proposal; nothing counts until a different person confirms; COD drops after | P6 (6.8) |
| REC-02 | Amount + time proposal of an existing pending payment | P6 (6.8) |
| REC-03 | Same file once; overlapping lines skipped (D-3) | P6 (6.8) |
| REC-04 | Unknown ref → MISMATCH; several candidates → UNMATCHED; debits ignored | P6 (6.8) |
| REC-05 | Rejecting a proposal rejects the import-created payment | P6 (6.8) |
| REC-06 | Malformed statement refused with the line; nothing stored | P6 (6.8) |
| POL-01 | Safe defaults for every key | P6 (6.9) |
| POL-02 | Strict values: no unknown fields (no hard-rule override), no auto-verify without auto-match, unknown keys, permission | P6 (6.9) |
| POL-03 | Nothing changes until the shop owner approves; one open proposal; immutable versions; outbox event | P6 (6.9) |
| POL-04 | Calculator follows the shipping policy (COD-14 via API); fully paid stays 0 (COD-13); projections refreshed by the consumer; history | P6 (6.9) |
| POL-05 | Required deposit → DEPOSIT_PENDING and blocked | P6 (6.9) |
| POL-06 | Auto-match: MATCHED but still PENDING; COD unchanged | P6 (6.9) |
| POL-07 | Owner-approved auto-verify counts at once; never when the approving owner recorded the payment | P6 (6.9) |
| SPEC-01..51 | FIN-1 example-based specification: every output field, status branches, reason order, D-2 boundaries, validation, hash sensitivity | ✅ CI #28 |
| MUT-01 | Mutation score ≥ 90 % on the financial calculator (Stryker; build breaks below) | ✅ CI #28 (94.78 %) |
| DEMO-06 | Phase 6 gate: comment → order → VietQR → statement → confirmation → COD breakdown via the API | ✅ CI #28 |
| CMT-01 | Duplicate webhook/comment event → one record | P6 (6.3 webhook, 6.4 comment) |
| CMT-02 | Ordering uses the platform timestamp, not arrival | P6 (6.4) |
| CMT-03 | An edited comment does not create a second order | P6 (6.4) |
| CMT-04 | Webhook replay outside the window → rejected; bad signature → 401 | P6 (6.3) |
| INT-01 | Real platform refused below SANDBOX_VERIFIED; simulators never bound in production; SIM-02 guard on new tables | P6 (6.3) |
| INT-02 | Secrets write-only, sealed, unreadable by lsc_app, reveals logged | P6 (6.3) |
| INT-03 | A page is active in one shop only; generic refusal | P6 (6.3) |
| INT-04 | Unknown/disconnected pages ignored and nothing stored; secrets revoked | P6 (6.3) |
| INT-05 | Tenant B page events never reach tenant A | P6 (6.3) |
| CON-01 | Consent append-only; latest decision is current | P6 (6.3) |
| CMT-05 | Stock allocated by comment order under concurrency | P6 (6.4) |
| CMT-06 | CSV paste: quoting, timestamps, header validation | P6 (6.4) |
| LIVE-01 | Livestream lifecycle; comments need LIVE; `livestream.ended` emitted | P6 (6.4) |
| PRS-01..07 | Parser: orders, review reasons, chit-chat, phone extraction, never throws + deterministic (10k), ORDER always a lineup variant with sane quantity (10k), edit re-parse | P6 (6.4) |
| REV-01 | Review: create the line or dismiss; closed items final | P6 (6.4) |
| WHK-01 | Signed simulated webhook → comment → order line, exactly once | P6 (6.4) |
| ORD-01 | Idempotent order creation per comment | ✅ CI #15 |
| ORD-03 | One comment never becomes two items; the losing order rolls back | P6 (6.5) |
| ORD-04 | Delivery address is a frozen encrypted snapshot; no PII in rows or lists | P6 (6.5) |
| ORD-05 | Confirm needs If-Match, address, items; versions bump; outbox events | P6 (6.5) |
| ORD-06 | Money validation: no JSON numbers, discounts within the subtotal (calculator-enforced) | P6 (6.5) |
| ORD-07 | Another shop's variant/customer cannot be ordered | P6 (6.5) |
| STK-01 | Reservation at the server-side price; calculator money as strings | P6 (6.5) |
| STK-02 | Short stock → WAITLISTED (no partial), confirmation blocked, retry on quantity change | P6 (6.5) |
| STK-03 | 12 concurrent orders on 5 units → exactly 5 reserved, never negative | P6 (6.5) |
| STK-04 | Quantity change, removal, cancel return stock; short increase changes nothing | P6 (6.5) |
| ORD-02 | An order edit invalidates the affected export version | ✅ CI #38 (moved from P6 at acceptance) |
| EXP-01..03, EXP-08 (version level) | Every order exactly once; fully paid COD 0 (COD-09); deposit remaining (COD-10); change → STALE → v(n+1); payment, cancellation and policy re-checks; immutable, sealed rows | P7 (7.4) |
| CON-01..05 | Consolidation: late arrival wins stock back by platform time, once per livestream; CONFIRMED keeps stock; needs ENDED + manual runs; pending comments processed; summaries refreshed | ✅ CI #29 |
| EXP-05, EXP-06, EXP-09, EXP-11 | Writer level: formula injection stored as text; phone leading zero; 10k rows within time and heap budget; simulated banner; read back with an independent library | ✅ CI #35 (writer level) |
| EXP-01..04, EXP-07, EXP-10, EXP-11 (file level) | File A partition and Statistics reconcile; fully paid COD 0 and deposit remaining in the file; GENERIC_CARRIER v1 golden file cell by cell; stored checksum = downloaded bytes, audited download; invalid rows excluded and listed; simulated banner on every sheet; superseded versions get no new files | P7 (7.5) |
| APR-02, APR-07, APR-09, APR-10 (basis), V-1..V-9, SoD-2 | Approval gate without carriers: refusals (permission, stale hash, ineligible / unknown items, missing reason) record nothing; APPROVE_ALL record of §5 with audit and outbox; one decision per version; idempotent replay and conflict; an edit after approval invalidates the decision and v2 needs a new one; a payment verified before the stale check is caught by the live re-hash; DB trigger refuses a decision on a non-pending version; SoD-2 refusal and the owner-approved waiver; chain verifies. APR-04 by the cross-tenant suite. APR-01/03/05/06/08 need carrier submission (Phase 8) | P7 (7.6) |
| E2E-04, E2E-05, FMT-01/02, NAV-03 | Browser, against the real API, worker and PostgreSQL: livestream end → worker builds v1, files and the request → a shop manager reviews (COD 0 / remaining / full, total, ineligible order not selectable), downloads File A whose checksum header equals the shown SHA-256, approves → PARTIALLY_APPROVED with outcomes; order staff sees no controls. Money formatting is exact text beyond 2^53; the inbox needs batches.read | P7 (7.7) |
| APR-08 (gate) | An operator without the batches.approve scope gets 403 on a decision; E2E-04 runs on a simulated channel and shows the banner (the Phase 7 gate demo) | P7 (gate) |
| NTF-01, NTF-02 (7.8) | Approvers get one notification per approval.requested event (idempotent), staff and shop admins without batches.approve get none; staff get the decision, the decider does not; approvers get the invalidation; no buyer data in texts. A user reads only their own (404 otherwise), read-all, read_at set once, facts immutable. E2E-04 follows the notification from the badge to the batch | P7 (7.8) |
| EXP-01..12 | See EXCEL_EXPORT_SPECIFICATION §8 (file-level and batch-level cases with 7.4–7.5) | P7 |
| ADDR-01..04 | Valid / needs review / invalid / carrier mapping missing (pure rules) | ✅ CI #33 |
| ADDR-05..08 | Bundled dataset (34 / 3,321, NOT_VERIFIED); real orders validated and logged; per-carrier mapping; reference data read-only, logs append-only | ✅ CI #33 |
| SIM-04, CAR-01..03 (8.1) | No simulator in production and no real adapter bound; real account refused (INTEGRATION_NOT_VERIFIED); pickup sealed; simulator contract: one order per client code, duplicate refused, lookup FOUND/ABSENT, every scripted fault reproduces; another shop's account 404 | P8 (8.1) |
| APR-01/02/03/05, COD-11/12, DB-4/5/6, SHP-01..04 (8.2) | SubmitApprovedItem against the simulator, zero calls counted: not-approved / unknown items refused, forged inserts refused by the trigger (DB-4, DB-6); one waybill per item, a rerun calls nothing; a payment verified after approval is caught before the call and the decision invalidated; lost answers looked up, never resent; 5xx retried, rejections final; garbled answers resolved; COD mismatch flagged and alerted; audit chain verifies | P8 (8.2) |
| FR-SHP-2, APR-06, E2E-06 (8.3) | Dispatch queues one job per approved item and ends SUBMITTED with one waybill each (idempotent, one round at a time, shipments.dispatch only); a retryably failing item ends the round PARTIALLY_SUBMITTED and retry-failed resubmits only it; a final rejection is not retried; an invalidated version cannot be dispatched; E2E-06 dispatches through the real worker under a 5xx and a lost answer and finds exactly one simulator order per approved item | P8 (8.3) |
| TRK-01..03, SHP-04 (shipment), POST_SUBMISSION (8.4) | State machine (pure and in the database); one shipment per success, idempotent; polling applies events in time order and a re-poll stores nothing twice; a late event is history and never moves the status back; an impossible jump and an unknown status open exceptions, the status stays, a person with shipments.dispatch resolves them; a COD mismatch opens an exception; a payment verified after shipping opens POST_SUBMISSION_FINANCIAL_CHANGE once | P8 (8.4) |
| EXP-12 (8.5) | Portal result import: only approved, not yet submitted items match; rejected, unknown, duplicated, unreadable rows, already submitted orders and reused waybills are listed, never applied; partial imports leave PARTIALLY_SUBMITTED; a portal COD difference is flagged; same file refused; exact bytes stored; audited; an imported item is never sent again by the API path; invalidated versions accept nothing | P8 (8.5) |
| REM-01..04 (8.6) | Statement parsing (fee / net derived, must add up, whole đồng); exact comparison beyond 2^53; each line settled against a delivered shipment: matched, short (exception), not delivered, unknown, duplicate, unreadable; fees apart; totals; MISSING lists unpaid deliveries; settled once (DB) and file imported once; differences CHECKed in the database; the order ledger untouched | P8 (8.6) |
| SHP-01 | Timeout → UNKNOWN → lookup → no duplicate. **Asserts today's behaviour only:** an ABSENT lookup (simulator) always becomes FAILED_RETRYABLE and is resent; a lookup outage leaves UNKNOWN, with no threshold. It is not evidence that the Phase 11 design of ADR-016 (Y-1, Y-2) is implemented; that design is ONE-50 … ONE-52 (📝) | P8 |
| SHP-02 | 5xx retry only when retryable. **Asserts the old behaviour only:** a retryable 5xx is resent without a lookup. It is not evidence of the Phase 11 rule (W-1). When Phase 11 is implemented this test must be changed to match ONE-56 and ONE-57 (📝) | P8 |
| SHP-03 | Malformed response → UNKNOWN | P8 |
| SHP-04 | COD readback mismatch alert | P8 |
| TRK-01..03 | Valid transitions, invalid → review, out-of-order events | P8 |
| FUP-01 | Escalation 1 → 2 → 3 → staff: starts after idleHours at a trigger status; one carrier request per level with its wait; then handed to staff and managers notified in-app | P9 (9.5) |
| FUP-02 | Stop on delivered/cancelled/returned/resolved/account withdrawn; nothing sent afterwards; no restart without new carrier activity | P9 (9.5) |
| FUP-03 | No send after stop: the run re-checks under lock (a delivered shipment whose consumer has not run is not contacted); the DB refuses a late attempt; a concurrent resolve leaves no attempt newer than the stop | P9 (9.5) |
| FUP-04 | No authorized channel → staff task: a portal-recorded shipment gets a STAFF_TASK and is handed to staff, nothing automated is sent | P9 (9.5) |
| AI-02..06 (9.1) | The AI module cannot reach money/approval/shipping/audit (dependency rule + source scan); thresholds auto-accept / review / reject, nonsense confidence reviewed; strict output schema, an invalid output is reviewed and can only be rejected (use case + CHECK); no provider → rules; masking of phones, e-mails, account numbers and names, the provider sees only masked text, the log keeps hashes only; thresholds from the owner-approved policy | P9 (9.1) |
| AI-01, AI-03/05 in the pipeline (9.2) | A comment saying it was paid becomes at most an order line: payment status UNPAID, no ledger row; a proposal carrying payment fields is rejected by its schema; no provider → unchanged review; a confident proposal → line via the rule parser and catalogue, audited as system:ai, the commenter's name never sent; low confidence waits, a person accepts and the line is added as that person, idempotently; "not an order" → NO_INTENT; an unknown code → review, never guessed | P9 (9.2) |
| AI-01 | "Paid" message/screenshot doesn't change payment status | P9 |
| MSG-01 (9.3) | Templates use known variables only; rendering fills every one or refuses; COD text comes from the calculator's decimal string; versions are immutable; marketing is never low-risk | P9 (9.3) |
| MSG-02 (9.3) | Consent: the latest record per purpose and channel wins; none = no | P9 (9.3) |
| MSG-03 (9.3) | A send without consent (or after withdrawal, or on another channel) is REFUSED and recorded; with consent a person sends (clipboard text / simulated delivery, outbox event); a decided message is final; the text is stored sealed | P9 (9.3) |
| MSG-04 (9.3) | AI rewording sees the template only (no name, phone, amounts); a draft changing the variables falls back; an AI draft can never be sent automatically (DB CHECK) | P9 (9.3) |
| FR-MSG-3 (9.3) | Automatic send only for an owner-allowed LOW-risk template on an automatic channel, consent checked; audited as system:messaging | P9 (9.3) |
| AI-02 | AI cannot approve | P9 |
| AI-03 | Low confidence → review | P9 |
| AI-04 | Schema-invalid output rejected | P9 |
| AI-05 | Provider missing → rules fallback | P9 |
| AI-06 | PII masked in prompts | P9 |
| RSK-01 | One failed delivery ≠ high risk — whatever its weight; minNegativeEvents < 2 is refused by the policy schema and floored in code; too little history caps HIGH at MEDIUM | P9 (9.4) |
| RSK-02 | The score is the sum of the listed contributions (kind, weight, reason); the window and owner-approved weights apply; shipment outcomes become one event each, idempotently | P9 (9.4) |
| RSK-03 | No fraud label anywhere in the output; HIGH only suggests (call, deposit); customer, orders and payments untouched; events append-only | P9 (9.4) |
| DSH-01 (9.6) | Every dashboard figure equals an independent count of the shop's own source tables over the same period (tenant B never counted) | P9 (9.6) |
| DSH-02 (9.6) | Dashboard COD, outstanding and payment-status counts equal the sums of each open (not cancelled) order's live financial view (calculator); decimal strings | P9 (9.6) |
| BIL-01 (9.7) | Every shop (old and new) has an active plan; default UNLIMITED with no price set; only analytics.read reads it | P9 (9.7) |
| BIL-02 (9.7) | Orders, sent messages and provider AI calls are metered once each by the database; metered orders = orders created in the Vietnamese month; rules-only AI is not metered; usage is read-only for the app | P9 (9.7) |
| BIL-03 (9.7) | Channel and seat limits are hard: 409 PLAN_LIMIT_REACHED from the API, refused by the database too | P9 (9.7) |
| BIL-04 (9.7) | Orders per month is soft: an order over the limit is still created and reported as overLimit | P9 (9.7) |
| DSH-03 (9.6) | The risk watch lists customers scored by the risk rules, with suggestions only; reading is permissioned (analytics.read) and audited | P9 (9.6) |
| SIM-01 | Production boot refuses simulators | ✅ CI #4 |
| SIM-02 | DB rejects simulated rows in production | ✅ CI #4 |
| SIM-03 | Exports show the simulated banner | P7 |
| SR-01..05 (10.1) | Security review regressions: same-origin CSP (no eval in production); notes with contact data refused (never reach the audit); bodies up to the largest accepted input reach validation, larger ones get 413; hardening headers on every API response | P10 (10.1) |
| LOAD-01 (10.2) | NFR-2: 50 comments/s for 60 s through signed webhooks (open loop): all accepted, p95 < 300 ms, zero loss, every ordering comment an order line, backlog drained < 30 s; own CI job, figures in the job summary | P10 (10.2) |
| LOAD-02 (10.2) | NFR-3: File A and File B (2,000+ shippable rows each) in < 60 s | P10 (10.2) |
| WHK-02 (10.2) | Concurrent webhooks of one livestream never deadlock: the livestream is locked before the comment insert (deadlock found by LOAD-01) | P10 (10.2) |
| FAIL-01 (10.3) | DB connections killed every 150 ms while 400 comments are processed by 4 consumers; failed events redelivered: every event processed once, one order line per comment, stock = initial − reserved, audit chain verifies; and **no uncaught exception** (a connection dying while checked out must not crash the process) — vitest fails the job on any (load job, alone) | P10 (10.3) |
| FAIL-02 (10.3) | Every idle app connection terminated by the server: the process survives (pool error handler) and the next requests succeed (broken clients are discarded) | P10 (10.3) |
| FAIL-03 (10.3) | Redis unreachable: the shared rate limiter answers from its per-instance fallback, at once, and still limits | P10 (10.3) |
| DSR-01 (10.5) | Export: one decrypted JSON package (addresses, orders with ship-to, payments, comments, messages, consents); recorded with counts only; audited | P10 (10.5) |
| DSR-02 (10.5; changes in Phase 11) | **Today (code and test):** erase refused while an order is on its way (recorded). **Phase 11 target (O-16, X-7), not written:** the request is not refused for open orders; only their minimum data is kept, marked `OPEN_ORDER`. Both: owners/admins only; explicit confirmation | P10 (10.5) for today's behaviour; target 📝 |
| DSR-03 (10.5) | Erase pseudonymises once and for good (DB refuses any way back); money, payments and the audit chain intact; a later export shows markers only | P10 (10.5) |
| RET-01 (10.5) | Retention redacts raw text past its period once (idempotent), logs every run per category, never touches money or orders; a redacted message body is final | P10 (10.5) |
| RET-02 (10.5) | The retention policy is bounded (1–120 months) | P10 (10.5) |
| KMS-01 (10.6) | New PII sealed with the shop's own data key (v2), stored only wrapped; legacy v1 still opens; no cross-shop or cross-field opening | P10 (10.6) |
| KMS-02 (10.6) | KEK rotation re-wraps data keys without rewriting data; the old master key can then be destroyed and data still opens after a restart | P10 (10.6) |
| KMS-03 (10.6) | Data-key rotation: new writes use the new key, retired keys still decrypt and never come back; re-encryption moves current data and legacy v1 (idempotent, audited) | P10 (10.6) |
| KMS-04 (10.6) | Production needs DATA_KEKS (no derived KEK) and refuses the KMS simulator; KEK rotation window (two KEKs) works; wraps are bound to the tenant | P10 (10.6) |
| DOC-01 (10.8) | `.env.example` documents every configuration key and every environment variable the API reads | P10 (10.8) |
| DOC-02 (10.8) | Every ADR is in the ADR index with a status; the index links no missing ADR | P10 (10.8) |
| DOC-03 (10.8) | Every relative link in README, PROJECT_STATUS, CLAUDE.md and docs/ resolves | P10 (10.8) |
| DOC-04 (10.8) | Every `npm run` command in the README and the runbooks exists | P10 (10.8) |
| BKP-01 (10.4) | Restore drill (logical backup, `pg_dump -Fc` → `pg_restore` with the server's own tools, CI): same migrations, same row count in every table, every shop's audit chain verifies, RLS holds, the app on the restored copy recomputes every order's money to its stored summary and opens sealed PII; dump/restore times recorded. PITR (RPO) needs the hosting | P10 (10.4) |

### 2.6 Order confirmation, post-submission lock, payment rejection SoD ([ADR-016](ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md), Proposed)
Phase 11 ([plan](phase-11/PHASE_11_PLAN.md)). All rows are 📝: specified, not yet written. Rows that depend on an unresolved technical point of ADR-016 name it (T-n).

**D1 — content version and confirmation on approval**
| ID | Test | Status |
|---|---|---|
| CV-01 | Every content change bumps both `version` and `content_version` by one: ship address, shipping fee, order discount, `notes`, add, remove or change a line, ACTIVE/WAITLISTED reallocation, cancellation | 📝 |
| CV-02 | DRAFT → CONFIRMED (approval or manual) bumps `version` only; recording, verifying or rejecting a payment bumps neither | 📝 |
| CV-03 | The snapshot freezes `content_version` as `orderVersion`; `itemHash`/`content_hash` keep their shape (golden snapshot unchanged for an unchanged order) | 📝 |
| CV-04 | Migration backfill: every existing order gets `content_version = version`; every live export version stays fresh (`liveHash` = `content_hash`) right after the migration | 📝 |
| CV-05 | Database guard (R-02 option chosen by the founder): one content change raises `content_version` by exactly one, never two; `content_version` never decreases or jumps by more than one in one `UPDATE`; the content columns are those of T-6 | 📝 |
| CV-06 | An edit-and-revert (ABA) of an approved order is still caught by `stillFresh` (`STALE_ITEM`) | 📝 |
| CV-07 | Every write path of the R-01 inventory bumps `content_version` exactly as listed there; a path missing from the inventory fails the test (inventory kept as a table in the test) | 📝 |
| CV-08 | DSR erasure of a customer with a shipped order (R-03): the guard does not refuse the erasure, and the result matches the option the founder chose | 📝 |
| CV-09 | Rollback compatibility (R-06): with the migration applied, the previous API build still updates orders without a database error, and any snapshot it builds fails closed (`STALE_ITEM` / STALE), never passes stale content | 📝 |
| CV-10 | Migration on the restore-drill copy: duration of the `content_version` backfill recorded (T-5); migration failure leaves the schema unchanged (one transaction) | 📝 |
| CV-11 | One transaction that changes several lines and order fields of one order raises `content_version` by exactly 1; two transactions raise it by 2; a transaction that changes nothing in the content leaves it (R-02) | 📝 |
| CV-12 | Rollback simulation: statements of the previous build (`updateOrder`, `updateItem`, `addItem` SQL as `lsc_app`) still move `content_version` on every content change; none can change content without it (R-02) | 📝 |
| CV-13 | `lsc_app` cannot set `content_version` or `content_tx` (permission error), and a value supplied by a statement is overwritten by the trigger (R-02) | 📝 |
| CV-14 | The `order_items` trigger only touches the order of its own tenant (cross-tenant suite), refuses a change of `order_id`, and ignores changes of `updated_at` alone (O-01) | 📝 |
| CV-15 | A content change of `orders` without a `version` bump is refused by the database (R-02 point 3) | 📝 |
| CV-16 | No use case freezes a snapshot and changes the same order's content in one transaction (O-03); enforced by a test over the use-case list | 📝 |
| CV-17 | A transaction that changes a line without bumping `orders.version` cannot commit (deferred check); with `bumpVersion` it commits; the previous build's flow (line write, then `bumpVersion`) still commits (O-02) | 📝 |
| CV-18 | `version_tx` and `content_tx` cannot be written by `lsc_app`; `SET CONSTRAINTS ALL IMMEDIATE` before the bump fails closed (O-02) | 📝 |
| CV-19 | An `order_items` write in a transaction that holds the order lock succeeds without waiting; without the lock it acquires it; while another transaction holds it, it fails at once with `55P03`, never waits (O-04) | 📝 |
| CNF-01 | Approving one eligible order: CONFIRMED in the decision transaction; `version` +1; `content_version` unchanged; `order.confirmed` event and audit record carry the decision id; the recheck leaves the version alone | 📝 |
| CNF-02 | Approving several orders confirms each; the carrier submission that follows passes `stillFresh` (layer 2) and succeeds | 📝 |
| CNF-03 | A partial decision (`APPROVE_SELECTED`, or `APPROVE_ALL` with ineligible items) confirms only the approved orders | 📝 |
| CNF-04 | An ineligible order (e.g. `PAYMENT_REVIEW_REQUIRED`) is REJECTED in the decision and stays DRAFT | 📝 |
| CNF-05 | A repeated decision call: same Idempotency-Key → same answer; new key → `VERSION_NOT_CURRENT`; no second confirmation | 📝 |
| CNF-06 | A failure injected after `approval_items` are written rolls back everything: no decision, no item outcome, no CONFIRMED order | 📝 |
| CNF-07 | An order whose `content_version` moved after V-5 (concurrent edit committed under the decision) refuses the decision as `STALE_VERSION`; nothing is confirmed | 📝 |
| CNF-08 | A client holding the pre-approval ETag gets `412` on its next edit; after reloading it sees CONFIRMED | 📝 |
| CNF-09 | Manual confirmation needs `orders.confirm` (not privileged), bumps `version` only, makes no pending version STALE, and gives no carrier right (DB-4, layer 1) (T-1) | 📝 |
| CNF-10 | Concurrency: approvals racing order edits, payment verifications, consolidation and `MarkStaleVersions` never deadlock and never confirm stale content (T-3) | 📝 |
| CNF-11 | A CONFIRMED order is never set back to DRAFT: not by invalidation, a later REJECTED outcome or a new version, and no route or change-request kind does it; an unsubmitted CONFIRMED order can only be edited (new snapshot, re-approval) or cancelled; regression APR-01 … APR-10, CON-02, ORD-05, E2E-04/06 (X-5) | 📝 |
| CNF-12 | A payment verified on an approved order after V-5 and before the order lock (R-07): the outcome matches the option chosen (decision refused as `STALE_VERSION`, or decision kept and invalidated by the `payment.verified` recheck); in both cases no carrier call with the old COD | 📝 |
| CNF-13 | A statement import that auto-verifies a payment of an order under decision (R-08), run concurrently with `DecideApproval`: no deadlock; no carrier call with the old COD | 📝 |
| CNF-14 | `DecideApproval` and a MANUAL consolidation (`reallocate`) on the same livestream, with overlapping orders, run concurrently 50 times: no deadlock (R-05). Primary evidence: forced interleavings with each flow first, holding a shared order while the other arrives. The unforced series of 50 is supplementary. The unforced series records the number of runs in which the two transactions were open at the same time (from begin to commit) and, separately, the number in which one was seen waiting for another; neither number has a minimum, and no overlap ratio is required; a series with no overlapping run is not valid and cannot be `PASS`. Overlap in time does not show contention on the right lock; the forced cases do | 📝 |
| CNF-15 | A policy activation that changes COD, concurrent with a decision (R-09): the version goes STALE and no carrier call uses the old COD | 📝 |
| CNF-16 | A payment verified between `stillFresh` and the carrier call (R-10): the outcome matches the option chosen; after submission a `POST_SUBMISSION_FINANCIAL_CHANGE` exception is opened | 📝 |
| CNF-17 | Every flow that locks several orders (decision, consolidation, statement import) locks them by ascending `order_id`; a concurrency run of decision × import × consolidation on overlapping orders, 50 times, has no deadlock (R-05, R-08). Primary evidence: a forced interleaving for each pair of these flows, in each direction. The unforced series of 50 is supplementary. Lock-order cases observed at run time, one each for consolidation, statement import and decision: at least 3 shared orders with distinct `order_id`; the input in reverse `order_id` order; the lock state probed with `FOR NO KEY UPDATE NOWAIT`; the result is a mandatory assertion, and a wrong order is a `FAIL`; before a `PASS` the probe is shown to tell the locks of the target transaction from those held by the controlling transaction, and a lock state that cannot be determined is not a `PASS`. Statement import and decision are checked once R-08 and D1.5 are built. This proves the order only for the branches and data checked | 📝 |
| CNF-18 | M1: a change of money only (verified payment) or of content only, committed just before the decision takes the order locks, refuses the decision with `STALE_VERSION`; no decision, no item outcome, no CONFIRMED order (R-07) | 📝 |
| CNF-19 | PL1: an activation concurrent with a decision either waits for it or makes it wait; the decision never reads the default policy because the active row moved (O-06) | 📝 |
| CNF-20 | A COD-changing policy activation opens an exception for every carrier-locked order whose live COD differs from `cod_sent`, for every live carrier status, not only orders with a shipment (R-09, O-07) | 📝 |
| CNF-21 | Every application path that writes `order_items`, `stock_reservations` or `product_variants` stock locks the order first; a test enumerates the paths and fails on a new one (O-04) | 📝 |
| CNF-22 | Concurrency: item writers with and without the order lock, order edits and consolidation on the same orders, 50 runs: no deadlock; refused writes are `55P03` only (O-04). Primary evidence: forced interleavings, including one where another transaction holds the order and the item write without the order lock is refused with `55P03`. The unforced series of 50 is supplementary | 📝 |
| CNF-23 | `PolicyReader` under concurrent activation never returns the defaults for a key that has had an approved version; defaults only for a key never approved; a key with an approved history and no `ACTIVE` version raises an error (O-06, N-1) | 📝 |
| CNF-24 | Comment processing locks the existing orders it will write (consolidation: all of the livestream) by ascending `order_id` before any order or stock write; run concurrently with statement import, decision and consolidation 50 times: no deadlock (X-2, R-05, O-12). Primary evidence: a forced interleaving of comment processing with each of the three other flows, in each direction. The unforced series of 50 is supplementary. A lock-order case for comment processing under the conditions of CNF-17 (at least 3 orders, comments in reverse `order_id` order, the same probe, mandatory assertion, the same limit; a lock state of the target transaction that cannot be determined is not a `PASS`), also asserting that no stock row of the flow is locked while it waits for an order lock; once X-2 is built | 📝 |
| CNF-25 | In a shop with one person, manual confirmation is unavailable (no self-grant), and approving an export batch still confirms the approved orders under the existing approval separation of duties (W-3) | 📝 |
| CNF-26 | A policy head row exists for every (tenant, policy key), including keys never approved, for existing tenants after the migration and for new tenants (N-1) | 📝 |
| CNF-27 | Decision, submission and activation lock the same head row, so each waits for the other; the `ACTIVE` version is read by a separate statement after the lock and shows an activation that committed during the wait (N-1) | 📝 |
| CNF-28 | With an approved history and no `ACTIVE` version, decision and submission fail with an error and write nothing; the defaults are not used (N-1) | 📝 |
| CNF-29 | An activation never waits for a lock without bound, also while decisions and submissions keep arriving: it ends with an error and changes nothing. The bound is not decided (N-1) | 📝 |
| CNF-30 | Decision, submission, activation, order edits, payments and audit writes run concurrently 50 times, with injected rollbacks: no deadlock and no partial state. The lock order is not decided until this design passes (N-1, NR-6). Primary evidence: a forced interleaving for each pair of flows that take common locks, in each direction, and each injected rollback at a named point that is shown to be reached. The unforced series of 50 is supplementary; 50 is the total number of runs of that one mixed series. The rollback points are listed by rule before the test is written, and approved by the founder: for each of decision, submission, activation, order edits and payments, after each lock acquisition, after the first audit write and just before commit, a point that does not apply being recorded with its reason; each point declares its expected state and asserts it: nothing of the rolled-back transaction remains and the other side reaches its declared outcome. The unforced series records the number of runs in which at least two transactions of different flows were open at the same time (from begin to commit) and, separately, the number in which one was seen waiting for another; neither number has a minimum, and no overlap ratio is required; a series with no overlapping run is not valid and cannot be `PASS`. What counts as overlap in this mixed series (two transactions of different flows) is the drafter's wording, not separately confirmed by the founder | 📝 |

**D2 — one live submission per order, carrier lock, change requests, review items**
| ID | Test | Status |
|---|---|---|
| ONE-01 | MANUAL consolidation after submission → new batch: the shipped order carries `ALREADY_SUBMITTED`, is in File A but not in File B, and cannot be approved or submitted | 📝 |
| ONE-02 | The database refuses a second `carrier_batch_results` row for an order while another row of it is REQUESTING, SUCCEEDED, FAILED_RETRYABLE, UNKNOWN_NEEDS_RECONCILIATION or MANUAL_RECONCILIATION (both `source` values) | 📝 |
| ONE-03 | While the first row is UNKNOWN_NEEDS_RECONCILIATION, a dispatch of another export item of the same order is refused (`ORDER_ALREADY_SUBMITTED`) with zero carrier calls; the unknown row is only looked up | 📝 |
| ONE-04 | After a FAILED_FINAL row without a waybill, a new submission of the order is allowed (T-7) | 📝 |
| ONE-05 | A `carrier_batch_results` row whose `order_id` differs from its export item's `order_id` is refused (composite FK) | 📝 |
| ONE-06 | The migration applies on a populated copy (restore drill): existing rows satisfy the index and the FK; regression SHP-01/02/03, APR-05/06 | 📝 |
| ONE-07 | Preflight: on a copy seeded with each violation (two live rows for one order; `order_id` differing from the export item; FAILED_FINAL with a waybill), the migration stops with a message naming the check and the row count, and changes nothing | 📝 |
| ONE-08 | Two workers, two approval items of two current versions (two batches) of the same order, held at a barrier and released together: exactly one carrier `createOrder` call, one row; the other worker gets `ORDER_ALREADY_SUBMITTED`, its transaction rolls back and its refusal is audited; repeated 50 times | 📝 |
| ONE-09 | As ONE-08, but the first worker's transaction rolls back: the second worker then proceeds; still exactly one carrier call | 📝 |
| ONE-10 | A dispatch with one item refused as `ORDER_ALREADY_SUBMITTED` continues with the other items and reports the refusal | 📝 |
| ONE-11 | A final rejection on a retried row (attempts > 1 after a 5xx) is handled as the option chosen in R-12 (lookup first, or MANUAL_RECONCILIATION); it never frees the order while the first attempt may have created a carrier order | 📝 |
| ONE-12 | A MANUAL_IMPORT result for an order that already has a live API row is not recorded; the import lists it for review (R-13) | 📝 |
| ONE-13 | A payment verified after REQUESTING: row SUCCEEDED → exception; row FAILED_RETRYABLE → retry refused `STALE_ITEM`, then lookup, then SUCCEEDED, FAILED_FINAL (absence verified) or MANUAL_RECONCILIATION; never a second carrier order (R-10, O-08) | 📝 |
| ONE-14 | `uncertain_at` is set by every uncertain outcome and never cleared; FAILED_FINAL on a marked row without `absence_verified_at` is refused by the database; `attempts = 1` with an uncertain outcome is still marked (R-12) | 📝 |
| ONE-15 | `ResolveCarrierOutcome` needs the privileged permission and TOTP, evidence, reason and outcome; it writes the resolution row and audit; a move out of MANUAL_RECONCILIATION, or out of MANUAL_SUBMITTING other than by the result import, without a resolution row is refused by the database; an approved change request does not unlock the order (R-13 MR2, X-6) | 📝 |
| ONE-16 | Submission channel: the first API dispatch sets `API`; recording a manual File B start sets `FILE_B`; a FILE_B version refuses API dispatch and an API version refuses a result import; the channel never changes (R-13 MP2) | 📝 |
| ONE-17 | Downloading File B does not set the channel; the same order in a FILE_B version and in an API version is handled as decided in O-11 | 📝 |
| ONE-18 | S1: during the submission transaction, a payment verification, an order edit and a statement import on the same order wait until the REQUESTING row is committed; no deadlock with the carrier-result row lock (R-10, O-14) | 📝 |
| ONE-19 | `batches.submit_file_b` is privileged and held only by `carrier_file_submitter`; the `shop_owner`/`shop_manager` templates do not contain it or `carrier.reconciliation.resolve` (O-24); no existing member gains it through the migration (O-10, O-15) | 📝 |
| ONE-20 | Starting a manual File B submission needs `batches.submit_file_b`; it is audited with user and time; downloading File B alone changes nothing (O-10) | 📝 |
| ONE-21 | Starting File B writes one `MANUAL_SUBMITTING` row per approved item, counted by the per-order index: an API submission of the same order in any version is refused `ORDER_ALREADY_SUBMITTED`, and a File B start for an order with a live API row is refused (O-11) | 📝 |
| ONE-22 | The result import completes the `MANUAL_SUBMITTING` row to SUCCEEDED; a row missing from the result file stays `MANUAL_SUBMITTING`, and a later result file can still complete it; absence from a file is never ABSENT; `ResolveCarrierOutcome` records ABSENT only under E-1 … E-5 (O-11, R-12, W-2, V-1) | 📝 |
| ONE-23 | `carrier.reconciliation.resolve` is privileged (TOTP); not delegable to operators unless decided in O-19; roles as decided in O-17 (O-13) | 📝 |
| ONE-24 | The resolver is refused `SEPARATION_OF_DUTIES` when it is the result's `created_by`, any dispatch requester of the item, the File B starter or the request's `requested_by`, by the use case and by the database (O-13) | 📝 |
| ONE-25 | `CheckPostSubmissionChange` opens an exception for a COD change on an order whose live row is REQUESTING, SUCCEEDED without shipment, FAILED_RETRYABLE, UNKNOWN, MANUAL_RECONCILIATION or MANUAL_SUBMITTING (O-07) | 📝 |
| ONE-26 | `ResolveCarrierOutcome` with no eligible resolver (every `shop_owner`/`shop_manager` holder is a submitter, File B starter or requester) is refused (`NO_ELIGIBLE_RESOLVER` / `SEPARATION_OF_DUTIES`); the row stays live, the order stays locked; no bypass exists (O-17, O-25) | 📝 |
| ONE-27 | A resolver holding `carrier_reconciliation_resolver` but no longer `shop_owner`/`shop_manager` is refused at action time (O-17, O-21) | 📝 |
| ONE-28 | Role lost: a resolver who loses `shop_manager` (or the resolver role) between two calls is refused on the next `ResolveCarrierOutcome` with `RESOLVER_NOT_ELIGIBLE` / `RESOLVER_ROLE_MISSING`; the refusal is audited in its own transaction; the resolver role is not revoked (O-21) | 📝 |
| ONE-29 | A role change committed concurrently with `ResolveCarrierOutcome` either completes before the check (and is seen) or waits until the action ends; never a resolution by a member who was no longer eligible at commit (O-21) | 📝 |
| ONE-30 | No independent resolver: the row stays `MANUAL_RECONCILIATION`, nothing is retried, resent or unlocked, the case shows `AWAITING_INDEPENDENT_RESOLVER`; neither a submitter nor an operator can resolve it (O-25, O-19) | 📝 |
| ONE-31 | A member who started a File B submission, revoked the File B role and then received the resolver role is still refused `SEPARATION_OF_DUTIES` for that case (O-13, O-34) | 📝 |
| ONE-32 | Base role lost: a `carrier_file_submitter` who no longer holds `order_staff`/`shop_manager` is refused `FILE_B_NOT_ELIGIBLE` at the File B start; audited as `carrier.file_b_start_refused`; the dedicated role is not revoked; nothing is written (O-37) | 📝 |
| ONE-33 | Each other condition refuses the start on its own: no dedicated role, resolver role present, TOTP not enrolled, step-up missing or wrong; a refusal does not consume the TOTP step; separation-of-duties conditions follow O-41 (O-37) | 📝 |
| ONE-34 | A role change concurrent with a File B start either is seen by the check or waits until the start commits (O-37, O-21) | 📝 |
| ONE-35 | The File B start by the version's creator (`generated_by`) is refused `SEPARATION_OF_DUTIES`, by the use case and by the database (O-41) | 📝 |
| ONE-36 | The File B start by anyone who decided on any version of the batch is refused `SEPARATION_OF_DUTIES`, by the use case and by the database backstop, at the moment of the start; the approval SoD waiver does not change it (O-41, O-44, O-45) | 📝 |
| ONE-37 | A starter who also holds `carrier_reconciliation_resolver` (state forced in the fixture) is refused `ROLE_CONFLICT` at the start (O-41, O-34) | 📝 |
| ONE-38 | No eligible independent person: the start is refused `NO_ELIGIBLE_SUBMITTER`, no channel and no placeholder row is written, and there is no bypass for a shop with few staff (O-41) | 📝 |
| ONE-39 | A version with `generated_by` NULL is not refused for lacking a creator; the user who ran consolidation or caused the regeneration is not treated as creator; no creator is written and no regeneration is required; the decider rule still applies (O-43) | 📝 |
| ONE-40 | Someone who approved an earlier version of the batch, but not the current one, is refused (also when that decision was invalidated, superseded or revoked); predicate checked apart from the version-status refusal (O-44, O-45) | 📝 |
| ONE-41 | Someone who rejected an earlier version of the batch (whole version, or items in a partial approval) is refused (O-44, O-45) | 📝 |
| ONE-42 | A starter who decided on no version of the batch and is not the creator of the current version meets this separation-of-duties condition and proceeds when every other condition (O-37, O-40, O-42) is met (O-43, O-44, O-45) | 📝 |
| ONE-43 | A user who only listed, opened or downloaded any version, old ones included, or did anything that records no decision, is not counted as a decider (O-44, O-45) | 📝 |
| ONE-44 | Decision history survives: a decision on a new version leaves earlier decisions unchanged; `UPDATE` and `DELETE` on `approval_decisions`, `approval_items` and `approval_invalidations` are refused, for the application role and by trigger (O-44) | 📝 |
| ONE-45 | A batch with many versions (an early decider, several later regenerations) is read completely: the early decider is still refused, by the use case and by the database backstop (O-45) | 📝 |
| ONE-46 | When every candidate has decided on some version of the batch, the start is refused `NO_ELIGIBLE_SUBMITTER`; no channel or placeholder row is written; no small-shop exception (O-45, O-41) | 📝 |
| ONE-47 | The scope is exactly `export_batch_id`: a decision in another batch or another tenant does not count (RK-7 stays as recorded) (O-45) | 📝 |
| ONE-48 | A decision concurrent with a File B start on the same batch is serialised by the batch lock: either the start sees it or the decision waits; never a start by someone whose decision committed first; no deadlock (O-45, O-28) | 📝 |
| ONE-49 | `ResolveCarrierOutcome` is refused for a row in any status other than MANUAL_RECONCILIATION or MANUAL_SUBMITTING, UNKNOWN_NEEDS_RECONCILIATION included; no reconciliation request is opened for an UNKNOWN row (X-6, O-13) | 📝 |
| ONE-50 | A row in UNKNOWN_NEEDS_RECONCILIATION only ever causes a lookup, never `createOrder`. ABSENT becomes FAILED_RETRYABLE only with the evidence of ONE-51; otherwise the row moves to MANUAL_RECONCILIATION and is never resent automatically (X-6, Y-1) | 📝 |
| ONE-51 | Evidence for ABSENT, each case alone sends the row to MANUAL_RECONCILIATION with no `createOrder`: another carrier or shipping account, another or missing client code, an adapter that has not declared and verified that its ABSENT proves non-receipt, an ambiguous, empty, partial, malformed or error answer, an answer inside the carrier's stated visibility delay, a client code that could belong to another order or have been reused (Y-1, Z-1, O-09) | 📝 |
| ONE-52 | The first failed lookup keeps UNKNOWN and schedules another lookup; past the operational threshold the row moves to MANUAL_RECONCILIATION; exhausting attempts never produces FAILED_FINAL and never resends. Schedule and threshold are provisional (N-3, ONE-64, ONE-65), and so is the limit of at most three immediate retries (RT-1, ONE-57). Before this is built, the count, the intervals, the schedule and the threshold still need a proposal and tests (Y-2, Z-1) | 📝 |
| ONE-53 | The lookup before FAILED_FINAL follows the same rules: a lookup error keeps UNKNOWN and retries on the schedule; FAILED_FINAL only with an ABSENT that meets E-1 … E-5; otherwise MANUAL_RECONCILIATION. FAILED_FINAL never frees the order on attempt count, and a number of attempts is never evidence of ABSENT (Z-1, R-12) | 📝 |
| ONE-54 | Retry gate: every earlier send that the carrier may have accepted (5xx included) needs ABSENT evidence meeting E-1 … E-5 before a retry; with one earlier send unverified or UNKNOWN there is no `createOrder` call, also when the latest failure is itself eligible for immediate retry (Z-6, W-1) | 📝 |
| ONE-55 | A retry of the same shipping request keeps the same client order code and request identifier; a code that belongs to another row or order is never used (Z-6, E-5) | 📝 |
| ONE-56 | A 5xx answer makes the row UNKNOWN_NEEDS_RECONCILIATION, marks `uncertain_at`, and is followed by a lookup before any retry; no `createOrder` happens in between (W-1) | 📝 |
| ONE-57 | Immediate retry happens only for an error in the adapter's declared list: shown to occur before the request could reach the carrier, or an explicit rejection whose meaning has been verified. Each adapter declares the list and has a test per entry; an error that is only flagged `retryable`, or not listed, is not retried immediately (W-1). At most three immediate resends, at 30 s, 2 min and 10 min, provisional (RT-1) | 📝 |
| ONE-58 | A person resolving a case cannot record ABSENT without evidence meeting all of E-1 … E-5; TOTP, an independent resolver, reason and audit are required in addition and replace none of them; with insufficient evidence (portal screenshot or manual confirmation that lacks a criterion, a File B row without shipping account) the order stays locked and no retry or new submission is opened (W-2) | 📝 |
| ONE-59 | A `MANUAL_SUBMITTING` row with insufficient evidence keeps that status: no automatic transition by elapsed time, no retry and no new submission of the order; a result imported later is processed (V-1) | 📝 |
| ONE-60 | A COD difference is checked through the outbox after a payment, a policy activation and a status change of a result row; the exception is attached to the result row, with or without a shipment, comparing `cod_sent` and `cod_accepted` (N-2) | 📝 |
| ONE-61 | When the outbox event is dead or lost, the periodic sweep opens the missing exception (N-2) | 📝 |
| ONE-62 | An open exception is not duplicated; after it is resolved, a reappearing problem opens a new one. Only a person with the right to do so closes an exception, with a reason and stored evidence; it reappears only when the live COD, `cod_sent` or `cod_accepted` differs from the values at closing, and a sweep that finds the same values skips it (N-2, NR-3, OD-4) | 📝 |
| ONE-63 | A move to payment review with an unchanged COD opens no COD exception, records an event for a separate risk assessment, and is not treated as clearance to continue delivery (N-2) | 📝 |
| ONE-64 | Lookups of an UNKNOWN row fall at 30 s, 2 min, 10 min, 30 min, 1 h, then hourly, counted from `uncertain_at` (provisional), driven by the row and independent of outbox attempts; after an interruption that missed several slots there is exactly one catch-up lookup, then the next future slot (N-3, NR-1). The first lookup of a new send is made 30 s after it, then the schedule counted from `uncertain_at` continues (OD-2) | 📝 |
| ONE-65 | The 24-hour threshold counts from the first `uncertain_at`, which no retry or later uncertain result changes; at the threshold an unverified row moves to MANUAL_RECONCILIATION whatever the number of lookups; after a new send the threshold is not applied before at least one lookup of that send; no limit of two lookup errors; Y-2 and Z-1 hold; a lookup error or a number of lookups never counts as ABSENT; no automatic FAILED_FINAL. If the lookup of a new send fails after the threshold, the row stays UNKNOWN for one more scheduled lookup and moves only if still unverified (N-3, NR-2, OD-1) | 📝 |
| ONE-66 | The scheduled job never calls `createOrder`, and nothing is resent automatically from MANUAL_RECONCILIATION (N-3) | 📝 |
| ONE-67 | Two workers never look up the same row at once; the lease of a dead worker expires and another worker reclaims the row (N-3) | 📝 |
| ONE-68 | A dispatch round ends without waiting for the lookup schedule; no new version status exists; the state of the round is determined from each dispatch row, with UNKNOWN distinct from not sent; a later result updates what is shown. A version with an unknown row is never SUBMITTED and unknown rows are not counted as not sent; with no success and an unknown row it is PARTIALLY_SUBMITTED, shown with the unknown count; it becomes SUBMITTED only when every row has SUCCEEDED, which the database allows after a migration (N-3, NR-4, OD-5) | 📝 |
| ONE-69 | The portal COD declared or observed by staff is stored separately; `cod_sent` and `cod_accepted` are unchanged and the declaration is not treated as carrier acceptance (NR-3). A declared value that differs from the live COD opens an exception; a matching declaration closes or prevents none (OD-4) | 📝 |
| ONE-70 | The File B start locks the policy head and the orders concerned and re-checks validity and freshness; if order data changed it is refused and writes no channel and no placeholder row; the locks end at commit; step-up and separation of duties are unchanged (NR-5). A COD change caused only by a policy counts as changed data and the refusal is `STALE_VERSION` (OD-6) | 📝 |
| ONE-71 | With any effective `shipments.dispatch` authorization the File B result import is refused, also for a submission started before the authorization; its `MANUAL_SUBMITTING` rows are not cancelled, failed or resent; after expiry or revocation the import succeeds only if every other check passes (MT-1, O-40) | 📝 |
| ONE-72 | Rows waiting because of O-40 raise an operational warning. It shows the number of waiting rows, versions, oldest File B start, reason, expiry of the blocking authorization and how to lift the block, without customer data; it goes to `shop_owner` and `shop_manager`, never to an operator; it opens on a refused import under O-40 or on a grant while `MANUAL_SUBMITTING` rows exist, one per shop; it ends when no such row is left or no authorization is effective (MT-1, OD-8) | 📝 |
| ONE-73 | A result file imported after the version became STALE, SUPERSEDED or no longer current, or its approval was invalidated, completes the existing `MANUAL_SUBMITTING` row with its waybill, once; permission, O-36, O-40/MT-1, channel, order reference and unused waybill are still required; the audit records the approval state and the post-submission COD check runs (V-1, OD-7) | 📝 |
| ONE-74 | The late completion path never inserts a row: a line without a placeholder is only listed for review; the version status and the approval are unchanged by the import; concurrent imports or a concurrent regeneration complete a row at most once (OD-7) | 📝 |
| ROL-01 | After the migration every tenant has `carrier_file_submitter` (only `batches.submit_file_b`) and `carrier_reconciliation_resolver` (only `carrier.reconciliation.resolve`) with zero members; no member's effective permissions changed (snapshot before/after over all memberships) (O-15) | 📝 |
| ROL-02 | Granting one restricted role keeps every other role of the member and their `granted_at`/`granted_by`; it is idempotent and audited (O-15, O-20) | 📝 |
| ROL-03 | Revoking one restricted role removes only that role; the last-owner rule still holds (O-20) | 📝 |
| ROL-04 | `SetMemberRoles` refuses to add or remove any dedicated role (`carrier_file_submitter`, `carrier_reconciliation_resolver`, and the two of X-1); for other roles it behaves as today except that a reason is required and the audit is that of ROL-35 (O-20, Y-3, Y-4) | 📝 |
| ROL-05 | Two concurrent grants to the same member, each of a different role, end with both roles and no lost role (O-20) | 📝 |
| ROL-06 | `carrier_reconciliation_resolver` cannot be given to a member without `shop_owner` or `shop_manager`, by the use case and by the database trigger (O-17) | 📝 |
| ROL-07 | New-tenant provisioning creates `carrier_file_submitter` and `carrier_reconciliation_resolver` with zero members, and the `shop_owner`/`shop_manager` templates contain neither new permission (O-15, O-24) | 📝 |
| ROL-08 | Granting or revoking `carrier_file_submitter` (by another member) succeeds only for a `shop_owner` caller; `shop_manager`, `shop_admin` (even with `members.manage`), any other role and an operator are refused (O-27, O-29) | 📝 |
| ROL-09 | Self-grant of `carrier_file_submitter` is refused by the use case and by the database trigger (`granted_by` = recipient) (O-27) | 📝 |
| ROL-10 | Every grant and revocation, self-revocation included, requires a reason; the audit event records affected member, actor, roles before and after, action (grant or revoke), reason and time (O-27, X-8, Y-3) | 📝 |
| ROL-11 | Granting `carrier_file_submitter` never adds `carrier_reconciliation_resolver` or any other role (O-27) | 📝 |
| ROL-12 | `shop_manager` cannot grant or revoke either dedicated role for another member, and the migration does not give `shop_manager` `members.manage` (O-29, O-31) | 📝 |
| ROL-13 | Granting or revoking `carrier_reconciliation_resolver` for another member succeeds only for a `shop_owner`; a `shop_owner` cannot grant it to themselves (use case and database trigger) (O-31) | 📝 |
| ROL-14 | Invalid resolver recipient: a member without `shop_owner`/`shop_manager` is refused `RECIPIENT_NOT_ELIGIBLE` (use case and trigger) (O-31, O-17) | 📝 |
| ROL-15 | Invalid File B recipient: a member without `order_staff`/`shop_manager` (e.g. `customer_service`, `finance_reviewer`, `shop_admin`, an owner holding only `shop_owner`) is refused `RECIPIENT_NOT_ELIGIBLE`; an operator is refused (O-32) | 📝 |
| ROL-16 | Granting one member of `order_staff` the File B role leaves every other `order_staff`/`shop_manager` member unchanged (no automatic grant) (O-32) | 📝 |
| ROL-17 | Mutual exclusion: holding `carrier_file_submitter` refuses granting `carrier_reconciliation_resolver` and the reverse (`ROLE_CONFLICT`), by the use case and by the database unique index on a direct insert; `exclusive_group` cannot be set by a statement (O-34) | 📝 |
| ROL-18 | Self-revocation of each dedicated role succeeds without a TOTP code and without `members.manage` or `shop_owner`, is audited with actor = member and a reason, and keeps every other role (O-33, O-35, X-8, X-9) | 📝 |
| ROL-19 | After self-revocation the member cannot re-grant the role to themselves or raise any right; previous audit records, `carrier_dispatches.requested_by` and `carrier_batch_results.created_by` are unchanged (O-33) | 📝 |
| ROL-20 | A self-revocation concurrent with a running `ResolveCarrierOutcome` or File B start waits until the action ends; the next call by that member is refused; if no eligible resolver remains, the row stays `MANUAL_RECONCILIATION` (O-33, O-21, O-25) | 📝 |
| ROL-21 | Two concurrent grants, one of each dedicated role to the same member, 50 runs: exactly one succeeds, the other gets `ROLE_CONFLICT`; the member never holds both (O-34). Separate forced cases, not counted in the 50: each role granted first, the second grant waiting and getting `ROLE_CONFLICT`; and an uncommitted direct `INSERT` against a grant through the use case, which must answer `ROLE_CONFLICT`. The 50-run series records the number of runs in which the two transactions were open at the same time (from begin to commit) and, separately, the number in which one was seen waiting for another; neither number has a minimum, and no overlap ratio is required; a series with no overlapping run is not valid and cannot be `PASS` | 📝 |
| ROL-22 | Switching needs a revoke then a grant; the grant before the revoke is refused; no grant or migration converts one role into the other (O-34) | 📝 |
| ROL-23 | `SetMemberRoles` leaves the dedicated-role rows and their `granted_by`/`granted_at` untouched, whatever list it receives (O-20, O-34) | 📝 |
| ROL-24 | The database refuses `batches.submit_file_b` or `carrier.reconciliation.resolve` on any role other than its dedicated role (O-24, O-34) | 📝 |
| ROL-25 | Self-revocation takes no member id and cannot target another member; without a valid session it is `401`; no self-regrant afterwards (O-35) | 📝 |
| ROL-26 | With a restricted token (privileged, TOTP not enrolled) a member revokes their own dedicated role; it is audited; their other roles are unchanged; they cannot grant it back (O-38, Z-4) | 📝 |
| ROL-27 | The restricted token is refused `MFA_ENROLLMENT_REQUIRED` on every other business route, including granting, revoking others and `SetMemberRoles`; a test enumerates the routes marked `MfaEnrollmentAllowed` and fails on a new one (O-38, Z-4) | 📝 |
| ROL-28 | A restricted-token self-revocation while a resolution or File B start holds the role lock waits until it ends (O-38, O-33) | 📝 |
| ROL-29 | Assignment history is complete from the audit chain alone: after grants and revocations, the role rows being gone, every event is found with affected member, actor, roles before and after, action, reason and time; the chain verifies and refuses update and delete (X-8, Y-3) | 📝 |
| ROL-30 | The roles `order_confirmer` (`orders.confirm`) and `order_change_approver` (`orders.change_request.approve`) have zero members in existing and newly provisioned tenants; no member's effective permissions gain anything; no other role or template gets either permission (X-1, Y-4, T-1, U-2) | 📝 |
| ROL-31 | Granting or revoking either X-1 role for another member succeeds only for a `shop_owner`; self-grant is refused; nothing is granted automatically, `shop_owner`/`shop_manager` included. The manual-confirmation role needs a same-tenant member with `orders.manage`; the change-approval role needs a same-tenant `shop_owner` or `shop_manager` (Y-4, Z-3) | 📝 |
| ROL-32 | A member revokes their own X-1 role with a valid session, a restricted token without TOTP included, with a reason; it is audited and waits for the role lock; no self-regrant; the token reaches no grant, no other member's role and no privileged operation. An added scope: O-33/O-35/O-38 are unchanged for their roles (Y-4, Z-4) | 📝 |
| ROL-33 | Operators can neither receive nor use either X-1 role; neither permission is in `delegable_scopes`, and the database refuses adding it (Y-4) | 📝 |
| ROL-34 | Manual confirmation needs no separation between the creator or editor of the order and the confirmer; a change request needs requester ≠ approver. Export approval and carrier submission keep their own separation of duties unchanged (Y-4, Z-3, OPEN-5) | 📝 |
| ROL-35 | Every role change, ordinary roles through `SetMemberRoles` included, requires a reason; the audit records affected member, actor, roles before and after, action, reason and time (Y-3) | 📝 |
| ROL-36 | Every role change made by the system (tenant provisioning, seed, migration) writes an audit event with a fixed reason code and a distinct system principal, with no user id set or borrowed, and names the provisioning, seed run or migration it came from (Z-2) | 📝 |
| ROL-37 | In a shop with one person, no self-grant and no self-approval exists, for the manual-confirmation role as for change approval: the change request stays undecided and nothing bypasses it (Z-5, W-3) | 📝 |
| ROL-38 | The two X-1 roles: base condition and effective permission are checked at every operation; a member who lost the condition is refused and audited and keeps the role; once the condition is back the operation is allowed on the current check, without a new grant (W-4, Z-3) | 📝 |
| ROL-39 | `orders.confirm` is not privileged and alone forces no TOTP; `order_confirmer` gives no `shipments.dispatch`, no approval and no File B right; `orders.change_request.approve` stays privileged (T-1, OPEN-5) | 📝 |
| TRN-01 | Transition: the existing File B result import still works for an APPROVED version with the simulated carrier, and is not reported as step-up protected (O-30, TR-1) | 📝 |
| TRN-02 | Transition: no existing export version gets a channel, and no old row or state is converted by the migrations of 11.B (O-30, PC-5) | 📝 |
| TRN-03 | Transition: no member's effective permissions change through the 11.B migrations (snapshot before/after) (O-30) | 📝 |
| TRN-04 | Transition, after the per-order index: an import row for an order with a live API row in another version is refused and listed for review; an API submission of an order already imported is refused `ORDER_ALREADY_SUBMITTED` (O-30, PC-1, PC-2, TR-5) | 📝 |
| TRN-05 | Transition: once the block ships, an operator import is refused; shop users import only in shops with no effective `shipments.dispatch` authorization (O-36, O-40, TR-3) | 📝 |
| TRN-06 | Switch-on gate: R-13 cannot be enabled while O-20, O-22 or the anti-duplicate suites are missing (a CI check of the gate list); every transition test uses simulated carriers only (O-30, PC-4, PC-5) | 📝 |
| TRN-07 | The pause query lists exactly the tenants with an active, unexpired authorization including `shipments.dispatch`; revoked and expired ones are not listed (O-36, PC-3) | 📝 |
| STP-01 | Starting a manual File B submission and `ResolveCarrierOutcome` are refused `401 STEP_UP_REQUIRED` without a code, with a wrong code, and for a member with `totp_enabled = true` but no code; with a fresh valid code they proceed (O-18) | 📝 |
| STP-02 | The code is checked against the acting user's own secret, in the tenant transaction of that request; a code consumed by one action (or by login in the same step) is refused for another action or tenant (O-18, O-23) | 📝 |
| STP-03 | Wrong codes are rate-limited per user (RATE-02 limits); a rolled-back action does not consume the step (O-18) | 📝 |
| STP-04 | Neither the code nor the TOTP secret appears in logs, audit records, outbox payloads or error bodies; the audit record carries `stepUp.method` and the step number only (O-18) | 📝 |
| STP-05 | A replay with the same Idempotency-Key returns the first answer without a new code and performs nothing; a new key needs a new code (O-18) | 📝 |
| STP-06 | One code, two purposes: a code used for login is refused for File B start or `ResolveCarrierOutcome` in the same time step, and the reverse; a code of an older step is refused once a newer step was used (O-23) | 📝 |
| STP-07 | Two concurrent requests with the same code (step-up × step-up, login × step-up), 50 runs for each pair: exactly one succeeds; when the first rolls back, the second may succeed; never both (O-23). Separate forced cases, not counted in the runs above, for step-up before step-up, login before step-up and step-up before login: one where the first rolls back (the second waits and must then succeed) and one where it commits (the second waits and is then refused). The 50-run series of each pair records the number of runs in which the two transactions were open at the same time (from begin to commit) and, separately, the number in which one was seen waiting for another; neither number has a minimum, and no overlap ratio is required; a series with no overlapping run is not valid and cannot be `PASS` | 📝 |
| STP-08 | Step-up runs first in the action transaction; concurrent login, refresh and enrolment of the same user with privileged actions do not deadlock; only `users.totp_last_used_step` is stored for replay (O-23, O-28) | 📝 |
| OPR-01 | Adding `batches.submit_file_b` or `carrier.reconciliation.resolve` to an operator role or to a service authorization's scopes is refused by the database (not in `delegable_scopes`) (O-19) | 📝 |
| OPR-02 | An assigned operator acting in a shop is refused `403` on both actions, even with a full-scope authorization (O-19) | 📝 |
| OPR-03 | Cross-tenant suite: the two new roles and their assignments are tenant-isolated; a member of shop A cannot be assigned a role of shop B (O-15, O-19) | 📝 |
| OPR-04 | A direct API call to `carrier-results/import` by an operator holding `shipments.dispatch` through assignment, operator role and authorization is refused `403 OPERATOR_NOT_ALLOWED`; no import row, result or file is written (O-36) | 📝 |
| OPR-05 | Interface: no import control or BFF route reaches the import for an operator; a direct browser request through the BFF is refused too (there is no import UI today) (O-36) | 📝 |
| OPR-06 | Every refused operator import writes `carrier.import_refused` (operator, assignment, version, time) in the shop's audit chain, even though nothing else is committed (O-36) | 📝 |
| OPR-07 | The block depends on backend facts, not on the interface or account type: an operator with a full-scope authorization is refused; a shop user with `shipments.dispatch` imports only when the shop has no effective `shipments.dispatch` authorization (O-36, O-40, O-42) | 📝 |
| OPR-08 | One account that is both an effective delegated operator and a member of the shop is refused through the member login and through the operator path; the refusal is audited with its reason; adding or having the membership changes nothing (O-39) | 📝 |
| OPR-09 | Separate accounts: an operator account is refused `OPERATOR_NOT_ALLOWED`; a member using another account is refused `IDENTITY_UNVERIFIED` (audited) while the shop has an effective authorization, and imports when it has none (O-39, O-40) | 📝 |
| OPR-10 | Effective means status active and expiry not reached; operator assignment, operator role and operator account state do not change the answer for a shop member (O-42) | 📝 |
| OPR-11 | The person is matched by `users.id`; changing email or display name changes no outcome; two accounts are never treated as different persons because their emails differ (O-39) | 📝 |
| OPR-12 | A shop with no effective `shipments.dispatch` authorization (none ever, or only authorizations without that scope) imports when every other condition is met (O-40, O-42) | 📝 |
| OPR-13 | A revoked or expired authorization no longer counts; an active, unexpired one counts even when `valid_from` is in the future (O-42, X-4) | 📝 |
| OPR-14 | The block applies when no operator is assigned yet, and when the authorized operator is not an active member of the platform tenant (O-42, X-4) | 📝 |
| OPR-15 | Grant or re-grant concurrent with an import, both orders, 50 runs for each order, each run forced into its series' order, and only a valid run shown to have taken that order counts towards the 50: either the import commits first or the grant does and the import is refused; never both; no deadlock; a direct SQL write of an authorization or into `carrier_result_imports` is serialised by the database too (O-42). Grant and re-grant must both appear in each series of 50, with no fixed ratio; the actual number of each is recorded, and a series with only one of them is not a valid series. The direct SQL writes are two groups of separate forced interleavings, every case forced in both orders, not counted in these series and without the 50-run threshold: writes to `service_authorizations` (`INSERT`; `UPDATE` adding the `shipments.dispatch` scope; `UPDATE` revoking; `DELETE` by the owner) against the import flow, and `INSERT` into `carrier_result_imports` against the grant flow; each checks that PostgreSQL serialises the concurrent operations and reports its result, the order of the transactions and the final data state. For a statement that removes the block (revoke, `DELETE`): "import first" means the import has read the authorizations before the write, it is refused and rolled back, and the write commits afterwards; when the write commits first, the waiting import is allowed, provided no other effective authorization exists and its other preconditions hold. The deleted authorization has no operator assignment. An `INCONCLUSIVE` run counts towards the 50 and makes the series `INCONCLUSIVE`; whether both grant and re-grant appear is judged on valid runs only; the direct `INSERT` into `carrier_result_imports` need not also run against a re-grant. The late completion path of a placeholder row (OD-7) is covered too, by separate forced cases not counted in these series and without the 50-run threshold, against grant and against revoke, each in both orders: grant first, the completion is refused and the row stays `MANUAL_SUBMITTING`; completion first, the grant waits; revoke first, the completion is allowed if no other effective authorization exists and its other preconditions hold; the completion reads first, it is refused and rolled back and the revoke commits afterwards | 📝 |
| OPR-16 | Revoke the last authorization, then import: allowed at once, with no waiting period; grant again: refused again (O-42) | 📝 |
| OPR-17 | Grant, revoke and re-grant without a reason are refused; each writes actor, reason and audit, the re-grant naming the earlier authorization; a revoked row cannot be re-activated or extended by an update (O-42) | 📝 |
| OPR-18 | The authorization block changes only the File B result import: other separation-of-duties checks and API dispatch behave as before (O-40) | 📝 |
| LCK-01 | A carrier-locked order refuses an address change: `409 ORDER_LOCKED_AFTER_SUBMISSION`; order unchanged | 📝 |
| LCK-02 | … refuses adding, removing or changing a product line | 📝 |
| LCK-03 | … refuses a quantity change | 📝 |
| LCK-04 | … refuses shipping fee, order discount and line discount changes | 📝 |
| LCK-05 | … refuses direct cancellation; cancellation goes through `CANCEL_AFTER_SUBMISSION` | 📝 |
| LCK-06 | … refuses a `notes` change (exported as File B "Ghi chu") | 📝 |
| LCK-07 | A MANUAL consolidation after submission never reallocates a locked order's stock | 📝 |
| LCK-08 | A comment or a resolved review item never adds a line to a locked order | 📝 |
| LCK-09 | Manual confirm and the item routes are refused on a locked order | 📝 |
| LCK-10 | Payments are not locked: recording and verifying after submission succeed and open `POST_SUBMISSION_FINANCIAL_CHANGE` when the COD moves | 📝 |
| LCK-11 | Activating a policy that changes a shipped order's COD opens `POST_SUBMISSION_FINANCIAL_CHANGE` | 📝 |
| LCK-12 | The lock holds for every live status; only FAILED_FINAL without a waybill releases it (FAILED_RETRYABLE stays locked) | 📝 |
| LCK-13 | DSR erasure under the Phase 11 retention policy: data needed for reconciliation and proof of transaction is kept; DSR-03 still passes; DSR-02 changes as O-16 decides (T-10, X-7) | 📝 |
| LCK-14 | A DSR erasure never changes a carrier-locked order; an allowed anonymisation bumps `version` and `content_version` and is audited (R-03, O-05) | 📝 |
| LCK-15 | Partial DSR: unlocked data is erased; carrier-locked orders and retained data are kept with reason codes `CARRIER_LOCKED` / `RETENTION_REQUIRED`; the response and the DSR record list them; the audit record carries the counts (O-05) | 📝 |
| LCK-16 | The `OPEN_ORDERS` behaviour matches the O-16 decision; DSR-02/03 adjusted accordingly (O-05, O-16) | 📝 |
| LCK-17 | DSR with an open order is not refused: profile, identities, comments and unused addresses are erased; only the open order's delivery snapshot and money data are kept, marked `OPEN_ORDER` (O-16) | 📝 |
| LCK-18 | The DSR record and the response list, per kept field, the reason, purpose, legal basis (or `PENDING_COUNSEL`, O-26) and review condition; `OPEN_ORDER` never keeps the customer profile; carrier-locked orders are untouched (O-16) | 📝 |
| LCK-19 | When the open order is delivered or cancelled, the follow-up erasure of its kept fields is due, audited, and bumps `version` and `content_version` (O-16, R-03) | 📝 |
| CHG-01 | A `CHANGE` request approved by a second person is applied once: `version` and `content_version` bump; requester, approver, reason, before, after, times and result stored; frozen export item, `approval_items`, `carrier_batch_results` and `shipments` unchanged; still one waybill; `POST_SUBMISSION_FINANCIAL_CHANGE` when the COD moved; no carrier call | 📝 |
| CHG-02 | The requester cannot decide their own request: `403 SEPARATION_OF_DUTIES` and the database CHECK | 📝 |
| CHG-03 | Deciding needs `orders.change_request.approve` (privileged): without it `403`; without enrolled 2FA `MFA_ENROLLMENT_REQUIRED` | 📝 |
| CHG-04 | A request while the live row is REQUESTING or UNKNOWN_NEEDS_RECONCILIATION is refused: `409 CARRIER_OUTCOME_UNKNOWN` | 📝 |
| CHG-05 | A repeated request or decision is applied at most once (Idempotency-Key; one open request per order) | 📝 |
| CHG-06 | `CANCEL_AFTER_SUBMISSION` uses the same request, approval and audit; the order becomes CANCELLED only after the request is approved **and** the carrier's cancellation is recorded as successful (T-9, OPEN-7) | 📝 |
| CHG-07 | The carrier-portal outcome is recorded on the request (who, when, result); the carrier adapter is never called | 📝 |
| CHG-08 | Change requests are tenant-isolated (cross-tenant suite) and every step is in the audit chain | 📝 |
| CHG-09 | The recorded carrier cancellation has three outcomes: succeeded, refused or failed, UNKNOWN. UNKNOWN is never treated as success and is followed up; refused or unsupported ends the request as failed and leaves the order, shipment and result row unchanged (T-9) | 📝 |
| CHG-10 | The shipment becomes CANCELLED only on evidence of a successful cancellation before pickup; the carrier result row stays SUCCEEDED and the order stays carrier-locked (T-9, U-1, U-3) | 📝 |
| CHG-11 | While a cancel request of an order is pending or UNKNOWN, recording **any** refund of that order is refused, whatever its reason; once the request fails or the shipment is CANCELLED, refunds follow the normal rules. In a successful cancellation the refund is recorded and verified after the shipment is CANCELLED and the order becomes CANCELLED after it. A refund recorded before the request and still unverified cannot be verified while the request is pending or UNKNOWN; it can be rejected; verification is possible again once the shipment is CANCELLED or the request fails (T-9, U-1, U-4, U-5) | 📝 |
| CHG-12 | The cancellation is done by staff on the carrier portal with stored evidence; no adapter is called. An automated cancel is offered only for an adapter whose cancel capability has been verified (T-9, OPEN-6) | 📝 |
| CHG-13 | A review item handled after submission records a `CHANGE` exception; the shipped order is unchanged; the added goods form a new order linked to the original order, the livestream and the review item; it is neither approved nor submitted automatically and passes its own approval and dispatch (T-11, OPEN-10) | 📝 |
| CHG-14 | A carrier cancellation confirmed after pickup counts as not possible: the shipment does not become CANCELLED, no refund is recorded through this flow, the order does not become CANCELLED, the request ends as failed with the result and evidence stored (T-9, U-3) | 📝 |
| RVW-01 | Resolving a review item: a variant outside `candidateVariantIds` (or outside the lineup when there are none) is refused | 📝 |
| RVW-02 | Before submission, a resolution that changes an order produces a new snapshot and invalidates the previous decision | 📝 |
| RVW-03 | After submission, adding to the shipped order is refused with `409 REVIEW_AFTER_SUBMISSION`; the item is handled through the T-11 exception path (CHG-13) | 📝 |
| RVW-04 | The resolve route needs an Idempotency-Key; a repeated or concurrent resolution creates one line at most | 📝 |

**D3 — the recorder cannot reject**
| ID | Test | Status |
|---|---|---|
| SOD-R01 | User A records, A (holding `payments.verify`) rejects: `403 SEPARATION_OF_DUTIES`; the payment stays PENDING; no event | 📝 |
| SOD-R02 | A records, B rejects: REJECTED; the event's actor is B; the COD follows (PAY-07) | 📝 |
| SOD-R03 | A user without `payments.verify` rejects: `403 FORBIDDEN` (distinct from SOD-R01) | 📝 |
| SOD-R04 | The same refusal on a DISPUTED transaction recorded by the caller | 📝 |
| SOD-R05 | Rejecting twice: `409 PAYMENT_NOT_PENDING`; history unchanged | 📝 |
| SOD-R06 | Database backstop: a move to REJECTED by the recorder (`app.user_id` = `recorded_by`) is refused even outside the use case; system actors (no user) are not | 📝 |
| SOD-R07 | A refund transaction cannot be rejected or verified by its own recorder | 📝 |
| SOD-R08 | `RejectReconciliationItem`: the user whose import recorded the proposal's payment gets `403 SEPARATION_OF_DUTIES`; another reviewer can reject; REC-05 still passes (T-4) | 📝 |

## 3. Test data
- **Isolated worlds:** each test file builds its own (tenant A, tenant B, users per role) with random suffixes (existing `createWorld`), so files can run in parallel.
- **Fixtures:** builders for orders and ledgers. Golden COD tables are kept as JSON fixtures shared by unit and E2E tests.
- **No real PII:** test data uses `.example.test` emails and generated phone numbers from reserved ranges.

## 4. CI pipeline gates
lint (incl. type-aware no-unsafe rules) → typecheck → unit + property → integration → security suites → contract (recorded) → build → (nightly) mutation, sandbox contracts, load smoke.
Merge is blocked if any gate fails. The coverage thresholds above are enforced per package.

## 5. Reporting
After every phase, PROJECT_STATUS.md records: the commands run, pass/fail counts, the environment (OS, Node, PostgreSQL), failures and their resolution, and skipped tests with reasons.

## 6. Verification types R, C and I

Approved by the founder on 2026-11-29. This section is the **single source** of the definitions of R, C and I, with their results and criteria. `docs/phase-11/PHASE_11_PLAN.md` only **refers** to it and does not restate or vary the definitions.

Approving the definitions accepted no evidence. Every change to `TEST_STRATEGY.md`, `PHASE_11_PLAN.md` or ADR-016 needs its own stated scope and its own permission.

### 6.1 Definitions
| Letter | Definition | Explanation |
|---|---|---|
| **R** | Reproduce issue on current behavior | A run that makes the stated defect happen, through the application's own use cases, under a described set-up and interleaving |
| **C** | Confirm after an approved fix | A run, after the fix, from the same conditions as R, showing that the defect no longer happens **and** that the expected business outcome is reached (§6.6) |
| **I** | Check business invariants | Checks of properties that must hold whatever the outcome of the run. I is recorded inside every R and C run (§6.3) |

**R, C and I are verification types, not statuses.** A finding is never "in state R" or "in state C"; results (§6.3) are recorded per type, per scenario.

**Invariant versus expected business outcome.** An invariant must hold even when a transaction is aborted (for example: the audit chain verifies). An expected business outcome says what should have happened (for example: the version is STALE after its data changed). An R run can keep every invariant and still leave a wrong business state. Both must be recorded, under separate headings.

### 6.2 Preconditions

| | May start when |
|---|---|
| R | The hypothesis is written (transactions, resources, expected failure); the set-up data and synchronisation points are listed; the target is a temporary `lsc_test_*` database; the founder has approved the run |
| Negative control (§6.5) | An R with accepted evidence exists; the C test is written with its expected outcomes; the code is still unfixed; the founder has approved the run |
| C | An R exists for the **same** scenario with accepted evidence; the C test has passed the negative control, or an exception is recorded under §6.5; a fix is approved and applied; the expected outcome of **each** transaction and the expected final state were written **before** the run; the founder has approved the run |
| I | The invariants of the scenario are listed before the run, each with the query that measures it |

**Which runs need the founder's approval.** "The founder has approved the run" above applies to runs used as **evidence**: R, the negative control, and a C that confirms a fix. Regression runs of a test **after it has been accepted** (for example in CI) do not need approval each time. A regression run that is to be used as evidence needs approval like any other evidence run.

A scenario without an accepted R cannot receive a C. A new test for it starts at R.

### 6.3 Results

#### Run validity: `INVALID RUN` (R and C)
`INVALID RUN` is a label about the **validity of a run**. It is **not a verification result**, for R or for C. It marks a run that does not qualify to give a conclusion.

- Use it **only** when the verification conditions were not established or not carried out in full: a problem of set-up or execution. Examples: a harness failure; a required synchronisation point was not reached; an environment error before the verification scenario completed.
- **Do not use it** when the run is valid but what it shows is not enough to conclude.
- **Do not use it** merely because the target failure did not appear in a valid run. For R, that run is `NOT REPRODUCED`.
- An `INVALID RUN` is **not counted** among the valid runs, including when a repetition threshold is assessed.
- Report the cause and the evidence that makes the run invalid. It is **never turned into `NOT REPRODUCED`, `PASS`, `FAIL` or `INCONCLUSIVE` automatically**.

| | Run | Means |
|---|---|---|
| `INVALID RUN` | **not valid** | A set-up or execution problem. The run gets no result |
| `INCONCLUSIVE` (a C result) | **valid** | The evidence is not enough to conclude |
| `NO R RESULT` (a record for R, not a result) | **valid** | An observation needed to decide between the two R results is missing |

#### R: two results
| Result | Meaning |
|---|---|
| **REPRODUCED** | Every synchronisation point was observed and the predicted failure occurred. The defect exists |
| **NOT REPRODUCED** | Every point was observed and the predicted failure did not occur. This refutes the hypothesis for this interleaving only |

**`NOT REPRODUCED` does not mean fixed.** It is not a pass, closes no finding and says nothing about other interleavings or frequency.

**Another error in a valid R run.** If every point was observed, the predicted failure did not occur and a **different** error appeared, the result stays `NOT REPRODUCED`, and the other error **must be reported with it**.

#### `NO R RESULT` (a record, not a third R result)
- It is **not a third result** of R. The official results stay `REPRODUCED` and `NOT REPRODUCED`.
- Use it **only** when the run is valid but one or more observations needed to decide between `REPRODUCED` and `NOT REPRODUCED` are missing.
- Record: the missing evidence or observation, the cause, and how it will be remedied.
- It is **not turned into `NOT REPRODUCED` or `INVALID RUN`**.
- The run is **not counted** among the valid R runs that reached a conclusion.
- The run **may be repeated** once the collection of evidence has been fixed.

#### C: three results
| Result | Meaning (valid runs only) |
|---|---|
| **PASS** | All criteria of §6.6 are met, including §6.6.1 where it applies, every listed invariant was measured and holds, and the test's ability to detect the defect is not recorded as unconfirmed (§6.5) |
| **FAIL** | The predicted failure occurs; or an outcome or final state differs from what was declared; or an invariant breaks |
| **INCONCLUSIVE** | The run was set up and carried out in full, but the evidence is not enough to conclude. Examples: the R interleaving could not be built and the reason was not proven (§6.6.1); a required observation is missing; a listed invariant was not measured; the test's ability to detect the defect is not confirmed (§6.5) |

For a synchronisation point of R that C does not reach:
- because a set-up or execution error takes away the validity of the run: `INVALID RUN`;
- although the same data, start order and controller lock were established and both transactions ran to their end: a valid run, judged by §6.6.1 (`PASS` or `INCONCLUSIVE`, and `FAIL` if a criterion fails).

**I:** in every R and C run, each listed invariant is recorded as **holds**, **violated** or **not measured**.
- `not measured` is **never** counted as the invariant being met.
- **C:** a violated invariant makes the run `FAIL`. With an invariant `not measured` the run is at most `INCONCLUSIVE`; if another criterion fails it is still `FAIL`.
- **R:** the R result does not change when the observations needed to decide between `REPRODUCED` and `NOT REPRODUCED` are there. Every invariant not measured **must be stated**.

### 6.4 Minimum evidence to keep

| Item | R | C | I |
|---|---|---|---|
| Commit hash, and the list of uncommitted files that took part | required | required | — |
| Test file, helper version, exact command, database name | required | required | — |
| Set-up data and synchronisation points | required | required | — |
| Negative control: unfixed commit, observed failure, raw log; **or** the exception record of §6.5 | — | required | — |
| For each wait: PID, statement, blocking PID | required | required | — |
| Outcome of each transaction; SQLSTATE and `detail` of any error | required | required | — |
| Business state before and after, from queries | required | required (asserted) | — |
| Each invariant: query, value before, value after | — | — | required |
| Retry: attempts, delays, final status | where a retry is part of the run | required if the design retries | — |
| The raw run log | required | required | required |

A reporter or log level that hides this output does not satisfy the requirement.

### 6.5 Relation between R, C and I, and the negative control
Order: **R → negative control → approved fix → C**. I accompanies the runs.

**Negative control (test sensitivity check).** It is **not C** and gets no C result.
- The test that will later confirm the fix is run on the **unfixed** code.
- It must **detect the defect**: fail for the predicted reason. A failure for another reason (set-up error, missing API, time-out) detects nothing.
- Until it has detected the defect, the test may not be used to confirm the fix, except as set out below.
- The control is **run again** when the detection logic, the test or a helper changes in a way that may affect the ability to detect the defect.
- A repeated control runs on the **unfixed base commit**, also after the fix has been applied. If the changed test cannot run there, the exception below applies and the founder decides.

**Exception: the negative control cannot be carried out.**
An exception is allowed when the test needs behaviour that exists only after the fix. **The negative control is never waived automatically.** The exception record must:
1. state why the control cannot be carried out;
2. propose an alternative way to show that the test can detect the defect;
3. classify the evidence of that alternative as **direct** (a test assertion, or an observed log or query, §6.8) or **inference** (§6.8).

If no alternative is convincing enough, the record states plainly that **the test's ability to detect the defect is not confirmed**. A C run of such a test is recorded **at most `INCONCLUSIVE`**: it cannot be `PASS`, even when every criterion of §6.6 is met. A failed criterion is still `FAIL`.

**The founder decides on each exception, before the C run.** That includes whether the alternative is convincing enough.

**C against R**
- C is only meaningful against its R. If the set-up, synchronisation, helper or the flow's statement order changed in between, the report says what changed and why the two remain comparable.
- A C PASS covers its own scenario only. It says nothing about other scenarios, other interleavings or frequency.
- I may find a violation during R. That is a result, recorded as such, not a harness error.

### 6.6 C for deadlock scenarios
All of the following:

1. **Same conditions as R:** same data, start order and controller lock; the same interleaving where it can still be built, otherwise §6.6.1.
2. **Both transactions:** each ends with the outcome declared beforehand. "Both commit" is one possible declaration; a business refusal (for example a stale-version refusal) or a designed `55P03` may be another. An undeclared error is a FAIL.
3. **No `40P01`** in either transaction, also not hidden by an automatic retry. If a retry exists, the first attempt's errors are recorded.
4. **Final business state** equals the declared one, read by query and asserted by the test, not only printed.
5. **Invariants** of the scenario hold.
6. **Retry, if the design has one:** it runs; it reaches the declared state; its behaviour when attempts run out is verified or listed as not verified.

#### 6.6.1 When the R interleaving can no longer be built
This section judges **valid** runs only (§6.3).

A fix may remove the cycle, for example by making the second transaction wait earlier, so that a synchronisation point of R is never reached. **C is not required to recreate the old deadlock cycle exactly if the fix mechanism has removed it.**

| Situation | Result |
|---|---|
| Concrete evidence shows that the fix prevents the deadlock cycle from forming, **and** both transactions and the business state meet the requirements (criteria 2–6) | may be **PASS** |
| The interleaving cannot be built and the cause cannot be proven | **INCONCLUSIVE** |

A failure of any of criteria 2–6 is a FAIL, whatever the interleaving.

**Concrete evidence** is a specific technical observation showing that the condition that formed the cycle no longer occurs. **Not reproducing the deadlock is not enough.** From the same data, start order and controller lock, observation shows where the second transaction now waits, or why it no longer waits, and that "A holds x and waits for y while B holds y" can no longer arise on the observed statements. Reading the code alone is inference (§6.8) and is not enough.

### 6.7 Number of runs
- **The existing 50-run thresholds in official documents stay as written.** Nothing here edits or removes one, and the number 50 is not applied to any other scenario.
- **Each threshold needs its own assessment, separately.** Found in this file: CNF-14, CNF-17, CNF-22, CNF-24, CNF-30, ONE-08, ROL-21, STP-07, OPR-15. ONE-08's "50 times" also appears in ADR-016 and its history appendix. Draft assessments were written on 2026-11-29 and are not approved; the same day the founder decided to keep all ten thresholds unchanged.
- One other repetition threshold exists in this file (Property-based row of §1): "≥ 10,000 runs per property in CI", a property-test count, not a concurrency scenario. It is an existing repetition threshold too, and so is assessed as well. Both lists come from a text search.

**Assessment of the existing thresholds (directed by the founder, 2026-11-29)**
- The **coding agent** drafts a separate assessment for each existing repetition threshold in `TEST_STRATEGY.md`.
- The **founder** reviews and takes the final decision on each threshold.
- **When:** during the review of TEST_STRATEGY, **before Phase 11 is approved**.
- Each assessment states: the **objective**, the **risk**, the **stability of the interleaving**, the **reason for the chosen number of runs**, the **recommendation** and the **limits of the evidence**.
- **No threshold is changed without a founder decision.**

**Scenarios that have no threshold**
- Each scenario is assessed **separately**, by its **risk** and the **stability of its synchronisation**. **No default number applies to all.**
- The number is chosen **before** the run, with its reason, and **every run is reported**.
- A C series is **PASS** only when the chosen number of valid runs has been reached and **all** of them are `PASS`. One `FAIL` makes the series `FAIL`. Otherwise, an `INCONCLUSIVE` run left in the series makes the series `INCONCLUSIVE`.
- Guidance, not a default number: a **forced** interleaving is meant to be deterministic, so one run that reaches every point shows that the cycle exists (R), or that it did not occur in that interleaving. Each scenario is still assessed on its own.

In addition:
- Repeating a forced run measures the stability of the harness and of PostgreSQL's choice of victim (which is not guaranteed). It does not measure frequency in operation. A test must accept either victim unless the expectation says otherwise.
- **Unforced** concurrency (stress) runs are supplementary. A clean series, of any length, never proves absence.

### 6.8 Kinds of evidence
| Class | Meaning |
|---|---|
| **Test assertion** | The test fails if it is not true |
| **Observed log or query** | Printed or captured in a run, not asserted |
| **Inference** | From code or from PostgreSQL behaviour |
| **Not verified** | No evidence |

A report states the class of each claim. For C, the final business state and the invariants should be **test assertions**.

### 6.9 Evidence policy for ADR-016
- Reports in `.local/` and uncommitted tests are **internal, not accepted** evidence.
- **The founder must accept evidence** before it is used as grounds to update an official conclusion of ADR-016.
- **Default:** ADR-016 cites only evidence that is stored in Git at an identified commit. A commit needs its own permission (CLAUDE.md), and `.local/` is git-ignored, so a report there cannot be committed where it is.
- **Exception:** citing uncommitted evidence needs the founder's separate approval **before** it is cited. The request for the exception states: the **file path**, its **SHA-256**, the **base commit**, the **reason it is not committed** and the **scope of the conclusion** it is meant to be cited for.
- **Permission to cite is not acceptance.** Allowing a citation does not mean the founder has accepted the evidence or the technical conclusion. Accepting evidence is a separate decision.
- **A commit is not acceptance.** Committed evidence still needs the founder's acceptance.
- **No Founder Decision is changed.**

**Location for managed evidence reports (location approved by the founder, 2026-11-29):** `docs/evidence/phase-11/`. The approval covers the location only. On 2026-11-29 the directory had not been created and no file had been moved; doing so, and committing, each need their own request. Moving a report there does not make it accepted evidence.

**Updating ADR-016 wording**
- A conclusion is updated **only when the founder has accepted the evidence**.
- The old conclusion stays traceable (the replaced sentence is recorded in the history appendix), together with the new evidence and its **commit**; under an approved exception, its **SHA-256** and **base commit** instead.
- The edit itself needs the separate permission of §6.

In addition: such an edit changes only the evidence status, never a finding's text or an option.

**Sample wording per finding** (instead of one sentence per section):
> REPRODUCED in a forced interleaving (R, scenario Kx, date, commit; or SHA-256 and base commit under an approved exception). Frequency unknown. No fix; C not run.

or
> Not reproduced by any test.
