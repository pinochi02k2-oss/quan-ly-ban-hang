import { PLATFORM_LABEL } from './order-edit';
import type { Typed } from './goods-and-live';

/** Livestreams, their channels and the comments that somebody types in: the shapes of the API's answers, what the forms send, and the words. Pure. */
export interface Channel {
  id: string;
  name: string;
  platform: string;
  isSimulated: boolean;
}
export interface Livestream {
  id: string;
  socialAccountId: string;
  title: string;
  status: 'SCHEDULED' | 'LIVE' | 'ENDED';
  scheduledAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
}
export interface LiveCode {
  id: string;
  liveCode: string;
  productId: string;
}
export const LIVESTREAMS_PATH = '/app/livestreams';
export const livestreamHref = (id: string): string => `${LIVESTREAMS_PATH}/live?id=${id}`;
export const LIVESTREAM_STATUS_LABEL: Readonly<Record<Livestream['status'], string>> = { SCHEDULED: 'Chưa bắt đầu', LIVE: 'Đang live', ENDED: 'Đã kết thúc' };

/** "Bán tay (nhập tay)", "Trang A (Facebook, mô phỏng)". A channel that is no longer used is not in the list. */
export const channelText = (c: Channel | undefined): string => (c ? `${c.name} (${[PLATFORM_LABEL[c.platform] ?? 'kênh khác', ...(c.isSimulated ? ['mô phỏng'] : [])].join(', ')})` : 'Kênh đã ngừng dùng');

/** What a field for date and time says, which is the time in Vietnam, as the API takes it. */
export const vnInstant = (local: string): string | null => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local) ? `${local}:00+07:00` : null);

export interface LivestreamDraft {
  title: string;
  channelId: string;
  at: string;
}
/** What the form for a livestream sends, or null while something is missing. */
export function livestreamBody(d: LivestreamDraft): Record<string, unknown> | null {
  const title = d.title.trim();
  return title && d.channelId ? { socialAccountId: d.channelId, title, scheduledAt: vnInstant(d.at) } : null;
}
/** The livestream that an earlier press has made although its answer got lost: the same title in the same channel, made since that press. */
export const madeBefore = (list: readonly Livestream[], d: LivestreamDraft, since: number): Livestream | undefined =>
  // The clock of the browser may be some minutes off.
  list.find((l) => l.title === d.title.trim() && l.socialAccountId === d.channelId && Date.parse(l.createdAt) >= since - 10 * 60_000);

/** A live code as the API keeps it ("a12" is "A12"), or null when it is none. */
export const typedCode = (text: string): string | null => {
  const code = text.trim().toUpperCase();
  return /^[A-Z]{1,3}[0-9]{1,4}$/.test(code) ? code : null;
};

/** One comment while it is typed. */
export interface TypedLine {
  name: string;
  text: string;
}
export const MOST_LINES = 500;
export const NO_LINE: TypedLine = { name: '', text: '' };
const isEmpty = (l: TypedLine): boolean => !l.name.trim() && !l.text.trim();

/**
 * Pasted text as lines that can still be changed: the name stands before the first colon. A line without one has no name yet, and somebody
 * has to give it one. `rest`: what did not fit into one sending.
 */
export function linesOfPaste(pasted: string, room = MOST_LINES): { lines: TypedLine[]; rest: string } {
  const written = pasted.split(/\r\n|\r|\n/).filter((l) => l.trim());
  const lines = written.slice(0, room).map((l) => {
    const colon = l.search(/[:：]/);
    return colon < 0 ? { name: '', text: l.trim() } : { name: l.slice(0, colon).trim(), text: l.slice(colon + 1).trim() };
  });
  return { lines, rest: written.slice(room).join('\n') };
}
/** Pasted lines behind those that were typed, without the empty ones between them. */
export const withPasted = (typed: readonly TypedLine[], pasted: readonly TypedLine[]): TypedLine[] => [...typed.filter((l) => !isEmpty(l)), ...pasted];

export type LineProblem = 'NAME' | 'TEXT' | 'LONG_NAME' | 'LONG_TEXT';
export const LINE_PROBLEM_TEXT: Readonly<Record<LineProblem, string>> = {
  NAME: 'Thiếu tên khách.',
  TEXT: 'Thiếu bình luận.',
  LONG_NAME: 'Tên dài quá 200 chữ.',
  LONG_TEXT: 'Bình luận dài quá 2.000 chữ.',
};
export function lineProblem(l: TypedLine): LineProblem | null {
  if (isEmpty(l)) return null;
  if (!l.name.trim()) return 'NAME';
  if (!l.text.trim()) return 'TEXT';
  return l.name.trim().length > 200 ? 'LONG_NAME' : l.text.trim().length > 2000 ? 'LONG_TEXT' : null;
}
/** What goes out: every line that says something, in the order in which they stand, or null when there is none or one is not ready. */
export function commentsBody(lines: readonly TypedLine[]): { comments: { authorName: string; text: string }[] } | null {
  const said = lines.filter((l) => !isEmpty(l));
  if (said.length === 0 || said.length > MOST_LINES || said.some((l) => lineProblem(l))) return null;
  return { comments: said.map((l) => ({ authorName: l.name.trim(), text: l.text.trim() })) };
}
/** What came of them. Comments that waited before are counted with them. */
export const typedText = ({ ordered, review, noIntent }: Typed): string => `Đã ghi. Lên đơn: ${ordered}. Chờ người xử lý: ${review}. Không phải đặt hàng: ${noIntent}.`;
/** After these nobody knows whether the comments were stored. They stay as they are and go out once more with the same key, which stores nothing twice. */
export const mayBeStored = (code: string | undefined): boolean => code === undefined || ['NETWORK', 'INTERNAL_ERROR', 'IDEMPOTENCY_IN_PROGRESS'].includes(code);

/** A comment as the page shows it. Nothing else of it leaves the server. */
export interface ShownComment {
  name: string;
  text: string;
  at: string;
  state: string;
}
export const shownComment = (c: { authorName: string; rawText: string; orderKey: string; parseStatus: string }): ShownComment => ({ name: c.authorName, text: c.rawText, at: c.orderKey, state: c.parseStatus });
export const COMMENT_STATE_LABEL: Readonly<Record<string, string>> = {
  PENDING: 'Chưa đọc',
  ORDERED: 'Đã lên đơn',
  NEEDS_REVIEW: 'Chờ người xử lý',
  NO_INTENT: 'Không phải đặt hàng',
  DISMISSED: 'Đã đóng, không lên đơn',
};

/** How far LSC is with a livestream that has ended. A run shows up when it is done; the version follows a moment later. */
export const afterEndText = (runs: readonly { status: string }[]): string =>
  runs.some((r) => r.status === 'COMPLETED')
    ? 'Hệ thống đã chia hàng trong kho cho các đơn. Có đơn thì phiên bản để duyệt được tạo ngay sau đó.'
    : 'Hệ thống đang chia hàng trong kho cho các đơn, rồi tạo phiên bản để duyệt. Đợi ít giây rồi bấm "Tải lại". Chờ mãi không xong thì báo người hỗ trợ.';
