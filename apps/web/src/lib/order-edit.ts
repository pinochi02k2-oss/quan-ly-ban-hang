import type { TypedAddress } from './address-form';
import { typedVnd } from './change-form';
import type { OrderContent, OrderItem, OrderOptions, ShipTo } from './order-changes';
import { lacksText, lineText, reviewErrorText, typedQuantity, type SellableGoods } from './review-queue';

/**
 * Editing an order that no carrier has, and finding it (docs/phase-12/STEP_ORDER_EDIT_PLAN.md): the shapes of the API's answers, what the
 * forms send and the words of the screens. Pure: no amount is computed here, and every rule is the API's.
 */
interface Money {
  merchandiseTotal: string;
  netVerifiedPaid: string;
  outstandingMerchandise: string;
  finalCod: string;
  paymentStatus: string;
  blocksSubmission: boolean;
}
export interface OrderMoney extends Pick<OrderContent, 'shippingFee' | 'orderDiscount'> {
  financial: Money;
}
export interface EditedOrder extends OrderContent, OrderMoney {
  id: string;
  status: string;
  warnings: string[];
  createdAt: string;
  items: (OrderItem & { variantId: string })[];
  /** What the check of an export version says about the address. INVALID keeps the order from being approved. */
  addressCheck: { result: 'VALID' | 'NEEDS_REVIEW' | 'INVALID'; reasons: string[] };
}

/** An address that the buyer has now, with its text in one line. */
export interface StoredAddress extends Omit<ShipTo, 'addressId'> {
  id: string;
  version: number;
  isDefault: boolean;
  text: string;
}

/** An order in the lists for those who may see buyers. */
export interface ListedOrder {
  id: string;
  status: string;
  warnings: string[];
  createdAt: string;
  financial: Money;
  buyer: { name: string; platforms: string[] };
  livestream: { id: string; title: string } | null;
  lines: { productName: string; sku: string; liveCodes: string[]; quantity: number; status: string }[];
}
/** "A1, B8 · Áo (AO-M) × 2 · Chờ hàng" */
export const listedLineText = (l: ListedOrder['lines'][number]): string => [...(l.liveCodes.length > 0 ? [l.liveCodes.join(', ')] : []), lineText(l)].join(' · ');
export const PLATFORM_LABEL: Readonly<Record<string, string>> = { FACEBOOK_PAGE: 'Facebook', TIKTOK: 'TikTok', TIKTOK_SHOP: 'TikTok', MANUAL: 'nhập tay' };

/** What a search for goods finds, 50 at most. */
export interface FoundGoods {
  items: SellableGoods[];
  more: boolean;
}
export function foundGoodsText(found: FoundGoods | null): string {
  if (!found) return 'Không tìm được lúc này. Thử lại.';
  const { length } = found.items;
  if (length === 0) return 'Không thấy hàng nào đang bán.';
  return found.more ? `Có hơn ${length} loại hàng. Gõ thêm chữ để thu hẹp.` : `Thấy ${length} loại hàng.`;
}

export const editHref = (orderId: string): string => `/app/order-edit?id=${orderId}`;
export const WITHOUT_ADDRESS_HREF = '/app/orders?missing=ADDRESS';

const REASON: Readonly<Record<string, string>> = {
  PROVINCE_UNKNOWN: 'tỉnh, thành phố này không có trong danh mục hiện nay',
  WARD_UNKNOWN: 'phường, xã này không có trong danh mục hiện nay',
  WARD_NOT_IN_PROVINCE: 'phường, xã này không thuộc tỉnh, thành phố đã chọn',
  DATASET_UNAVAILABLE: 'hệ thống chưa có danh mục phường, xã để kiểm tra',
  LEGACY_DISTRICT_CODE: 'địa chỉ còn ghi quận, huyện cũ',
  ADDRESS_LINE_TOO_SHORT: 'số nhà, tên đường quá ngắn',
  CARRIER_MAPPING_MISSING: 'hãng vận chuyển chưa có mã của phường, xã này',
};
/** What the check says about the address that an order has, or null when it is fine. */
export function checkText({ shipTo, addressCheck: { result, reasons } }: Pick<EditedOrder, 'shipTo' | 'addressCheck'>): { blocks: boolean; text: string } | null {
  if (shipTo === null) return { blocks: true, text: 'Đơn chưa có địa chỉ nên chưa gửi được.' };
  if (result === 'VALID') return null;
  const why = `${reasons.map((r) => REASON[r] ?? r).join('; ')}.`;
  return result === 'INVALID' ? { blocks: true, text: `Không duyệt được đơn với địa chỉ này: ${why}` } : { blocks: false, text: `Đơn vẫn duyệt được, nhưng người duyệt sẽ thấy lưu ý: ${why}` };
}

