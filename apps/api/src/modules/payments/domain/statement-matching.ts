import type { Money } from '../../../shared/domain/money';
import type { StatementLine } from './bank-statement';
import { findOrderRef } from './vietqr';

/** Window for amount + time matching when the description carries no order reference. */
export const AMOUNT_TIME_WINDOW_MS = 2 * 24 * 3_600_000;

export type MatchRule = 'ORDER_REF' | 'AMOUNT_TIME';

/** A pending, unreconciled payment that no live statement line has yet. */
export interface OpenPayment {
  id: string;
  orderId: string;
  amount: Money;
  /** Epoch milliseconds, with the microseconds as a fraction. */
  at: number;
}

/** What the shop has, for the lines of one statement. */
export interface Known {
  /** The orders that start with each reference: none, one, or more than one. */
  orderIds: ReadonlyMap<string, readonly string[]>;
  isCancelled: (orderId: string) => boolean;
  /** The open payments of those orders, oldest first. */
  ofOrders: readonly OpenPayment[];
  /** The open bank transfers with the amount of a line without a reference, oldest first. */
  transfers: readonly OpenPayment[];
}

/** A proposal without a payment: the order has no open one of the amount, so the import records it from the line. */
export type LineMatch = { line: StatementLine } & (
  | { status: 'PROPOSED'; matchRule: MatchRule; note: null; orderId: string; transactionId: string | null }
  | { status: 'MISMATCH' | 'UNMATCHED'; matchRule: null; note: string | null; orderId: string | null; transactionId: null }
);

/**
 * Matches statement lines in file order (rules: `ImportBankStatement`); a payment goes to the first line that can have it.
 * Pure. The work grows with the lines and the payments, not with their product, also when all have the same amount.
 */
export function matchStatement(lines: readonly StatementLine[], known: Known): LineMatch[] {
  const taken = new Set<string>();
  const ofOrder = Map.groupBy(known.ofOrders, (p) => `${p.orderId} ${p.amount.toString()}`);
  const ofAmount = Map.groupBy(known.transfers, (p) => p.amount.toString());

  /** The first payments of a list from `from` to `to` that no line has, at most `limit`. Taken ones leave the list on the way. */
  const free = (list: OpenPayment[], from: number, to: number, limit: number): OpenPayment[] => {
    let low = 0;
    for (let high = list.length; low < high; ) {
      const middle = (low + high) >> 1;
      if (list[middle]!.at < from) low = middle + 1;
      else high = middle;
    }
    const found: OpenPayment[] = [];
    while (found.length < limit) {
      const next = list[low + found.length];
      if (!next || next.at > to) break;
      if (taken.has(next.id)) list.splice(low + found.length, 1);
      else found.push(next);
    }
    return found;
  };

  const match = (line: StatementLine): LineMatch => {
    const none = { line, matchRule: null, note: null, orderId: null, transactionId: null };
    const ref = findOrderRef(line.description);
    if (ref) {
      const [orderId, another] = known.orderIds.get(ref) ?? [];
      if (!orderId) return { ...none, status: 'MISMATCH', note: 'ORDER_REF_UNKNOWN' };
      if (another) return { ...none, status: 'MISMATCH', note: 'ORDER_REF_AMBIGUOUS' };
      if (known.isCancelled(orderId)) return { ...none, status: 'MISMATCH', note: 'ORDER_CANCELLED', orderId };
      const [open] = free(ofOrder.get(`${orderId} ${line.amount.toString()}`) ?? [], -Infinity, Infinity, 1);
      return { line, status: 'PROPOSED', matchRule: 'ORDER_REF', note: null, orderId, transactionId: open?.id ?? null };
    }
    const at = line.occurredAt.getTime();
    const [candidate, another] = free(ofAmount.get(line.amount.toString()) ?? [], at - AMOUNT_TIME_WINDOW_MS, at + AMOUNT_TIME_WINDOW_MS, 2);
    if (!candidate) return { ...none, status: 'UNMATCHED' };
    if (another) return { ...none, status: 'UNMATCHED', note: 'AMBIGUOUS' };
    return { line, status: 'PROPOSED', matchRule: 'AMOUNT_TIME', note: null, orderId: candidate.orderId, transactionId: candidate.id };
  };

  return lines.map((line) => {
    const m = match(line);
    if (m.transactionId) taken.add(m.transactionId);
    return m;
  });
}
