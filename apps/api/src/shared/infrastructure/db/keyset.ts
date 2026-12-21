import type { KeysetPage, KeysetPosition } from '../../application/keyset';

/** The SQL expression of a timestamptz column as a keyset position stores it (UTC, microseconds). */
export const keysetAtSql = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Cuts the `limit + 1` rows a query read into a page: the extra row only says that there is a next page. */
export function toKeysetPage<R extends { keysetAt: string; id: string }, T>(rows: R[], limit: number, map: (r: R) => T): KeysetPage<T> {
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const next: KeysetPosition | null = rows.length > limit && last ? { at: last.keysetAt, id: last.id } : null;
  return { items: page.map(map), next };
}
