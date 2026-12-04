/**
 * Money value object (ADR-003). Exact integer arithmetic on `bigint`, whole đồng, never `number`.
 * Database: numeric(19,0). API/DB boundary: decimal strings such as "600000".
 */
export type Currency = 'VND';

const MAX_ABS = 10n ** 19n - 1n; // numeric(19,0)
const DECIMAL = /^-?\d{1,19}$/;

export class CurrencyMismatchError extends Error {
  constructor(a: Currency, b: string) {
    super(`currency mismatch: ${a} vs ${b}`);
    this.name = 'CurrencyMismatchError';
  }
}

export class MoneyRangeError extends Error {
  constructor(detail: string) {
    super(`money out of range: ${detail}`);
    this.name = 'MoneyRangeError';
  }
}

export class Money {
  private constructor(
    readonly amount: bigint,
    readonly currency: Currency,
  ) {
    if (amount > MAX_ABS || amount < -MAX_ABS) throw new MoneyRangeError(amount.toString());
  }

  static of(amount: bigint, currency: Currency = 'VND'): Money {
    return new Money(amount, currency);
  }

  static zero(currency: Currency = 'VND'): Money {
    return new Money(0n, currency);
  }

  /** Parses a decimal string of whole units (e.g. from PostgreSQL numeric or the API). Rejects decimals, exponents, whitespace. */
  static parse(value: string, currency: Currency = 'VND'): Money {
    if (!DECIMAL.test(value)) throw new MoneyRangeError(`not a whole-unit decimal string: ${JSON.stringify(value)}`);
    return new Money(BigInt(value), currency);
  }

  static sum(values: readonly Money[], currency: Currency = 'VND'): Money {
    return values.reduce((acc, m) => acc.add(m), Money.zero(currency));
  }

  private same(other: Money): void {
    if (other.currency !== this.currency) throw new CurrencyMismatchError(this.currency, other.currency);
  }

  add(other: Money): Money {
    this.same(other);
    return new Money(this.amount + other.amount, this.currency);
  }

  subtract(other: Money): Money {
    this.same(other);
    return new Money(this.amount - other.amount, this.currency);
  }

  negate(): Money {
    return new Money(-this.amount, this.currency);
  }

  /** Multiplies by an integer quantity (e.g. qty × unit price). */
  times(quantity: number): Money {
    if (!Number.isSafeInteger(quantity)) throw new MoneyRangeError(`quantity must be a safe integer: ${quantity}`);
    return new Money(this.amount * BigInt(quantity), this.currency);
  }

  compare(other: Money): -1 | 0 | 1 {
    this.same(other);
    return this.amount < other.amount ? -1 : this.amount > other.amount ? 1 : 0;
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.amount === other.amount;
  }

  isZero(): boolean {
    return this.amount === 0n;
  }

  isNegative(): boolean {
    return this.amount < 0n;
  }

  isPositive(): boolean {
    return this.amount > 0n;
  }

  /** max(0, this) — used for outstanding balances. */
  max0(): Money {
    return this.amount < 0n ? Money.zero(this.currency) : this;
  }

  min(other: Money): Money {
    return this.compare(other) <= 0 ? this : other;
  }

  max(other: Money): Money {
    return this.compare(other) >= 0 ? this : other;
  }

  /**
   * Splits into parts proportional to integer weights using the largest-remainder method:
   * the parts always sum exactly to the original amount (no đồng lost or created).
   * Ties on remainder go to the earlier index, so the result is deterministic.
   */
  allocate(weights: readonly bigint[]): Money[] {
    if (weights.length === 0) throw new MoneyRangeError('allocate needs at least one weight');
    if (weights.some((w) => w < 0n)) throw new MoneyRangeError('weights must be non-negative');
    const total = weights.reduce((a, b) => a + b, 0n);
    if (total === 0n) throw new MoneyRangeError('weights must not all be zero');

    const sign = this.amount < 0n ? -1n : 1n;
    const abs = this.amount * sign;
    const parts = weights.map((w) => (abs * w) / total);
    const remainders = weights.map((w, i) => ({ i, r: (abs * w) % total }));
    let leftover = abs - parts.reduce((a, b) => a + b, 0n);
    remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
    for (const { i } of remainders) {
      if (leftover === 0n) break;
      parts[i] = (parts[i] ?? 0n) + 1n;
      leftover -= 1n;
    }
    return parts.map((p) => new Money(p * sign, this.currency));
  }

  /** Decimal string, e.g. "600000". This is the API and database representation. */
  toString(): string {
    return this.amount.toString();
  }

  toJSON(): string {
    return this.toString();
  }
}
