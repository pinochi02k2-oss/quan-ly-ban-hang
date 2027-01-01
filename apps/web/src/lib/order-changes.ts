import { CONTACT_DATA_ERROR_TEXT } from './contact-data';
import { SHIPMENT_STATUS_LABEL } from './format';

/**
 * Requests to change or to cancel an order that a carrier has (ADR-016 §3.3 and §3.10, step E4 of 11.E): the shapes of the API's answers and
 * the words of the screens. Display only: the API says what is possible and who may do it, and the code of its refusal is what a form shows.
 */
export type RequestKind = 'CHANGE' | 'CANCEL_AFTER_SUBMISSION';
export const PARTS = ['ADDRESS', 'NOTES', 'GOODS', 'MONEY'] as const;
export type Part = (typeof PARTS)[number];
export type Outcome = 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';

export interface PortalPart {
  part: Part;
  outcome: Outcome | null;
  reason: string | null;
  codOnPortal: string | null;
  recordedAt: string | null;
  toDo: boolean;
}

export interface RequestSummary {
  id: string;
  orderId: string;
  kind: RequestKind;
  status: string;
  parts: Part[];
  undoParts: Part[];
  /** As it was when somebody asked. LSC hears nothing from the carrier about a parcel that is not `tracked`. */
  parcel: { carrierCode: string; waybill: string | null; codSent: string; state: string; tracked: boolean };
  requestedBy: string;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  codAfter: string | null;
  portal: PortalPart[];
  waitsFor: string | null;
}

export interface ShipTo {
  addressId: string;
  recipientName: string;
  phone: string;
  provinceCode: string;
  districtCode: string | null;
  wardCode: string;
  line: string;
}

export interface OrderItem {
  id: string;
  sku: string;
  productName: string;
  quantity: number;
  unitPrice: string;
  lineDiscount: string;
  status: string;
}
/** What an order says, as far as a request can change it. */
export interface OrderContent {
  version: number;
  customerId: string;
  shipTo: ShipTo | null;
  notes: string | null;
  shippingFee: string;
  orderDiscount: string;
  items: OrderItem[];
}

interface Good {
  itemId: string;
  sku: string;
  name: string;
  unitPrice: string;
}
interface Step {
  from: string;
  to: string;
}

export interface RequestDetail extends RequestSummary {
  reason: string;
  noPickupStated: boolean;
  decisionNote: string | null;
  withdrawnBy: string | null;
  withdrawnAt: string | null;
  withdrawReason: string | null;
  exact: boolean | null;
  before: {
    address: ShipTo | null;
    notes: string | null;
    goods: (Good & { quantity: number })[];
    money: { shippingFee: string; orderDiscount: string; lineDiscounts: { itemId: string; lineDiscount: string }[] };
    unknown: Part[];
  } | null;
  change: {
    address?: ShipTo;
    notes?: string | null;
    goods?: (Good & { from: number; to: number })[];
    money?: { shippingFee?: Step; orderDiscount?: Step; lineDiscounts: (Step & { itemId: string })[] };
  } | null;
  cod: { now: string; after: string | null };
  erased: boolean;
  events: { id: string; part: Part | null; outcome: Outcome; reason: string | null; codOnPortal: string | null; parcelEnd: string | null; hasEvidence: boolean; note: string | null; recordedBy: string | null; recordedAt: string }[];
}

/** The refusal that somebody would get now. */
export interface Obstacle {
  code: string;
  details: Record<string, unknown>;
}

/** What staff can do with one order now, and why not. */
export interface OrderOptions {
  locked: boolean;
  onHold: boolean;
  parcel: { state: string; carrierCode: string | null; waybill: string | null; codSent: string | null; tracked: boolean } | null;
  openRequestId: string | null;
  /**
   * How a change of the order gets into an export version: at the end of the livestream, by itself, when somebody asks for one, or never,
   * because the order has no livestream. BEING_SENT: it is approved and waits for its turn in a sending that runs. `approved`: how many
   * orders of the livestream are approved and wait for their sending; any change ends that.
   */
  versions: { next: 'AT_THE_END' | 'BY_ITSELF' | 'ON_REQUEST' | 'BEING_SENT' | 'NEVER'; approved: number };
  change: { obstacle: Obstacle | null; parts: { part: Part; obstacle: Obstacle | null; undoOf: string | null }[] };
  cancel: { direct: boolean; obstacle: Obstacle | null };
}

export const KIND_LABEL: Readonly<Record<RequestKind, string>> = { CHANGE: 'Đổi đơn', CANCEL_AFTER_SUBMISSION: 'Huỷ đơn' };

