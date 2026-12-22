# Phase 12 — 11.G: simulated flag on imported comments (step plan)

**Status:** technical plan of 2026-12-22. The coordinating session approved going straight to code, because the founder's decision (ADR-016 §3.9, G-1 … G-6) already fixes the content. This plan raised no open choice.

**Governing text:** [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md) §3.9. Background: [ADR-016_11G_SIMULATED_CSV_PROPOSAL.md](ADR-016_11G_SIMULATED_CSV_PROPOSAL.md).

## 1. What will be built
1. **`ImportComments`** (`apps/api/src/modules/live/application/use-cases.ts`) stores `account.isSimulated` instead of `false` (G-1). The account is already loaded there. The CSV and JSON forms share this code.
2. **`PgLiveRepository.insertComment`** turns the refusal of the `simulation_guard` trigger into `409 SIMULATION_NOT_ALLOWED` (G-5). It matches SQLSTATE `42501` **and** the trigger's message; every other `42501` passes through unchanged.

No migration, route, permission or web change (G-6). Webhooks and existing rows are untouched (G-2, G-4).

## 2. Facts checked in the code
- `ImportComments` and `ProcessWebhookEvent` are the only callers that insert comments, both through `CommentProcessor.intake` and `insertComment`.
- The trigger's text is the same in `0011` and in `0040`, which restates the function.
- The trigger is `BEFORE INSERT`, so in a production database it also refuses a comment that is already stored: it fires before `ON CONFLICT DO NOTHING`. That matches G-5, which refuses the whole import.
- `simulation_guard` fires on `UPDATE` only for the `is_simulated` column, so editing an old comment does not reach it.
- A webhook refused by the trigger would now fail with the same code instead of a raw database error. No webhook source is bound with `NODE_ENV=production`, and either way the transaction rolls back and the event is retried.
- **`SIMULATED_DATA_TO_REAL_CARRIER` cannot be reached through the API today.** No adapter is bound for a real account, so a dispatch stops earlier with `CARRIER_ADAPTER_UNAVAILABLE`. SIMC-07 therefore binds a stand-in adapter for the real account, to reach the check it is about.

## 3. Tests (written first)
| File | Rows | Needs |
|---|---|---|
| `apps/api/test/simulated-import.test.ts` | SIMC-01 … 07 | a database of its own (`createIsolatedDatabase`), because SIMC-05 changes the environment label |
| `apps/api/test/simulated-import-unit.test.ts` | the flag given to the pipeline (SIMC-01 … 03), the narrow translation (SIMC-05, 06) and the trigger text in the migrations | no database |
| `apps/api/test/live.test.ts` | SIMC-08 is the existing WHK-01, unchanged | the shared database |

`approvedScenario` (`test/support/flows.ts`) gets an optional `beforeEnd` step, so that SIMC-07 can set the old, wrong flag before the version is generated. Other callers are unaffected.

## 4. Documents
`INTEGRATION_SPECIFICATION.md` §8, `DATABASE_DESIGN.md` (`live_comments`), `API_SPECIFICATION.md` (the import route's new refusal), `TEST_STRATEGY.md` (SIMC rows), `PROJECT_STATUS.md` and a Task Record.

## 5. Acceptance, assumptions and risks
- **Acceptance:** SIMC-01 … 08 and the full API suite pass on PostgreSQL, and `openapi:check` shows no difference.
- **Assumption:** no code or test relies on imported comments of a simulated account being stored as real. The full suite decides.
- **Accepted risk (G-4):** old rows keep a wrong flag, so one livestream can show both values. No gate reads the comment's flag.
- **Risk:** a later migration could reword the trigger's message, and the refusal would become an internal error. The import would still be refused, and a test without a database compares the text.

## 6. Rollback
Revert the code. Rows written meanwhile keep the correct flag, and older code reads them.
