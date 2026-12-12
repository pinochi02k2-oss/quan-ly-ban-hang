# Task Record — 12a: design of the durable reconciliation hold (STP-01, STP-05; HD-1 … HD-8)

## Founder decision
- Plan approved on 2026-12-12 ("Duyệt theo đề xuất", Q1–Q4):
  - Q1: 12a is the design only; 12b builds the hold (migration, gate, trigger), 12c the resolution use case.
  - Q2: the logical order is `orders.id`; the merging of orders is later.
  - Q3: a database trigger refuses a new carrier row for an order whose hold is `OPEN`.
  - Q4: one row per order for the current state plus an event table; `RESOLVED` may return to `OPEN`.
- This package is **design only**: no migration, no code, no test. The design is **Proposed** until the founder accepts it.

## What changed
- New document `docs/phase-11/HOLD_DESIGN_12A.md`: the inventory of the creating paths, the storage (`order_holds`, `order_hold_events`), the transitions, how the hold opens, the enforcement in code and in the database, the outline of the resolution, the lock order, the open points and the tests of 12b and 12c.

## Findings from the code (origin `main`, 2026-12-12)
- `CarrierAdapter.createOrder` has one caller, `SubmitApprovedItem` (a lint rule); the dispatch and the retry both go through it. The lookup never creates.
- Three row-writing paths can add a row without a carrier call (placeholder start, import, completion): they need the database trigger.
- **Only `SubmitApprovedItem` takes the order lock today** (11.B.10). The lookup, the File B start and import and the resolution do not; 12b must add it to the hold-opening transactions at the Round 27 rank.
- Migration 0041's index (one live row per order, every status except `FAILED_FINAL`) is why a second waybill needs a late success.
- **No existing path can observe a hold-opening late success today** (lookups run on `UNKNOWN` rows only, a `FOUND` resolution acts on a live row, a `FAILED_FINAL` row cannot carry a waybill, the File B import refuses an order that has another live row). The detection event has to be added: a person's report (recommended first), a lookup of a `FAILED_FINAL` row, or the tracking feed. This is the main open decision (document §8 point 4).
- The race of HD-6 cannot rest on the hold row alone (no row means CLEAR); it rests on the order lock: the opener takes the order `FOR UPDATE`, which conflicts with the `FOR SHARE` of `SubmitApprovedItem`.

## Open points left to the founder (in the document §8)
Who or what opens the hold and with which permission; the scope of the database trigger (new placeholder and imported rows, the restart into `REQUESTING`; the completion of an existing placeholder is not blocked); `CLEAR` as the absence of a row (a departure from HD-1's wording); merging orders; several carriers; detection in the tracking feed; the web work list; ONE-30 stays separate. Names are proposals.

## Limits stated
- The design was derived by reading code and documents; nothing was run against a database. The lock-order argument (§7) is analysis, to be proved by the forced-interleaving tests of 12b.
- The gate is unchanged: 62 ✅ and 9 open of 71.

## Local CI
- `npm run ci` exit 0 (db 283, API 831 passed with 6 skipped, web 6) on the branch with the first version of the document; after the review only the two documents changed.

## Reviews
- Separate-context review (Sonnet): "Not ready / ready after fixes" for the first version; all points addressed in the document.
  - HIGH 1 (detection model): rewritten (§1, §4); the missing observer is stated as a decision. HIGH 2 (CLEAR as no row breaks the race): the opener takes the order `FOR UPDATE` (§7). HIGH 3 (the check refused lookups): moved to the create/restart path only (§5.1). HIGH 4 (UPDATE paths): a `BEFORE UPDATE` trigger on the restart into `REQUESTING`; the completion of a placeholder is deliberately not blocked (§5.2).
  - MEDIUM: lock graph for P3 and the opener (§7); the resolution evidence and guard code `23000` (§3.3); `CLEAR` flagged as a proposal (§3.1); HD-8 wording. LOW: proposals marked, function-privileges inventory noted, follow-up wording, merge point labelled.
