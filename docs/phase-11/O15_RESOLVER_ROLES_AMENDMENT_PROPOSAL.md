# O-15 resolver roles: a proposal to amend ADR-016 (2026-12-06)

**Status: ADOPTED by the founder on 2026-12-07 ("Chọn phương án A"; the four open points of section 4 answered as recommended: no to holding both resolver roles, owner/manager only, step-up yes, separation of duties as O-13).** The decision is recorded in ADR-016 §3.6, "Amendment of 2026-12-07". The text below is the proposal as drafted. It amends nothing: **O-13, O-15, O-17, O-24, O-34 and the related clauses of ADR-016 are not edited** by this document. ADR-016 stays Proposed, migration `0040` stays held, nothing is implemented, no code, role, permission or table is changed. Only the founder can adopt it (RB-3 of `ADR-016_T6_TF1_OPTIONS.md` Round 15 BJ.4 requires "a new record" before either role is registered).

## 1. The conflict (from Round 15 BJ.2, re-read against ADR-016 on 2026-12-06)
- **Founder decision of Round 15:** two distinct roles: `carrier_reconciliation_resolver` = `shipments.reconciliation.read_evidence` + `shipments.reconciliation.resolve`; `carrier_outcome_resolver` = `carrier.reconciliation.resolve`. The two `resolve` permissions are independent (no alias, no inheritance). Neither role receives `shipments.reconciliation.record_external_cancellation`.
- **ADR-016 as it stands (O-15, O-24):** the role `carrier_reconciliation_resolver` holds **only** `carrier.reconciliation.resolve`, and that permission exists in no other role; a trigger on `role_permissions` refuses it elsewhere.
- So the same role name has two incompatible contents, and `carrier_outcome_resolver` is not in the ADR at all.

## 2. Options
| Option | What changes in ADR-016 | Against Round 15 |
|---|---|---|
| **A. Follow Round 15 (recommended)** | `carrier_reconciliation_resolver` gets the two `shipments.*` permissions; `carrier.reconciliation.resolve` moves to a new third dedicated role `carrier_outcome_resolver`. Clauses below are widened from "the two roles" to "the three roles" | matches it exactly |
| B. Keep O-15 as is | `carrier_reconciliation_resolver` keeps `carrier.reconciliation.resolve` and also takes the two `shipments.*` permissions; no third role | contradicts "two distinct roles" |
| C. Keep O-15 as is, put the `shipments.*` permissions in a custom role | none | would leave them outside the exclusivity trigger (BJ.2 point 5) and the grant path |

**Recommendation: A.** It is the latest founder decision, keeps `carrier.reconciliation.resolve` (the privileged step-up action `carrier_outcome_resolve`) in a role of its own, and keeps the independence of the two resolve permissions visible in the role model. B removes that separation; C weakens the controls.

## 3. What option A would change, clause by clause (proposed wording is a sketch)
| Clause | Today | Proposed under A |
|---|---|---|
| **O-15** | two roles: `carrier_file_submitter` (only `batches.submit_file_b`), `carrier_reconciliation_resolver` (only `carrier.reconciliation.resolve`) | three roles with zero members: `carrier_file_submitter` (only `batches.submit_file_b`), `carrier_reconciliation_resolver` (only the two `shipments.reconciliation.*` permissions above), `carrier_outcome_resolver` (only `carrier.reconciliation.resolve`) |
| **O-24** | `carrier.reconciliation.resolve` only in the resolver role; trigger refuses it on any other role | exclusivity applies to **four** permissions, each only in its own role: `batches.submit_file_b`, `carrier.reconciliation.resolve`, `shipments.reconciliation.resolve`, `shipments.reconciliation.read_evidence`; the trigger refuses each on any other role (RB-5) |
| **O-34** | one member never holds both `carrier_file_submitter` and `carrier_reconciliation_resolver` (exclusive group `carrier_duty`) | all three roles are in `carrier_duty`: a member holds **at most one** of them (RB-4). Whether one person may hold both resolver roles is **open** (section 4, point 1) |
| **O-17** | only `shop_owner`/`shop_manager` eligible for `carrier_reconciliation_resolver` | the same eligibility rule for `carrier_outcome_resolver`; for `carrier_reconciliation_resolver` **open** (section 4, point 2) |
| **O-13, O-21, O-27, O-29, O-31** | resolver rules name `carrier.reconciliation.resolve` and the resolver role | `ResolveCarrierOutcome` is checked against `carrier_outcome_resolver`; the re-checks of O-21 (role still held, base role still held, separation of duties) apply to it unchanged |
| **O-20 table, O-33, O-35, O-38** | grant, revoke and self-revocation name the two dedicated roles | they name all three dedicated roles; self-revocation of the new role follows the same rules (no step-up, O-35) |
| **O-22 step-up (§3.4)** | protected actions: `file_b_start`, `carrier_outcome_resolve` | unchanged for those two; see section 4, point 3 for the hold resolution |
| **Tests** | ROL-01, ROL-07, ONE-19, ONE-31, ROL-17, ROL-21 to ROL-24 count two roles | to be restated for three roles when the founder adopts the proposal; not edited here |

## 4. Open points that the proposal does not settle
1. **May one member hold both resolver roles?** Under A the proposal is: no, one role of `carrier_duty` at most, which is the stricter reading of O-34 and RB-4. The founder's Round 15 text does not say.
2. **Eligibility for `carrier_reconciliation_resolver`.** O-17 limits the resolver role to `shop_owner`/`shop_manager`. Whether the hold-resolving role has the same limit is not stated.
3. **Step-up for `shipments.reconciliation.resolve`.** `EVIDENCE_RETRIEVAL_PATH_DESIGN.md` says it needs the O-22 step-up, but the protected actions of Round 25 are only `file_b_start` and `carrier_outcome_resolve`. If it is to be protected it needs its own constant (D8) and a change of ADR-016 section 3.4 and STP. **Not decided.**
4. **Separation of duties for the hold resolution.** O-13 and W-2 define it for `carrier.reconciliation.resolve`; none is written for `shipments.reconciliation.resolve`. **Not decided.**
5. **Migration.** The roles and the trigger are built after `0040` is resolved, with `GrantMemberRole`/`RevokeMemberRole` (O-20). Nothing is created here.

## 5. What the founder would have to do to adopt it
Say which option (A, B or C), and answer points 1 to 4 (or accept the defaults written above). I would then record a new decision record that amends the named clauses, restate the tests, and leave `0040`, the code and the implementation approval as they are.

## 6. State
| Item | State |
|---|---|
| O-13, O-15, O-17, O-24, O-34 | **unchanged** |
| `carrier_outcome_resolver`, `carrier.reconciliation.resolve` | **unblocked** by the amendment (design only; nothing built) |
| This proposal | **adopted 2026-12-07: option A** |
| Implementation | not approved |
