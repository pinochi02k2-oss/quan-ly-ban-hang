import { Money } from '../../../shared/domain/money';
import type { FrozenMoney, FrozenRow } from './snapshot';

/**
 * File A (shop summary) and File B (carrier import) as pure layouts over frozen version items
 * (EXCEL_EXPORT_SPECIFICATION §3–§4). Nothing here computes an order's money: every amount is a frozen
 * calculator value; Statistics only adds frozen values up with `Money`.
 * The cell types mirror the ExcelWriter port without importing it (domain stays free of application code).
 */
export type LayoutCell =
  | { kind: 'text'; value: string }
  | { kind: 'multiline'; value: string }
  | { kind: 'money'; value: Money }
  | { kind: 'integer'; value: number }
  | { kind: 'empty' };

export interface LayoutSheet {
  name: string;
  headerBlock?: string[];
  columns: { title: string; width: number }[];
  rows: LayoutCell[][];
  freezeHeader?: boolean;
  autoFilter?: boolean;
  protect?: boolean;
}

export interface ExportItem extends FrozenMoney {
  orderId: string;
  position: number;
  orderRef: string;
  addressResult: 'VALID' | 'NEEDS_REVIEW' | 'INVALID';
  exceptionCodes: string[];
  row: FrozenRow;
}

export interface ExportContext {
  shopName: string;
  livestreamTitle: string;
  livestreamStartedAt: Date | null;
  batchId: string;
  versionNo: number;
  versionStatus: string;
  generatedAt: Date;
  calcVersion: string;
  contentHash: string;
  isSimulated: boolean;
}

/** One carrier template (carrier_templates.definition, validated at the repository boundary). */
export type CarrierField =
  | 'orderRef'
  | 'customerName'
  | 'phone'
  | 'addressLine'
  | 'wardName'
  | 'provinceName'
  | 'productsText'
  | 'totalQuantity'
  | 'finalCod'
  | 'merchandiseTotal'
  | 'deliveryNotes';

export interface CarrierTemplate {
  templateId: string;
  version: number;
  carrierCode: string;
  readiness: 'NOT_VERIFIED' | 'VERIFIED';
  sheetName: string;
  codMax: string;
  columns: { header: string; field: CarrierField; required: boolean; maxLength?: number }[];
}

export interface Excluded {
  orderRef: string;
  carrierCode: string;
  reasons: string[];
}

export const PAYMENT_STATUS_LABEL: Readonly<Record<string, string>> = {
  UNPAID: 'Chưa thanh toán',
  DEPOSIT_PENDING: 'Chờ cọc',
  PARTIALLY_PAID: 'Thanh toán một phần',
  DEPOSIT_PAID: 'Đã cọc',
  FULLY_PAID: 'Đã thanh toán đủ',
  PAYMENT_FAILED: 'Thanh toán thất bại',
  PAYMENT_REVIEW_REQUIRED: 'Cần xem xét thanh toán',
  REFUND_PENDING: 'Chờ hoàn tiền',
  PARTIALLY_REFUNDED: 'Đã hoàn một phần',
  REFUNDED: 'Đã hoàn tiền',
};
const ADDRESS_LABEL = { VALID: 'Hợp lệ', NEEDS_REVIEW: 'Cần kiểm tra', INVALID: 'Không hợp lệ' } as const;

/** EXCEL §3 sheet partition (X-1: All Orders holds every item once; the others are filtered views). */
export const SHEETS = {
  all: 'Tất cả đơn',
  fullyPaid: 'Đã thanh toán đủ',
  deposit: 'Đơn đặt cọc',
  unpaid: 'Chưa thanh toán',
  address: 'Lỗi địa chỉ',
  paymentReview: 'Cần xem xét thanh toán',
  statistics: 'Thống kê',
} as const;

const FILTERS: [string, (i: ExportItem) => boolean][] = [
  [SHEETS.fullyPaid, (i) => i.paymentStatus === 'FULLY_PAID'],
  [SHEETS.deposit, (i) => i.paymentStatus === 'DEPOSIT_PAID' || i.paymentStatus === 'PARTIALLY_PAID'],
  [SHEETS.unpaid, (i) => ['UNPAID', 'DEPOSIT_PENDING', 'PAYMENT_FAILED'].includes(i.paymentStatus)],
  [SHEETS.address, (i) => i.addressResult !== 'VALID'],
  [SHEETS.paymentReview, (i) => ['PAYMENT_REVIEW_REQUIRED', 'REFUND_PENDING', 'REFUNDED', 'PARTIALLY_REFUNDED'].includes(i.paymentStatus) || i.reasonCodes.includes('OVERPAYMENT_DETECTED')],
];

