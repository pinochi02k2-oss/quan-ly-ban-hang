# O-22: server-side step-up authentication (design draft, 2026-12-04)

**Status.** A **design draft** for the founder's review, written because the founder decided (round 9, item 2) that O-22 needs its own design before implementation, mapping STP-01 to STP-05 and STP-08 to authentication freshness, binding of the action, expiration, replay prevention, failure handling and audit, **without setting policy values that have not been decided**. Nothing here is built, approved or run. It changes no code, schema, authorization or migration. The permission that needs it, `shipments.reconciliation.record_external_cancellation`, stays inactive until O-22 is implemented and verified (round 8, R2).

**Correction of my own earlier statement.** In the report of round 8 I said I found no design text for O-22. That was wrong: ADR-016 §3.4, "Step-up TOTP (O-18, O-22, O-23)", already holds a **proposed mechanism**. This draft starts from that text and from the code, and adds what the text does not say.

## 1. What exists today (read in the code, not run)
| Piece | Where | What it does |
|---|---|---|
| `TotpChecker.check(tx, userId, code)` | `identity/application/totp-checker.ts` | counts wrong codes per user (`mfa:<userId>`), refuses over the limit, verifies the code against the user's sealed secret, then consumes the time step |
| `verifyTotp(secret, code, now, window = 1)` | `shared/infrastructure/security/totp.ts` | RFC 6238, 30-second step, 6 digits; accepts the current step and one step before and after; returns the matched step |
| `consumeTotpStep` | `identity/infrastructure/pg-identity.repository.ts` | `UPDATE users SET totp_last_used_step = $step ... WHERE id = $1 AND (totp_last_used_step IS NULL OR totp_last_used_step < $step)`; true only when one row changed |
| Wrong-code limit | `AUTH_LIMITS.mfaPerUser` in `rate-limiter.ts` | 5 wrong codes per 15 minutes per user; a correct code resets the counter |
| Privileged permissions | `permissions.is_privileged`, `authenticate-request.ts` | a member holding any privileged permission must have TOTP **enrolled** to get a full session; this is checked at authentication, not at the action |
These values are the **current code**. Whether a step-up must use the same window, limit or counter as login is a policy question that this draft does not answer (section 5).

## 2. What the ADR-016 text already proposes (§3.4, lines 648-668)
The action request carries the code in its body; the use case calls `TotpChecker.check` inside the action's own transaction; a wrong code or a consumed step refuses with `401 STEP_UP_REQUIRED`; a rolled-back action rolls back the step consumption; there is **no step-up token**; the audit record of the action carries `stepUp: { method: 'totp', step: <n> }` and never the code; the check is on the server, never only in the client; step-up runs first in the transaction (O-28); only `users.totp_last_used_step` is stored for replay. **No schema change is needed by this mechanism** (the column exists), so O-22 is not blocked by `0040`.

## 3. The six dimensions, mapped to the tests
Tests are those of TEST_STRATEGY §2.6 (STP-01 to STP-08), all unbuilt (`📝`).

