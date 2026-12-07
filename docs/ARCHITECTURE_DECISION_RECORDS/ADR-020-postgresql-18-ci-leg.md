# ADR-020 — PostgreSQL 18.7 as a CI qualification leg, with PostgreSQL 16 kept required

**Status:** Accepted · 2026-12-07 by the founder (gate 1 of section 3 is met by this acceptance; gates 2 to 8 still need evidence, and the recommendations of section 11.1 are adopted with it) · proposed 2026-12-04. The text below was written as a draft and is kept as written. **A draft for the founder; nothing in it is implemented.** It proposes **one narrow change of CI policy**: it adds a PostgreSQL 18.7 qualification leg beside the required PostgreSQL 16 leg. It adjusts **only** the clause "Tests use PostgreSQL 16 only" of ADR-018 (line 63 of that record). **ADR-018 stays as it is, as a historical record**; this ADR does not rewrite it. It changes **no** CI workflow, code, schema or migration, and runs nothing. It does **not** approve a production upgrade or a production deployment. Migration `0040` stays **HELD and is never applied** by anything in this record.

## 1. Context
- ADR-018 fixes the disposable PostgreSQL to **16.16**: the Windows provider uses the EDB 16.16 zip, the Docker provider uses an image pinned **by digest** to 16.16, the code checks the server number `160016` (`docker-policy.ts`), and `db:verify-migrations` uses 16.16 and logs its version.
- The documents say "PostgreSQL 16+" (`SYSTEM_ARCHITECTURE.md`, `DATABASE_DESIGN.md`, `DISCOVERY_AND_ARCHITECTURE*.md`).
- The founder decided (2026-12-04) that the **production major target is PostgreSQL 18**, with a **baseline of 18.7** for CI qualification.
- `lsc_dev` runs PostgreSQL 19 and is outside this record.

## 2. What the founder has decided (as given)
1. **PostgreSQL 18.7 is the selected qualification baseline.** Its Docker image **must be pinned by digest before the qualification is executed**. **No digest has been selected or implemented by this ADR, and nothing is pinned in CI today.** A **reviewed implementation change** is required before the qualification leg can run. A later change of minor release also goes through review.
2. **PostgreSQL 16 remains a required CI leg.**
3. **PostgreSQL 18.7 is first a qualification leg.** It is promoted to a **required** leg **only after all the transition gates (section 3) pass.**
4. **Both major versions test disposable databases up to schema `0039`.** `0040` stays held and is never applied.
5. **ADR-018 is preserved as history;** this ADR proposes the narrow CI policy change.
6. **CI qualification is not a production-upgrade approval.**
7. **Acquiring a Windows ZIP of PostgreSQL 18.7 and provisioning the full benchmark environment are separate approvals** (section 6 and 7).
8. PostgreSQL 19 is not required in CI.
**Source and check:** the official release notes of 18.7 are at https://www.postgresql.org/docs/release/18.7/. The statements of section 4 follow the founder's instruction. **The drafter read that page on 2026-12-06 and recorded the check in section 4.1** (PV-7); before that date the drafter had not read it. The check is by the drafter, not an independent review, and it does not select a digest.

## 3. Transition gates (a leg becomes required only when all hold)
The founder's list. Each gate needs **evidence**, kept with the qualification report.
1. **This ADR is reviewed and accepted.**
2. **The actual server version is verified in CI:** the run reads the real server number and refuses a server that is not 18.7 on the 18 leg and not 16.16 on the 16 leg. A name or a tag is not evidence.
3. **The required database and API test suites run on both PostgreSQL 16 and PostgreSQL 18.7.** The API gate and the database tests are the same suites on both.
4. **Migration and provisioning are verified up to schema `0039` on both versions; `0040` is neither applied nor changed.** The existing execution barrier of `0040` holds on both (its tests do not regress). **Implementation dependency:** this gate cannot run, and **the qualification cannot execute**, until **the PG18.7 disposable provider and the PG18.7 variant of `db:verify-migrations` have been designed, implemented and independently verified**, each **under a separate authorization**. **Neither exists, and this ADR designs and implements neither.** **The existing PG16.16 path remains unchanged.**
5. **No regression in: transactions, triggers, concurrency, roles, audit and the migration barrier.** This covers the one-transaction runner, the audit chain and its lock, the role policy and the provisioner, and the concurrent-use cases that the current suites exercise.
6. **No new, unexplained failure and no new, unexplained skip** on 18.7 compared with 16.
7. **The workflow is green on both major versions.** This gate concerns **the execution of the workflow** and is verified by PV-8. It does **not** concern the repository's branch-protection or required-status-check settings, which are **not known to me, not verified and not changed here** (settings outside the workflow file).
8. **Evidence-backed qualification:** a written report of the differences found between the two versions, the test results of each leg, and the runs they come from. The thresholds (how many consecutive green runs, how long the leg observes) are **policy values that the founder has not set; none is set here.**