/** What an order still lacks before it can be approved, or null. */
export function missingText(o: Pick<EditedOrder, 'warnings' | 'financial' | 'shipTo' | 'addressCheck'>): string | null {
  const lacks = lacksText({ refusal: null, warnings: o.warnings, blocksSubmission: o.financial.blocksSubmission });
  return [...(lacks ? [lacks] : []), ...(o.shipTo && checkText(o)?.blocks ? ['Địa chỉ không giao được'] : [])].join(' · ') || null;
}

type Versions = OrderOptions['versions'];
/** How an order that lacks nothing gets out. BY_ITSELF holds before a change and after it: the order may wait for its approval, or be approved. */
export const NEXT_TEXT: Readonly<Record<Versions['next'], string>> = {
  AT_THE_END: 'Khi phiên live kết thúc, hệ thống tự đưa đơn vào phiên bản để duyệt.',
  BY_ITSELF: 'Mỗi khi đơn thay đổi, hệ thống tự tạo phiên bản mới và báo cho người duyệt (chủ shop hoặc quản lý shop).',
  ON_REQUEST: 'Phiên bản trước đã gửi hãng, nên phải có người tạo phiên bản mới thì đơn này mới gửi được.',
  BEING_SENT: 'Đơn đã duyệt và đang chờ tới lượt trong đợt gửi hãng đang chạy.',
  NEVER: 'Đơn này không thuộc phiên live nào, nên hệ thống chưa gửi hãng được.',
};

/** What a change of the order would undo, to be said before the first one; null when it undoes nothing. */
export function undoesText({ next, approved }: Versions): { what: string; advice: string } | null {
  if (approved > 0) return { what: `Phiên live này có ${approved} đơn đã duyệt mà chưa gửi hãng.`, advice: 'Sửa đơn này thì tất cả phải duyệt lại. Nên gửi các đơn đó trước rồi hãy sửa.' };
  if (next === 'BEING_SENT') return { what: 'Đơn này đang chờ tới lượt trong đợt gửi hãng đang chạy.', advice: 'Sửa bây giờ thì đơn không đi trong đợt này nữa, và phải duyệt lại.' };
  return null;
}

/** What the form for an address sends. `corrects`: the stored one that is wrong, in the version that the page shows; none for another one. */
export const addressBody = (typed: TypedAddress, isDefault: boolean, corrects: StoredAddress | undefined): Record<string, unknown> => ({
  ...typed,
  isDefault,
  corrects: corrects ? { addressId: corrects.id, version: corrects.version } : null,
});

export const WHO_ENTERS_ADDRESSES = 'Chủ shop, quản trị shop, nhân viên xử lý đơn hoặc chăm sóc khách hàng xem và nhập được địa chỉ.';

/** The fields of the form for the delivery, as they are typed. */
export type Delivery = Record<'notes' | 'shippingFee' | 'orderDiscount', string>;
export const deliveryOf = (o: OrderContent): Delivery => ({ notes: o.notes ?? '', shippingFee: o.shippingFee, orderDiscount: o.orderDiscount });

type Asked = { body: Record<string, unknown> } | { problem: EditProblem };
export type EditProblem = 'NOTHING' | 'AMOUNT' | 'QUANTITY';
export const EDIT_PROBLEM_TEXT: Readonly<Record<EditProblem, string>> = {
  NOTHING: '',
  AMOUNT: 'Số tiền phải là số đồng tròn, ví dụ 30000.',
  QUANTITY: 'Số lượng phải là số nguyên từ 1.',
};
const asked = (body: Record<string, unknown>): Asked => (Object.keys(body).length === 0 ? { problem: 'NOTHING' } : { body });