| Dimension | Design statement | Covered by | What is not decided |
|---|---|---|---|
| **Authentication freshness** | A step-up proves a TOTP code **at the moment of this action**: the code is read from this request and checked in this request's transaction. Enrolled 2FA, a login done earlier, or a client-side check do not count (O-18). Freshness is bounded by the TOTP window of `verifyTotp` (the current step and one either side, so a given code is accepted during roughly 90 seconds) | STP-01 | whether this window is acceptable for a step-up, or the step-up must accept only the current step; **not set here** |
| **Binding of the action** | By user: the code is checked against the authenticated user's own secret. By tenant and action: the check runs inside the tenant transaction of the one request and nothing is carried out of it (no token), so a verification cannot move to another action or tenant. TOTP cannot bind a code to the **parameters** of the action (which waybill); the binding is by request, and the one-use rule below limits reuse | STP-02 | whether the action's own parameters must be bound by another means (for example a confirmation step shown to the user); not decided |
| **Expiration** | There is no step-up token to expire. The proof lives as long as the transaction. The code itself expires with its window and is consumed once | STP-02, STP-06 | none beyond the window above |
| **Replay prevention** | One use per time step, shared by login, enrolment and step-up, through `consumeTotpStep`: a step equal to or older than `totp_last_used_step` is refused. So a code used for login is refused for the action in the same step and the reverse (STP-06), and a code of an older step is refused once a newer one was used. Two concurrent requests with the same code: exactly one succeeds (STP-07). A replay with the same Idempotency-Key returns the first answer and needs no new code (STP-05); a new key needs a new code | STP-02, STP-05, STP-06, STP-07 | the thresholds of STP-07 (50 runs) have their own assessment pending (TEST_STRATEGY, "Each threshold needs its own assessment") |
| **Failure handling** | A wrong code and a consumed step both answer `401 STEP_UP_REQUIRED`, so the answer does not reveal whether a code was valid but already used. Wrong codes are rate-limited per user (current: 5 per 15 minutes); a correct code resets the counter. A rolled-back action does not consume the step, so the same code can be retried (STP-03). The rate counter is kept outside the database transaction (it is the limiter's store), so wrong codes still count when the transaction rolls back | STP-01, STP-03 | whether step-up failures share the login counter `mfa:<userId>` (today they would: one key); whether a lockout of the step-up should also block login MFA; the audit of failed attempts; the behaviour for a member with no TOTP enrolled (the existing `MFA_NOT_ENROLLED` conflict) |
| **Audit** | The audit record of the action carries `stepUp: { method: 'totp', step }`. **Neither the code nor the secret** appears in logs, audit records, outbox payloads or error bodies (STP-04) | STP-04 | whether a **refused** step-up is itself audited, and with which action name (none is chosen; names must follow the Event Catalog) |
| **Order in the transaction** | Step-up is the **first** statement of the action transaction, so the row lock that `consumeTotpStep` takes on the `users` row comes before every tenant lock. Login, refresh and enrolment of the same user must not deadlock with it (O-28) | STP-08 | the proof (a lock-order test) |

## 4. Mapping of the requested tests
| Test | One-line content (from TEST_STRATEGY) | Dimension(s) |
|---|---|---|
| STP-01 | without a code, with a wrong code, and with `totp_enabled` but no code the action is refused `401 STEP_UP_REQUIRED`; with a fresh valid code it proceeds | freshness, failure |
| STP-02 | the code is checked against the acting user's own secret, in the tenant transaction; a code consumed elsewhere is refused for another action or tenant | binding, expiration, replay |
| STP-03 | wrong codes are rate-limited per user; a rolled-back action does not consume the step | failure |
| STP-04 | no code or secret in logs, audit, outbox or error bodies; the audit has `stepUp.method` and the step only | audit |
| STP-05 | a replay with the same Idempotency-Key returns the first answer without a new code | replay |
| STP-08 | step-up first in the transaction; no deadlock with login, refresh, enrolment; only `totp_last_used_step` is stored | order, replay |
STP-06 and STP-07 (one code, two purposes; concurrent use) are in the same family and belong to this design for replay prevention, although the founder named only STP-01 to STP-05 and STP-08.

## 5. Policy values the design does **not** set (for the founder, none chosen here)
1. The TOTP window accepted for a step-up (the current code accepts the current step and one on each side).
2. The wrong-code limit and window for a step-up, and whether it shares the counter with login.
3. Whether a refused step-up is audited, and its event name (after the Event Catalog convention).
4. Whether a second factor besides TOTP may ever satisfy a step-up (the founder said to build no substitute mechanism).
5. Behaviour for a member whose TOTP is not enrolled.
6. Whether the parameters of the action need their own confirmation in addition to the code.

## 6. Where this design stops
- It describes a mechanism for the use cases that need it (the new permission; ADR-016 also names the manual File B start and `ResolveCarrierOutcome`). It does not choose which other actions use it.
- The **client** passes the code through (BFF); the API decides.
- Nothing here is a test result. TS-1 and TS-2 of the options document are the acceptance conditions added for the external-cancellation permission.

## 7. Dependency and status
| Item | State |
|---|---|
| Design | this draft, awaiting the founder |
| Needs a migration | **no**, by the mechanism described (the column exists) |
| Blocked by `0040` | no |
| Implementation | not approved |
| Tests STP-01 to STP-08 | written in the catalog, not built, not run |
| The permission it protects | inactive until O-22 is implemented and verified |

---

# Round 10 (2026-12-04): the founder's proposed six values compared with this design — NOT recorded as a decision

**What the founder asked.** Before recording the proposed values as the official O-22 decision, compare them with **exactly the six policy fields** of section 5 and with the existing STP tests; **if the structure differs or they contradict, report to the founder and do not map or change the values.** This section reports. **The proposed values are not recorded as official, and section 5 stays as it was.** Nothing is built.

## A. The proposed values (as given)
| # | Value |
|---|---|
| V1 | Method: a registered and verified **TOTP re-entry** |
| V2 | Challenge TTL: **5 minutes** |
| V3 | Validity: **one use, for one operation** |
| V4 | Binding: **actor + tenant + permission + order or shipment + the specific action** |
| V5 | TOTP drift: at most **±1 time-step**, with a **30-second** step |
| V6 | At most **5 attempts per challenge** |
Additions: TOTP enrolment is not a successful step-up; step-up is checked **at the time of the mutation**; the proof is **consumed atomically**, cannot be replayed and cannot be used for another operation; an expired or failed challenge **denies**, with no bypass; **no automatic lock of the whole account** because one challenge failed; audit of **success, failure, expiry and refusal**.

## B. Do they match the six fields of section 5? **No: the structure differs.**
Section 5 lists six **questions this design left open**; the proposed values are six **parameters of a model**. They are not the same six items, and I do not map them. What I can state without mapping, by content:
| Section 5 field (my question) | Does a proposed value speak to it? |
|---|---|
| 1. the TOTP window accepted | V5 states ±1 step of 30 s. That is the same as the code today (`window = 1`, 30 s). **Consistent** |
| 2. the wrong-code limit and whether the counter is shared with login | V6 limits attempts **per challenge**, and the additions say no automatic lock of the whole account. Neither says what happens to the **per-user** counter that exists today (5 wrong codes per 15 minutes, one key shared by login and step-up). **Not answered; see C3** |
| 3. audit of a refused step-up, and its name | the additions say audit success, failure, expiry and refusal. **No event names are given** (they must follow the Event Catalog), and the audit of **expiry** has a precondition (C6) |
| 4. any second factor besides TOTP | V1 says TOTP only. **Consistent** with "build no substitute" |
| 5. behaviour for a member with no TOTP enrolled | **Not addressed.** The addition "enrolment is not a successful step-up" does not say what a non-enrolled member sees |
| 6. confirmation of the action's own parameters | V4 binds the proof to the order or shipment and the action. This answers the question in substance **but by a mechanism the current design does not have** (C1, C5) |
Values with **no counterpart** among the six fields: **V2 (challenge TTL)**, **V6 (attempts per challenge)**, and the very idea of a **challenge**. V3 matches what ADR-016 already says (one use per time step).

## C. Contradictions and structural differences with ADR-016 §3.4, O-23 and STP-01..STP-08
| # | The proposed values say | The existing design or tests say | Consequence |
|---|---|---|---|
| **C1** | A **challenge** with a TTL, an attempt counter, a binding and a consumed state; a **proof** consumed atomically at the mutation | §3.4: "There is no step-up token"; the code comes **in the request** and is checked in the action's own transaction; "never reusable"; STP-08 and O-23: **only `users.totp_last_used_step` is stored** for replay; "Not stored: ... any history beyond `totp_last_used_step`" | A challenge needs **server-side state** (id, expiry, attempts, binding, consumed). That is a new table (a migration, blocked behind `0040`) or another store (Redis is outside the development environment, plan "Not in scope"). It also breaks the earlier statement that O-22 needs **no migration** |
| **C2** | Two or more steps: a challenge is created, a code is entered, the proof is consumed at the mutation | A single request: the code is in the body of the action (STP-01 "without a code ... refused `401 STEP_UP_REQUIRED`"; STP-05 "a new key needs a new code") | STP-01, STP-02 and STP-05 are written for the single-request model and would be rewritten |
| **C3** | **5 attempts per challenge**; no automatic lock of the whole account for one failed challenge | STP-03 and the code: wrong codes are limited **per user** (5 per 15 minutes) on the key `mfa:<userId>`, **shared with login**. Reaching it blocks login MFA for that user | Two readings that I do not choose between: (i) the per-user limiter stays, which is **an automatic lock of the account's MFA** and conflicts with the addition; (ii) it is replaced by a per-challenge limit, and then **an authenticated session can create as many challenges as it wants, each with 5 guesses**, so the brute-force protection is **weaker than today** unless the number of challenges is limited too. **The proposed values give no limit on creating challenges.** This touches the founder's own rule that the security condition is not lowered (round 8, R2) |
| **C4** | The proof is verified **at the time of the mutation** and also "consumed atomically" | The TOTP time step is consumed **when the code is verified** (`consumeTotpStep`), global per user, monotone | Two consumption points (the code at challenge time, the proof at the mutation) or one (the code at the mutation, which makes the challenge pointless): the text does not say which. STP-06 (one code, two purposes) and STP-07 (concurrent use of one code) would be re-specified |
| **C5** | Binding to **permission and order or shipment and the specific action** | The proof is bound to the user and the request's tenant and action; there is no binding to the target (a TOTP code cannot carry one) | The challenge must store the target at creation and the mutation must compare it. That fits the external cancellation (an order, a waybill) but the other actions that ADR-016 names for step-up (the manual File B start, `ResolveCarrierOutcome`) have a batch or a result as their target; the generalisation is not stated |
| **C6** | Audit of **expiry** | The ADR audits the action with `stepUp: { method, step }`; nothing audits an unused code | An unused challenge that expires produces no event by itself; it needs a sweeper, or detection when the challenge is next touched. **When expiry is observed is not stated** |
| **C7** | A challenge row to read and update | O-28 and STP-08: step-up is **first** in the transaction so the `users` row lock comes before every tenant lock | A second row (the challenge) adds a second lock to the order; the proof of no deadlock (STP-08) must cover it |

### C.1 Which existing tests would change if the values were adopted as they are
STP-01, STP-02, STP-03, STP-05, STP-06, STP-07 and STP-08 are written for the single-request, no-token, one-column model. STP-04 (no code or secret in logs, audit, outbox or errors) stays as it is. All are **unbuilt**, so nothing is broken today; it is a change of what is to be built.

## D. What the founder has to decide (I choose none)
1. **Adopt the challenge and proof model** (V2, V4 and V6 apply as written). Then ADR-016 §3.4 changes, the STP tests are rewritten, a **store for challenges** must be chosen (a table needs a migration after `0040`; the permission therefore cannot be used before that), and a **limit on creating challenges** must be given (C3).
2. **Keep the single-request, no-token model.** Then V2 and V6 have no meaning, V4 needs another way (for example the request body naming the target and a confirmation shown to the user), and the per-user limiter stays with its effect on login (C3).
3. **Something else**, stated by the founder.
Also open under either choice: the behaviour for a member with no TOTP enrolled (field 5), and the event names for success, failure, expiry and refusal (field 3, after the Event Catalog convention).

## E. State
| Item | State |
|---|---|
| The proposed six values | **reported, not recorded**; they differ in structure from the six fields and from the existing design |
| Section 5 of this document | unchanged |
| ADR-016 §3.4 and the STP tests | unchanged |
| The permission `record_external_cancellation` | still inactive until O-22 is implemented and verified |
| Implementation | not approved |

---

# Round 11 (2026-12-04): "reuse the existing general step-up mechanism" with the same six values — the directions do **not** correspond; NOT recorded

**What the founder asked.** Choose to **reuse the existing general step-up authentication mechanism**, build no mechanism of its own for cancellation, and let no tenant change the security policy, with the same six values (TOTP re-entry, challenge TTL 5 minutes, one-time proof for one operation, binding actor + tenant + permission + order or shipment + action, drift at most ±1 step of 30 seconds, at most 5 attempts per challenge). Compare the three practical options of the Round 10 section (D) with the chosen values and say which corresponds; **if none does, report and do not map.** This section reports. **Nothing is recorded as official; O-22 is unchanged.**

## F. The three options of section D (Round 10), restated
1. **Challenge and proof model:** V2, V4 and V6 apply as written; needs server-side state for challenges and a limit on creating them.
2. **Single-request model, no token:** the TOTP code travels in the action's own request and is checked in its transaction with the existing `TotpChecker`; V2 and V6 have no meaning.
3. **Something else**, stated by the founder.

## G. Which one corresponds to what was chosen? **None, because the chosen text mixes two of them.**
| Part of the chosen direction | Corresponds to | Why |
|---|---|---|
| "Reuse the existing general step-up mechanism; build none of its own for cancellation" | **Option 2** | the only existing shared component is `TotpChecker` (used by login and enrolment); reusing it as it is means the code travels with the request and there is no challenge |
| The six values, with a **5-minute challenge TTL**, **one-time proof** and **5 attempts per challenge** | **Option 1** | a challenge with an expiry and an attempt counter is the model that needs state |
Option 1 and option 2 exclude each other on the point that matters: **whether a challenge exists.** I do not map the directions to one option and I do not change the values.

## H. Two facts that bear on the words "existing general step-up mechanism"
1. **No general step-up mechanism exists in the code today.** What exists is the TOTP check at login and enrolment (`TotpChecker`), and the privileged-permission rule that requires TOTP to be **enrolled**. A per-action step-up is exactly O-22, which is **not built** (ADR-016 §6, "Not built"). So "reuse the existing mechanism" has nothing to point at yet other than `TotpChecker`.
2. **"No tenant may change the security policy"** is consistent with the code as far as I read it: the TOTP window (`window = 1`), the step (30 s) and the wrong-code limit (`AUTH_LIMITS.mfaPerUser`, 5 per 15 minutes) are constants in the code, not tenant settings. I did **not** search every tenant policy for a security key.

## I. What stays open whichever option is meant (unchanged from Round 10)
- **C3:** a limit per challenge without a limit on creating challenges is weaker than the per-user limit of today (an authenticated session could create as many challenges as it likes, each with 5 guesses). The chosen values still give no such limit, and the founder's earlier rule (round 8) is that the security condition is not lowered.
- The per-user counter (5 wrong codes per 15 minutes, shared with login): its fate is not stated, and keeping it conflicts with "no automatic lock of the whole account".
- The behaviour for a member with no TOTP enrolled.
- The event names for success, failure, expiry and refusal; and **when expiry is observed** (C6).
- Where challenge state lives, if option 1 (a table needs a migration after `0040`).

## J. State
| Item | State |
|---|---|
| The six values and the reuse direction | **reported, not recorded**: the direction (reuse, no challenge) and the values (challenge, TTL, attempts per challenge) correspond to two different options |
| Section 5 of this document, ADR-016 §3.4, the STP tests | unchanged |
| The permission `record_external_cancellation` | still inactive until O-22 is implemented and verified |
| Implementation | not approved |

---

# Round 12 (2026-12-04): the verbatim comparison of options 1 and 2 that the founder asked for

**What the founder asked.** The founder repeated the direction ("reuse the existing general step-up mechanism, build none of its own for external cancellation") with the same values, and asked me to compare **the exact text** of options 1 and 2 of the Round 10 section D, to confirm **which number corresponds**, and not to write a number before comparing.

## K. The comparison, line by line
Option 1, as written in section D:
> **Adopt the challenge and proof model** (V2, V4 and V6 apply as written). Then ADR-016 §3.4 changes, the STP tests are rewritten, a **store for challenges** must be chosen (a table needs a migration after `0040`; the permission therefore cannot be used before that), and a **limit on creating challenges** must be given (C3).

Option 2, as written in section D:
> **Keep the single-request, no-token model.** Then V2 and V6 have no meaning, V4 needs another way (for example the request body naming the target and a confirmation shown to the user), and the per-user limiter stays with its effect on login (C3).

The founder's retained values: TOTP re-entry; **challenge TTL 5 minutes (V2)**; one-time proof for one operation; **binding actor, tenant, permission, order or shipment, action (V4)**; drift ±1 step of 30 s; **at most 5 attempts per challenge (V6)**.

| Test | Option 1 | Option 2 |
|---|---|---|
| V2 (challenge TTL 5 min) kept | "applies as written": **consistent** | "has no meaning": **contradicts** the retained value |
| V6 (5 attempts per challenge) kept | "applies as written": **consistent** | "has no meaning": **contradicts** the retained value |
| V4 (binding to permission and order or shipment) kept | "applies as written": **consistent** | "needs another way": not as written |
| "Reuse the existing general mechanism" | no existing mechanism has a challenge, so a **general challenge mechanism would be built once (O-22) and reused**; **"existing" does not describe it** | `TotpChecker` exists and would be reused as it is: **consistent with the word "existing"** |

## L. Result
- **By the text, option 1 is the only one that is consistent with the retained values.** Option 2 says, in its own words, that V2 and V6 have no meaning, and the founder kept both. **Option 1 corresponds.**
- **Two things in option 1 have not been decided or accepted by the founder, and I do not supply them:** (i) **a store for challenges** (a table, which needs a migration after `0040`, so the permission could not be used before that); (ii) **a limit on creating challenges** (C3: without it, a limit of 5 attempts per challenge is weaker than today's per-user limit); and (iii) the rewriting of ADR-016 §3.4 and of the tests STP-01, 02, 03, 05, 06, 07 and 08.
- **One mismatch of wording:** the direction says "existing" mechanism. Under option 1 nothing exists yet; it would be a **general** mechanism built once and reused by every privileged action, including external cancellation. **That is my reading of the founder's words, not his statement.**

## M. What is recorded
| Item | State |
|---|---|
| The number of the option | **option 1**, by the verbatim comparison above |
| Status | **recorded provisionally; pending the founder's confirmation of three things:** that "existing" means a general mechanism built once (my reading); the store for challenges; the limit on creating challenges |
| ADR-016 §3.4, STP-01..STP-08 | unchanged (they describe option 2's model) |
| Implementation | not approved |

---

# Round 13 (2026-12-04): the founder's "three principles" compared with the three confirmations I asked for

**What the founder asked.** Compare his three confirmed principles for Y1 with **the three specific confirmations** I had asked for and with options 1 and 2; **do not assign an option number before comparing.**

## N. The three principles, and the three confirmations I asked for in Round 12 (section L)
| The founder's confirmed principle (Round 13) | My confirmation asked in Round 12 |
|---|---|
| **P-1.** Reuse the **general** step-up authentication mechanism; build none of its own for cancellation | **(i)** that "existing general mechanism" means a general challenge mechanism **built once and reused** (my reading of his words) |
| **P-2.** A **successful TOTP re-entry at the time of the operation** is required; **enrolment is not enough** | **(ii)** the **store for challenges** (a table; needs a migration after `0040`) |
| **P-3.** A **one-time proof**, **bound to actor, tenant, permission, order or shipment and action**; policy **managed centrally, not loosened by a tenant**; values kept: TTL 5 minutes, one use, drift ±1 step of 30 s, at most 5 attempts per challenge | **(iii)** a **limit on creating challenges** (C3) |

## O. Result of the comparison
- **The three principles are not the three confirmations.** They do not answer (ii) or (iii) at all, and answer (i) only partly.
  - **(i)** P-1 says "reuse the general mechanism" without saying that it is to be **built**. It does not say whether "general" means the one O-22 would create. **Still unconfirmed.**
  - **(ii)** the store for challenges: **not addressed.** A challenge with a 5-minute TTL and an attempt counter needs somewhere to live. **Still open.**
  - **(iii)** the limit on creating challenges: **not addressed.** A limit of 5 attempts per challenge, with the number of challenges unlimited, is weaker than the per-user limit of today (C3). **Still open, and it bears on the founder's rule that the security condition is not lowered.**
- **Against options 1 and 2, as worded in section D** (quoted in Round 12, K): P-2 holds under both. P-3's **binding to the permission and the order or shipment**, the **TTL of 5 minutes** and the **5 attempts per challenge** are the points on which option 2 says "V2 and V6 have no meaning" and "V4 needs another way". So P-3 and the kept values agree with **option 1** as written. P-1's word "existing" agrees with option 2 (reusing `TotpChecker`). **Same split as in Round 12; nothing has changed.**
- **No number is assigned beyond what Round 12 recorded.** The status stays: **option 1, provisional, with confirmations (i), (ii) and (iii) still open.** The founder's principles were checked against them and **do not close them.**

## P. A new point that the principles raise: "policy managed centrally; no tenant may loosen it"
- Today the TOTP window, the step and the wrong-code limit are constants in the code (read; not every tenant policy was searched). That is "central" in a trivial sense.
- If "managed centrally" means **a platform-level policy that an operator can change without a deployment**, it needs a **store** (a table or configuration) with its own authorization, and a rule that **no tenant-scoped path can write it**. That is a new design and a migration after `0040`. If it means "constants in the code", nothing new is needed. **The founder has not said which.** I do not choose.
- Either way, the values stay: TTL 5 minutes, one use, ±1 step of 30 s, at most 5 attempts per challenge.

## Q. State
| Item | State |
|---|---|
| Option number | **option 1, provisional** (unchanged); **no new number assigned** |
| Confirmations (i), (ii), (iii) | **still open**; the three principles do not answer them |
| "Policy managed centrally" | **new; meaning not stated** (constants in code, or a platform-level store) |
| ADR-016 §3.4, STP-01..STP-08 | unchanged |
| Implementation | not approved |

---

# Round 14 (2026-12-04): decisions R1 to R5 for O-22, and the differences with the two options — official numbering **pending**

**What the founder asked.** Record the decisions below as design; **report the differences with the two options of Round 10, section D, before the number of the option is written officially.** No challenge table is created, no database, CI or test is touched, nothing is staged or committed. `0040` stays HELD.

## R. Decisions (as given)
| # | Decision |
|---|---|
| R1 | **A new persistent challenge table**, built after `0040` is resolved. **Not** memory or Redis as the source of truth; **no** attempt to bring the schema in through another migration |
| R2 | **5 failures per challenge**, and **at most 5 failed step-ups per actor per tenant in a rolling 15-minute window**; **at most 3 challenge issuances per actor in 15 minutes**; **not** raised to 15 guesses. Exceeding a limit locks **only the step-up concerned**, never the whole login |
| R3 | The step-up counters are **fully separated from login MFA**: the rate-limit **implementation** may be shared, but **bucket, lockout state and handling policy are independent** |
| R4 | **The proof is consumed atomically with the protected database mutation.** For an action with an **external side effect**, a **durable operation or outbox record** is written in the same transaction and processed asynchronously. **No arbitrary gap between verification and mutation** |
| R5 | **Shared, version-controlled code policy and constants**, not a mutable platform table that a tenant or an ordinary administrator could change. A policy change is **reviewed and deployed** |
Values kept from before: TOTP re-entry, TTL 5 minutes, one use, binding to actor, tenant, permission, order or shipment and action, drift ±1 step of 30 s.

## S. The two options, word for word, against these decisions
Option 1 (section D, as written):
> **Adopt the challenge and proof model** (V2, V4 and V6 apply as written). Then ADR-016 §3.4 changes, the STP tests are rewritten, a **store for challenges** must be chosen (a table needs a migration after `0040`; the permission therefore cannot be used before that), and a **limit on creating challenges** must be given (C3).

Option 2 (section D, as written):
> **Keep the single-request, no-token model.** Then V2 and V6 have no meaning, V4 needs another way (for example the request body naming the target and a confirmation shown to the user), and the per-user limiter stays with its effect on login (C3).

| Clause | Option 1 | Option 2 | R1 to R5 |
|---|---|---|---|
| a challenge and a proof exist | yes | no ("no-token") | **yes** (R1, R2, R4) |
| V2 (TTL) and V6 (attempts per challenge) | apply as written | "have no meaning" | **kept** |
| a store for challenges; a table after `0040` | **required, and said** | not needed | **R1 chooses it**, and the wait for `0040` |
| a limit on creating challenges | **required** | not needed | **R2 gives it** (3 per actor in 15 minutes) |
| ADR-016 §3.4 changes, STP tests rewritten | **said** | not said | **follows** (section T) |
| "the per-user limiter stays with its effect on login" | not said | **said** | **R3 rejects it** |
**By the text, option 1 is the option that corresponds, on every clause that the two texts share with the decisions.** Option 2 is contradicted by R1, R2 and R3.

## T. The differences (reported before the number is official)
These are things in R1 to R5 that **neither option's text says**, or that sit between them. I do not resolve them.
1. **D1: verification, consumption and mutation in one transaction (R4).** Option 1's text does not say when the code is checked relative to the mutation. R4 puts the check of the code, the consumption of the challenge and the protected mutation **in one transaction**. In effect: **one request issues a challenge; a later request carries the TOTP code and performs the mutation, and the three happen together.** That keeps option 1's challenge and store, and takes from option 2 the "checked in the action's own transaction". **It is neither text exactly.** There is then no verified-but-unused proof waiting, and the TTL bounds the time between issuing and submitting.
2. **D2: a second limit, per actor per tenant (R2).** Neither option mentions a rolling-window limit across challenges. It is what keeps the guess rate at **5 failures per 15 minutes per actor and tenant**, the same as today's per-user limit, so the weakening I reported in Round 13 (3 × 5 = 15) **is closed by R2**.
3. **D3: scope of the 3 issuances.** Earlier the limit was "for this operation"; R2 says "per actor in 15 minutes" without "for this operation". Per actor overall, or per actor and operation, is **not stated**.
4. **D4: where the rolling window is counted.** R1 forbids memory or Redis as the source of truth for the **challenge**. R3 allows sharing the rate-limit **implementation**, and the implementations that exist are `MemoryRateLimiter` and `RedisRateLimiter` (not the database). A per-process memory counter is diluted across several API instances, and Redis is optional in development. The exact "5 failures in a rolling 15 minutes" **needs a timestamp per failure**; per-challenge rows with a counter give the 5 per challenge and the 3 issuances (from the creation times) exactly, but **not** a rolling count of failures across challenges unless **each failed attempt is a row**. Options (not chosen): (i) a table of attempts; (ii) the shared rate limiter as a secondary guard, with the challenge rows authoritative for the other two limits.
5. **D5: replay state stays shared.** R3 separates counters and lockout. The **replay step** (`users.totp_last_used_step`, O-23) is not a counter: ADR-016 O-23 says a time step is used once across the whole system, **shared** by login and step-up. R3 does not say to change that. So a user who has just logged in with a code cannot use the same code for a step-up in the same 30-second step.
6. **D6: lock order.** The transaction would lock the challenge row, update the `users` row (`consumeTotpStep`) and then take the tenant locks. ADR-016 O-28 requires step-up first so that the `users` lock precedes every tenant lock; the challenge row adds a lock to that order, and STP-08 must be rewritten to prove it free of deadlock.
7. **D7: the text of ADR-016 that these decisions contradict, exactly:** §3.4 "There is no step-up token" (line 657) and "Not stored: the code, the secret, or any history beyond `totp_last_used_step`" (line 668); O-23 (line 610) "only the minimum needed against replay is stored"; STP-08 "only `users.totp_last_used_step` is stored for replay". STP-01, 02, 03, 05, 06 and 07 are written for the single-request, no-token model. STP-04 stays. These are to be rewritten.
8. **D8: the policy values are code** (R5). A policy version identifier **recorded with each challenge** would let an audit say which policy applied; **not decided.** The values are in the code reviewed and deployed; nothing is configurable per tenant, as the founder asked.

## U. State
| Item | State |
|---|---|
| The option | **option 1 by the word-for-word comparison**; **official numbering pending the founder's acknowledgement of D1 to D8** |
| R1 to R5 | recorded as design |
| The challenge table | **not created**; it waits for the resolution of `0040` |
| ADR-016 §3.4, O-23, STP-01..STP-08 | **not edited yet**; section T7 lists what must be rewritten |
| The permission | still inactive until O-22 is implemented and verified |
| Implementation | not approved |

---

# Round 15 (2026-12-04): the founder's acknowledgement — **RETRACTED in Round 16**

> **Correction (Round 16).** This section recorded the option number as official after the founder's one word "Xác nhận". **That was wrong.** The founder later said that the number is **not** to be written as official until the exact text of D1 to D8 has been compared, and that I must not infer the content of D1, D2 and D5 to D8. **The "official" status below is withdrawn; the number is pending again.** The original text is kept so that the error is visible.


The founder answered "Xác nhận" to my request to acknowledge the eight differences D1 to D8 of Round 14 so that the number of the option could be recorded officially. **I read this as acknowledging that he has seen D1 to D8, and nothing more.** He did not answer the questions D3 (the scope of the 3 issuances) and D4 (where the rolling-window count of failures lives), nor the other questions of that report (the resolve permission, what reads the primary-shipment choice, the gate criteria of PostgreSQL 18). **Those stay open; I record no answer for them.**

| Item | State |
|---|---|
| The option | **option 1** (the challenge and proof model), **official**, by the word-for-word comparison of Round 14 and the founder's acknowledgement |
| D1 to D8 | **acknowledged by the founder**; they stay as differences to be settled in the design: D1 (check, consumption and mutation in one transaction), D2 (the per-actor, per-tenant limit), D6 (lock order), D7 (the text of ADR-016 to rewrite) and D8 (a policy version recorded with each challenge) follow from the decisions; **D3 and D4 are open** |
| ADR-016 §3.4, O-23, STP-01..STP-08 | **still not edited**; section T7 of Round 14 lists what must be rewritten |
| The challenge table | not created; waits for `0040` |
| Implementation | not approved |

---

# Round 16 (2026-12-04): the retraction, and the verbatim comparison of D1 to D8

**What the founder said.** Do not write option 1 as official until the exact text of D1 to D8 has been compared. D3 and D4 now have a decision of content (below). **Do not infer the content of D1, D2 and D5 to D8.** Before the official documents are updated, compare the options and the ADR clauses concerned, and report every conflict instead of adjusting.

## V. The text of D1 to D8 (the headings, exactly as they stand in Round 14, section T) against the founder's message
| Item | Exact heading in this document | What the founder's latest message says | Status |
|---|---|---|---|
| D1 | "verification, consumption and mutation in one transaction (R4)" | nothing | **not decided here** (R4 of Round 14 is the founder's decision; whether it settles D1 is **not stated**) |
| D2 | "a second limit, per actor per tenant (R2)" | nothing | **not decided here** (R2 of Round 14 is the founder's decision; the difference is **not acknowledged in content**) |
| D3 | "scope of the 3 issuances" (per actor overall, or per actor and operation) | **decided in Round 17**: the quota of challenge issuance, per `(actor_id, tenant_id, policy_id)` | **decided** (the reading of this row in Round 16 was wrong; see V.1 and Round 17) |
| D4 | "where the rolling window is counted" (options (i) a table of attempts, (ii) the shared rate limiter as a secondary guard) | **decides it:** (i) is the source of truth; (ii) is accepted as a secondary layer with an independent namespace | **decided** |
| D5 | "replay state stays shared" | nothing | **not decided** |
| D6 | "lock order" | nothing | **not decided** |
| D7 | "the text of ADR-016 that these decisions contradict, exactly" | nothing | **not decided** (nothing is edited) |
| D8 | "the policy values are code (R5)… a policy version identifier recorded with each challenge… not decided" | nothing | **not decided** |

### V.1 Correction (Round 17): the label D3
> **Correction.** In Round 16 I read the founder's message headed "D3" (a table of failed verifications) as an answer to D4, and I kept D3 "open". **The founder has since said that D3 means the challenge issuance quota and is NOT the failed-attempt storage, and that D3 must not be labelled as the failed-attempt event table.** D3 is decided (Round 17). The table of failed verifications and the secondary counter are decisions under **D4** (section W), whatever label the earlier message gave them. The paragraph that stood here claimed that D3 was unanswered; that was wrong and is withdrawn.

## W. D4, as decided (recorded as design; nothing built)
- **A table of failed verifications is the source of truth.** One record per failed verification, with the challenge id, the actor, the tenant, the time, the result, a reason code and a correlation id. **No OTP in clear and no secret.**
- **`attempt_count` on the challenge is incremented atomically.** The attempts table serves the **audit** and the **limit of failures in a 15-minute window**.
- **The existing counter may be a secondary layer**, if it supports a **namespace independent** of login MFA. **No counter, bucket or lockout state is shared with login MFA.** The secondary counter **does not replace** the attempts table and **is not the source of audit data.**

### W.1 Findings against the code and the earlier design (read, not run)
1. **The limiter's key is an arbitrary string** (today `mfa:<userId>`), so a separate namespace (for example a distinct prefix and its own limits constant) is possible without changing the limiter. **Its window is fixed, not rolling:** the memory limiter keeps a window start and a count and starts a new window when the old one has run out. The "rolling 15 minutes" is therefore exact only in the attempts table; the counter is an approximation. The memory limiter is **per process**; Redis is shared but optional.
2. **A failure must be recorded even though the request is refused.** If the refusal throws and the request's transaction rolls back, the attempt record and the `attempt_count` increment roll back with it, and the limit could be bypassed. The failure path has to **commit its record** and return a refusal without raising, the same constraint as the late-success branch (RC-2). **Not designed.**
3. **"The result" column implies more than failures.** The table is called one of **failed** verifications, but a column `result` suggests other results (a success, an expired challenge). Whether the table also holds successes, or successes are only the `consumed_at` of the challenge, is **not stated**.
4. **The table must be append-only** to serve as an audit source: no update or delete for the application role. **Not stated.** Whether a failure also writes an `audit_logs` event (two records per failure) **is not stated**; the audit log takes a per-tenant lock on every insert, and repeated failures would contend on it.
5. **Counting the window under concurrency:** two failures arriving together at four failures can both pass and make six. The count needs a **per-actor serialisation** (a lock on a per-actor key or on the actor's challenge rows). **Not designed.**
6. **It is a new tenant table** (tenant column, unique key, composite foreign keys, row-level security, grants, test classification, an index on tenant, actor and time): a migration after `0040`. **Retention** of these rows is not stated.
7. **ADR-016 O-23** says only the minimum needed against replay is stored; this table stores more (the attempts). It is part of what D7 says must be rewritten.

## X. State after the retraction
| Item | State |
|---|---|
| The option number | **pending**; the "official" of Round 15 is **withdrawn** |
| D4 | **decided** (W) |
| D3 (the issuance quota) | **decided** (Round 17); the Round 16 label mismatch is corrected in V.1 |
| D1, D2, D5, D6, D7, D8 | **not decided**; not inferred |
| ADR-016 §3.4, O-23, STP-01..STP-08 | not edited |
| Implementation | not approved |

---

# Round 17 (2026-12-05): D3 corrected — the challenge issuance quota

**Decided by the founder.** D3 means the **quota of newly issued challenges**, not the storage of failed attempts. **Limit: 3 newly issued challenges per `(actor_id, tenant_id, policy_id)` in a rolling 15-minute window.** For O-22, **different protected orders in the same tenant and policy share this quota.** **Reusing an unexpired challenge for the same binding does not count as a new issuance; issuing a challenge for a different binding does.** The quota is **separate** from the maximum of **5 verification attempts per challenge**.

## Y. What follows (design; nothing built)
1. **The quota is exact in the database.** Challenge rows carry their creation time, so the number of challenges issued to an actor in a tenant under a policy in the last 15 minutes is a count of rows; no second store is needed for it. A reused challenge creates no row, so it is not counted; a challenge for a different binding is a new row and is counted. This agrees with the challenge table of R1.
2. **`policy_id` has a name collision.** The code already has a `policies` module and a table of tenant automation policies (`automation_policy`). Here `policy_id` can only mean the **identifier of the step-up policy**, a constant in the code policy of R5 (not a row a tenant can change). That is **my reading**; the founder has not defined the identifier. I record it so that the two are not confused.
3. **The quota is per policy, not per binding.** Several protected orders in the same tenant and policy share the 3 issuances; an actor who works through four orders in 15 minutes is stopped at the fourth issuance, however well they behave. This is the founder's decision; I note the operational consequence.
4. **Concurrency.** Two requests that issue at the same time can both read two issuances and both issue, making four. Counting and issuing need **per-actor serialisation** (the same point as in W.1 point 5); not designed.
5. **Exceeding the quota** is refused and audited and **locks only this step-up** (R2); the audit event name is not chosen.

## Z. State
| Item | State |
|---|---|
| D3 | **decided** (this section) |
| D4 | decided (W) |
| D1, D2, D5, D6, D7, D8 | not decided |
| The option number | pending until D1 to D8 are compared word for word |
| Implementation | not approved |

---

# Round 18 (2026-12-06): D1 to D8 compared and accepted; the option number

**What happened.** On the founder's request I compared D1 to D8 word for word against the text of the two options (Round 10, section D), against R1 to R5 and against the clauses of ADR-016 (section 3.4, O-22, O-23, O-28, STP-01 to STP-08), and reported the table and the conflicts, **without inferring the content of D1, D2 and D5 to D8**. The founder then answered "chấp nhận" to a request to accept, point by point, D1, D2, D5, D6, D7 and D8 as described, and I stated that I read it as accepting **all six as described**; the founder then ordered this round to be written. **If that reading is wrong, the founder's correction overrides this section.** (The founder's one word "Xác nhận" of Round 15 was read too widely and retracted in Round 16; the reading is therefore stated here and not left implicit.)

## AA. What is accepted (as the founder's decision; design only, nothing built)
| # | Accepted as |
|---|---|
| D1 | The check of the code, the consumption of the challenge and the protected mutation happen **in one transaction** (R4). One request issues a challenge; a later request carries the TOTP code and performs the mutation, the three together. There is no verified-but-unused proof waiting. This is **a hybrid**: option 1's challenge and store, with the check inside the action's own transaction as in option 2 |
| D2 | A second limit: **5 failed step-ups per actor per tenant in a rolling 15 minutes** (R2), **in addition to** the 5 attempts per challenge; exceeding it locks only the step-up concerned. **No counter, bucket or lockout state is shared with login MFA** (R3) |
| D3 | The issuance quota of Round 17 (unchanged) |
| D4 | The attempts table as source of truth; the existing counter only as a secondary layer with an independent namespace (section W, unchanged) |
| D5 | The replay state **stays shared**: `users.totp_last_used_step` is used once per time step across login and step-up (ADR-016 O-23 is unchanged on this point). A code just used to log in cannot be used for a step-up in the same 30-second step |
| D6 | The challenge row is added to the lock order. **STP-08 is to be rewritten** to prove the order free of deadlock with login, refresh and enrolment of the same user (O-28: the `users` row lock comes before every tenant lock) |
| D7 | The text of ADR-016 that these decisions contradict **will be rewritten**: section 3.4 line 657 ("There is no step-up token") and line 668 ("Not stored … any history beyond `totp_last_used_step`"); O-23 ("only the minimum needed against replay is stored"); STP-08 ("only `users.totp_last_used_step` is stored for replay"); and STP-01, STP-02, STP-03, STP-05, STP-06 and STP-07, written for the single-request, no-token model. **STP-04 stays.** **Nothing is edited by this round**; the rewrite needs a separate order |
| D8 | The policy values are **version-controlled code** (R5); a **policy version identifier is recorded with each challenge**, so that an audit can say which policy applied |

## AB. The option number
**Option 1** (the challenge and proof model), **in the form of AA/D1** (a hybrid, not exactly either text). It is now recorded as the option for O-22. **This is a design decision; nothing is implemented, the challenge table is not created (it waits for `0040`) and the `carrier.*` permission that needs O-22 stays inactive.**

## AC. Conflicts with the existing ADR-016 text, as reported (not edited)
1. **D1 against section 3.4, "Mechanism (proposal)" (lines 650 to 654):** the described mechanism, the code in the request body checked in the action's transaction, is option 2's. It must be rewritten.
2. **D2 against STP-03:** "rate-limited per user (RATE-02 limits)" against a limit per actor **and tenant**, separated from login. I did not find a definition of RATE-02 in `docs/TEST_STRATEGY.md`.
3. **D4 against section 3.4 line 654 and STP-03:** "a rolled-back action also rolls back the step consumption" holds for the consumption only; **the failure record and the `attempt_count` increment must be committed even though the request is refused** (W.1 point 2). Not designed.
4. **D6 against O-28 and STP-08:** one more lock in the order.
5. **O-23** says the minimum is stored for replay; the attempts table stores more (D7).

## AD. Still open (not decided; not inferred)
- The **commit path** of the failure record when the request is refused (W.1 point 2).
- **Per-actor serialisation** of the window counts and of issuing (W.1 point 5; Y point 4).
- The meaning of **`policy_id`**: my reading is the identifier of the step-up policy, a constant in the code policy of R5, not the tenant automation policy table; the founder has not defined it (Y point 2).
- Whether the attempts table also holds successes; whether it is append-only; whether a failure also writes an `audit_logs` event; the retention of its rows (W.1 points 3, 4 and 6).
- The name of the audit event for an exceeded quota (Y point 5).
- The challenge table, the attempts table and their migration: **after `0040` is resolved**, which the independent review (deferred) gates.
- Implementation: **not approved**.

## AE. State
| Item | State |
|---|---|
| D1, D2, D5, D6, D7, D8 | **accepted** (AA), by the reading stated above |
| D3, D4 | decided (Rounds 16 and 17, unchanged) |
| The option number | **option 1, in the form of AA/D1** |
| ADR-016 section 3.4, O-23, STP-01 to STP-08 | **not edited**; the rewrite of D7 needs a separate order |
| The challenge table, the attempts table | not created; wait for `0040` |
| Implementation | not approved |

---

# Round 19 (2026-12-06): the open points of Round 18 section AD, decided

**What happened.** I compared the open points of section AD and gave a proposal for each, with options and trade-offs. The founder answered "làm theo đề xuất" and then, to the two points my proposals left without an answer, "giữ cùng vòng đời với audit_logs, tính theo từng hành động". I stated how I read these answers; **if a reading below is wrong, the founder's correction overrides this section.** Design only; nothing is built.

## AF. What is decided (as the founder's decision, by the reading stated)
| # | Point | Decided as |
|---|---|---|
| 1 | Commit path of the failure record (W.1 point 2) | **Option A.** The code is checked **before** the protected mutation, in the same transaction. If it is wrong, the attempt record and the `attempt_count` increment are written and **committed**, and the request is then refused; the mutation has not run, so nothing is rolled back. This needs a transaction wrapper that can **commit and then refuse** (a returned result, not a thrown exception). A second transaction after a rollback (option B) is **rejected**: a process that dies between the two would lose the record, which fails open |
| 2 | Per-actor serialisation (W.1 point 5; Y point 4) | **Option A.** The `users` row of the actor is locked (`FOR UPDATE`) at the start of every step-up step; no new lock class. This agrees with D6 (challenge row, then `users` row, then tenant locks). Advisory locks (option B) are **rejected**: they would add a lock class to the deadlock proof of STP-08. **Not yet verified against the real lock order of the code**; that check is part of the next design step |
| 3 | `policy_id` (Y point 2) | The **identifier of the step-up policy**, a constant in the code policy of R5; it is **not** the tenant automation-policy table. The column is named **`step_up_policy_id`** so that it is not confused with the `policies` module. The policy **version** of D8 is a separate field on each challenge |
| 4 | Scope of the issuance quota (D3) | **Per protected action.** Each protected action has its own `step_up_policy_id`, so the 3-issuance quota is **separate for each action**; two different actions do not share it. Different protected orders under the **same** action still share it, as in Round 17 |
| 5 | The attempts table (W.1 points 3, 4 and 6) | It records **failures only** (a success is recorded by the challenge's consumption time and by `audit_logs`). It is **append-only** (no update, no delete). A failure **also writes an `audit_logs` event**. **Retention: the same lifecycle as `audit_logs`**, read as: audit records are never deleted, so no purge job exists for this table; its growth is bounded by D2 (5 failures per actor per tenant per 15 minutes). If `audit_logs` later gets its own retention rule, this table follows it |
| 6 | Audit event names (Y point 5) | `auth.step_up.challenge_issued`, `auth.step_up.verification_failed`, `auth.step_up.quota_exceeded`, following the existing `auth.mfa.*` pattern. For an exceeded quota, **only the first refusal in each rolling 15-minute window is written to the audit**, so that refused requests cannot fill the audit log |

## AG. Notes on the reading
1. "Giữ cùng vòng đời với audit_logs" is read as **no deletion at all**, because `audit_logs` is append-only and never deleted (CLAUDE.md, Audit rule). No number of days was given and none is invented.
2. "Tính theo từng hành động" is read as **one policy identifier per protected action**; it narrows Round 17's "same tenant and policy" and does not contradict it.
3. The three event names are my proposal in the pattern of `auth.mfa.enabled` and `auth.mfa.enrollment_started` in `docs/EVENT_CATALOG.md`; they are **not** added to the catalog by this round.

## AH. Still open (not decided; not inferred)
- The **real lock order of the code**, to confirm that point 2 (the `users` row lock) fits D6 and O-28 without a deadlock; STP-08 cannot be finished before that.
- The exact **columns** of the challenge table and the attempts table, and the **list of protected actions** (each with its `step_up_policy_id`).
- What happens to the **attempt count and the window** when the quota refusal is "first in the window" (how the window start is stored); not designed.
- The challenge table, the attempts table and their migration: **after `0040` is resolved**, which the independent review (deferred) gates.
- ADR-016 section 3.4 and STP-03 still describe the failure record in general terms; **whether they are updated to carry points 1 to 6 is not decided** and needs a separate order.
- Implementation: **not approved**.

## AI. State
| Item | State |
|---|---|
| Points 1 to 6 of AF | **decided**, by the reading stated above |
| D1 to D8, the option number | unchanged (Round 18) |
| ADR-016, `docs/TEST_STRATEGY.md`, `docs/EVENT_CATALOG.md` | **not edited** by this round |
| The challenge table, the attempts table | not created; wait for `0040` |
| Implementation | not approved |

---

# Round 20 (2026-12-06): Round 19 points 1 and 2 checked against the code (reading only; nothing decided, nothing built)

**What happened.** After Round 19 I read the code to check two decisions: point 1 (commit the failure record, then refuse) and point 2 (lock the actor's `users` row). The founder answered "làm theo đề xuất" to my proposal to record the findings; I read that as ordering this round, **as evidence only**. It changes no decision of Round 19. **If that reading is wrong, the founder's correction overrides this section.**

## AJ. What the code does (read 2026-12-06)
1. **The `users` row lock exists only on a correct code, and only implicitly.** `consumeTotpStep` (`apps/api/src/modules/identity/infrastructure/pg-identity.repository.ts:80`) is one `UPDATE users SET totp_last_used_step … WHERE id = $1 AND (totp_last_used_step IS NULL OR totp_last_used_step < $2)`. It runs only when the code matches (`step !== null`, `apps/api/src/modules/identity/application/totp-checker.ts:30-36`). A wrong code does not touch `users`. A search of `apps/*/src` and `packages/*/src` found **no** `SELECT … FOR UPDATE` on `users`.
2. **Login and enrolment already take that lock first.** `CompleteMfaLogin` (`complete-mfa-login.ts:20-21`) and the enrolment use case (`mfa-enrollment.ts:49`) call `totp.check` at the start of their `inTenant` transaction, so they touch `users` before anything else they do.
3. **The existing failure counter is outside the database.** `RateLimiter` has `MemoryRateLimiter` (a `Map` in the process) and `RedisRateLimiter` (`apps/api/src/shared/infrastructure/rate-limiters.ts:7, 52`). It is not rolled back with a transaction, which is why D4 wants the attempts table as source of truth.
4. **A wrong code today rolls back.** In login the use case throws `unauthenticated('INVALID_MFA_CODE')` inside `inTenant`, and `Db.transaction` then issues `ROLLBACK` (`apps/api/src/shared/infrastructure/db/db.ts:59-85`).
5. **"Commit, then refuse" needs no change to `TransactionRunner`.** `Db.transaction` commits whenever `fn` returns. A step-up use case can **return** a result such as `{ refused }` from `fn`, let the failure record commit, and throw the 401 **outside** `inTenant`. The constraint: the step-up use case must not throw inside `fn` on a wrong code, unlike the login use case.
6. **Tenant locks that exist:** `pg_advisory_xact_lock('roles:' || tenantId)` in exclusive mode (`pg-members.repository.ts:55`), `tenant_members … FOR UPDATE` (`:59`), and per-entity row locks (orders, export batches and versions, approvals, shipping, payments, live). **There is no shared-mode role lock**: the lock of ADR-016 O-21 is not built.
7. **The key loader runs in its own earlier transaction** (`db.ts:41`, `inTenantRaw`), so it is outside the lock order.

## AK. What this means for Round 19 (stated as findings, not as decisions)
- **Point 1 (commit then refuse): feasible** as decided, with the constraint in AJ.5.
- **Point 2 (the `users` row lock): not shown free of deadlock.** It is a **new explicit lock**, not existing behaviour (AJ.1). Two things are missing for the proof of STP-08: the shared-mode role lock of O-21 does not exist (AJ.6), and I have **not** read what login and refresh lock **after** `users` (see AL).
- For O-28 the step-up must be the **first** statement of the action transaction, before every tenant lock; this is unchanged.

## AL. Not read, so not claimed
- What `SessionIssuer.start` locks after `consumeTotpStep` in login.
- The refresh path in full (a search found no write to `users` there, which is not a proof).
- The SQL function `auth_user_totp_secret` and any trigger on `users` in the migrations.
- The real lock modes of O-21 and of the batch lock (they are unbuilt or open in ADR-016, OD-6).

## AM. State
| Item | State |
|---|---|
| Round 19 points 1 to 6 | unchanged (decisions) |
| Point 1 | feasible; constraint AJ.5 |
| Point 2 | **not yet shown deadlock-free**; needs AL and the O-21 lock |
| ADR-016, `docs/TEST_STRATEGY.md`, `docs/EVENT_CATALOG.md` | not edited |
| Implementation | not approved |

---

# Round 21 (2026-12-06): Round 19 point 2 checked against login, refresh and the audit trigger (reading only; nothing decided, nothing built)

**What happened.** I read the rest of the identity code and the SQL it calls, to finish the check of Round 19 point 2 (lock the actor's `users` row) that Round 20 left open (AL). The founder answered "làm theo đề xuất" to my proposal to record the findings; I read that as ordering this round, **as evidence only**. It changes no decision. **If that reading is wrong, the founder's correction overrides this section.**

## AN. What the code and the SQL do (read 2026-12-06)
1. **Every audited write takes a per-tenant advisory lock.** The audit trigger runs `pg_advisory_xact_lock(hashtextextended('audit:' || tenant_id, 0))` (`packages/db/migrations/0002_audit_outbox_functions.sql:26`; repeated in `0006` and in the held `0040`). **ADR-016 does not mention this lock.** It is the last lock of any use case that writes an audit record.
2. **Login takes its locks in this order:** the `users` row (`consumeTotpStep`), then an insert into `refresh_tokens` (`SessionIssuer.start`, `apps/api/src/modules/identity/application/session-issuer.ts:25`), then the audit lock (`session-issuer.ts:32`). No tenant lock sits between them.
3. **Refresh does not lock `users`.** `auth_rotate_refresh_token` locks one `refresh_tokens` row (`FOR UPDATE`, `packages/db/migrations/0003_auth_functions.sql:45`) and reads `users` through a plain join, which does not conflict with a row lock. When reuse is detected, the audit record is written in a **separate** transaction (`apps/api/src/modules/identity/application/use-cases/sessions.ts:26`) that holds no lock of the first.
4. **Privileges for the lock of point 2.** `lsc_app` holds column-level `UPDATE` on `users` (`totp_secret_enc`, `totp_enabled`, `totp_last_used_step`) and the policy `users_update_self` (`id = app_current_user()`) (`packages/db/migrations/0005_rls_and_grants.sql:32-40`). A `SELECT … FOR UPDATE` on the actor's own row therefore looks allowed. **This is a reading of the migration; it was not run.**
5. **`auth_user_totp_secret` takes no lock** (`STABLE`, a plain select).

## AO. What this means for Round 19 point 2 (findings, not decisions)
- Point 2 **fits the code as it is today**, if the lock order is: `users` row, then the tenant locks (roles advisory lock, membership row, entity rows), then the **audit lock last**.
- Two conditions make that order hold: the step-up is the **first** statement of the action transaction (O-28), and **nothing writes an audit record before the step-up in the same transaction**, because login takes the audit lock after `users`.
- The commit-then-refuse path of point 1 follows the same order (`users`, then the failure record and its audit event).
- The step-up of the same user in two tenants waits on one `users` row; this is a short serialisation, and it is the intended effect of per-actor serialisation.

## AP. Not read, so not claimed
- `login.ts` and the start of MFA enrolment (`storePendingTotpSecret`); both update `users`, and I did not confirm that they hold no tenant lock before it.
- The lock of O-21 (shared mode), which is **not built**, and the batch lock: their position relative to `users` is design only.
- The order among the tenant locks themselves in the carrier use cases; it is outside point 2 but needed for the whole of STP-08.
- No test was written or run; no concurrency was exercised.

## AQ. State
| Item | State |
|---|---|
| Round 19 points 1 to 6 | unchanged (decisions) |
| Point 2 | **fits the code read**, under the two conditions of AO; **not proven** (AP) |
| The audit lock in ADR-016, O-28 and STP-08 | not mentioned there; whether to add it is **not decided** |
| ADR-016, `docs/TEST_STRATEGY.md`, `docs/EVENT_CATALOG.md` | not edited |
| Implementation | not approved |

---

# Round 22 (2026-12-06): `login.ts` and MFA enrolment read, the gap named in AP closed (reading only; nothing decided, nothing built)

**What happened.** I read the two files that AP listed as not read: `apps/api/src/modules/identity/application/use-cases/login.ts` and `.../mfa-enrollment.ts`, plus `session-issuer.ts` again for the order inside `start`. The founder answered "ghi Round 22" to my proposal; I read that as ordering this round, **as evidence only**. It changes no decision. **If that reading is wrong, the founder's correction overrides this section.** The controller and the guards of `auth` were **not** read.

## AR. `login.ts` (password step) (read 2026-12-06)
1. The lookups of the user and the membership run **outside any tenant** (`withoutTenant`) and lock nothing (`login.ts:45`, `:53`).
2. Branch `mfa_required` **writes nothing**; it only issues an MFA token (`login.ts:57`).
3. Branch `mfa_enrollment_required` runs one tenant transaction that records one audit event (`auth.login.enrollment_required`, `login.ts:59-68`). It takes **the audit lock only**; it does not lock `users`.
4. The last branch calls `SessionIssuer.start`. Its order is: insert into `refresh_tokens`, then the audit record (`session-issuer.ts:25`, `:32`). This is the path recorded in AN.2.
5. The account lockout counter is the `RateLimiter`, keyed by e-mail (`login.ts:28`, `:32-33`, `:39`). It is a different counter from the step-up failure counters of ADR-016 section 3.4, and the two are not linked.

## AS. `mfa-enrollment.ts` (read 2026-12-06)
1. **`BeginMfaEnrollment`:** in one tenant transaction it reads the e-mail, stores the pending secret (an update of the `users` row, `mfa-enrollment.ts:24`), then records `auth.mfa.enrollment_started` (`:25`). Order: `users` row, then the audit lock. This matches the order of AO.
2. **`ActivateMfa`:** in one tenant transaction it calls `TotpChecker.check(..., { enable: true })` first (`:50`), then records `auth.mfa.enabled` (`:51`), then calls `SessionIssuer.start` (`:58`). Order: `users` row, **audit lock**, insert into `refresh_tokens`, audit again (already held).
3. **Difference from login (AN.2):** login inserts into `refresh_tokens` before the audit lock; `ActivateMfa` takes the audit lock before it. The inserted row is new, so I found nothing that another transaction could be waiting on, and no cycle with the refresh path (AN.3), which locks an existing `refresh_tokens` row and takes the audit lock in a separate transaction. **This is a reading, not a test.**
4. Neither class receives a `RateLimiter` or any attempt counter. Whether a limit exists in the controller or in a guard is **not read** (AU).

## AT. What this means for O-22 (findings, not decisions)
- The gap named in AP (does login or enrolment hold a tenant lock before `users`) is **closed for these two files**: neither does. Round 19 point 2 is not contradicted by them.
- Of the paths read, only `ActivateMfa` and `completeMfaLogin` verify a TOTP code and lock `users` first; both keep `users` before the audit lock, as AO requires.
- **A question for the founder, not answered here:** the enrolment code check (`ActivateMfa`) has no attempt counter in the class. Should the enrolment path share the failure counters of ADR-016 section 3.4, keep a separate limit, or stay as it is? The answer changes STP-03 and STP-09 only if the founder says enrolment is in scope of O-22.

## AU. Not read, so not claimed
- The controller and the guards of `auth` (whether a limiter wraps `ActivateMfa`): not read.
- Reading from AP that stays open: the O-21 shared role lock (not built), the batch lock, and the order among the tenant locks in the carrier use cases (STP-08 cannot `PASS` until then).
- The row of AQ that says the audit lock is not in ADR-016 is **historical**: PR #20 added it to ADR-016 section 3.4, O-28 and STP-08.
- No test was written or run; no concurrency was exercised.

## AV. State
| Item | State |
|---|---|
| Round 19 points 1 to 6 | unchanged (decisions) |
| AP gap on `login.ts` and enrolment | **closed** for the two files (AR, AS) |
| Enrolment attempt limit | **open question** to the founder (AT) |
| ADR-016, `docs/TEST_STRATEGY.md`, `docs/EVENT_CATALOG.md` | not edited |
| Implementation | not approved |

---

# Round 23 (2026-12-06): `TotpChecker`, the `auth` controller and the rate-limit guard read; a correction to Round 22 (reading only; nothing decided, nothing built)

**What happened.** Round 22 left the controller and the guards of `auth` unread (AU). I read them, together with `totp-checker.ts`, `rate-limit.guard.ts` and `rate-limiter.ts`. The founder's standing instruction of 2026-12-06 ("tiếp tục quy trình tiếp theo" is done without a command each time) ordered this step; I read it as ordering this reading **as evidence only**. It changes no decision. **If that reading is wrong, the founder's correction overrides this section.**

## AW. Correction to Round 22 (AS.4, AT, AV)
Round 22 said that `BeginMfaEnrollment` and `ActivateMfa` have **no attempt counter**, and asked the founder whether the enrolment code check should share the step-up counters. **That was incomplete.** `ActivateMfa` calls `TotpChecker.check` (`mfa-enrollment.ts:50`), and `TotpChecker.check` applies a counter itself (`totp-checker.ts:19-28`). The classes do not inject a `RateLimiter`, but the code check they call does. **The enrolment code check is already limited**, and the question as worded in Round 22 AT is **withdrawn** and replaced by AZ. Round 22 sections AR to AV stay as written; this section is the correction.

## AX. What the code does (read 2026-12-06)
1. **`TotpChecker.check`** (`totp-checker.ts:19-28`): key `mfa:<userId>`; limit `AUTH_LIMITS.mfaPerUser` = **5 wrong codes per 15 minutes** (`rate-limiter.ts:25`). It **peeks** the count, refuses with `RATE_LIMITED` if the count is already at the limit, verifies the code, and then **resets** the counter on a correct code or **hits** it on a wrong one.
2. **One counter for two paths.** Login MFA (`CompleteMfaLogin`, through the same checker) and enrolment (`ActivateMfa`) use the **same key** `mfa:<userId>`. The key has **no tenant** in it.
3. **The counter is outside the database.** `RateLimiter` is a fixed-window counter, Redis in production and memory otherwise (`rate-limiter.ts:9`). It is not part of the transaction: if the use case throws after a wrong code, the transaction rolls back but the counter has already moved.
4. **Peek and hit are two separate calls** (`totp-checker.ts:22`, `:26`). The check-then-act is not atomic. Several requests that peek before any of them hits all see a count below the limit and all verify a code. **This is a reading, not a test; I did not run concurrent requests.**
5. **The `auth` controller** (`auth.controller.ts:46-80`): `login/mfa` has `@RateLimit(30, 60)` and `refresh` has `@RateLimit(60, 60)`; **`mfa/enroll` and `mfa/activate` have no `@RateLimit`**. Both are `@SelfScoped()` and `@MfaEnrollmentAllowed()`.
6. **`RateLimitGuard`** is a global guard (`app.module.ts:110`). It limits by route name and client IP (`rate-limit.guard.ts:28`), and it **runs before authentication** (`rate-limit.guard.ts:13`). A route without `@RateLimit` is not limited by it (`:25`).

## AY. What this means for O-22 (findings, not decisions)
- **Enrolment is limited per user, not per IP**: five wrong codes per 15 minutes, shared with login MFA, through the checker. It has no per-IP route limit.
- **ADR-016 section 3.4 keeps its step-up counters separate from login MFA** (accepted in Round 18, PR #10). If the step-up code check were written by calling `TotpChecker.check` as it is, it would use `mfa:<userId>` and **share** the login counter. Whether the step-up check reuses the checker's `verify` without its counter, or the checker gains a parameter, is **not decided**.
- ADR-016 puts the failure counter in the database (the attempts table) and commits the failure before refusing. The reading in AX.3 and AX.4 is **consistent with that choice**: the existing counter is outside the transaction and not atomic. It is a reading of the code, not a test.

## AZ. Open question for the founder (replaces Round 22 AT)
The enrolment path is limited by the shared `mfa:<userId>` counter and has no route limit by IP. Should it stay as it is, or get a route `@RateLimit` like `login/mfa`? This is outside O-22 unless the founder says it is in scope; it changes no STP test today.

## BA. Not read, so not claimed
- The first lines of the `login` route of the controller (its decorators were not in the lines read).
- `CompleteMfaLogin` was not re-read; that it uses the same checker is taken from `complete-mfa-login.ts:20-21` as recorded in Round 20.
- The Redis implementation beyond its description (`rate-limiters.ts`), and how the memory and Redis counters behave under concurrency.
- The unbuilt O-21 shared role lock, the batch lock, and the order among the carrier tenant locks (STP-08 cannot `PASS` until then).
- No test was written or run; no concurrency was exercised.

## BB. State
| Item | State |
|---|---|
| Round 19 points 1 to 6 | unchanged (decisions) |
| Round 22 claim "no attempt counter" for enrolment | **corrected** (AW) |
| Enrolment attempt limit | limited per user, shared with login MFA; route limit question in AZ |
| Step-up check reusing `TotpChecker.check` as is | would share the login counter; **not decided** (AY) |
| ADR-016, `docs/TEST_STRATEGY.md`, `docs/EVENT_CATALOG.md` | not edited |
| Implementation | not approved |

---

# Round 24 (2026-12-06): two decisions on the enrolment limit and the step-up counter, and a draft for the three remaining points (documentation only; nothing built, no code changed)

**What happened.** After Round 23 I proposed three points. The founder first answered "theo đề xuất của bạn đi"; I had not yet stated a proposal, so I stated it and asked. The founder then answered **"Đồng ý cả ba"**. I read that as: **points 1 and 2 are decided**, and for **point 3 I draft a text for the founder to review** (my proposal said "chỉ để anh duyệt"), **not** a decision on its content. **If that reading is wrong, the founder's correction overrides this section.** Both decisions below change documents only. **No code is changed and implementation is not approved.**

## BC. Decided by the founder (Round 24)
1. **Enrolment route limit.** `mfa/enroll` and `mfa/activate` get a route `@RateLimit(30, 60)` per client IP, like `login/mfa`. The per-user counter (5 wrong codes per 15 minutes, key `mfa:<userId>`, shared with login MFA) stays as it is. This answers Round 23 AZ. **It is a code change that is not made and not approved**; it needs its own approved step and a test, and the test catalog is not edited here. *Superseded 2026-12-07:* the founder chose a per-user limit instead (30 per 60 seconds per user on each route), because the web BFF hides the client IP; implemented and tested as STP-10.
2. **Step-up check and the login counter.** The step-up code check **reuses the verification part of `TotpChecker`** (opening the secret, `verifyTotp`, `consumeTotpStep`) **without** the `mfa:<userId>` counter. The failure counting of step-up is the attempts table of ADR-016 section 3.4. Calling `TotpChecker.check` as it is for step-up is therefore **not** the design. **How the code is split (a second public method, a parameter, or a separate class) is not decided here**; it is an implementation detail for the approved step.

## BD. Draft for review (point 3; **not decided**; each line is a proposal)
### BD.1 Protected actions and `step_up_policy_id`
O-18 names exactly two actions. Draft identifiers (code constants, D8):

| `step_up_policy_id` (draft) | Action | Source |
|---|---|---|
| `file_b_start` | start manual File B submission | O-18, O-37 |
| `carrier_outcome_resolve` | `ResolveCarrierOutcome` (permission `carrier.reconciliation.resolve`) | O-18 |

No other action is protected in ADR-016 today; a new protected action needs its own constant and a new row here.

### BD.2 Columns (draft; names and types for review, nothing created)
- **Challenge table** (draft name `step_up_challenges`): `id`, `tenant_id`, `actor_user_id`, `step_up_policy_id`, `policy_version`, `permission`, `target_type`, `target_id`, `action`, `attempt_count` (default 0), `issued_at`, `expires_at` (issued plus 5 minutes), `consumed_at` (null until used), `correlation_id`.
- **Failed verifications table** (draft name `step_up_failed_verifications`, append-only, failures only): `id`, `tenant_id`, `actor_user_id`, `challenge_id`, `step_up_policy_id`, `occurred_at`, `reason_code`, `correlation_id`.
- Both follow the repository rule for tenant tables: `tenant_id`, `UNIQUE (tenant_id, id)`, composite foreign keys, an RLS policy, grants, and a test classification. They wait for the resolution of `0040`.

### BD.3 Window start for "first quota refusal per 15-minute window is audited"
Draft: **no new column and no new table.** Under the `users` row lock the use case asks whether an `auth.step_up.quota_exceeded` event already exists in `audit_logs` for the same actor, tenant and `step_up_policy_id` in the last 15 minutes; it audits only if none exists. The `users` lock already serialises two requests of the same actor, so two requests cannot both audit the first refusal. **Cost, not yet checked:** this reads `audit_logs` inside the transaction and needs an index on the event name, actor and time; I did not read the `audit_logs` columns or indexes (see BE). Alternative if the founder refuses the read: a column `quota_refusal_audited_at` on the latest challenge row of the binding.

## BE. Not read, so not claimed
- The columns and indexes of `audit_logs` (BD.3 depends on them).
- Whether the permission of "start manual File B submission" has a fixed name in the code or the permission catalog; BD.1 uses a draft identifier only.
- The O-21 shared role lock and the batch lock (not built), and the order among the carrier tenant locks (STP-08 cannot `PASS` until then).
- No test was written or run.

## BF. State
| Item | State |
|---|---|
| Enrolment route limit (BC.1) | **done 2026-12-07** as a per-user limit (30/60 s per route), not per IP; STP-10 |
| Step-up reuses the verification without the login counter (BC.2) | **decided**; the split of the code is open |
| BD.1 to BD.3 (actions, columns, window start) | **draft**, awaiting the founder's review |
| ADR-016, `docs/TEST_STRATEGY.md`, `docs/EVENT_CATALOG.md` | not edited |
| Implementation | not approved |

---

# Round 25 (2026-12-06): the draft of Round 24 approved, and the `audit_logs` cost checked (documentation only; nothing built, no code changed)

**What happened.** The founder answered **"duyệt"** to my request to review the draft of Round 24 section BD. I read that as: **BD.1 (the two protected actions) and BD.2 (the columns) are approved as written**, and **BD.3 (window start) is approved in principle**, but BD.3 said its cost was not yet checked. I checked it (BG). The result changes my recommendation for BD.3, so **BD.3 is not recorded as decided**: it is put back to the founder in BI. **If this reading is wrong, the founder's correction overrides this section.** No code is changed; implementation is not approved.

## BG. What the code says about `audit_logs` (read 2026-12-06)
1. **Columns** (`packages/db/migrations/0001_foundation.sql:113-126`, the table was `audit_events` and was renamed `audit_logs` in `0006`): `tenant_id`, `seq`, `id`, `occurred_at`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `data` (jsonb), `prev_hash`, `hash`. The primary key is `(tenant_id, seq)`; `id` is unique.
2. **No other index** on the table appears in the migrations read (`0001` to `0010`, and the references in `0002`, `0005`, `0006`, `0009`; a search for an index on it found none). I did not read every migration after `0010` line by line; a search for `audit_logs` in the migrations directory found it only in `0006`, `0009`, `0010` and the held `0040`.
3. **The policy identifier would sit in `data`** (jsonb), not in a column. A lookup "same actor, same `step_up_policy_id`, event `quota_exceeded`, last 15 minutes" has no index to use: it would walk the tenant's rows backwards from the highest `seq` and filter, or it needs a new index on `(tenant_id, action, actor_user_id, occurred_at)` plus a jsonb condition.
4. **`occurred_at` and `seq` are set by the trigger**, which takes the per-tenant audit lock on every insert (Round 21). A new index on this table is a migration on the central, hash-chained, append-only table and makes every audited insert of every tenant slightly more expensive.

## BH. Decided by the founder (Round 25)
1. **Protected actions (BD.1), approved as written:** `file_b_start` (start manual File B submission, O-18 and O-37) and `carrier_outcome_resolve` (`ResolveCarrierOutcome`, permission `carrier.reconciliation.resolve`, O-18). These are code constants (D8). No other action is protected today; a new one needs its own constant and a new row.
2. **Columns (BD.2), approved as written:** the challenge table (draft name `step_up_challenges`: `id`, `tenant_id`, `actor_user_id`, `step_up_policy_id`, `policy_version`, `permission`, `target_type`, `target_id`, `action`, `attempt_count` default 0, `issued_at`, `expires_at`, `consumed_at`, `correlation_id`) and the failed-verifications table (draft name `step_up_failed_verifications`, append-only, failures only: `id`, `tenant_id`, `actor_user_id`, `challenge_id`, `step_up_policy_id`, `occurred_at`, `reason_code`, `correlation_id`). Both follow the repository rule for tenant tables and wait for the resolution of `0040`. The final names are fixed when the migration is written. **Nothing is created.**

## BI. Not decided: window start (BD.3), put back to the founder
- **Option A (BD.3 as drafted):** read `audit_logs` under the `users` lock. **Cost now known (BG):** it needs a new index on the audit table, or a backwards scan with a filter on `data`.
- **Option B:** a column `quota_refusal_audited_at` on the **latest challenge row of the binding**. A quota refusal means at least 3 challenges were issued in the window, so that row exists; the use case updates the column inside the commit-then-refuse transaction, under the `users` lock, and audits only if the column is empty or older than 15 minutes. It touches no audit table and no index on it.
- **My recommendation: option B**, because option A changes the central audit table for a rule that only protects its own growth. **The founder has not chosen**; "duyệt" was given to a draft that said A was the main path with the cost unchecked.

## BJ. Not read, so not claimed
- Every migration after `0010` line by line (BG.2).
- The permission name for "start manual File B submission" in the permission catalog (BH.1 uses the draft identifier as a policy constant, not as a permission).
- The O-21 shared role lock and the batch lock (not built), and the order among the carrier tenant locks (STP-08 cannot `PASS` until then).
- No test was written or run.

## BK. State
| Item | State |
|---|---|
| Protected actions (BH.1) | **decided** |
| Columns of the two tables (BH.2) | **decided** (names fixed at migration time; nothing created) |
| Window start (BI) | **open**: option A needs an index on `audit_logs`; recommendation is option B |
| ADR-016, `docs/TEST_STRATEGY.md`, `docs/EVENT_CATALOG.md` | not edited |
| Implementation | not approved |

---

# Round 26 (2026-12-06): window start decided, option B (documentation only; nothing built, no code changed)

**What happened.** Round 25 section BI put the window-start question back to the founder with a recommendation for option B. The founder answered **"Phương án B"**. I read that as choosing option B of BI. **If this reading is wrong, the founder's correction overrides this section.** No code is changed; implementation is not approved.

## BL. Decided by the founder (Round 26)
- **Window start is stored in a column `quota_refusal_audited_at` on the latest challenge row of the binding** `(actor_user_id, tenant_id, step_up_policy_id)`. `audit_logs` is **not** read for this and gets **no new index** (option A is rejected).
- **Rule.** When a request is refused because the quota of 3 new challenges in a rolling 15 minutes is exceeded, the use case, under the `users` row lock and inside the commit-then-refuse transaction, audits `auth.step_up.quota_exceeded` and sets the column to the current time **only if the column is empty or older than 15 minutes**; otherwise it refuses without auditing. A quota refusal implies at least 3 challenges issued in the window, so a latest challenge row of the binding exists.
- **Effect on BH.2.** The challenge table gains the nullable column `quota_refusal_audited_at` (timestamp with time zone). The failed-verifications table is unchanged. The challenge table is not append-only, so the update is allowed; the final column definition is fixed when the migration is written. **Nothing is created.**

## BM. Consequences to check when the step is implemented (not decided here)
- The update of the column is a write under the `users` lock before the audit lock, which matches the lock order of ADR-016 section 3.4 (the challenge row, then `users`, then the audit lock last; STP-08).
- A test is needed for "the first quota refusal in a window is audited, the next ones in the same window are not, and the first one after the window is audited again" (it fits STP-03; the catalog is not edited here).
- ADR-016 section 3.4, `docs/TEST_STRATEGY.md` and `docs/EVENT_CATALOG.md` do **not** yet carry the decisions of Rounds 24 to 26 (the two actions, the columns, the enrolment route limit, the step-up check without the login counter, this column). Updating them is a separate step.

## BN. State
| Item | State |
|---|---|
| Window start | **decided**: option B (`quota_refusal_audited_at` on the latest challenge row) |
| Protected actions, columns of both tables (Round 25) | decided |
| Enrolment limit (per user, 30/60 s, done 2026-12-07, STP-10); step-up check without the login counter (Round 24) | limit done; step-up check decided, code not changed, not approved |
| ADR-016, `docs/TEST_STRATEGY.md`, `docs/EVENT_CATALOG.md` | not edited; they lag Rounds 24 to 26 (BM) |
| Implementation | not approved |

---

# Round 27 (2026-12-06): lock order for the carrier use cases, decided by Claude under the founder's delegation (documentation only; nothing built, no code changed)

**What happened.** The founder delegated the open design points of this documentation cycle to me ("giao cho bạn quyết định phương án tốt nhất", then "ok tôi ủy quyền cho bạn"). This round closes the open item "the O-21 shared role lock, the batch lock and the order among the carrier tenant locks" (Rounds 22 to 25). **These are my decisions, not the founder's.** The delegation does not cover code, migration `0040`, ADR acceptance or deploys. ADR-016 stays Proposed.

## BO. Facts read (2026-12-06)
1. The existing role lock is `pg_advisory_xact_lock(hashtextextended('roles:' || tenantId, 0))`, exclusive (`pg-members.repository.ts:55`); `lockMembership` is `tenant_members … FOR UPDATE` (`:59`). No shared-mode role lock exists. `ResolveCarrierOutcome` does not exist in the code.
2. PostgreSQL advisory locks: a **shared** lock (`pg_advisory_xact_lock_shared`) on the same key conflicts with an **exclusive** lock and not with other shared locks. The shared call must use the identical key expression.
3. The shipping repositories lock single rows `FOR UPDATE` by id (dispatch, item, shipment, carrier result, follow-up).

## BP. Decided: one global rank order for every transaction that touches these locks
A transaction takes locks only in increasing rank; it skips ranks it does not need and never goes back.
| Rank | Lock | Mode |
|---|---|---|
| 1 | step-up challenge row | `FOR UPDATE` |
| 2 | the acting user's `users` row | `FOR UPDATE`; since 2026-12-24 `FOR NO KEY UPDATE` (LO-2 of [ADR-023](../ARCHITECTURE_DECISION_RECORDS/ADR-023-audit-entries-last.md)): still one step-up of a person at a time, but a row that only refers to the person does not wait |
| 3 | tenant role lock, key `hashtextextended('roles:' || tenantId, 0)` | **shared** for `ResolveCarrierOutcome` and the File B start; **exclusive** for grant, revoke and self-revocation |
| 4 | `tenant_members` row | `FOR UPDATE` (role changes only) |
| 5 | the export batch row | `FOR UPDATE` (`DecideApproval` and the File B start, as ADR-016 already says: batch before version) |
| 6 | the policy head | `FOR SHARE` |
| 7 | the orders concerned | `FOR UPDATE`, **ascending by id** |
| 8 | carrier rows (dispatch, item, carrier result), if any | `FOR UPDATE`, ascending by id, in that table order |
| 9 | per-tenant audit lock (taken by the audit trigger) | exclusive, **always last** |
Ranks 6 and 7 modes are design choices for OD-6 (which left the lock modes open): the policy head is only read and compared, the orders are re-checked and may be marked. They are checked against the code when the step is implemented.

## BQ. Why this is free of deadlock (argument, not proof; STP-08 stays the proof)
- Every path acquires in increasing rank, so no cycle can form among these locks.
- Rank 3 is the only rank with two modes. Shared holders do not block each other; an exclusive request waits for them and new shared requests queue behind it. No transaction holds the shared role lock and then asks for the exclusive one on the same key (**no lock upgrade**): a use case that needs both reads the roles under the shared lock only.
- Role grant and revoke take rank 3 before rank 4, which matches the existing code (advisory lock at `:55`, then `tenant_members` at `:59`). Self-revocation needs no step-up (O-35), so it starts at rank 3. Grant paths that do need step-up start at rank 1 and 2, before rank 3, which is the same order.
- Login, refresh and enrolment take rank 2 and then write audit (rank 9) and never take ranks 3 to 8, so they cannot wait on a carrier transaction while holding something it needs.
- The commit-then-refuse path takes ranks 1 and 2 and the audit lock, and releases at commit; it never needs rank 3 to 8.

## BR. Consequences
- The O-21 shared role lock is **specified**, not built: a `lockRoleChangesShared` next to `lockRoleChanges`, same key. Building it is a code change and is not approved.
- STP-08 is extended to this table. It still cannot `PASS` until the shared lock and `ResolveCarrierOutcome` exist and the test runs; no test was written or run here.
- ONE-29, ONE-34 and ROL-20 already describe the behaviour of the shared and exclusive role lock; this round adds the rank order they must follow.

## BS. State
| Item | State |
|---|---|
| Lock rank order (BP), lock modes of OD-6 | **decided by Claude under delegation**; founder may override |
| O-21 shared role lock | specified, not built, not approved |
| STP-08 | extended in `docs/TEST_STRATEGY.md`; still not `PASS` |
| Implementation | not approved |
