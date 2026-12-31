/**
 * The work lists: the order holds and the carrier rows awaiting reconciliation (Phase 11 follow-up), the requests to change or to cancel an
 * order (step E4 of 11.E), the comments that wait for a person, and the orders.
 * Presentation only: the API checks every permission, filters and pages; this file only turns the page's search
 * parameters into the API query (dropping anything the API would refuse) and builds the "next page" link.
 */

export const HOLD_LIST_STATES: readonly string[] = ['OPEN', 'RESOLVED'];

export const AWAITING_STATUS_LABEL: Readonly<Record<string, string>> = {
  UNKNOWN_NEEDS_RECONCILIATION: 'Chưa rõ kết quả (đang tra cứu)',
  MANUAL_RECONCILIATION: 'Cần đối soát thủ công',
  MANUAL_SUBMITTING: 'Đang nộp thủ công (File B)',
};
export const AWAITING_STATUSES: readonly string[] = Object.keys(AWAITING_STATUS_LABEL);
export const CARRIER_CODES: readonly string[] = ['GHN', 'GHTK'];

type Params = Record<string, string | string[] | undefined>;
const one = (p: Params, k: string): string | undefined => {
  const v = p[k];
  return typeof v === 'string' ? v : undefined;
};
/** The API's cursor alphabet (base64url); anything else is dropped rather than sent. */
export const isCursor = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 120 && /^[A-Za-z0-9_-]+$/.test(s);
const isFlag = (s: string | undefined): s is 'true' | 'false' => s === 'true' || s === 'false';

/** The holds query: `state` (OPEN by default) and the cursor. */
export function holdListQuery(p: Params): URLSearchParams {
  const q = new URLSearchParams();
  const state = one(p, 'state');
  q.set('state', state && HOLD_LIST_STATES.includes(state) ? state : 'OPEN');
  const cursor = one(p, 'cursor');
  if (isCursor(cursor)) q.set('cursor', cursor);
  return q;
}

/** The carrier list query: the four filters, each only when it is one the API accepts, and the cursor. */
export function awaitingListQuery(p: Params): URLSearchParams {
  const q = new URLSearchParams();
  const status = one(p, 'status');
  if (status && AWAITING_STATUSES.includes(status)) q.set('status', status);
  const carrier = one(p, 'carrierCode');
  if (carrier && CARRIER_CODES.includes(carrier)) q.set('carrierCode', carrier);
  for (const k of ['hasOpenRequest', 'awaitingIndependentResolver']) {
    const v = one(p, k);
    if (isFlag(v)) q.set(k, v);
  }
  const cursor = one(p, 'cursor');
  if (isCursor(cursor)) q.set('cursor', cursor);
  return q;
}

/** The three lists of requests, in the order in which a request goes through them. */
export const REQUEST_LIST_LABEL: Readonly<Record<string, string>> = { to_decide: 'Chờ duyệt', on_portal: 'Cần làm trên cổng của hãng', to_finish: 'Chờ để huỷ xong' };

/** The query for the requests: which list (`to_decide` by default) and the cursor. */
export function requestListQuery(p: Params): URLSearchParams {
  const list = one(p, 'list');
  const q = new URLSearchParams({ list: list && Object.hasOwn(REQUEST_LIST_LABEL, list) ? list : 'to_decide' });
  const cursor = one(p, 'cursor');
  if (isCursor(cursor)) q.set('cursor', cursor);
  return q;
}

/** The three lists of comments. */
export const REVIEW_LIST_LABEL: Readonly<Record<string, string>> = { OPEN: 'Đang chờ', RESOLVED: 'Đã lên đơn', DISMISSED: 'Đã đóng' };

/** The query for the comments: which list (`OPEN` by default) and the cursor. */
export function reviewListQuery(p: Params): URLSearchParams {
  const status = one(p, 'status');
  const q = new URLSearchParams({ status: status && Object.hasOwn(REVIEW_LIST_LABEL, status) ? status : 'OPEN' });
  const cursor = one(p, 'cursor');
  if (isCursor(cursor)) q.set('cursor', cursor);
  return q;
}

/** The query for the orders: those without an address, for whoever may see buyers (`named`), or all; and the cursor. */
export function orderListQuery(p: Params, named: boolean): URLSearchParams {
  const q = new URLSearchParams(named && one(p, 'missing') === 'ADDRESS' ? { missing: 'ADDRESS' } : {});
  const cursor = one(p, 'cursor');
  if (isCursor(cursor)) q.set('cursor', cursor);
  return q;
}

/** The link to the next page: the same filters with the API's `nextCursor`; null on the last page. */
export function nextPageHref(path: string, query: URLSearchParams, nextCursor: string | null): string | null {
  if (!nextCursor) return null;
  const q = new URLSearchParams(query);
  q.set('cursor', nextCursor);
  return `${path}?${q.toString()}`;
}

/** The link back to the first page with the same filters (no cursor). */
export function firstPageHref(path: string, query: URLSearchParams): string {
  const q = new URLSearchParams(query);
  q.delete('cursor');
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}
