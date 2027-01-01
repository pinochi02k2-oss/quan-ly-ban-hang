import { isEvidenceBody } from './evidence';
import { isUuid } from './holds';
import type { OrderOptions, Outcome, OrderContent, Part, ShipTo } from './order-changes';

/**
 * What the forms about a request send (step E4 of 11.E). Pure: the fields of a form in, the body for the API out. No amount is computed or
 * turned into a number here; every rule is the API's.
 */

/** An amount as people type it ("1.370.000", "20000 ₫") as the API takes it, or null when it is none ("30.5" is not 305). */
export function typedVnd(text: string): string | null {
  const amount = text.replace(/[\s₫đ]/g, '');
  if (!/^(\d+|\d{1,3}(\.\d{3})+)$/.test(amount)) return null;
  const digits = amount.replaceAll('.', '').replace(/^0+(?=\d)/, '');
  return digits.length <= 15 ? digits : null;
}

/** The fields of the form for a change, as they are typed. */
export interface ChangeDraft {
  /** Another address of the buyer; '' keeps the one of the order. */
  addressId: string;
  /** The form for a new address is open: what stands in it is not saved yet. */
  adding: boolean;
  notes: string;
  shippingFee: string;
  orderDiscount: string;
  lines: Record<string, { quantity: string; remove: boolean; lineDiscount: string }>;
  /** Parts that go back to what the parcel holds. */
  undo: Part[];
  noPickup: boolean;
  reason: string;
}

export const activeItems = (o: OrderContent) => o.items.filter((i) => i.status === 'ACTIVE');

/** The form as it opens: it says what the order says. */
export const draftOf = (o: OrderContent): ChangeDraft => ({
  addressId: '',
  adding: false,
  notes: o.notes ?? '',
  shippingFee: o.shippingFee,
  orderDiscount: o.orderDiscount,
  lines: Object.fromEntries(activeItems(o).map((i) => [i.id, { quantity: String(i.quantity), remove: false, lineDiscount: i.lineDiscount }])),
  undo: [],
  noPickup: false,
  reason: '',
});

/** What the form offers now. A refresh of the page can take away what was typed or chosen before. */
export interface ChangeOffer {
  /** Parts with fields. */
  fields: Part[];
  /** Parts that can go back to what the parcel holds. */
  undo: Part[];
  addressIds: string[];
}
/** `addressIds` is null for a reader who may not see the addresses of the buyer. */
export const offerOf = (parts: OrderOptions['change']['parts'], addressIds: string[] | null): ChangeOffer => ({
  fields: parts.filter((p) => p.obstacle === null && (p.part !== 'ADDRESS' || addressIds !== null)).map((p) => p.part),
  undo: parts.filter((p) => p.undoOf !== null).map((p) => p.part),
  addressIds: addressIds ?? [],
});

/** What of a draft the form shows: the parts that go back, and those whose fields are open. Nothing else is sent. */
export function shownParts(d: ChangeDraft, offer: ChangeOffer): { back: Part[]; open: Part[] } {
  const back = d.undo.filter((p) => offer.undo.includes(p));
  return { back, open: offer.fields.filter((p) => !back.includes(p)) };
}

interface LineChange {
  itemId: string;
  quantity?: number;
  remove?: true;
  lineDiscount?: string;
}
export interface ChangeBody {
  orderVersion: number;
  reason: string;
  address?: { addressId: string };
  notes?: string | null;
  shippingFee?: string;
  orderDiscount?: string;
  lines: LineChange[];
  undo: Part[];
  noPickupOnPortal?: true;
}

export type FormProblem = 'NEW_ADDRESS' | 'NOTHING' | 'AMOUNT' | 'QUANTITY' | 'REASON';

/**
 * What the form asks for: only what differs from the order, because the API refuses a part that stays as it is. A part that goes back to
 * what the parcel holds has no other change.
 */
export function changeBody(o: OrderContent, d: ChangeDraft, offer: ChangeOffer): { body: ChangeBody; parts: Part[] } | { problem: FormProblem } {
  const shown = shownParts(d, offer);
  const open = (part: Part) => shown.open.includes(part);
  const body: ChangeBody = { orderVersion: o.version, reason: d.reason.trim(), lines: [], undo: shown.back };
  const parts = new Set<Part>(shown.back);

  if (open('ADDRESS') && d.adding) return { problem: 'NEW_ADDRESS' };
  if (open('ADDRESS') && offer.addressIds.includes(d.addressId)) {
    body.address = { addressId: d.addressId };
    parts.add('ADDRESS');
  }
  const notes = d.notes.trim() || null;
  if (open('NOTES') && notes !== (o.notes?.trim() || null)) {
    body.notes = notes;
    parts.add('NOTES');
  }
  for (const field of ['shippingFee', 'orderDiscount'] as const) {
    if (!open('MONEY')) break;
    const amount = typedVnd(d[field]);
    if (amount === null) return { problem: 'AMOUNT' };
    if (amount === o[field]) continue;
    body[field] = amount;
    parts.add('MONEY');
  }
  for (const item of activeItems(o)) {
    const typed = d.lines[item.id];
    if (!typed) continue;
    if (open('GOODS') && typed.remove) {
      body.lines.push({ itemId: item.id, remove: true });
      parts.add('GOODS');
      continue;
    }
    const line: LineChange = { itemId: item.id };
    if (open('GOODS')) {
      if (!/^[1-9]\d{0,4}$/.test(typed.quantity.trim())) return { problem: 'QUANTITY' };
      const quantity = Number(typed.quantity);
      if (quantity !== item.quantity) line.quantity = quantity;
    }
    if (open('MONEY')) {
      const discount = typedVnd(typed.lineDiscount);
      if (discount === null) return { problem: 'AMOUNT' };
      if (discount !== item.lineDiscount) line.lineDiscount = discount;
    }
    if (line.quantity !== undefined) parts.add('GOODS');
    if (line.lineDiscount !== undefined) parts.add('MONEY');
    if (line.quantity !== undefined || line.lineDiscount !== undefined) body.lines.push(line);
  }
  if (d.noPickup && open('GOODS') && parts.has('GOODS')) body.noPickupOnPortal = true;

  if (parts.size === 0) return { problem: 'NOTHING' };
  return body.reason.length < 3 ? { problem: 'REASON' } : { body, parts: [...parts] };
}

