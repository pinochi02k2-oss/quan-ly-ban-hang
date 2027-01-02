import { changeErrorText } from './order-changes';
import { isUuid } from './holds';
import type { ApiPath } from './session';

/**
 * The writes of the pages for goods, livestreams and the settings of the shop (docs/phase-13/STEP_13E1_PLAN.md): which route of the API each
 * one is, and the words for its refusals. The list is fixed: nothing else can be reached from the browser through it.
 */
interface Write {
  path: ApiPath;
  /** POST where it says nothing. */
  method?: 'PATCH';
  /** The header that the route wants: the key of the attempt, or the version that the person saw. */
  needs?: 'key' | 'version';
}
const WRITES = {
  'new-product': { path: '/api/v1/products' },
  'edit-product': { path: '/api/v1/products/{id}', method: 'PATCH', needs: 'version' },
  'new-variant': { path: '/api/v1/products/{id}/variants' },
  'edit-variant': { path: '/api/v1/variants/{id}', method: 'PATCH', needs: 'version' },
  'new-channel': { path: '/api/v1/social-accounts', needs: 'key' },
  'end-channel': { path: '/api/v1/social-accounts/{id}/disconnect' },
  'new-livestream': { path: '/api/v1/livestreams' },
  'add-code': { path: '/api/v1/livestreams/{id}/items' },
  'start-livestream': { path: '/api/v1/livestreams/{id}/start' },
  'end-livestream': { path: '/api/v1/livestreams/{id}/end' },
  'type-comments': { path: '/api/v1/livestreams/{id}/comments/import', needs: 'key' },
} as const satisfies Record<string, Write>;
export type GoodsLiveName = keyof typeof WRITES;
export const GOODS_LIVE_NAMES = Object.keys(WRITES) as GoodsLiveName[];

