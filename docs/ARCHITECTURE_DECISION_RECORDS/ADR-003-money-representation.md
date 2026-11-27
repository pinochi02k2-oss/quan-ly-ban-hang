# ADR-003 — Money: `numeric(19,0)` in PostgreSQL + bigint-backed `Money` value object

**Status:** Accepted · 2026-11-27 · Directive §8.5

## Context
The directive requires decimal-safe money, database numeric/decimal types, a money abstraction, and no JavaScript floating-point arithmetic. v1 is VND only. VND has no minor unit in circulation.

## Decision
- **Database:** every amount column is `numeric(19,0) NOT NULL` with `CHECK (amount >= 0)`, or signed where the ledger needs it. Every amount has a `currency char(3) NOT NULL CHECK (currency = 'VND')` (v1). The DB driver returns numerics as **strings**, and they are never cast to `number`.
- **Code:** `packages/money` exposes an immutable `Money` value object:
  - holds `amount: bigint` and `currency: 'VND'`;
  - operations: `add`, `subtract`, `negate`, `compare`, `isZero`, `max0`, `sum(list)`, `allocate(weights)` (largest-remainder method, so no đồng is lost when splitting);
  - mixing currencies throws `CurrencyMismatchError`.
- **Boundaries:** at the API and DB, amounts are **decimal strings** (`"600000"`), validated by `^-?\d{1,19}$`. JSON numbers are rejected for money fields.
- **Rounding:** with integer VND no rounding is needed. Any future percentage-based charge must use an explicit rounding mode declared in policy (default `HALF_UP` to whole đồng) and record that mode in the calculation output.

## Alternatives
- `numeric(19,4)` + decimal.js: supports fractional currencies, but adds a dependency and a rounding surface we don't need yet. It can be introduced behind the same `Money` interface later.
- `bigint` columns (v1 proposal): exact, but the directive explicitly asks for numeric/decimal types.

## Consequences
A lint rule forbids `number`-typed fields named `*amount*`, `*total*`, `*cod*`, `*fee*`, `*price*` in domain and DTO code.

## Verification
- Unit and property tests on `Money` (associativity, no loss in `allocate`, overflow beyond 19 digits rejected).
- A DB round-trip test with 999,999,999,999,999,999.