export const FORM_PROBLEM_TEXT: Readonly<Record<FormProblem, string>> = {
  NEW_ADDRESS: 'Địa chỉ mới chưa lưu. Lưu lại, hoặc bấm "Thôi, không thêm".',
  NOTHING: 'Chưa có gì khác với đơn hiện nay.',
  AMOUNT: 'Số tiền phải là số đồng tròn, ví dụ 30000.',
  QUANTITY: 'Số lượng phải là số nguyên từ 1. Muốn bỏ cả dòng thì đánh dấu "Bỏ dòng này".',
  REASON: 'Cần lý do, ít nhất 3 ký tự.',
};

/** An address in one line; `street` has its ward and province by name. */
export const addressText = (a: Pick<ShipTo, 'recipientName' | 'phone'>, street: string): string => `${a.recipientName} · ${a.phone} · ${street}`;

export const sameAddress = (a: ShipTo | null, b: Omit<ShipTo, 'addressId'>): boolean =>
  a !== null && (['recipientName', 'phone', 'provinceCode', 'districtCode', 'wardCode', 'line'] as const).every((k) => a[k] === b[k]);

/** One line of the select "what came of it", with what it means for the API. */
export interface OutcomeChoice {
  key: string;
  label: string;
  body: { outcome: Outcome; reason?: string; parcelEnd?: string };
  /** The API takes it only with a file that shows it. */
  file?: true;
}

const REFUSED: OutcomeChoice = { key: 'REFUSED', label: 'Không được: hãng từ chối', body: { outcome: 'FAILED', reason: 'REFUSED' } };
const NOT_SUPPORTED: OutcomeChoice = { key: 'NOT_SUPPORTED', label: 'Không được: cổng của hãng không cho làm việc này', body: { outcome: 'FAILED', reason: 'NOT_SUPPORTED' } };
const UNKNOWN: OutcomeChoice = { key: 'UNKNOWN', label: 'Đã làm nhưng chưa rõ kết quả', body: { outcome: 'UNKNOWN' } };

/** What can come of one part of a change. Goods and money count as done only with the COD that the portal shows afterwards. */
export const CHANGE_CHOICES: readonly OutcomeChoice[] = [
  { key: 'DONE', label: 'Đã sửa xong trên cổng của hãng', body: { outcome: 'SUCCEEDED' } },
  UNKNOWN,
  REFUSED,
  NOT_SUPPORTED,
  { key: 'AFTER_PICKUP', label: 'Không được: hãng đã lấy hàng', body: { outcome: 'FAILED', reason: 'AFTER_PICKUP' } },
  { key: 'NOT_CARRIED_OUT', label: 'Chưa sửa, và sẽ không sửa nữa', body: { outcome: 'FAILED', reason: 'NOT_CARRIED_OUT' } },
];
export const needsCod = (part: Part, choice: OutcomeChoice): boolean => choice.key === 'DONE' && (part === 'GOODS' || part === 'MONEY');

const PARCEL_CANCELLED: OutcomeChoice = { key: 'CANCELLED', label: 'Vận đơn đã huỷ trên cổng của hãng', body: { outcome: 'SUCCEEDED', parcelEnd: 'CANCELLED' }, file: true };
const PARCEL_RETURNED: OutcomeChoice = { key: 'RETURNED', label: 'Kiện đã hoàn về shop', body: { outcome: 'SUCCEEDED', parcelEnd: 'RETURNED' }, file: true };
const GIVE_UP: OutcomeChoice = { key: 'NOT_CARRIED_OUT', label: 'Thôi không huỷ nữa, đơn giữ nguyên', body: { outcome: 'FAILED', reason: 'NOT_CARRIED_OUT' } };