const STATUS_LABEL: Readonly<Record<string, string>> = {
  REQUESTED: 'Chờ duyệt',
  APPROVED: 'Đã duyệt, đang làm',
  REJECTED: 'Không được duyệt',
  WITHDRAWN: 'Đã rút lại',
  FAILED: 'Không huỷ được',
};
/** An applied change has changed the order; an applied cancellation has ended it. */
export const statusLabel = (kind: RequestKind, status: string): string => (status === 'APPLIED' ? (kind === 'CHANGE' ? 'Đã đổi trong đơn' : 'Đơn đã huỷ') : (STATUS_LABEL[status] ?? status));

export const PART_LABEL: Readonly<Record<Part, string>> = { ADDRESS: 'Địa chỉ giao', NOTES: 'Ghi chú', GOODS: 'Hàng trong đơn', MONEY: 'Phí giao và giảm giá' };

/** What a list says about the next step of a request. */
export const WAITS_FOR_LABEL: Readonly<Record<string, string>> = {
  DECISION: 'Chờ một người khác duyệt',
  PORTAL: 'Cần làm trên cổng của hãng',
  CARRIER: 'Chờ hãng',
  HOLD: 'Chờ giải quyết hold của đơn',
  REFUND: 'Chờ hoàn tiền cho khách',
};

export const PARCEL_STATE_LABEL: Readonly<Record<string, string>> = {
  ...SHIPMENT_STATUS_LABEL,
  CANCELLED: 'Vận đơn đã huỷ',
  NO_SHIPMENT: 'Hãng đã nhận đơn, kiện chưa hiện trong hệ thống',
  SENDING_FAILED: 'Lần gửi cuối bị lỗi, hãng không có kiện nào',
  UNKNOWN: 'Chưa rõ hãng có đơn này hay không',
};

/** After a sending that failed for certain the order is locked, because it can be sent again, but no carrier has a parcel of it. */
const nothingSent = (parcelState: string | undefined): boolean => parcelState === 'SENDING_FAILED';
const ASK = 'Muốn đổi hoặc huỷ thì tạo yêu cầu, và một người khác phải duyệt.';

export const lockText = ({ locked, parcel, cancel }: OrderOptions): string => {
  if (!locked) return 'Không có hãng nào giữ đơn này.';
  if (cancel.direct) return 'Hãng đã báo kiện của đơn này đã hoàn hoặc đã huỷ.';
  return nothingSent(parcel?.state) ? `Hãng không có kiện nào, nhưng đơn còn có thể được gửi lại. ${ASK}` : `Hãng đang giữ đơn này. ${ASK}`;
};

export const codSentLabel = (parcelState: string): string => (nothingSent(parcelState) ? 'COD của lần gửi đó' : 'COD đã gửi hãng');

/** The column with what a request would change. */
export const heldLabel = (parcelState: string): string => (nothingSent(parcelState) ? 'Đơn lúc tạo yêu cầu' : 'Hãng đang giữ');

/** What a person should know before they ask for a cancellation or cancel, and before they decide about a request. */
export function whatHappens(step: 'CANCEL_NOW' | 'ASK_CANCELLATION' | 'DECIDE_CANCELLATION' | 'DECIDE_CHANGE', parcelState: string | undefined): string {
  if (step === 'CANCEL_NOW') return 'Đơn sẽ huỷ ngay, và hàng của đơn trở về kho.';
  if (step === 'DECIDE_CHANGE')
    return nothingSent(parcelState)
      ? 'Duyệt xong thì đơn trong hệ thống đổi ngay. Hãng không có kiện nào, nên không phải sửa gì trên cổng của hãng. Muốn gửi đơn này thì phải duyệt một phiên bản mới.'
      : 'Duyệt xong thì đơn trong hệ thống đổi ngay. Hãng chưa biết gì: phải có người sửa trên cổng của hãng.';
  // The parcel has come back or was cancelled already, or there never was one.
  const nothingToCancel = nothingSent(parcelState) || parcelState === 'CANCELLED' || parcelState === 'RETURNED';
  const wait = step === 'ASK_CANCELLATION' ? 'Chưa có gì thay đổi cho tới khi một người khác duyệt. ' : '';
  if (nothingToCancel) return `${wait}Trên cổng của hãng không có gì phải huỷ. Duyệt xong thì đơn huỷ ngay, hoặc huỷ khi shop đã hoàn hết tiền cho khách.`;
  return step === 'ASK_CANCELLATION'
    ? `${wait}Duyệt rồi thì phải có người huỷ vận đơn trên cổng của hãng. Trong lúc đó không hoàn tiền được.`
    : 'Duyệt xong thì có người huỷ vận đơn trên cổng của hãng. Đơn chỉ huỷ khi hãng không còn giữ kiện nào và shop không còn giữ tiền của khách.';
}

