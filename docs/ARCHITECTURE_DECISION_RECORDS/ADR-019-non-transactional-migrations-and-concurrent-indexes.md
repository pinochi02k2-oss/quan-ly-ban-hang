# ADR-019 — Non-transactional migration steps and `CREATE INDEX CONCURRENTLY`

**Status:** Proposed · 2026-12-04. **A draft for the founder.** Section 2 records **constraints that the founder has fixed**; section 3 holds **proposals**. **No design option in section 3 has been selected or implemented**, and the six open design decisions of section 7 remain open. Nothing in this record is implemented. Opened on the founder's decision of 2026-12-04 (round 11, item Y6), to design a way to run `CREATE INDEX CONCURRENTLY` through the migration runner. It changes **no** code, migration, database or runner. ADR-018 (Accepted for its Decision part) stays as it is; this record is a new ADR, as the rules require for a change of a decision. `0040` stays HELD and nothing here lets it be applied.

## 1. Context
- The runner of ADR-018 (step S3) runs **all** pending migration files in **one transaction**: `BEGIN`, the checks and the plan, each file followed by an insert into `schema_migrations`, then `COMMIT` (`packages/db/src/migrate.ts`). Its lock is a **transaction-level** advisory lock, `pg_try_advisory_xact_lock(1280525056, 1)`, released when the transaction ends.
- PostgreSQL does **not** allow `CREATE INDEX CONCURRENTLY` inside a transaction block. A plain `CREATE INDEX` takes a lock that blocks writes to the table while it is built.
- ADR-016's evidence retrieval needs an index on `audit_logs` (the partial index IX-2, later a case table). Every audit insert is part of the transaction of a mutating use case, so **blocking audit writes blocks the business operation** (it waits or fails; it is not dropped).
- The founder decided (round 11, Y6): open this ADR to support non-transactional migrations and `CREATE INDEX CONCURRENTLY`; **a maintenance window that blocks audit writes is not the default**; it is an exception that needs the founder's separate approval. The ADR must specify the **migration lock, recovery, the failure state, the check of an `INVALID` or `VALID` index, and that success is not reported before the index is verified.**

## 2. What the founder has fixed (as given)
These are **decisions of the founder, not proposals.** They bind the design; they are not among the undecided points.
1. Support for non-transactional migrations and `CREATE INDEX CONCURRENTLY` is to be designed here.
2. No blocking maintenance window as the default; only as an exception with a separate approval.
3. The design states: the migration lock, recovery, failure state, the `INVALID` or `VALID` check of an index, and no report of success before the index is verified.
Earlier decisions that still hold: audit events are never lost or silently skipped; in production the default never blocks audit writes (round 10, Y5); a disposable test database may block; development or staging may block in a controlled test.

## 3. Proposals (**design options; none is selected or implemented**; each is for the founder)
The constraints of section 2 are fixed. **The options below are not**: they are the ways this record proposes to meet those constraints, and the founder has chosen none of them.
### 3.1 Which steps are non-transactional
A migration file is **transactional by default**. A file is non-transactional only if it **says so in a way the runner and the checksum can see**. Options: a marker in the file name; a first-line directive in the file; a separate manifest. Not chosen. Whatever the form, it is part of what the runner hashes, so it cannot be changed after the fact.
A non-transactional file contains **one** statement that cannot run in a transaction (here, one `CREATE INDEX CONCURRENTLY`) and nothing else.

### 3.2 Order and numbering
The sequence stays gap-free and ordered (ADR-018). The runner commits the transactional files **before** the non-transactional one, runs it **alone**, and applies the files that follow only after the step has been **verified**. So a run is a series of segments, not one transaction; this changes the ADR-018 D2.1 statement that a whole run is one transaction. The held-migration barrier (`0040`) applies to every segment: a segment never contains a held file.

### 3.3 The lock
The transaction-level lock ends with the transaction, so it does not cover a non-transactional step. The step needs a lock that is held **for the whole run**, across segments: a **session-level** advisory lock on the same key, taken before the first segment and released after the last, plus the existing checks that the lock is still held by this session before each segment commits. Options for the key (the same key or a distinct one) are not chosen. A second runner that starts while the first is running must refuse, as today.

### 3.4 What is recorded, and the failure state
`schema_migrations` records a name when the file has **finished and been verified**. For a non-transactional step the order is: build; **verify**; then record the name. A step that has started and not finished is a **failure state** that must be visible: a row in a separate, append-only table (for example a "migration steps" table with the name, the segment, the start time, the end time and the state `STARTED`, `VERIFIED`, `FAILED`, `INDEX_INVALID`) or an equivalent. Not chosen. Without it a crash in the middle leaves no trace except an `INVALID` index. The schema of that table, and whether it needs a tenant column (it would not: it is global), are not decided. It would itself need a migration.

