# Task Record — QUE-05 diagnostics (test only)

## Founder decision
- Plan approved 2026-12-12 ("Duyệt theo đề xuất", Q1–Q4): only QUE-05; widen the wait only if the cause is the wait.

## Outcome: instrumentation only, not a fix
- First idea: a relay batch of 5000 instead of 50 (the claim takes the oldest due rows of the shared database, so a backlog above the batch could starve our newer row). A separate-context review rejected it:
  - The relay loop claims 50 rows per 100 ms, so starvation needs a backlog of thousands, not 50.
  - The QUE-05 worker shares the `events` queue and prefix with the relay and has no handler for foreign topics, so every foreign row claimed is retried and then dead-lettered (`store.dead`). A batch of 5000 would dead-letter every due row of the database, can break other test files running in parallel, and would make our newest row wait behind them: a plausible cause of the timeout, made worse.
- Reverted. The relay stays at batch 50.
- Kept: on timeout the error states the row (status, `locked_until`, attempts), the run count, the number of due older rows before the loop started, and the BullMQ job counts. The next red run then names its cause.

## Limits
- The cause of the QUE-05 flake is still **unknown**. This machine has no Redis (the suite is skipped locally) and Docker needs a separate permission (G-DOCKER); nothing here reproduced it.
- Candidate real fixes, not done: give QUE-05 an isolated database (`test/support/isolated-database.ts`) or claim only its own row, so no foreign row reaches its worker. Both need Redis to verify, so they should follow a red run with the new message, or a Docker permission.