## 4. Release-note caveats for 18.7
**Reference:** the official PostgreSQL 18.7 release notes, <https://www.postgresql.org/docs/release/18.7/>. **The drafter read them on 2026-12-06;** the check of the two statements below against the relevant entries is in section 4.1. (When this section was first drafted, the drafter had not read them.)
1. **Only the indexes that the relevant release-note entries identify as potentially affected need `REINDEX` evaluation.** This does **not** mean that all indexes must be rebuilt.
2. **A user who relies on incremental backups should establish a new full backup after updating, before continuing the incremental backup chain.**
**Scope.** These cautions concern **long-lived databases** and **future production-upgrade planning**. Reading in this repository (documentation, not run): the CI and test databases are **created new for each run** (a disposable server, an empty data directory), so no existing index or incremental backup file is carried into them; the restore drill BKP-01 uses `pg_dump` and `pg_restore`, not an incremental backup. They are recorded here so that **any production-upgrade plan** (a separate approval) addresses them: which indexes the release notes identify and whether the database has any of them, and a new full backup before an incremental chain is continued. This ADR plans none of it.

### 4.1 Check against the release notes (read 2026-12-06, release date shown: 2026-11-12)
Read in the built-in browser from <https://www.postgresql.org/docs/release/18.7/>. **Nothing was run, and no database was inspected.**
- **Statement 1 matches.** The page says that several bugs could result in index corruption, and asks the reader to examine the changelog entries that mention `REINDEX` and to reindex the indexes that might be affected. It does not ask for every index to be rebuilt. The entries that recommend or ask for a `REINDEX`, as read: **btree indexes on `bpchar` columns** (de-duplication is unsafe because `bpchar` equality ignores trailing spaces; the fix disables de-duplication for new entries and does not repair existing ones, so a `REINDEX` is asked for); **GIN indexes** (missed removal of dead entries by `VACUUM`, and page deletion after an incomplete split; `REINDEX` recommended if corruption is suspected); **`gist_trgm_ops` indexes** (a `REINDEX` is asked for); and **indexes of TOAST tables** (a missed update of `pg_index` fields after `REINDEX CONCURRENTLY`; a `REINDEX` suffices to recover)
- **Statement 2 matches.** The page says that existing incremental backup files should not be trusted, and recommends taking a new full backup after updating and using it as the basis for later incremental backups
- **An entry relevant to ADR-019.** Logical replication could use an index left behind by a failed `CREATE INDEX CONCURRENTLY`, giving wrong results because that index is likely incomplete. This agrees with ADR-019's point that an `INVALID` index is not inert; it is **not** a statement about the migration runner
- **Reading in this repository (a keyword search of the `.sql` migrations; not a check of a database, and not of types generated by code):** the only `bpchar`-type columns found are two `char(3)` `currency` columns (`0012_catalog.sql`, `0015_payments.sql`); no index, unique constraint or primary key on them was found; no GIN, GiST or `pg_trgm` use was found. This is **not** a finding that no index of the listed kinds exists
- The page also says that a version earlier than 18.6 should read the 18.6 notes (section E.2); **the 18.6 notes were not read**
- **Limits.** The page is long and was searched by keyword for `REINDEX`, `CONCURRENTLY`, incremental backup and `pg_combinebackup`; entries that do not use those words were not read one by one. This check does not replace an independent review, does not select a digest and is not a production-upgrade approval

