# Task Record: customer data that survives an erasure (repair of 10.5)

Date: 2026-12-22. Branch: `fix/erasure-gaps`, from `origin/main` at `0a17d50`. Plan: [STEP_ERASURE_GAPS_PLAN.md](../phase-12/STEP_ERASURE_GAPS_PLAN.md); D-0 to D-9 approved as recommended by the coordinating session on 2026-12-22.

**Phase 12 Q8 ("no erasure code") still holds for 11.I.** This repairs what step 10.5 already claims: no new policy, period, route or partial erasure. FQ-1 (the platform's comment id stays) and FQ-2 (the other places that keep buyer data) are with the founder.

## What was built
- **The customer's comments** are now those linked to the customer and every other one written by one of their identities, on the same platform. Before, a comment that never became an order line was missed.
- **One redaction of a set of comments**, used by the erasure and by retention: text, author name, author id, parse result, both texts of every edit and a reviewer's note go. Open reviews close with the reason `comment_redacted`. An ordered comment keeps its line and customer.
- **Webhook payloads** are found through those comments and through the payload's author-id field on the platform of the event's account; never by a search of the text.
- **No way back:** an erased comment that arrives again, by webhook or import, is a `duplicate`; nothing is written and the new event's payload is redacted in the same transaction.
- **Stored answers:** in the answers of the customer's orders, recipient, phone and line become markers. The row stays, so a retry is answered and makes no second order.
- **Expired idempotency keys** are deleted by the next new key of the shop (50 at a time, locked rows skipped), by an erasure and by a retention run. Always by the database clock.
- **Counts** `commentEdits`, `reviewItems`, `storedAnswers`, `expiredKeys` join the DSR summary and audit; `IDEMPOTENCY_KEY` joins the retention log and audit.
- `setParse` stores SQL NULL instead of a JSON `null` when there is no result.

**Migration `0057_comment_redaction_final.sql`:** `live_comment_edits.redacted_at`, a column-level UPDATE grant and a one-time redaction trigger; a second trigger on `live_comments` for rows already redacted; the category `IDEMPOTENCY_KEY`. No new function, table or policy, no back-fill (the header says what a database with redacted rows needs first). Disposable databases only.

## Tests
- **New:** DSR-04 to DSR-10, RET-03 and RET-04 (`erasure.test.ts`), IDEM-11 (`idempotency.test.ts`).
- **Changed:** RET-01 (the new category; 12 log rows instead of 9), SHD-02 (two new triggers), the migration lists, DSR-09 (prints every table left).
- **Changed on purpose, please check: SHD-08** (`temp-shadowing.test.ts`). It forbids later migrations to redefine or alter the hardened functions, but its pattern also matched a trigger that only calls one (`EXECUTE FUNCTION redaction_once(…)`). It now lets that form pass. Controls in the test show that CREATE, ALTER, DROP and GRANT are still caught.

## Tests actually executed
- **Before the fix**, by the coordinating session in the main checkout (disposable PostgreSQL) at `7dff8bc`: 12 failed, 7 passed. All 11 tests of `erasure.test.ts` and IDEM-11 failed, each on an assertion about the gap; no set-up failure was seen.
  - In DSR-10, the proof that a redaction could be undone is that five updates of a redacted comment succeeded. The failures on `live_comment_edits` (`42501`, no `redacted_at` column) show only that the grant and the column were missing.
- **After the fix**, in this worktree (no PostgreSQL): typecheck passed; `eslint` on the API and `packages/db` sources and the changed tests: no findings; no-database suite 16 files, 231 tests passed. After merging `origin/main` at `dfbe980` (11.F part 1, the idempotency path fix): typecheck and `eslint` clean, 18 files, 245 tests passed. A read-only Sonnet review, which walked through the SQL and the tests by reading, found no HIGH, one MEDIUM (a kept place missing from SECURITY_AND_PRIVACY §5) and eight LOW points. Fixed: the MEDIUM, the lock order in the erasure, a hard limit for the batch, and the wording of docs and the migration header.
- **After the fix, on the database**, by the coordinating session in the main checkout on 2026-12-22 at `873b547` (disposable PostgreSQL 16.16, migration 0057 applied there):
  - full API suite: 101 files passed, 1 skipped; 998 tests passed, 6 skipped, 0 failed. It holds every file named in step 5 of the plan;
  - `packages/db`: 8 files, 286/286 passed.
  - `db:verify-migrations` was not run.
- After that run, `origin/main` (`1572685`, the request-log fix) was merged in without a conflict, and these results were recorded. The database tests were not repeated on that merge; CI runs them.
- **SHD-08 checked** by the coordinating session: the changed pattern lets only `EXECUTE FUNCTION …` in a trigger pass, and the controls cover the four forms that must stay forbidden.

## Limits and follow-ups
- The plan's table of stored answers missed one: resolving a review stored the whole comment, name and text included. 11.F part 1 (merged) reduced that answer to ids and states, so nothing was needed here.
- The limits are in SECURITY_AND_PRIVACY §5. The retention job is still not scheduled.
- **Follow-up:** the data export (DSR-01) leaves out the buyer's comments that never became an order line. It can reuse the same definition.
- **Deadlock:** resolving a review locks the item, then the comment; a redaction does the reverse. PostgreSQL ends one side with an error and nothing is half done; repeat the action. Same kind as R-2 of the plan.
- **No audit record** for two system clean-ups: the redaction of a redelivered payload and the batch removed by a new key. The erasure and the retention run are audited with counts.
- Left to 11.I: raising `orders.version` in an erasure (ADR-016 R-03).
