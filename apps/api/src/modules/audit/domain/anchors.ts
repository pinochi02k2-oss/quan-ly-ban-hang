/**
 * Audit head anchoring (10.7, ADR-015). An anchor is a (seq, hash) of a tenant's audit chain, copied to a
 * write-once store outside the database. A database superuser can rewrite the whole chain consistently (edit
 * an event and recompute every later hash) or cut its tail; both pass audit_verify_chain. Neither can change
 * an anchor already written, so comparing the chain with its anchors detects them.
 */
export interface AuditAnchor {
  tenantId: string;
  seq: number;
  hash: string;
  anchoredAt: string;
}

export type AnchorProblem = 'anchor mismatch' | 'anchored event missing';

export interface AnchorCheck {
  checked: number;
  ok: boolean;
  firstBadSeq: number | null;
  reason: AnchorProblem | null;
  latestAnchoredSeq: number | null;
}

/** Compares anchors with the chain's hashes at the anchored positions (absent = the event no longer exists). */
export function compareAnchors(anchors: readonly AuditAnchor[], hashAt: ReadonlyMap<number, string>): AnchorCheck {
  const sorted = [...anchors].sort((a, b) => a.seq - b.seq);
  const latestAnchoredSeq = sorted.at(-1)?.seq ?? null;
  for (const a of sorted) {
    const actual = hashAt.get(a.seq);
    if (actual === undefined) return { checked: sorted.length, ok: false, firstBadSeq: a.seq, reason: 'anchored event missing', latestAnchoredSeq };
    if (actual !== a.hash) return { checked: sorted.length, ok: false, firstBadSeq: a.seq, reason: 'anchor mismatch', latestAnchoredSeq };
  }
  return { checked: sorted.length, ok: true, firstBadSeq: null, reason: null, latestAnchoredSeq };
}