### 4.2 The 18.6 release notes (read 2026-12-06, release date shown: 2026-08-13; note that 18.5 was never released)
Read in the built-in browser from <https://www.postgresql.org/docs/release/18.6/>, by Claude under the founder's delegation, **by keyword search on index, REINDEX, incremental backup, GIN, `reltuples`, `btree_gist`, `ltree` and `bpchar`; entries without those words were not read one by one.** Nothing was run and no database was inspected. This closes the part of PV-7 that said the 18.6 notes were not read; it is not an independent review.
- **Index entries.** `contrib/btree_gist` (NaN handling in `float4`/`float8` opclasses and sorting of `bit`/`varbit` entries: reindex recommended) and `contrib/ltree` (integer overflow in comparisons; the page says reindexing may be needed). Parallel GIN index builds could store a bogus `reltuples` (the page gives a query over GIN-indexed tables). A GiST/SP-GiST index-only scan could mis-decode index tuples (affects the `range_ops` opclass of GiST). A missed serialisation conflict on an initially empty btree index. `REINDEX CONCURRENTLY` with a deferred uniqueness constraint reported spurious violations.
- **Backup entry.** Changes that clear visibility-map bits were missed by the WAL summarizer, which could produce **incorrect incremental backups**. This agrees with statement 2 of section 4.
- **Reading in this repository (a keyword search of the `.sql` migrations `0001` to `0039` and the held `0040`; not a check of a database):** no `btree_gist`, `ltree`, `USING gist`, `USING gin`, exclusion constraint, `CREATE EXTENSION` or `REINDEX` was found (the only `EXCLUDE` hits are `EXCLUDED.` in an upsert and a column named `excluded_count`). So none of the indexes named by the 18.6 notes was found in the schema. This is **not** a finding about a long-lived database, which may differ.
- **Consequence for this ADR:** nothing in 18.6 changes the CI qualification plan. For a future production upgrade the 18.6 entries join the 18.7 ones in the list a plan must check.

## 5. Pinning and the providers
- **Docker leg (CI, Linux):** the image of 18.7 **must be pinned by digest before the qualification is executed**, and the pin must be **recorded by a reviewed implementation change** that also updates the expected server number. **No digest has been selected or implemented by this ADR, and no image is pinned in CI today.** The qualification leg **cannot run** until that reviewed change exists. ADR-018's policy holds one image and one number today; it would hold one pair for each major version.
- **A change of minor release** (18.7 to a later minor) is a reviewed change that updates the pin, the expected number and the qualification evidence. A floating tag is not used.
- **`db:verify-migrations`** stays on 16.16 and **is not changed**; gate 4 needs a PG18.7 variant, which is **neither designed nor implemented here** (see gate 4). **The existing PG16.16 path remains unchanged.**
- **Windows:** see section 6.

## 6. Windows package (a separate approval)
- **Design intent (accepted by the founder):** prepare a **PostgreSQL 18.7 Windows x64 ZIP**, separate from the 16.16 package, **for local qualification only**. **It is not required for the Linux CI leg to run 18.7.**
- **When a separate permission is given, the acquisition is:** version **18.7**; the **official SHA-256** verified against an official source; extracted **separately** into **`.local/pg18`**; **no system-wide installation, no change to PATH or services, and no effect on PostgreSQL 19 or `lsc_dev`.**
- **Nothing is downloaded or installed under this ADR.** The ADR-018 policy holds a manifest of the whole 16.16 tree (S2a); an 18.7 package would need its own manifest and policy code, a code change that is **not** authorised here.

## 7. Benchmark environment (a separate approval)
The full benchmark of the audit index (372.3 million synthetic records, PostgreSQL 18, a dedicated isolated temporary environment) is **not part of CI** and is **not** covered by this ADR. **Provisioning that environment, or any cost, needs its own approval.** CI qualification and the benchmark are different things.