export const OUTCOME_LABEL: Readonly<Record<Outcome, string>> = { SUCCEEDED: 'Đã xong ở hãng', FAILED: 'Không làm được', UNKNOWN: 'Chưa rõ kết quả' };

export const FAILURE_LABEL: Readonly<Record<string, string>> = {
  REFUSED: 'Hãng từ chối',
  NOT_SUPPORTED: 'Cổng của hãng không cho làm việc này',
  NOT_CARRIED_OUT: 'Chưa ai làm, và sẽ không làm nữa',
  AFTER_PICKUP: 'Hãng đã lấy hàng',
  MONEY_KEPT: 'Shop giữ lại tiền của khách',
};

const ENDED = 'Yêu cầu này đã được xử lý hoặc rút lại. Tải lại trang để xem.';

/** Every refusal of the API that these screens can meet. */
export const CHANGE_ERROR_TEXT: Readonly<Record<string, string>> = {
  ...CONTACT_DATA_ERROR_TEXT,
  // the order and its parcel
  ORDER_CANCELLED: 'Đơn này đã huỷ.',
  VERSION_CONFLICT: 'Đơn vừa được thay đổi. Tải lại trang, xem lại rồi làm lại.',
  CUSTOMER_ERASED: 'Thông tin của khách này đã được xoá theo yêu cầu, nên không đổi đơn được nữa.',
  ORDER_NOT_LOCKED: 'Không có hãng nào giữ đơn này, nên không cần tạo yêu cầu.',
  ORDER_LOCKED_AFTER_SUBMISSION: 'Hãng đang có, hoặc có thể đang có, đơn này. Tải lại trang rồi tạo yêu cầu để một người khác duyệt.',
  ORDER_HOLD_OPEN: 'Đơn đang bị giữ vì có người báo một vận đơn thứ hai. Phải giải quyết hold trước.',
  CARRIER_OUTCOME_UNKNOWN: 'Chưa rõ hãng đã nhận đơn này hay chưa. Chờ có kết quả rồi làm lại.',
  CHANGE_REQUEST_OPEN: 'Đơn này đang có một yêu cầu chưa xong. Phải xong yêu cầu đó trước.',
  SHIPMENT_NOT_READY: 'Kiện hàng chưa hiện trong hệ thống. Đợi ít giây rồi thử lại.',
  CANCEL_NOT_POSSIBLE_AFTER_PICKUP: 'Hãng đã lấy hàng nên không huỷ được nữa.',
  ORDER_HAS_PAYMENTS: 'Shop đang giữ tiền của khách. Hoàn tiền và xác minh khoản hoàn xong mới huỷ được đơn.',
  // what a change may contain
  ADDRESS_NOT_USABLE: 'Địa chỉ này không dùng được nữa. Chọn hoặc nhập địa chỉ khác.',
  CHANGE_NOT_POSSIBLE: 'Kiện hàng đã đi quá xa, không đổi được nữa.',
  CHANGE_OUTCOME_MISSING: 'Đã đổi một lần mà chưa ai ghi hãng có làm theo hay không. Ghi kết quả của lần đó trước.',
  PICKUP_STATEMENT_NEEDED: 'Hệ thống không theo dõi được kiện này. Muốn bớt hàng thì xem trên cổng của hãng và xác nhận hãng chưa lấy hàng.',
  ITEM_NOT_ACTIVE: 'Có một dòng hàng không còn trong đơn. Tải lại trang.',
  UNKNOWN_ITEM: 'Có một dòng hàng không thuộc đơn này. Tải lại trang.',
  CHANGE_CANNOT_ADD_GOODS: 'Không thêm hàng vào đơn đã gửi được. Hàng thêm phải là một đơn mới.',
  CHANGE_REMOVES_LAST_PRODUCT: 'Đơn phải còn ít nhất một sản phẩm. Muốn bỏ hết thì huỷ đơn.',
  LINE_DISCOUNT_TOO_LARGE: 'Tiền giảm của một dòng lớn hơn tiền hàng của dòng đó. Nếu đang trả lại phần tiền như cũ, hãy trả lại cả phần hàng.',
  FINANCIAL_INPUT_INVALID: 'Phí giao hoặc tiền giảm không hợp lệ, ví dụ giảm nhiều hơn tiền hàng. Nếu đang trả lại phần tiền như cũ, hãy trả lại cả phần hàng.',
  CHANGE_WITHOUT_EFFECT: 'Có phần giống hệt đơn hiện nay, không có gì để đổi.',
  UNDO_NOT_NEEDED: 'Đơn và kiện hàng đã giống nhau, không cần trả lại như cũ.',
  PART_CHANGED_AND_UNDONE: 'Không thể vừa đổi vừa trả lại như cũ cùng một phần.',
  INSUFFICIENT_STOCK: 'Kho không còn đủ hàng để trả lại như cũ.',
  // the decision
  CHANGE_REQUEST_NOT_OPEN: ENDED,
  CHANGE_REQUEST_OUTDATED: 'Kiện hàng đã khác so với lúc tạo yêu cầu. Từ chối yêu cầu này rồi tạo yêu cầu mới.',
  NOTE_REQUIRED: 'Từ chối thì phải ghi lý do.',
  APPROVER_ROLE_MISSING: 'Bạn chưa có vai trò "Duyệt thay đổi đơn đã gửi". Chủ shop cấp vai trò này ở trang Thành viên & vai trò.',
  APPROVER_NOT_ELIGIBLE: 'Chỉ chủ shop hoặc quản lý shop mới duyệt được.',
  SEPARATION_OF_DUTIES: 'Bạn là người tạo yêu cầu này, nên một người khác phải duyệt.',
  OPERATOR_NOT_ALLOWED: 'Nhân viên Trung tâm vận hành không duyệt được yêu cầu của shop.',
  // what came of it at the carrier
  CHANGE_NOT_APPLIED: ENDED,
  CANCELLATION_NOT_APPROVED: ENDED,
  NOT_A_CHANGE: ENDED,
  NOT_A_CANCELLATION: ENDED,
  PART_NOT_CHANGED: 'Yêu cầu này không đổi phần đó.',
  CHANGED_AGAIN: 'Phần này đã được đổi lại bằng một yêu cầu sau. Ghi kết quả ở yêu cầu đó.',
  NOTHING_ON_PORTAL: 'Trên cổng của hãng không còn gì phải làm cho yêu cầu này. Tải lại trang.',
  COD_ON_PORTAL_MISSING: 'Phải ghi số COD mà cổng của hãng đang hiện.',
  COD_ON_PORTAL_DIFFERS: 'Số COD trên cổng khác với số COD của đơn. Sửa lại trên cổng của hãng rồi ghi lại.',
  PARCEL_IS_TRACKED: 'Hệ thống theo dõi được kiện này, nên chờ hãng báo là đã hoàn.',
  PARCEL_NOT_ENDED: 'Kiện hàng chưa huỷ xong ở hãng, nên chưa ghi được là shop giữ lại tiền.',
  NO_MONEY_HELD: 'Shop không giữ tiền nào của đơn này.',
  EVIDENCE_TYPE: 'Tệp phải là ảnh PNG, JPEG hoặc tệp PDF.',
  EVIDENCE_EMPTY: 'Tệp này rỗng.',
  EVIDENCE_SIZE: 'Tệp rỗng hoặc lớn hơn 2 MB.',
  EVIDENCE_TYPE_MISMATCH: 'Nội dung tệp không đúng loại. Dùng ảnh PNG, JPEG hoặc tệp PDF.',
  // a new address of the buyer
  INVALID_PHONE: 'Số điện thoại không đúng, ví dụ đúng: 0912345678.',
  // every form
  UNAUTHENTICATED: 'Phiên đăng nhập đã hết. Đăng nhập lại rồi làm lại.',
  FORBIDDEN: 'Bạn không có quyền làm việc này.',
  NOT_FOUND: 'Không tìm thấy. Tải lại trang.',
  VALIDATION_FAILED: 'Còn thiếu hoặc sai thông tin. Xem lại các ô rồi gửi lại.',
  IDEMPOTENCY_CONFLICT: 'Lần gửi trước có thể đã được ghi. Tải lại trang để xem.',
  IDEMPOTENCY_IN_PROGRESS: 'Lần gửi trước vẫn đang xử lý. Đợi ít giây rồi tải lại trang.',
  NETWORK: 'Không nhận được phản hồi. Tải lại trang để xem đã ghi chưa, rồi mới thử lại.',
  RATE_LIMITED: 'Thử quá nhiều lần. Đợi ít phút rồi thử lại.',
};

export const changeErrorText = (code: string | undefined, status: number): string =>
  CHANGE_ERROR_TEXT[code ?? ''] ?? (status === 429 ? CHANGE_ERROR_TEXT.RATE_LIMITED! : `Không thực hiện được (${code ?? status}).`);

/** `names` is empty for a reader who may not see the members of the shop; an operator of the Central is not among them. */
export const who = (userId: string | null, me: string, names: ReadonlyMap<string | null, string>): string => (userId === me ? 'bạn' : (names.get(userId) ?? 'người khác'));

/** The link that downloads the file behind an outcome; the API checks the permission and writes down every read. */
export const changeEvidenceHref = (requestId: string, outcomeId: string): string => `/bff/change-evidence?${new URLSearchParams({ request: requestId, outcome: outcomeId }).toString()}`;
