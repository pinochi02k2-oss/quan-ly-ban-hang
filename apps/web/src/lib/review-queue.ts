import { formatVnd } from './format';
import { LINE_STATUS_LABEL, warningTexts } from './holds';
import { changeErrorText } from './order-changes';

/**
 * The comments that wait for a person, and the orders that wait for a next version (docs/phase-12/STEP_REVIEW_SCREEN_PLAN.md): the shapes of
 * the API's answers and the words of the screens. Display only: the API says where goods would go and which goods are allowed, and decides.
 */
export type ReviewStatus = 'OPEN' | 'RESOLVED' | 'DISMISSED';
export interface ReviewOutcome {
  how: 'GOODS' | 'AI_PROPOSAL' | 'CLOSED' | 'EDITED' | 'ERASED';
  orderId: string | null;
  newOrder: boolean;
  note: string | null;
}
interface ReviewItem {
  id: string;
  kind: 'COMMENT_PARSE' | 'COMMENT_EDITED';
  status: ReviewStatus;
  reasons: string[];
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  outcome: ReviewOutcome | null;
  livestream: { id: string; title: string; status: string };
}
interface Comment {
  rawText: string;
  authorName: string;
  /** When the buyer wrote it. */
  orderKey: string;
  editSeq: number;
}
export interface ListedReview extends ReviewItem {
  comment: Comment;
  /** The buyer seems to want fewer goods, others or none. */
  cancels: boolean;
}
/** Whether the comment can be closed in the list. For any other somebody has to look at the order first. */
export const closesInList = ({ kind, cancels }: Pick<ListedReview, 'kind' | 'cancels'>): boolean => kind === 'COMMENT_PARSE' && !cancels;

interface OrderLine {
  id: string;
  variantId: string;
  sku: string;
  productName: string;
  quantity: number;
  status: string;
  ofThisComment: boolean;
}
export interface BuyerOrder {
  id: string;
  no: number;
  status: string;
  version: number;
  createdAt: string;
  /** Why it takes no more goods, or null. */
  refusal: string | null;
  warnings: string[];
  blocksSubmission: boolean;
  lines: OrderLine[];
}
/** Goods that can be sold now. */
export interface SellableGoods {
  variantId: string;
  /** The codes under which the livestream shows them; none for other goods of the shop. */
  liveCodes: string[];
  productName: string;
  sku: string;
  attributes: Record<string, string>;
  price: string;
  stock: number;
}
export interface GoodsChoice extends SellableGoods {
  allowed: boolean;
}
/** Where goods of this comment would go now. */
export interface WayNow {
  way: 'INTO' | 'FIRST' | 'NEW_ORDER' | 'BY_HAND';
  orderId: string | null;
  waitsForStock: boolean;
}
export interface ReviewDetail extends ReviewItem {
  comment: Comment & { edits: { previousText: string; editedAt: string }[]; erased: boolean };
  reading: { liveCodes: string[]; cancels: boolean; asks: boolean };
  suggestion: { by: 'RULES' | 'AI'; variantId: string | null; quantity: number | null } | null;
  now: WayNow | null;
  orders: BuyerOrder[];
  goods: GoodsChoice[];
}