/** Only what differs from the order: a change that says what the order says already would end approvals for nothing. */
export function deliveryPatch(o: OrderContent, typed: Delivery): Asked {
  const body: Record<string, unknown> = {};
  const notes = typed.notes.trim() || null;
  if (notes !== (o.notes?.trim() || null)) body.notes = notes;
  for (const field of ['shippingFee', 'orderDiscount'] as const) {
    const amount = typedVnd(typed[field]);
    if (amount === null) return { problem: 'AMOUNT' };
    if (amount !== o[field]) body[field] = amount;
  }
  return asked(body);
}

export function linePatch(line: Pick<OrderItem, 'quantity' | 'lineDiscount'>, typed: Record<'quantity' | 'lineDiscount', string>): Asked {
  const quantity = typedQuantity(typed.quantity);
  if (quantity === null) return { problem: 'QUANTITY' };
  const lineDiscount = typedVnd(typed.lineDiscount);
  if (lineDiscount === null) return { problem: 'AMOUNT' };
  return asked({ ...(quantity === line.quantity ? {} : { quantity }), ...(lineDiscount === line.lineDiscount ? {} : { lineDiscount }) });
}

/** The page has loaded the new state by itself when these are shown, except after a lost answer. Every write of the edit page names the version of the order, so a repeat of one that was done is refused. */
const EDIT_ERROR_TEXT: Readonly<Record<string, string>> = {
  VERSION_CONFLICT: 'Đơn đã thay đổi, do người khác hoặc do lần bấm trước của bạn. Trang đã hiện đơn mới nhất, ô nào vừa đổi thì hiện giá trị mới: xem lại rồi bấm lần nữa.',
  ADDRESS_CHANGED: 'Người khác vừa sửa hoặc cất địa chỉ này. Trang đã hiện địa chỉ mới nhất: xem lại, còn sai thì sửa lần nữa.',
  ORDER_LOCKED_AFTER_SUBMISSION: 'Đơn vừa được gửi hãng, đang gửi hoặc bị giữ, nên không sửa ở đây được nữa.',
  ITEM_REMOVED: 'Dòng hàng này đã được bỏ khỏi đơn.',
  VARIANT_NOT_SELLABLE: 'Hàng này vừa ngừng bán. Chọn hàng khác.',
  LINE_DISCOUNT_TOO_LARGE: 'Tiền giảm của dòng này lớn hơn tiền hàng của dòng.',
  FINANCIAL_INPUT_INVALID: 'Phí giao hoặc tiền giảm không hợp lệ, ví dụ giảm nhiều hơn tiền hàng.',
  NETWORK: 'Không nhận được phản hồi nên chưa rõ đã lưu chưa. Chữ bạn gõ vẫn còn. Có mạng lại thì bấm lần nữa: đơn không bị lưu hai lần.',
};
/** Of the search for orders by their buyer. */
export const searchErrorText = (code: string | undefined, status: number): string =>
  code === 'INVALID_PHONE' ? 'Số điện thoại phải đủ 10 số, ví dụ 0912345678. Hoặc gõ tên khách.' : code === 'NETWORK' ? 'Không nhận được phản hồi. Thử lại.' : editErrorText(code, status);

export const editErrorText = (code: string | undefined, status: number): string => EDIT_ERROR_TEXT[code ?? ''] ?? reviewErrorText(code, status);

/** After these the goods that somebody added may be in the order: an earlier press or somebody else has changed it, or the server gave up halfway. */
export const mayBeAdded = (code: string | undefined): boolean => code === undefined || code === 'VERSION_CONFLICT' || code === 'INTERNAL_ERROR';
/** Of the form that adds goods, which has forgotten the choice by then. */
export const addErrorText = (code: string | undefined, status: number): string =>
  mayBeAdded(code) ? 'Chưa thêm được, hoặc hàng này đã vào đơn từ lần bấm trước. Trang đã hiện đơn mới nhất: xem lại hàng trong đơn, chưa có thì chọn lại rồi thêm.' : editErrorText(code, status);