/** What can come of an approved cancellation, by what it waits for. While a parcel is still at the carrier nobody can keep the money instead. */
export function cancellationChoices(waitsFor: string | null, tracked: boolean): OutcomeChoice[] {
  if (waitsFor === 'HOLD' || waitsFor === 'REFUND') return [{ key: 'MONEY_KEPT', label: 'Shop giữ lại tiền của khách, đơn không huỷ', body: { outcome: 'FAILED', reason: 'MONEY_KEPT' } }, GIVE_UP];
  if (waitsFor !== 'PORTAL' && waitsFor !== 'CARRIER') return [];
  return [
    PARCEL_CANCELLED,
    ...(tracked ? [] : [PARCEL_RETURNED]),
    UNKNOWN,
    REFUSED,
    NOT_SUPPORTED,
    { key: 'AFTER_PICKUP', label: 'Không được: hãng đã lấy hàng', body: { outcome: 'FAILED', reason: 'AFTER_PICKUP' }, file: true },
    GIVE_UP,
  ];
}

/** A write of these screens, of the one for the comments that wait or of the one that edits an order: where the forwarding route sends it. */
interface Write {
  path:
    | '/api/v1/orders/{id}'
    | '/api/v1/orders/{id}/address'
    | '/api/v1/orders/{id}/cancel'
    | '/api/v1/orders/{id}/change-requests'
    | '/api/v1/orders/{id}/cancellation-requests'
    | '/api/v1/order-change-requests/{id}/decision'
    | '/api/v1/order-change-requests/{id}/withdraw'
    | '/api/v1/order-change-requests/{id}/outcomes'
    | '/api/v1/order-change-requests/{id}/cancellation-outcomes'
    | '/api/v1/order-change-requests/{id}/finish'
    | '/api/v1/customers/{id}/addresses'
    | '/api/v1/review-queue/{id}/resolve'
    | '/api/v1/livestreams/{id}/next-version'
    | '/api/v1/orders/{id}/items'
    | '/api/v1/order-items/{id}'
    | '/api/v1/order-items/{id}/remove';
  /** POST where it says nothing. */
  method?: 'PATCH';
  /** The header that the route wants: the key of the attempt, or the version of the order that the person saw. */
  needs?: 'key' | 'version';
}
const WRITES = {
  'cancel-order': { path: '/api/v1/orders/{id}/cancel', needs: 'version' },
  'ask-change': { path: '/api/v1/orders/{id}/change-requests', needs: 'key' },
  'ask-cancellation': { path: '/api/v1/orders/{id}/cancellation-requests', needs: 'key' },
  decide: { path: '/api/v1/order-change-requests/{id}/decision', needs: 'key' },
  withdraw: { path: '/api/v1/order-change-requests/{id}/withdraw' },
  'change-outcome': { path: '/api/v1/order-change-requests/{id}/outcomes' },
  'cancellation-outcome': { path: '/api/v1/order-change-requests/{id}/cancellation-outcomes', needs: 'key' },
  finish: { path: '/api/v1/order-change-requests/{id}/finish' },
  'new-address': { path: '/api/v1/customers/{id}/addresses' },
  'resolve-review': { path: '/api/v1/review-queue/{id}/resolve', needs: 'key' },
  'next-version': { path: '/api/v1/livestreams/{id}/next-version' },
  'edit-order': { path: '/api/v1/orders/{id}', method: 'PATCH', needs: 'version' },
  'order-address': { path: '/api/v1/orders/{id}/address', needs: 'version' },
  'add-line': { path: '/api/v1/orders/{id}/items', needs: 'version' },
  'set-line': { path: '/api/v1/order-items/{id}', method: 'PATCH', needs: 'version' },
  'remove-line': { path: '/api/v1/order-items/{id}/remove', needs: 'version' },
} as const satisfies Record<string, Write>;
export type WriteName = keyof typeof WRITES;

/** What the browser sends to the forwarding route. */
export interface WriteRequest {
  id: string;
  body: Record<string, unknown>;
  key: string;
  version?: number;
}

/**
 * The call of the API for what the browser sent, or null when it does not make one. The address and the headers are checked here, because
 * they come from the browser; the API checks the body field by field.
 */
export function writeCall(name: string, sent: unknown): { path: Write['path']; method: 'POST' | 'PATCH'; id: string; body: Record<string, unknown>; headers: Record<string, string> } | null {
  const write: Write | undefined = Object.hasOwn(WRITES, name) ? WRITES[name as WriteName] : undefined;
  if (!write || !isRecord(sent) || !isRecord(sent.body) || typeof sent.id !== 'string' || !isUuid(sent.id)) return null;
  const { evidence } = sent.body;
  if (evidence !== undefined && evidence !== null && !isEvidenceBody(evidence)) return null;
  const call = { path: write.path, method: write.method ?? 'POST', id: sent.id, body: sent.body } as const;
  if (write.needs === 'key') return typeof sent.key === 'string' && isUuid(sent.key) ? { ...call, headers: { 'Idempotency-Key': sent.key } } : null;
  if (write.needs === 'version') return typeof sent.version === 'number' && Number.isSafeInteger(sent.version) && sent.version > 0 ? { ...call, headers: { 'If-Match': `"${sent.version}"` } } : null;
  return { ...call, headers: {} };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