/** Why a comment waits. */
export const REASON_LABEL: Readonly<Record<string, string>> = {
  UNKNOWN_CODE: 'Không thấy mã hàng nào của phiên live này',
  MULTIPLE_ITEMS: 'Nhắc tới nhiều mã hàng',
  VARIANT_AMBIGUOUS: 'Chưa rõ loại nào (màu, size)',
  VARIANT_NOT_FOUND: 'Không có loại hàng này (màu, size)',
  QUANTITY_UNUSUAL: 'Số lượng khác thường',
  CANCEL_REQUEST: 'Khách có vẻ muốn huỷ',
  NO_SELLABLE_VARIANT: 'Mã hàng này không còn gì để bán',
  AI_INVALID_OUTPUT: 'AI không đọc được',
  AI_LOW_CONFIDENCE: 'AI đọc được nhưng không chắc',
  AI_PROPOSAL_UNRESOLVED: 'Gợi ý của AI không khớp với hàng của phiên live',
  LIVESTREAM_NOT_LIVE: 'Gửi lúc phiên live không chạy',
  EDITED_AFTER_ORDER: 'Khách sửa bình luận sau khi đã lên đơn',
  VARIANT_NOT_SELLABLE: 'Hàng này đã ngừng bán',
  INSUFFICIENT_STOCK: 'Kho không đủ hàng',
  ORDER_NOT_DRAFT: 'Đơn của khách đã xác nhận hoặc đã huỷ',
  REVIEW_AFTER_SUBMISSION: 'Đơn của khách đã gửi hãng, đang gửi hoặc đang bị giữ',
};
export const reasonsText = (reasons: readonly string[]): string => reasons.map((r) => REASON_LABEL[r] ?? r).join(' · ');

export const outcomeText = ({ how, newOrder }: ReviewOutcome): string => {
  if (how === 'GOODS') return newOrder ? 'Đã mở thêm một đơn' : 'Đã cho hàng vào đơn';
  return { AI_PROPOSAL: 'Đã lên đơn theo gợi ý của AI', CLOSED: 'Đã đóng', EDITED: 'Khách đã sửa bình luận, hệ thống đọc lại từ đầu', ERASED: 'Nội dung đã được xoá' }[how];
};

/** Why an order of the buyer takes no goods from a comment. */
export const ORDER_REFUSAL_LABEL: Readonly<Record<string, string>> = {
  ORDER_NOT_DRAFT: 'Đơn đã huỷ',
  REVIEW_AFTER_SUBMISSION: 'Đơn đã gửi hãng, đang gửi hoặc đang bị giữ, nên không nhận thêm hàng. Muốn đổi hoặc huỷ đơn này thì mở trang của đơn.',
};

/** The lines that an order still has. */
export const linesOf = (o: Pick<BuyerOrder, 'lines'>): OrderLine[] => o.lines.filter((l) => l.status !== 'REMOVED');

/** "Áo (AO-M) × 2 · Chờ hàng · dòng của bình luận này" */
export const lineText = (l: Pick<OrderLine, 'productName' | 'sku' | 'quantity' | 'status'> & Partial<Pick<OrderLine, 'ofThisComment'>>): string =>
  [`${l.productName} (${l.sku}) × ${l.quantity}`, ...(l.status === 'ACTIVE' ? [] : [LINE_STATUS_LABEL[l.status] ?? l.status]), ...(l.ofThisComment ? ['dòng của bình luận này'] : [])].join(' · ');

/** What an order still lacks before it can be sent, or null for nothing. Of no interest for an order that takes no goods any more. */
export function lacksText({ refusal, warnings, blocksSubmission }: Pick<BuyerOrder, 'refusal' | 'warnings' | 'blocksSubmission'>): string | null {
  if (refusal !== null) return null;
  return [...warningTexts(warnings), ...(blocksSubmission ? ['Đang bị chặn gửi hãng vì thanh toán'] : [])].join(' · ') || null;
}

/** The order that got one of the goods of this comment, when the comment named several and the order can still be changed. */
const lacksGoods = ({ outcome, reading, orders }: Pick<ReviewDetail, 'outcome' | 'reading' | 'orders'>): BuyerOrder | undefined =>
  reading.liveCodes.length > 1 ? orders.find((o) => o.id === outcome?.orderId && o.refusal === null) : undefined;