## 8. Alternatives
1. **Move CI from 16 to 18.7 at once.** Loses the compatibility baseline. Not chosen.
2. **Run 18 only in the benchmark environment.** Production would be untested in CI. Not what the founder decided.
3. **Make 18.7 required immediately.** The founder decided it is a qualification leg first.
4. **Add 19.** Not required.

## 9. Consequences
- A larger test matrix, a second pinned image and its policy, and a set of gates with evidence.
- ADR-018 remains the historical record of the 16.16 decision; this ADR changes only the "16 only" clause, by a new record (an accepted ADR is not edited).
- Two legs roughly double the time of the jobs that start a disposable database (the `verify` and `load` jobs, about 4 and 3 minutes in recent runs). **Not measured for two legs.**
- No production deployment or upgrade is approved by this record.

## 10. Verification (to be shown before this ADR could be accepted; none done)
- **PV-1.** The 16 leg is unchanged and stays green.
- **PV-2.** The 18.7 leg starts a disposable server from a digest-pinned image, reads its real server number and refuses any other.
- **PV-3.** Gates 3 to 6 are evaluated on recorded runs of both legs, and the difference report is written.
- **PV-4.** The pin of 18.7 changes only through a reviewed change.
- **PV-5.** `0040` is neither applied nor changed on either leg (the barrier tests hold on both).
- **PV-6.** The documents that say "PostgreSQL 16+" are brought in line in a separate change.
- **PV-7.** The release notes of 18.7 (<https://www.postgresql.org/docs/release/18.7/>) are read and section 4 is checked against the relevant entries, before the digest is selected. **Status (2026-12-06): the drafter's reading and check are recorded in section 4.1.** It is not an independent review; the 18.6 notes (E.2) were not read, and the entries that do not use the searched keywords were not read one by one. Whether PV-7 is satisfied is for the founder.
- **PV-8.** **The qualification workflow completes successfully on both PG16 and PG18.7.** This verifies **workflow execution only**; it does **not** verify, and is not evidence of, any repository branch-protection or required-status-check setting.
- **PV-9.** The PG18.7 disposable provider and the PG18.7 variant of `db:verify-migrations` are designed, implemented and **independently verified, each under a separate authorization**, **before** the qualification is executed; the PG16.16 path is shown unchanged.

## 11. Open questions for the founder
1. The thresholds of gate 8 (the number of green runs, the observation period).
2. The review rhythm of the 18.7 pin.
3. Matrix of the same jobs, or a separate job, for the 18.7 leg.
4. Whether the 18.7 leg is made a required status check in the repository settings, and by whom.
5. The digest of the 18.7 image, to be selected in a reviewed implementation change (none is selected).
6. The design, implementation and independent verification of the PG18.7 disposable provider and of the PG18.7 variant of `db:verify-migrations`, each under a separate authorization (none exists).
7. The reading of the official 18.7 release notes against section 4 (PV-7): the drafter read them on 2026-12-06 and recorded the check in section 4.1. Open for the founder: whether that is enough, whether the 18.6 notes (E.2) are to be read, and whether an independent reading is required.

### 11.1 Recommendations by Claude under the founder's delegation (2026-12-06; none is a founder decision, and this ADR stays Proposed)
- **Question 1 (gate 8 thresholds):** recommend **10 consecutive green runs on `main` and pull requests of both legs, over at least 14 calendar days**, with no unexplained failure or skip (gate 6). These are policy values; the founder may set others.
- **Question 2 (review rhythm of the pin):** recommend a review **at each PostgreSQL minor release** and at least **every quarter**, as a reviewed change (section 5).
- **Question 3 (matrix or separate job):** recommend a **separate job** for the 18.7 leg, so the required 16 leg and its checks are unchanged and a failure of the qualification leg does not block merges until gate 8 is met.
- **Question 4 (required status check):** recommend it **only when the leg is promoted** (decision 3 of section 2), by the repository owner; not before.
- **Question 7 (release notes):** the 18.6 notes are now read (section 4.2). An independent reading is still for the founder.
- **Questions 5 and 6 (digest; provider and `db:verify-migrations` variant) are implementation work** needing separate authorisations; no recommendation changes that.
- **Acceptance of this ADR (gate 1) is not delegated.**