/** The 22 columns of EXCEL §3, in order. */
const ORDER_COLUMNS = [
  ['STT', 6],
  ['Mã đơn', 16],
  ['Khách hàng', 22],
  ['Số điện thoại', 14],
  ['Tỉnh/Thành phố', 18],
  ['Quận/Huyện', 12],
  ['Phường/Xã', 20],
  ['Địa chỉ chi tiết', 30],
  ['Sản phẩm', 28],
  ['Biến thể', 16],
  ['Số lượng', 9],
  ['Tổng tiền hàng', 14],
  ['Đã cọc (xác minh)', 14],
  ['Tổng đã thanh toán (xác minh)', 16],
  ['Còn lại', 14],
  ['COD', 14],
  ['Trạng thái thanh toán', 28],
  ['Hình thức giao', 14],
  ['Ghi chú giao hàng', 24],
  ['Trạng thái địa chỉ', 16],
  ['Ngoại lệ', 24],
  ['Lý do tính tiền', 28],
] as const;

const text = (value: string): LayoutCell => (value === '' ? { kind: 'empty' } : { kind: 'text', value });
const lines = (values: readonly (string | number)[]): LayoutCell => (values.length === 0 ? { kind: 'empty' } : { kind: 'multiline', value: values.join('\n') });
const money = (v: string): LayoutCell => ({ kind: 'money', value: Money.parse(v) });

export function paymentStatusText(code: string): string {
  return `${PAYMENT_STATUS_LABEL[code] ?? code} (${code})`;
}

function orderRow(i: ExportItem, n: number): LayoutCell[] {
  const r = i.row;
  return [
    { kind: 'integer', value: n },
    text(i.orderRef),
    text(r.customerName),
    text(r.phone),
    text(r.provinceName || r.provinceCode),
    text(r.districtCode),
    text(r.wardName || r.wardCode),
    text(r.addressLine),
    lines(r.products),
    lines(r.variants),
    lines(r.quantities),
    money(i.merchandiseTotal),
    money(i.verifiedDeposits),
    money(i.netVerifiedPaid),
    money(i.outstandingMerchandise),
    money(i.finalCod),
    text(paymentStatusText(i.paymentStatus)),
    text(r.shippingPreference),
    text(r.deliveryNotes),
    text(`${ADDRESS_LABEL[i.addressResult]} (${i.addressResult})`),
    lines(i.exceptionCodes),
    lines(i.reasonCodes),
  ];
}

const VN_TIME = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const vnTime = (d: Date): string => `${VN_TIME.format(d)} (Asia/Ho_Chi_Minh)`;

export function headerBlock(c: ExportContext, title: string): string[] {
  return [
    title,
    `Shop: ${c.shopName}`,
    `Livestream: ${c.livestreamTitle}${c.livestreamStartedAt ? ` — ${vnTime(c.livestreamStartedAt)}` : ''}`,
    `Lô (batch): ${c.batchId} — Phiên bản: v${c.versionNo}`,
    `Tạo lúc: ${vnTime(c.generatedAt)}`,
    `Phiên bản tính tiền: ${c.calcVersion} — Mã băm nội dung: ${c.contentHash.slice(0, 12)}`,
    `Trạng thái duyệt khi tạo: ${c.versionStatus}`,
  ];
}

/** File B rows and exclusions for one carrier template (EXCEL §4). Each order is either a row or excluded with reasons. */
export function carrierRows(t: CarrierTemplate, items: readonly ExportItem[]): { included: ExportItem[]; rows: LayoutCell[][]; excluded: Excluded[] } {
  const codMax = Money.parse(t.codMax);
  const included: ExportItem[] = [];
  const rows: LayoutCell[][] = [];
  const excluded: Excluded[] = [];
  for (const i of items) {
    const reasons: string[] = [];
    // Orders that may not ship as they are: blocked by the calculator or carrying a blocking exception.
    if (i.blocksSubmission) reasons.push('BLOCKS_SUBMISSION');
    for (const code of i.exceptionCodes) if (code !== 'ZERO_VALUE_ORDER') reasons.push(code);
    const values = carrierValues(i);
    for (const col of t.columns) {
      const v = values[col.field];
      if (typeof v === 'string') {
        if (col.required && v.trim() === '') reasons.push(`MISSING_${col.field}`);
        if (col.maxLength !== undefined && [...v].length > col.maxLength) reasons.push(`TOO_LONG_${col.field}`);
      }
    }
    if (Money.parse(i.finalCod).compare(codMax) > 0) reasons.push('COD_ABOVE_CARRIER_MAX');
    if (reasons.length > 0) {
      excluded.push({ orderRef: i.orderRef, carrierCode: t.carrierCode, reasons: [...new Set(reasons)] });
      continue;
    }
    included.push(i);
    rows.push(
      t.columns.map((col): LayoutCell => {
        const v = values[col.field];
        if (col.field === 'finalCod' || col.field === 'merchandiseTotal') return money(String(v));
        if (typeof v === 'number') return { kind: 'integer', value: v };
        return text(v);
      }),
    );
  }
  return { included, rows, excluded };
}