/** What a person should notice before they decide about a comment, and after goods went into an order only what is left to do. */
export function warningsOf(r: Pick<ReviewDetail, 'kind' | 'status' | 'outcome' | 'reading' | 'orders'>): string[] {
  const { kind, reading } = r;
  const several = `Khách nhắc tới nhiều mã: ${reading.liveCodes.join(', ')}.`;
  if (r.status !== 'OPEN') return lacksGoods(r) ? [`${several} Xem lại đơn đã đủ các món chưa, còn thiếu thì thêm bằng tay.`] : [];
  return [
    ...(kind === 'COMMENT_EDITED' ? ['Khách sửa bình luận sau khi đã lên đơn. Hệ thống không tự sửa đơn theo.'] : []),
    ...(reading.cancels ? ['Khách có vẻ muốn bớt, đổi hoặc huỷ hàng. Đọc kỹ và xem lại đơn trước.'] : []),
    ...(reading.asks ? ['Khách có vẻ đang hỏi, chưa chắc là đặt hàng.'] : []),
    ...(reading.liveCodes.length > 1 ? [`${several} Một bình luận chỉ thành một dòng hàng. Các món còn lại thì thêm bằng tay vào đơn.`] : []),
  ];
}

/** The order whose lines are to be changed by hand now, so its form is open. */
export const orderToChange = (r: Pick<ReviewDetail, 'now' | 'outcome' | 'reading' | 'orders'>): string | null => (r.now?.way === 'BY_HAND' ? r.now.orderId : (lacksGoods(r)?.id ?? null));

const AGAIN = 'Đơn này đã xác nhận: thêm hoặc sửa hàng thì phiên bản đơn xuất có đơn này phải duyệt lại.';
/** What an order says about changing its goods, or null for nothing special. */
export const confirmedText = (status: string): string | null => (status === 'CONFIRMED' ? AGAIN : null);

/** What will happen to goods, and the button that does it. A comment that was changed may have its line in another order than the one that takes goods now. */
export function wayText({ way, orderId }: WayNow, orders: readonly Pick<BuyerOrder, 'id' | 'no' | 'status' | 'lines'>[]): { text: string; button: string } {
  const order = orders.find((o) => o.id === orderId);
  const had = orders.find((o) => o.status !== 'CANCELLED' && linesOf(o).some((l) => l.ofThisComment));
  switch (way) {
    case 'INTO':
      return { text: [`Hàng sẽ vào đơn thứ ${order?.no ?? 1} của khách.`, ...(order?.status === 'CONFIRMED' ? [AGAIN] : [])].join(' '), button: 'Cho hàng vào đơn' };
    case 'FIRST':
      return { text: 'Khách chưa có đơn nào trong phiên live này. Đơn đầu tiên sẽ được tạo.', button: 'Tạo đơn cho khách' };
    case 'NEW_ORDER': {
      const old = had ? [`Dòng hàng cũ của bình luận này nằm trong đơn thứ ${had.no}, nên ở đây chỉ nhập phần khách lấy thêm. Khách muốn bớt hoặc đổi thì mở trang của đơn đó.`] : [];
      return { text: ['Không đơn nào của khách nhận thêm hàng được nữa. Hàng sẽ vào một đơn mới, giao thành một kiện riêng. Đơn mới chưa có phí giao.', ...old].join(' '), button: 'Mở thêm một đơn' };
    }
    case 'BY_HAND': {
      const no = order?.no ?? 1;
      if (!had) return { text: `Sửa hàng trong đơn thứ ${no} theo ý khách, rồi đóng bình luận.`, button: '' };
      if (had.id === orderId) return { text: `Bình luận này đã có dòng hàng trong đơn thứ ${no}. Sửa đơn đó theo ý khách, rồi đóng bình luận.`, button: '' };
      return { text: `Dòng hàng cũ của bình luận này nằm trong đơn thứ ${had.no}, đơn đó không sửa ở đây được nữa. Khách muốn thêm thì thêm vào đơn thứ ${no}. Khách muốn bớt hoặc đổi thì mở trang của đơn thứ ${had.no}. Xong thì đóng bình luận.`, button: '' };
    }
  }
}

