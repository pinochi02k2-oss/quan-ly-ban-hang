# Acceptance of the K4–K6 evidence of the main R run, commit `58a4d8a`

Standalone record of the Founder's evidence-acceptance decision. Written by the coding agent on the Founder's instruction. Recorded 2026-11-30 10:18 +07. Local, git-ignored.

## 1. Decision

The Founder's words, in the conversation, in this order:

1. "Chưa chấp nhận", answering whether the nine scenarios are accepted;
2. **"nhầm tôi chấp nhận"**, correcting it (this replaces the first reply);
3. **"Ghi cả chín"**, answering "Tôi ghi ACCEPTANCE.md với phạm vi đúng chín kịch bản K4–K6 của 58a4d8a nhé?".

| Item | Record |
|---|---|
| Decision | **ACCEPTED** |
| Accepted scenarios | **nine: K4a, K4b1, K4b2, K4c, K4d, K5a, K5b, K6c, K6d** |
| Tested commit | `58a4d8a5dfefad825fa6616c0d6eab01390dccb6` |
| PostgreSQL server | `16.16` |
| Official run | one per scenario file, no retry |
| Classification | `REPRODUCED` for each of the nine |
| Level of the cycle | K4c and K6c at **PID and lock-type level only**; the others as `REPORT.md` section 3 states, with the advisory lock numbers matched |
| Decision authority | Founder |
| Acceptance date | 2026-11-30 (Vietnam time) |

The decision was given in the conversation; it carries no signature or other authentication.

## 2. Evidence artifacts

All in this directory. SHA-256 values recalculated read-only before this record was written; each file that had an earlier recorded value matched it.

| File | SHA-256 |
|---|---|
| `PRE-RUN.md` | `e10c71cc4ed433e4e1f470568ead4a05d6ad28cd3d9c6462bf7b3c7556f38a90` |
| `APPROVAL.md` | `3081e9be24698fbb42106b6a071a0bee911063200636e074ae41771a30af270d` |
| `run.sh` | `a1ff6d96d0070677aade18aaac0e6a074236af3ad8a3105b37bc7012b3389775` |
| `REPORT.md` | `f0d022073a1a4fd104364110e38acf1aab806ce9b15c21ee0fa98622d4ea5e32` |
| `CORRECTIONS.md` | `b38e81969f44eaad16ab14e3ab6bdad38ca2a3ee3c520c4dda684a8630fe7df9` |
| `CORRECTIONS-2.md` | `841c89baacf69f1b9ea8aad19bacc63b655bd40f5a2612a8453aca4d6685ec47` |
| `logs/k4.log` | `bfd9edc3729ae54a7aef9125d5a0c72be43b5ab9614d846270abbb6708e16d23` |
| `logs/k5.log` | `6ea1950cf1b1d199948c6fe6b0a1a310fd9df3d8cb2cb4e5fff28dead475a180` |
| `logs/k6.log` | `5b69ab9ad76e050942b19da37d0497ca7ccc40c1ab142ca7a28749b939d7b64f` |
| `logs/summary.txt` | `2bad9707711cac35907e08f18381839d99c3f9d3f35b60077948ba5a570745c6` |

`REPORT.md` and the corrections were written before this decision and are not edited. Their status lines ("not accepted", "draft", "not approved") describe that time; for the nine scenarios this record is the later one on acceptance.

## 3. Limitations preserved by this acceptance

1. K4c and K6c: the cycle cannot be told apart from another cycle of the same lock type between the same two transactions.
2. In every scenario E2 is seen in `detail` only; no particular row is claimed from `detail` or `where`.
3. Some statement texts are cut before the locking clause (`CORRECTIONS.md` C5).
4. The SQL, parameters, connection and time of the K4–K6 marker readings are read from the tested code, not from the log (founder: "Coi là đủ", `CORRECTIONS-2.md` D1).
5. Only I-AUDIT and I-STOCK test something the schema or the set-up does not already fix; no invariant is a proof about concurrent safety.
6. That S released its lock is inferred; that it did so by `ROLLBACK` is read from the code.
7. Each result is one forced interleaving on this commit and server; it says nothing about frequency, other interleavings, production or other versions.
8. Deviations of form O3, O6 and O8.
9. The test author, operator, classifier and reviewer were the same (the coding agent); the review was not independent in personnel.

The qualifications recorded in `REPORT.md`, `CORRECTIONS.md` and `CORRECTIONS-2.md` remain part of the evidence as accepted.

## 4. What this acceptance does not do

- It does not accept **K6b** or **K1a** of this run, which remain `NO R RESULT`. `REPORT.md` also covers them; its K1a result line is superseded by `CORRECTIONS.md` C8.
- The acceptances of K1a (`e0b168c`) and K6b-2 (`cad5718`) are separate records and are not changed.
- It does not accept K0, and nothing about K6a, which is not designed.
- It does not approve citation in ADR-016, C tests, Phase 11 or push.
- It does not authorize any rerun.