function carrierValues(i: ExportItem): Record<CarrierField, string | number> {
  const r = i.row;
  return {
    orderRef: i.orderRef,
    customerName: r.customerName,
    phone: r.phone,
    addressLine: r.addressLine,
    wardName: r.wardName,
    provinceName: r.provinceName,
    productsText: r.products.map((p, n) => `${p}${r.variants[n] ? ` ${r.variants[n]}` : ''} x${r.quantities[n] ?? 0}`).join('; '),
    totalQuantity: r.quantities.reduce((a, b) => a + b, 0),
    finalCod: i.finalCod,
    merchandiseTotal: i.merchandiseTotal,
    deliveryNotes: r.deliveryNotes,
  };
}

export function carrierSheet(t: CarrierTemplate, rows: LayoutCell[][]): LayoutSheet {
  return {
    name: t.sheetName,
    columns: t.columns.map((c) => ({ title: c.header, width: Math.min(40, Math.max(10, c.header.length + 4)) })),
    rows,
    freezeHeader: true,
  };
}

/** File A: All Orders + filtered views + Statistics (with the File B exclusion list). */
export function shopSummarySheets(c: ExportContext, items: readonly ExportItem[], carriers: { carrierCode: string; included: number }[], excluded: readonly Excluded[]): LayoutSheet[] {
  const header = headerBlock(c, 'TỔNG HỢP ĐƠN HÀNG SAU LIVESTREAM');
  const columns = ORDER_COLUMNS.map(([title, width]) => ({ title, width }));
  const sheet = (name: string, list: readonly ExportItem[]): LayoutSheet => ({
    name,
    headerBlock: header,
    columns,
    rows: list.map((i, n) => orderRow(i, n + 1)),
    freezeHeader: true,
    autoFilter: true,
    protect: true,
  });
  return [sheet(SHEETS.all, items), ...FILTERS.map(([name, f]) => sheet(name, items.filter(f))), statisticsSheet(header, items, carriers, excluded)];
}

function statisticsSheet(header: string[], items: readonly ExportItem[], carriers: { carrierCode: string; included: number }[], excluded: readonly Excluded[]): LayoutSheet {
  const sum = (f: (i: ExportItem) => string) => Money.sum(items.map((i) => Money.parse(f(i))));
  const rows: LayoutCell[][] = [];
  const line = (label: string, value: LayoutCell, extra: LayoutCell[] = []) => rows.push([text(label), value, ...extra]);
  line('Tổng số đơn', { kind: 'integer', value: items.length });
  for (const [name, f] of FILTERS) line(`Số đơn — ${name}`, { kind: 'integer', value: items.filter(f).length });
  for (const code of Object.keys(PAYMENT_STATUS_LABEL)) {
    const n = items.filter((i) => i.paymentStatus === code).length;
    if (n > 0) line(`Trạng thái ${paymentStatusText(code)}`, { kind: 'integer', value: n });
  }
  line('Σ Tổng tiền hàng', { kind: 'money', value: sum((i) => i.merchandiseTotal) });
  line('Σ Đã thanh toán (xác minh)', { kind: 'money', value: sum((i) => i.netVerifiedPaid) });
  line('Σ Còn lại', { kind: 'money', value: sum((i) => i.outstandingMerchandise) });
  line('Σ COD', { kind: 'money', value: sum((i) => i.finalCod) });
  for (const c of carriers) line(`Đơn trong file vận chuyển ${c.carrierCode}`, { kind: 'integer', value: c.included });
  line('Đơn bị loại khỏi file vận chuyển', { kind: 'integer', value: excluded.length });
  rows.push([{ kind: 'empty' }]);
  rows.push([text('DANH SÁCH BỊ LOẠI (EXCLUDED)'), text('Mã đơn'), text('Đơn vị vận chuyển'), text('Lý do')]);
  for (const e of excluded) rows.push([{ kind: 'empty' }, text(e.orderRef), text(e.carrierCode), lines(e.reasons)]);
  return {
    name: SHEETS.statistics,
    headerBlock: header,
    columns: [
      { title: 'Chỉ tiêu', width: 44 },
      { title: 'Giá trị', width: 18 },
      { title: '', width: 18 },
      { title: '', width: 36 },
    ],
    rows: rows.map((r) => [...r, ...Array<LayoutCell>(4 - r.length).fill({ kind: 'empty' })]),
    freezeHeader: true,
    protect: true,
  };
}