/** Instead of the form, when no goods can come out of the comment. Staff can add any others to an order that takes them by hand. */
export const noGoodsText = ({ way }: WayNow): string =>
  `Không có hàng nào để chọn cho bình luận này. Hàng khách nhắc tới có thể đã ngừng bán. ${way === 'INTO' ? 'Khách lấy hàng khác thì thêm bằng tay vào đơn ở trên, rồi đóng bình luận.' : 'Báo cho khách, rồi đóng bình luận.'}`;

/** "đen, M" */
export const kindText = (attributes: SellableGoods['attributes']): string => Object.values(attributes).filter(Boolean).join(', ');
/** "A1, B8 · Quần (đen, M) · 150.000 ₫ · còn 20"; goods without a live code begin with their SKU. */
export function goodsText(g: SellableGoods): string {
  const kind = kindText(g.attributes);
  return `${g.liveCodes.join(', ') || g.sku} · ${g.productName}${kind && ` (${kind})`} · ${formatVnd(g.price)} · ${g.stock > 0 ? `còn ${g.stock}` : 'hết hàng'}`;
}

/** The fields of the form for the goods, as they are typed. */
export interface GoodsDraft {
  variantId: string;
  quantity: string;
  reason: string;
}
export const goodsDraft = (s: ReviewDetail['suggestion']): GoodsDraft => ({ variantId: s?.variantId ?? '', quantity: s?.quantity ? String(s.quantity) : '', reason: '' });

export type GoodsProblem = 'GOODS' | 'QUANTITY' | 'REASON';
export const GOODS_PROBLEM_TEXT: Readonly<Record<GoodsProblem, string>> = {
  GOODS: 'Chọn hàng.',
  QUANTITY: 'Nhập số lượng, là số nguyên từ 1.',
  REASON: 'Cần lý do mở thêm đơn, ít nhất 3 ký tự.',
};

export const typedQuantity = (text: string): number | null => (/^[1-9]\d{0,3}$/.test(text.trim()) ? Number(text) : null);

/** What the form about a comment sends: the goods, which text of the comment the person has read, and the reason for one more order. */
export function goodsBody(r: Pick<ReviewDetail, 'now' | 'goods' | 'comment'>, d: GoodsDraft): { body: Record<string, unknown>; goods: GoodsChoice; quantity: number } | { problem: GoodsProblem } {
  const goods = r.goods.find((g) => g.variantId === d.variantId && g.allowed);
  if (!goods) return { problem: 'GOODS' };
  const quantity = typedQuantity(d.quantity);
  if (quantity === null) return { problem: 'QUANTITY' };
  const body = { action: 'CREATE_ITEM', variantId: goods.variantId, quantity, editSeq: r.comment.editSeq };
  if (r.now?.way !== 'NEW_ORDER') return { body, goods, quantity };
  const note = d.reason.trim();
  return note.length < 3 ? { problem: 'REASON' } : { body: { ...body, newOrder: true, note }, goods, quantity };
}

/** Closes a comment without goods. */
export const dismissBody = (editSeq: number, note = ''): Record<string, unknown> => ({ action: 'DISMISS', note: note.trim() || null, editSeq });

/** What happens when the stock is short of these goods, or null when there is enough. */
export function shortText(stock: number, quantity: number, waits: boolean): string | null {
  if (stock >= quantity) return null;
  return `${stock > 0 ? `Kho chỉ còn ${stock}` : 'Kho đã hết hàng này'}${waits ? '. Dòng này sẽ chờ hàng, và cả đơn chờ theo.' : ', không đủ cho số lượng này.'}`;
}

/** What the form for a line by hand sends, or null when it cannot. Only a draft gets its goods when the stock is back: a line that waits in a confirmed order would hold it up for good. */
export function lineByHand(status: string, goods: SellableGoods | undefined, typed: string): { body: { variantId: string; quantity: number } | null; short: string | null } {
  const quantity = typedQuantity(typed);
  if (!goods || quantity === null) return { body: null, short: null };
  const waits = status === 'DRAFT';
  const short = shortText(goods.stock, quantity, waits);
  return { body: short === null || waits ? { variantId: goods.variantId, quantity } : null, short };
}

