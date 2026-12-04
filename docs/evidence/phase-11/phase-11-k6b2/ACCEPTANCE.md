# Acceptance of the K6b-2 evidence at `cad5718`

Standalone record of the Founder's evidence-acceptance decision. Written by the coding agent on the Founder's instruction. Recorded 2026-11-30 10:13 +07. Local, git-ignored.

## 1. Decision

The Founder's words: **"Chấp nhận K6b-2"**, answering "Bạn chấp nhận bằng chứng R của K6b-2 (cad5718), kèm bản đính chính, không?"; then **"Ghi ACCEPTANCE"** for this record.

| Item | Record |
|---|---|
| Decision | **ACCEPTED** |
| Accepted scenario | **K6b-2 only** |
| Tested commit | `cad57187e62ec16a86b817cd7829225b125342cc` |
| PostgreSQL server | `16.16` |
| Official run | one attempt, no retry |
| Classification | `REPRODUCED` (row 5a), cycle matched at **PID and lock-type level only** |
| Decision authority | Founder |
| Acceptance date | 2026-11-30 (Vietnam time) |

The decision was given in the conversation; it carries no signature or other authentication.

## 2. Evidence artifacts

SHA-256 values recalculated read-only before this record was written. Each file that had an earlier recorded value matched it. All are in this directory unless a path says otherwise.

| File | SHA-256 |
|---|---|
| `PRE-RUN.md` | `9045599925eb690e14e5b3105fff884881f074686fe06798ba9c164f1aab1817` |
| `run.sh` | `4c1880c28ccebe52d34ecc15634fe8612b08b4d08b04dc9766ab6a63e184d5ea` |
| `PRE-RUN-DRAFT.md` (sections 0–9) | `ee87c52910e943a731f75dcfdb66cf879048a08e892431bdd4cf53f0e4b2021a` |
| `PRE-RUN-10-12.md` | `de930eed56a0064d6f0928db02ead78da355c6fc097351d7b1f379dd9bcdf457` |
| `../phase-11-r-main-58a4d8a/PRE-RUN.md` (base) | `e10c71cc4ed433e4e1f470568ead4a05d6ad28cd3d9c6462bf7b3c7556f38a90` |
| `APPROVAL.md` | `eff25581163cf05fd4958640f282cc1d3886aef6f6ee5dddf5c19f1338f30a28` |
| `APPROVAL-10-11.md` | `37c9373201ff0a33c4434bd31740d9694e4ece505fa83ffa805d538c9363ea9d` |
| `APPROVAL-RUN.md` | `db2232a04251d33030f77606253529a3d9eb411f1999e4cf4fec26816b869a35` |
| `REPORT.md` | `221f8ad2988112f7534b44c26bdd8b078dde3e20ec1a7f7ebeca5847eff8f7c5` |
| `CORRECTIONS.md` | `65621b54eb0f014885786125157debd7a37c5c148ada5a1db0a352ae30793128` |
| `logs/k6b2.log` | `0fb3bbcab3c16d85276ac75026c161bb01f0d0d12c5689765bf92264411fb3b9` |
| `logs/summary.txt` | `d10bdfaa28a7341a3d0181705f185f51054184d0ff78d8042090253538827708` |

`REPORT.md` and `CORRECTIONS.md` were written before this decision and are not edited. Their status lines ("not accepted", "draft", "not approved") describe that time; for the K6b-2 evidence, this record is the later one on acceptance.

## 3. Limitations preserved by this acceptance

1. The result is about the input `[D, C, E]`, not about the input `[D, C]` of K6b.
2. E2 is seen in `detail` only; the cycle cannot be told apart from another cycle of the same lock type between the same two transactions.
3. I-AUDIT, I-STOCK and "at most one order line for C" hold trivially; they are no proof about concurrent writes.
4. That S released its lock is inferred; that it did so by `ROLLBACK` is read from the code. The log records neither.
5. The interleaving was forced by S's lock; the result says nothing about frequency or other interleavings.
6. That no statement for E waits on anything is **not established**.
7. Deviation of form O8: the audit key numbers were read before S opened but printed in the final line only.
8. The test author, operator, classifier and reviewer were the same (the coding agent); the review was not independent in personnel.

The qualifications recorded in `REPORT.md` and `CORRECTIONS.md` remain part of the evidence as accepted.

## 4. What this acceptance does not do

- It does not accept K6b of the main run on `58a4d8a`, which remains `NO R RESULT`; K6b-2 does not replace it.
- It does not accept K4–K6 of the main run or any complete R evidence package.
- It does not approve citation in ADR-016, C tests, Phase 11 or push.
- It does not authorize any rerun.
