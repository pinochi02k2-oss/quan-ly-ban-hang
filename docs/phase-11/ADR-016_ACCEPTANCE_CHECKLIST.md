# ADR-016 — what is needed before it can be accepted (2026-12-04)

A reading aid, not a decision and not part of ADR-016. It sorts the open points of [ADR-016](../ARCHITECTURE_DECISION_RECORDS/ADR-016-order-confirmation-post-submission-lock.md) §6 by **who or what** can close them. ADR-016 is **Proposed**; nothing in it is implemented or proven; Phase 11 implementation has not started ([plan](PHASE_11_PLAN.md)).

**Read:** ADR-016 §1, §3.8 and §6 (lines 17–21, 905–1047) and the "Order of work" of the plan. **Not read for this note:** §2 (the founder decisions in full), §3 outside 3.8, §5, §8, §9 and the appendix. A point below that is marked "decided" is taken from the state line that §6 itself prints, not re-derived.

## 1. Only counsel can close (external)
| Point | What is missing |
|---|---|
| T-10 (OPEN-8) | Retention, anonymisation and erasure policy: the periods, and the list of fields kept for reconciliation and proof of transaction |
| O-26 (needs T-10) | For each kept field of a partial DSR: the legal basis and the review period |

**Update 2026-12-04:** the founder, who is also the lawyer, answered these in chat: [COUNSEL_ANSWERS_T10_O26.md](COUNSEL_ANSWERS_T10_O26.md). The answers are recorded, not checked by the engineering agent, not yet in ADR-016 and not designed; section 9 of that file lists eight points where they differ from the current design or are unfinished (the model of controller and processor is not chosen; export snapshots and bank-statement lines are not covered). Counsel is a Phase 10 Part B input. Questions that were asked: [COUNSEL_QUESTIONS_T10_O26.md](COUNSEL_QUESTIONS_T10_O26.md). Until counsel answers, §3.8 can state only the reason and the review condition of a kept field, not a legal basis.

## 2. The founder has to confirm or decide
| Point | What |
|---|---|
| Acceptance of 11.A | Step 1 of the plan: accept the documentation and the design (ADR-016, the catalog TEST_STRATEGY §2.6, the plan). The plan says it would not by itself approve or start Phase 11 |
| §1 of ADR-016 | Accept that the open technical points and every mechanism still need design or proof |
| T-6 | Review the list of `orders` columns that count as "content" (derived in R-01) |
| TF-1 | Which status a row takes when a late success is kept as evidence (a founder decision named in §6) |
| Run and citation approvals | Citing the accepted R evidence (K1a, K6b-2, the nine K4–K6 scenarios) in ADR-016, the C tests and any further run: not approved so far |

## 3. Only a proof or a test can close (during Phase 11, by design)
The plan says these designs are "accepted as unproven" and confirmed only by their tests; no lock order is treated as decided before then (NR-6).
| Point | Proof |
|---|---|
| T-3 | Concurrency test of the lock order batch → version → orders against order edits, payments, consolidation and `MarkStaleVersions` (CNF-10, CNF-14) |
| T-5 | Duration of the `content_version` backfill on the restore-drill dataset (CV-10) |
| O-01 | Review of the `SECURITY DEFINER` trigger function; CV-11 … CV-15 |
| O-03 | Code inspection; CV-16 |
| O-12, O-14, O-28 | Lock-order proofs (CNF-24; review at implementation, CNF-10; STP-08) |
| T-4, T-7, T-8 | Code check of payment paths without a user; settled for LSC data (T-7); adapter contract for a real adapter (8.7) |

## 4. Design still to be written (no founder decision, no counsel)
O-06 (policy lock, `FOR SHARE` re-check), O-07 (every live carrier row, outbox or activation transaction), O-08 (retry refused `STALE_ITEM`), the lock modes of OD-6, O-20 (single-role grant and revoke), O-22 (server-side step-up TOTP). Open technical findings TF-1 … TF-4 (lease and outbox checks) are read from the code and **not reproduced by any test**; no fix is chosen.

## 5. Needs something that does not exist yet
O-09 and T-8 for a real carrier need the adapter of Phase 8.7 (a sandbox account). Until then the only adapter is the simulator.

## 6. What I read this against, and what stays unverified
- The count of decided rounds (X, Y, Z, W, V, T, U, N, NR, MT, OD, RT) is as ADR-016 prints it; I did not check the decisions against each other.
- Nothing here was run. This note changes no code and no ADR.
- Whether items in section 4 need a founder decision once designed is not known from the text read.
