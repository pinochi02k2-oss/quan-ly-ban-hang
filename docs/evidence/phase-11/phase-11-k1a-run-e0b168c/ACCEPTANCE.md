# Acceptance of the K1a evidence at `e0b168c`

Standalone record of the Founder's evidence-acceptance decision. Written by the coding agent on the Founder's instruction. Local, git-ignored.

## 1. Decision

The Founder's words:

> Chấp nhận bằng chứng K1a tại e0b168c là REPRODUCED, A/B là INFERRED, theo các giới hạn đã nêu.

| Item | Record |
|---|---|
| Decision | **ACCEPTED** |
| Accepted scenario | **K1a only** |
| Tested commit | `e0b168cb8d43be674cb87f30d144b2e3f8e94e1f` |
| PostgreSQL server | `16.16` |
| Official run | one attempt, no retry |
| Classification | `REPRODUCED` |
| Actor attribution (A/B) | `INFERRED` |
| Decision authority | Founder |
| Acceptance date | 2026-11-29 (Vietnam time) |

The decision was given in the conversation; it carries no signature or other authentication.

## 2. Evidence artifacts

All in this directory. SHA-256 values were recalculated read-only before this record was written; each matched the established value.

| File | SHA-256 |
|---|---|
| `PRE-RUN.md` | `be1a7c889db869e588456af14c93fe8c49064365734158eac61c7e57ded4b7af` |
| `BASE-PRE-RUN.md` | `e10c71cc4ed433e4e1f470568ead4a05d6ad28cd3d9c6462bf7b3c7556f38a90` |
| `run.sh` | `8cf52c27675100a8ac3fe39b9f35c66b2e715189868f18dc56284fb9d26782d6` |
| `REPORT.md` | `0fa7c3abab1163884af96160db1b33bbf4bec15d96b24301c9966b7f3bd30129` |
| `CORRECTIONS.md` | `d0f12697cb15f39694ab6f78b04e22f416fb165ec4c26758752d776636906bbf` |
| `logs/k1a.log` | `24ade8dc5b5a79acc3f657e5e49e9063ba6a7f5a743ad9ef9ad88512e3733581` |
| `APPROVAL.md` | `2ee0fd2f4e754611bda01406e349d2283031e7b30d94b7cf6e260bdb5d980dab` (calculated now; no earlier value was part of the Founder's list) |

`REPORT.md` and `CORRECTIONS.md` were written before this decision and are not edited. Their status lines ("not accepted", "draft", "not approved") describe that time; for the K1a evidence at `e0b168c`, this record is the later one on acceptance.

## 3. Limitations preserved by this acceptance

1. A/B attribution remains `INFERRED`.
2. The timing of Q-TA and of the `PGOPTIONS` check is supported by the execution order of the tested code, not by separate direct timestamps in the log.
3. The test uses a simulated carrier, not a real carrier.
4. The initial test author, operator, classifier and reviewer were the same (the coding agent); the review was not independent in personnel.
5. The O6 identifiers were printed at the end rather than at the earlier point.
6. The "at most one `SUCCEEDED` row" invariant is structurally guaranteed by the database uniqueness constraint and is not an independent concurrency proof.
7. The result does not establish production frequency and does not generalize to other interleavings.

The qualifications recorded in `REPORT.md` and `CORRECTIONS.md` remain part of the evidence as accepted, including how the interleaving was forced (C2) and the order of the last readings (C5).

## 4. What this acceptance does not do

- It does not accept the original K1a run on `58a4d8a`, which remains `NO R RESULT`.
- It does not accept K4–K6 or the complete R evidence package.
- It does not resolve K6b, which remains `NO R RESULT`.
- It does not approve citation in ADR-016, C tests, Phase 11 or push.
- It does not authorize any rerun.
