/**
 * A position in a list ordered by (timestamp, id), oldest first (keyset pagination). The timestamp is kept as PostgreSQL
 * wrote it, in UTC with microseconds: a JavaScript Date keeps only milliseconds, so a position rounded through it could
 * skip or repeat rows that share a millisecond.
 */
export interface KeysetPosition {
  /** `YYYY-MM-DDTHH:MM:SS.ffffffZ`, UTC, microseconds. */
  at: string;
  id: string;
}

/** One page of a keyset list: `next` is the position after the last item, or null on the last page. */
export interface KeysetPage<T> {
  items: T[];
  next: KeysetPosition | null;
}