### 3.5 The `INVALID` and `VALID` check
After `CREATE INDEX CONCURRENTLY` returns, the runner reads the catalog (`pg_index.indisvalid` and `indisready` for the named index) and treats only a **valid, ready index whose definition matches the migration in every semantically relevant property** as success. The verification is **not limited to the table, the columns, the predicate and the uniqueness.** It covers every property that the migration specifies, including: the **schema and the target table**; the **access method**; the **key columns or expressions**; the **`INCLUDE` columns**; **uniqueness and `NULLS [NOT] DISTINCT`**; the **collation and the operator classes**; the **ordering and the NULL positioning** of each key; the **predicate**; and the **storage parameters and the tablespace where the migration specifies them**. A property that the migration does not specify is not required to match a particular value, but a property that it specifies is verified. How each property is read from the catalog is not designed here. A failed concurrent build leaves an `INVALID` index; the runner must **detect it and not report success**. **An `INVALID` index is not inert.** It is still maintained by writes, which is an update overhead. **In addition, an `INVALID` index left by a failed concurrent build of a unique index may still enforce uniqueness in some failure phases**, so it can make writes fail with a uniqueness error even though the index is not valid for queries. **Recovery must account for these side effects before it decides to drop, retain or retry:** dropping removes whatever enforcement the invalid index still gave; retaining keeps the overhead and may keep rejecting writes; retrying builds a new index while the old one is still there. The effect on writes that are in progress, and the audit writes in particular, is not assumed here. Recovery options for an `INVALID` index: drop it and retry; or stop and require an operator. Whether the runner may drop an index on its own is **not decided**; dropping is destructive in kind (it removes an object) and I propose that it needs an explicit option, not a default.

### 3.6 Recovery after a crash or a lost connection
A restart finds one of: no index; a `VALID` index; an `INVALID` index; a `STARTED` step with no outcome. The rules: **an existing `VALID` index is not recorded as applied solely because its name and definition match.** **Recovery must establish that the index belongs to the interrupted migration execution.** Where a **durable `STARTED` record linked to the migration identity and checksum** exists, it is the **provenance**: with it, a `VALID` index with the expected definition is **verified and recorded** (the step completed after the crash). **Where provenance cannot be established, the case requires reconciliation and operator review**; **an index that may have been created out of band is never adopted silently.** An `INVALID` index follows 3.5, including its side effects; a `STARTED` step with no index is retried after the lock is taken again. A connection lost while the statement runs can leave the server still building; the runner must check the build is no longer running (the catalog shows running index builds) before it retries, so two builds never run at once. The outcome-unknown class of ADR-018 (exit code 4) applies: if the runner cannot tell whether the step finished, it says so and does not retry blindly.

### 3.7 No success before verification
The run reports success, and the exit code is 0, only after every segment is committed **and** every non-transactional step is verified. Until then the status command reports the target as **not up to date** and names the step.

### 3.8 Interaction with audit writes
`CREATE INDEX CONCURRENTLY` takes a lock that does not block inserts, but it waits for transactions that started before it to finish, and it does two passes. **Long audit-writing transactions delay it**, and a very long one can make it wait for a long time. A `lock_timeout` and a `statement_timeout` for the step are **policy values and are not set here**. The effect on write throughput while it runs is to be **measured** (the benchmark of ADR-016, BM-4), not assumed.

### 3.9 Maintenance window (exception only)
A blocking build is allowed only with: the founder's separate approval for that run; a **plan that preserves the audit** (what the operations do while writes wait: a bounded wait then a visible failure, never a drop); and a recovery plan. It is **never** the default path in production.

### 3.10 Non-production
In a disposable database a blocking plain `CREATE INDEX` is allowed (it is faster and the runner may still prefer `CONCURRENTLY` so that the same path is exercised). In development or staging a blocking build is allowed in a controlled test.

## 4. Alternatives
1. **Keep one transaction and a plain `CREATE INDEX`.** Blocks audit writes while it builds: contradicts the founder's default. Rejected by the decision.
2. **Build the index outside the runner by a hand-run script.** The history table and the checksum would not know it; the next run could re-create or disagree with it; it is the kind of out-of-band change that ADR-018 was written to remove. Not proposed.
3. **A new table instead of an index (IX-3).** Avoids a large index build on `audit_logs`, and is the target in ADR-016; it still needs a migration, but a **new empty table is created quickly**. It does not remove the need for this ADR if any index on a large existing table is wanted later.
4. **A partial index (IX-2) built concurrently.** The case this ADR is opened for.

## 5. Consequences
- The runner changes from "one transaction for the run" to "segments". That touches ADR-018 D2.1, the planner, the status command, the tests that assert one transaction (the migration harnesses) and the execution barrier of `0040` (it must hold in every segment).
- A new kind of state (a step that started and did not finish) must be stored and shown.
- A new class of failure (`INVALID` index) is detected and reported.
- It is **forward-only**: no rollback of a built index is promised.
- It adds a table (if 3.4 is adopted), so its own migration waits for `0040`.
- Cost and risk: real, not measured. The founder's choice of a session-level lock reopens the questions the transaction-level lock closed (a session that dies leaves the lock until the server notices).