export interface ApiCall {
  path: ApiPath;
  method: 'POST' | 'PATCH';
  /** For the `{id}` of the path; '' where the path has none. */
  id: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The call of the API for what the browser sent, or null when it does not make one. The API checks the body field by field. */
export function goodsLiveCall(sent: unknown): (ApiCall & { name: GoodsLiveName }) | null {
  if (!isRecord(sent) || !isRecord(sent.body) || typeof sent.name !== 'string' || !Object.hasOwn(WRITES, sent.name)) return null;
  const name = sent.name as GoodsLiveName;
  const write: Write = WRITES[name];
  const id = write.path.includes('{id}') ? sent.id : '';
  if (typeof id !== 'string' || (id !== '' && !isUuid(id)) || (id === '' && write.path.includes('{id}'))) return null;
  const call = { name, path: write.path, method: write.method ?? 'POST', id, body: sent.body } as const;
  if (write.needs === 'version') return typeof sent.version === 'number' && Number.isSafeInteger(sent.version) && sent.version > 0 ? { ...call, headers: { 'If-Match': `"${sent.version}"` } } : null;
  if (write.needs !== 'key') return { ...call, headers: {} };
  if (typeof sent.key !== 'string' || !isUuid(sent.key)) return null;
  // The pages make channels for comments that are typed in, and no others. The id comes from the key of the attempt, so a repeat is refused and makes no second one.
  if (name === 'new-channel') return { ...call, body: { platform: 'MANUAL', externalId: `manual-${sent.key}`, displayName: sent.body.displayName }, headers: {} };
  return { ...call, headers: { 'Idempotency-Key': sent.key } };
}

/** What came of comments that were typed in. */
export interface Typed {
  ordered: number;
  review: number;
  noIntent: number;
}
export type GoodsLiveAnswer = { id?: string } & Partial<Typed>;

/** What the browser gets to know of the answer: an id, three numbers or a code. Never a text, which could be that of a buyer. */
export function answerFor(name: GoodsLiveName, status: number, body: unknown): GoodsLiveAnswer | { code?: string } {
  const b = isRecord(body) ? body : {};
  if (status >= 300) return typeof b.code === 'string' ? { code: b.code } : {};
  if (name === 'type-comments') return { ordered: Number(b.ordered), review: Number(b.review), noIntent: Number(b.noIntent) };
  return typeof b.id === 'string' ? { id: b.id } : {};
}

const LOST = 'Không nhận được phản hồi nên chưa rõ đã lưu chưa. Chữ bạn gõ vẫn còn.';
const ERROR_TEXT: Readonly<Record<string, string>> = {
  // goods
  VERSION_CONFLICT: 'Hàng này vừa thay đổi, do người khác hoặc do lần bấm trước của bạn. Trang đã hiện số mới nhất: xem lại rồi mới sửa tiếp.',
  INSUFFICIENT_STOCK: 'Kho không còn đủ để bớt chừng đó. Trang đã hiện số còn lại: xem rồi gõ lại.',
  STOCK_TOO_LARGE: 'Một loại hàng chỉ nhập được tới 1.000.000 cái. Gõ số nhỏ hơn.',
  SKU_ALREADY_EXISTS: 'SKU này đã có trong shop, có thể do lần bấm trước đã lưu. Tìm SKU đó trong danh sách hàng. Chưa thấy thì đặt SKU khác.',
  // channels
  SOCIAL_ACCOUNT_UNAVAILABLE: 'Kênh này đã được tạo từ lần bấm trước. Tải lại trang để xem.',
  PLAN_LIMIT_REACHED: 'Gói dịch vụ của shop không cho thêm kênh nữa. Ngừng dùng một kênh cũ, hoặc hỏi người quản lý gói dịch vụ.',
  ALREADY_DISCONNECTED: 'Kênh này đã ngừng dùng rồi. Tải lại trang để xem.',
  // livestreams
  SOCIAL_ACCOUNT_NOT_ACTIVE: 'Kênh này đã ngừng dùng. Chọn kênh khác.',
  LIVESTREAM_ENDED: 'Phiên live đã kết thúc nên không thêm được nữa. Tải lại trang để xem.',
  LIVESTREAM_NOT_STARTED: 'Phiên live chưa bắt đầu. Bấm Bắt đầu trước rồi mới nhập bình luận.',
  INVALID_LIVESTREAM_TRANSITION: 'Phiên live đã đổi trạng thái, do người khác hoặc do lần bấm trước. Trang đã hiện trạng thái mới nhất.',
  PRODUCT_NOT_SELLABLE: 'Hàng này đã ngừng bán. Chọn hàng khác, hoặc bán lại ở trang Hàng hoá.',
  LIST_LOST: 'Chưa xem được lần bấm trước đã tạo phiên chưa, nên chưa gửi lại. Có mạng lại thì bấm lần nữa.',
  LIVE_CODE_TAKEN: 'Mã này đã dùng trong phiên live, có thể do lần bấm trước đã lưu. Xem danh sách mã, chưa có thì đặt mã khác.',
  IDEMPOTENCY_CONFLICT: 'Lần gửi trước đã được ghi. Tải lại trang, xem danh sách bình luận rồi chỉ nhập phần còn thiếu.',
  IDEMPOTENCY_IN_PROGRESS: 'Lần gửi trước vẫn đang xử lý. Đợi ít giây rồi bấm lại.',
  PAYLOAD_TOO_LARGE: 'Gửi một lần nhiều chữ quá. Chia ra thành vài lần.',
  // every form
  UNAUTHENTICATED: 'Phiên đăng nhập đã hết. Mở một tab khác để đăng nhập lại, rồi quay về đây bấm lần nữa. Chữ bạn gõ vẫn còn.',
  VALIDATION_FAILED: 'Còn thiếu hoặc sai thông tin. Xem lại các ô rồi gửi lại.',
  NOT_FOUND: 'Không tìm thấy nữa. Tải lại trang.',
  NETWORK: `${LOST} Có mạng lại thì bấm lần nữa.`,
};
/** The words that the other pages have, too, and do not name an order. */
const SHARED = ['FORBIDDEN', 'RATE_LIMITED'];
export const goodsLiveErrorText = (code: string | undefined, status: number): string => {
  if (code && Object.hasOwn(ERROR_TEXT, code)) return ERROR_TEXT[code]!;
  if (status === 429 || SHARED.includes(code ?? '')) return changeErrorText(code ?? 'RATE_LIMITED', status);
  return 'Chưa làm được, hệ thống đang gặp lỗi. Tải lại trang để xem đã lưu chưa rồi mới thử lại.';
};
