# ADR-016 section proposal: simulated flag on imported comments (11.G)

**Status: ACCEPTED by the founder on 2026-12-22** ("Duyệt cả hai", relayed by the coordinating session; all three questions as recommended). The binding text is ADR-016 §3.9; this file is kept as the background, unchanged except for this line. Written 2026-12-22 for Phase 12 step 11.G (answer Q4 of `PHASE_12_PLAN_PROPOSAL.md`). Nothing here is built. ADR-016 itself is not edited: on acceptance, the text of part 2 is copied into ADR-016 as a new §3.9.

All names, codes and test IDs are proposals until the step plan fixes them. Code was read at `ae1ba6d`; no test was run for this document.

---

## 1. Today's behaviour

### Where the flag is set
| Path | Value stored on `live_comments.is_simulated` | Code |
|---|---|---|
| Import (CSV paste **and** the JSON `comments` form) | always `false` | `apps/api/src/modules/live/application/use-cases.ts:210` |
| Signed webhook | the event's flag, which is `source.simulated \|\| account.isSimulated` | `use-cases.ts:273`; `integrations/application/use-cases.ts:152` |

The import already loads the livestream's social account (`use-cases.ts:191`), so the correct value is at hand and unused.

### What reads the flag
| Reader | Which flag it reads | Effect of the wrong value |
|---|---|---|
| `GET /livestreams/:id/comments` and the review queue (`COMMENT_SELECT`, `pg-live.repository.ts:100–104`) | the **comment's** | a simulated comment is reported as real |
| Database guard `simulation_guard` on `live_comments` (`0017_live.sql:75`, function in `0011:14–20`) | the **comment's** | the guard never fires for an imported comment |
| Export version flag, and through it the Excel banner and the refusal to send simulated data to a real carrier (`versions.ts:77`; `pg-export.repository.ts:279–284`; `dispatch.ts:73`; `file-b-start.ts:111`; `submit-approved-item.ts:88`) | the **account's**, never the comment's | none |

So the wrong label does **not** open a way to send simulated orders to a real carrier. It is a labelling error, against ADR-010 decision 2 ("every row produced through a simulator carries `is_simulated = true`"), plus one gap in the production guard. No web page shows the comment's flag today.

### Production
- A simulated account cannot be inserted in a database labelled `production`: the trigger refuses it, and the API answers `409 SIMULATION_NOT_ALLOWED` (`pg-integrations.ts:104`).
- The label is the row in `deployment_environment`, not `NODE_ENV`. Staging runs with `NODE_ENV=production` (`infra/staging/ecs.tf:17`) and the label `staging` (`STAGING_RUNBOOK.md:137`), so simulated accounts are allowed there.
- **The gap:** if a database that already holds simulated accounts were later labelled `production`, an import into one of them would succeed today and be stored as real.

---

## 2. Text proposed for ADR-016 §3.9

### 3.9 Simulated flag on imported comments (11.G, post-E2E audit item D)

- **G-1. Rule.** A comment is simulated when the social account of its livestream is simulated. `ImportComments` stores `account.isSimulated` on every comment it creates, for the CSV form and the JSON form alike.
  - The caller cannot choose the flag: neither form gains a field or a column for it.
  - A comment without a platform id keeps `platform = 'MANUAL'` and still takes the account's flag. A comment typed by hand into a simulated livestream is therefore simulated.
  - An account of platform `MANUAL` is never simulated (`MANUAL_ACCOUNTS_ARE_REAL`), so its comments stay real.
- **G-2. Webhooks** are unchanged. With `NODE_ENV=production` no webhook source is bound (`integrations.module.ts:17–18`). That holds for production and for staging.
- **G-3. The account stays the authority.** The export version, the banner and the refusal `SIMULATED_DATA_TO_REAL_CARRIER` keep reading the account. No gate may start relying on the comment's flag, because older rows can be wrong (G-4).
- **G-4. Existing rows are not changed.**
  - A comment imported before this step keeps its stored value. On a simulated account, that value may be `false` although the comment is simulated.
  - Importing the same comment again does not correct it: a known comment id inserts nothing (`ON CONFLICT DO NOTHING`), and an edit changes only the text and the parse state.
- **G-5. Production refusal.**
  - In a database labelled `production`, importing into a simulated account is refused with `409 SIMULATION_NOT_ALLOWED`. The whole import rolls back: no comment, customer, order or audit row remains.
  - The database trigger stays the guard. The repository translates only that trigger's refusal, recognised by its message as well as its code (`0011:17`); any other `42501` (row-level security, a missing grant) stays an internal error, so a permission fault is never reported as a simulator refusal.
- **G-6. No migration, route, permission or web change.** Order, stock and money rules do not depend on the flag.

---

## 3. Options considered

| Option | Content | Assessment |
|---|---|---|
| **A (proposed)** | The import use case stores the account's flag | Smallest change; same rule as the webhook path |
| B | A database trigger derives the flag from the account | Covers every writer, but needs a migration for a value no gate reads |
| C | Drop the column and derive the flag when reading | Loses the production guard on the table and changes the webhook path too |

For existing rows:

| Option | Content | Assessment |
|---|---|---|
| **A (proposed)** | Leave them, and record the limit (G-4) | Nothing that decides anything reads them. No real channel is connected, and `lsc_dev` stays at 0039, so a migration would not reach it |
| B | A migration sets `true` where the account is simulated | Correct labels, but a data migration on a personal-data table for a display value |

## 4. Risks
- **A test or fixture expects `false`.** The import tests found by search do not assert the flag. The step plan repeats the check, and the full suite decides.
- **A mixed list.** On a simulated livestream, comments from before and after the change can show different flags (G-4).
- **Real comments pasted into a simulated livestream** are labelled simulated. That is intended: the whole livestream is already exported as simulated.

## 5. Rollout and rollback
- One PR: the use case, the error translation, the tests, and the lines in `INTEGRATION_SPECIFICATION.md` and `DATABASE_DESIGN.md`.
- Rollback is a code revert. Rows written meanwhile keep the correct flag, and older code reads them without a problem.

## 6. New test rows (for TEST_STRATEGY, 📝 planned)

| ID | Expectation |
|---|---|
| SIMC-01 | CSV import into a simulated account: every new comment has `is_simulated = true`, and `GET /livestreams/:id/comments` returns it |
| SIMC-02 | The JSON form, with and without a platform id, on a simulated account: `true` for both |
| SIMC-03 | Import into a `MANUAL` account: `false` |
| SIMC-04 | A simulated flag sent in the JSON body or as a CSV column has no effect |
| SIMC-05 | Database labelled `production` with a simulated account already present: `409 SIMULATION_NOT_ALLOWED`; no comment, customer, order, audit or outbox row remains |
| SIMC-06 | Another `42501` during the insert is not reported as `SIMULATION_NOT_ALLOWED` |
| SIMC-07 | A row stored as `false` before the change, imported again: still one row, flag unchanged. The export version of that livestream is still simulated and is refused for a real carrier account |
| SIMC-08 | Webhook comments keep their flag (WHK-01 stays green) |

SIMC-05 and SIMC-07 need a database of their own, because they change the environment label or insert rows directly.

---

## 7. Decisions for the founder

1. **Accept G-1 to G-6 as ADR-016 §3.9?** Recommended: **yes**.
2. **Comments imported before the change:** leave them as they are, or correct them with a migration? Recommended: **leave them** (G-4).
3. **Comments typed by hand into a simulated livestream:** count them as simulated? Recommended: **yes**, because the whole livestream is.