## 6. What must be proven before this ADR could be Accepted (acceptance criteria; none done)
- **MR-1.** `CREATE INDEX CONCURRENTLY` runs through the runner in a disposable database and ends with a verified `VALID` index.
- **MR-2.** A forced failure of the build (a unique violation on a unique index, a cancelled statement, a killed backend) leaves a state that the runner **detects**, reports as failed, and does **not** record as applied.
- **MR-3.** An `INVALID` index is never reported as success; its recovery follows the rule chosen in 3.5.
- **MR-4.** A crash of the runner during the step is recovered by 3.6 with no second concurrent build.
- **MR-5.** Two runners at once: the second refuses, also while a non-transactional step is running.
- **MR-6.** The held migration is never applied, in any segment, also after a recovery (the existing barrier tests keep failing if it is).
- **MR-7.** Concurrent audit writes during the step: none lost, duplicated or out of order; `audit_verify_chain` passes (the benchmark of ADR-016, BM-4).
- **MR-8.** The status command reports a half-finished step and never "up to date".
- **MR-9.** Negative controls: each test fails on today's runner.
- **MR-10.** The exit codes of ADR-018 (0 to 4) keep their meaning; the new states map to them without a new silent meaning.

## 7. Open questions for the founder
1. The form of the marker (file name, directive, manifest) for a non-transactional file.
2. Whether the runner may drop an `INVALID` index on its own, or only on an explicit option.
3. Whether a "migration steps" table is accepted, with its own migration after `0040`.
4. The timeouts (`lock_timeout`, `statement_timeout`) for the step.
5. Whether the session-level lock uses the same key as today's lock or a distinct one.
6. Whether one non-transactional file per statement is the only form allowed.

### 7.1 The six questions with their options and consequences (added 2026-12-04; **nothing is chosen**)
The founder said (round 12) that the six questions stay open until their content and options are compared in full, and that I must not guess. Each is set out below so that the comparison can be made.
| # | Question | Option A | Option B | What each costs or risks |
|---|---|---|---|---|
| 1 | Marker of a non-transactional file | in the **file name** (for example a suffix) | a **first-line directive** inside the file | the name is visible in a listing but a rename changes the hash and the sequence check; a directive is part of the hashed bytes and cannot drift, but a tool that reads only names will not see it |
| 2 | May the runner drop an `INVALID` index itself? | **only with an explicit option** | **by default** | an unattended drop removes an object without a person looking, and removes whatever uniqueness enforcement an invalid unique index still gave; a default that does not drop leaves an invalid index that costs writes, and may keep rejecting them, until someone acts (3.5) |
| 3 | A "migration steps" table for the failure state | **yes** (own migration after `0040`) | **no**: derive the state from the catalog (`indisvalid`) and `schema_migrations` only | the table records a step that started and never finished, which the catalog cannot, and its record linked to the migration identity and checksum is **the provenance** that lets recovery tie an existing index to the interrupted execution (3.6); without the table there is **no provenance**: a crash before the index exists leaves no trace, and a `VALID` index found later cannot be shown to belong to this run, so it **cannot be adopted safely and goes to reconciliation and operator review** (an index created out of band would look the same) |
| 4 | `lock_timeout` and `statement_timeout` for the step | set values | none (wait without limit) | a limit makes a stuck wait visible and fails the step; none can wait behind a long audit-writing transaction indefinitely. **No value is proposed here** |
| 5 | Lock key | the **same** key as today's lock (1280525056, 1), now at session level | a **distinct** key | the same key keeps one rule "only one run at a time" for transactional and non-transactional work; a distinct key allows a transactional run beside a build, which the segments of 3.2 do not want |
| 6 | Allowed form | **one statement per non-transactional file** | several statements in one non-transactional file | one statement gives a clear verify-then-record unit; several would need a per-statement state and a partial-failure rule |
These options are drawn from sections 3.1 to 3.8 of this record; none is a decision.

## 8. Verification
Done: the runner and the guard were read (`migrate.ts`, `migrate-guard.ts`, `migrate-inspect.ts`) for the lock type and the single transaction; the ADR index and the rules for ADRs were read. **Not done:** anything was run; PostgreSQL behaviour stated above (that `CONCURRENTLY` cannot run in a transaction block, leaves an invalid index on failure, waits for older transactions) is **from my knowledge of PostgreSQL 16, not checked against its documentation in this work or on a server**. It must be verified on the disposable 16.16 server before the ADR is accepted.

**Independent reviewer note (attributed to the reviewer, not to the drafter).** An independent review on 2026-12-05 verified the PostgreSQL behavior statements against the official PostgreSQL 16 documentation. No database experiment was run. Verification on a disposable PostgreSQL 16.16 server remains required before ADR acceptance. *The paragraph above is kept as written: it records what the drafter had and had not verified when the draft was written.*