/** What was typed into a box, and what the order said there at that moment. */
export interface TypedOver {
  over: string;
  text: string;
}
/** Without the boxes where the order says something else by now: a value that was saved, or that somebody else has changed, takes the place of the typed one for good. */
export function stillTyped<K extends string>(typed: Partial<Record<K, TypedOver>>, now: Readonly<Record<K, string>>): Partial<Record<K, TypedOver>> {
  const all = Object.entries(typed) as [K, TypedOver][];
  const still = all.filter(([key, { over }]) => over === now[key]);
  return still.length === all.length ? typed : (Object.fromEntries(still) as Partial<Record<K, TypedOver>>);
}

export interface WaitingLivestream {
  livestream: { id: string; title: string; endedAt: string };
  inTheMaking: boolean;
  ready: { count: number; orderIds: string[] };
  unfinished: { count: number; orders: { id: string; missing: string[] }[] };
}
export const MISSING_LABEL: Readonly<Record<string, string>> = { ADDRESS: 'thiếu địa chỉ', GOODS: 'chưa có món nào', STOCK: 'chờ hàng', MONEY: 'cần xem lại thanh toán' };

/** What somebody can do about the orders that wait. */
export function nextStep(w: WaitingLivestream, mayMake: boolean): 'MAKING' | 'PRESS' | 'ASK' | null {
  if (w.inTheMaking) return 'MAKING';
  if (w.ready.count === 0) return null;
  return mayMake ? 'PRESS' : 'ASK';
}

const RELOAD = 'Tải lại trang để xem.';
/** Refusals that say something else here than on the pages about a sent order, or that only these pages meet. */
export const REVIEW_ERROR_TEXT: Readonly<Record<string, string>> = {
  REVIEW_ALREADY_CLOSED: `Bình luận này đã được xử lý rồi. ${RELOAD}`,
  COMMENT_CHANGED: 'Khách vừa sửa bình luận này. Tải lại trang, đọc lại rồi hãy quyết định.',
  REVIEW_NOT_ORDERABLE: 'Bình luận này đã có dòng hàng trong đơn. Sửa đơn bằng tay rồi đóng bình luận.',
  REVIEW_VARIANT_NOT_ALLOWED: 'Không chọn được hàng này cho bình luận này. Tải lại trang rồi chọn lại.',
  VARIANT_NOT_SELLABLE: 'Hàng này vừa ngừng bán. Tải lại trang rồi chọn hàng khác.',
  INSUFFICIENT_STOCK: 'Kho không đủ hàng cho số lượng này.',
  ORDER_NOT_DRAFT: 'Các đơn của khách trong phiên live này đều đã huỷ. Tải lại trang để mở đơn mới.',
  REVIEW_AFTER_SUBMISSION: 'Đơn của khách vừa được gửi hoặc bị giữ, không nhận thêm hàng được nữa. Tải lại trang để mở thêm một đơn.',
  ORDER_TAKES_GOODS: 'Khách đang có đơn nhận thêm hàng được, nên không cần đơn mới. Tải lại trang.',
  CONTACT_DATA_IN_NOTE: 'Lý do không được có số điện thoại hay e-mail. Viết lại rồi gửi lại.',
  ITEM_REMOVED: `Dòng hàng này đã được bỏ khỏi đơn. ${RELOAD}`,
  LINE_DISCOUNT_TOO_LARGE: 'Dòng này đang được giảm nhiều hơn tiền hàng còn lại, nên không bớt được.',
  NO_ORDERS_WAITING: `Không còn đơn nào chờ phiên bản mới. ${RELOAD}`,
  VERSION_IN_THE_MAKING: 'Phiên bản mới đang được tạo. Đợi ít giây rồi tải lại trang.',
  LIVESTREAM_NOT_ENDED: 'Phiên live chưa kết thúc.',
};
export const reviewErrorText = (code: string | undefined, status: number): string => REVIEW_ERROR_TEXT[code ?? ''] ?? changeErrorText(code, status);
